const API_BASE_URL = import.meta.env?.PROD
  ? ''
  : (import.meta.env?.VITE_API_URL || '').replace(/\/+$/, '')

// Every generic string any Biz server lane has ever emitted. The app
// error handler says 'The server could not complete the request.' —
// matching only one spelling let that banner through verbatim.
export const GENERIC_SERVER_MESSAGES = new Set([
  'The request could not be completed.',
  'The server could not complete the request.',
  'The guest task could not be completed.',
  'Something went wrong.',
  'Internal server error',
  'Internal Server Error',
])
const GENERIC_SERVER_MESSAGE = 'The request could not be completed.'
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const POLL_MAX_MS = 16 * 60_000
export const POLL_MAX_CONSECUTIVE_FAILURES = 12
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 524])

// Plain-language error for the UI: what happened (reason), what Biz tried,
// and what to do next. A real server message is always preserved verbatim;
// only a missing/generic one is replaced by the status mapping. Never
// returns the generic "The request could not be completed."
export function describeApiError({ status = null, serverMessage = null, code = null } = {}) {
  const cleanServerMessage = typeof serverMessage === 'string' ? serverMessage.trim() : ''
  const retryable = status === null ? true : RETRYABLE_STATUSES.has(status)
  if (cleanServerMessage && !GENERIC_SERVER_MESSAGES.has(cleanServerMessage)) {
    return { message: cleanServerMessage, code: code || (status ? `http_${status}` : 'request_failed'), retryable }
  }
  const busy = (detail) => ({
    message: `Biz's server lanes are busy or restarting right now (${detail}). I tried to reach Biz and it did not answer in time. Wait a moment, then tap Retry — your message is kept.`,
    code: code || `http_${status}`,
    retryable: true,
  })
  switch (status) {
    case 524: return busy('error 524, the server took too long to respond')
    case 504: return busy('error 504, the server timed out')
    case 502: return busy('error 502, the server lane dropped the request')
    case 503: return busy('error 503, the service is temporarily unavailable')
    case 500:
      return {
        message: 'Biz hit an internal error on the server (error 500). I tried to complete your request and the server failed partway. Tap Retry in a moment; if it keeps happening, tell Biz what you asked for so it can be checked.',
        code: code || 'http_500',
        retryable: true,
      }
    case 429:
      return {
        message: 'Biz is at its request limit for the moment (error 429). I tried to send your request and was told to slow down. Wait for the countdown, then tap Retry.',
        code: code || 'http_429',
        retryable: true,
      }
    case 408:
      return {
        message: 'The request timed out before Biz answered (error 408). I tried to reach Biz and waited, but no reply came. Check your connection, then tap Retry.',
        code: code || 'http_408',
        retryable: true,
      }
    case 401:
      return {
        message: 'Your session has expired or you are not signed in (error 401). I tried to send your request and Biz asked for sign-in first. Sign in again, then resend.',
        code: code || 'http_401',
        retryable: false,
      }
    case 403:
      return {
        message: 'Biz refused that request (error 403) — this account is not allowed to do it. I tried and was turned away. Check the account or connection involved, then try again.',
        code: code || 'http_403',
        retryable: false,
      }
    case 404:
      return {
        message: 'Biz could not find what that request pointed at (error 404). I tried to load it and it was not there. Refresh the page; if it is still missing, it may have been removed.',
        code: code || 'http_404',
        retryable: false,
      }
    case 400:
    case 422:
      return {
        message: `Biz rejected that request as invalid (error ${status}). I tried to send it and the server would not accept it as-is. Check what you entered, adjust it, then send again.`,
        code: code || `http_${status}`,
        retryable: false,
      }
    default:
      if (status && status >= 500) return busy(`error ${status}`)
      return {
        message: status
          ? `Biz returned an unexpected error (error ${status}). I tried to complete your request and it did not go through. Tap Retry; if it repeats, note the error number.`
          : 'Something went wrong before Biz could answer. I tried to send your request and got no usable reply. Check your connection, then tap Retry.',
        code: code || (status ? `http_${status}` : 'request_failed'),
        retryable,
      }
  }
}

// Network-level failure (fetch itself threw): no HTTP status exists.
export function describeNetworkError(error) {
  if (error?.name === 'TimeoutError') {
    return {
      message: 'Biz took too long to answer and the request timed out. I tried to reach Biz and waited, but no reply came. Wait a moment, then tap Retry — your message is kept.',
      code: 'timeout',
      retryable: true,
    }
  }
  return {
    message: 'I could not reach Biz — the connection dropped, or the server is offline. I tried to send your request and got no answer at all. Check your internet connection, then tap Retry — your message is kept.',
    code: 'network_unreachable',
    retryable: true,
  }
}

function toApiError(described, extra = {}) {
  return Object.assign(new Error(described.message), {
    code: described.code,
    retryable: described.retryable,
    ...extra,
  })
}

// Bounded fetch: every API call gets a deadline (caller signal still
// wins). A hung socket becomes a plain retryable timeout, never an
// infinite spinner. Long work runs as durable jobs polled separately.
export function withRequestTimeout(signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeoutSignal
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal])
  const combined = new AbortController()
  for (const source of [signal, timeoutSignal]) {
    if (source.aborted) combined.abort(source.reason)
    else source.addEventListener('abort', () => combined.abort(source.reason), { once: true })
  }
  return combined.signal
}

// Bounded polling: stops at a wall-clock cap or after too many
// consecutive status failures, throwing a plain retryable error that
// says the job is kept server-side. Never loops forever.
/**
 * @param {{ fetchOnce: () => Promise<any>, isTerminal: (value: any) => boolean,
 *   onUpdate?: (value: any) => void, signal?: AbortSignal | null,
 *   intervalMs?: number | ((value: any) => number), maxMs?: number,
 *   maxConsecutiveFailures?: number, now?: () => number,
 *   sleep?: (ms: number) => Promise<void> }} options
 */
export async function boundedPoll({
  fetchOnce, isTerminal, onUpdate = () => {}, signal = null,
  intervalMs = 1000, maxMs = POLL_MAX_MS,
  maxConsecutiveFailures = POLL_MAX_CONSECUTIVE_FAILURES,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const startedAt = now()
  let failures = 0
  let delay = typeof intervalMs === 'function' ? 1000 : intervalMs
  for (;;) {
    if (signal?.aborted) throw signal.reason || new DOMException('Polling was cancelled.', 'AbortError')
    if (now() - startedAt > maxMs) {
      throw toApiError({
        message: 'Biz is still working on this in the background, but it has taken longer than expected. I tried checking its status and it has not finished yet. Your task is kept — tap Retry to check again, or leave and come back; the result will be waiting.',
        code: 'poll_deadline', retryable: true,
      }, { status: null })
    }
    try {
      const value = await fetchOnce()
      failures = 0
      delay = typeof intervalMs === 'function' ? 1000 : intervalMs
      onUpdate(value)
      if (isTerminal(value)) return value
      const wait = typeof intervalMs === 'function' ? intervalMs(value) : intervalMs
      await sleep(Math.max(0, wait))
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      if (error?.status && error.status < 500 && error.status !== 429) throw error
      failures += 1
      if (failures >= maxConsecutiveFailures) {
        throw toApiError({
          message: `I lost contact with Biz while checking your task (${error?.message || 'connection failed'}). I tried ${failures} times. Your task is kept on the server — check your connection, then tap Retry to check again.`,
          code: 'poll_unreachable', retryable: true,
        }, { status: error?.status ?? null, cause: error })
      }
      onUpdate({ progress: { message: 'Waiting for job status; retrying…' } })
      await sleep(delay)
      delay = Math.min(5000, delay * 2)
    }
  }
}

// Retry is offered for every failure-shaped assistant reply, not only
// the old 'unavailable' wording.
export function isRetryableReply(content) {
  return typeof content === 'string' && content.length > 0 && content.length < 4000 &&
    /(?:unavailable|timed? ?out|rate[- ]limited|too many requests|busy or restarting|connection (?:dropped|lost)|could not (?:be completed|complete|finish|reach)|failed|failure|error \d{3}|tap retry|please retry|try again in)/i.test(content)
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {})
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: callerSignal, ...rest } = options
  let response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      credentials: 'include',
      ...rest,
      signal: withRequestTimeout(callerSignal, timeoutMs),
      headers,
      body: options.body && !(options.body instanceof FormData) ? JSON.stringify(options.body) : options.body,
    })
  } catch (error) {
    // Caller-initiated aborts (job polling, unmount) keep their identity.
    if (error?.name === 'AbortError') throw error
    throw toApiError(describeNetworkError(error), { status: null, cause: error })
  }
  if (response.status === 204) return null
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw toApiError(
      describeApiError({
        status: response.status,
        serverMessage: data.error || data.message || null,
        code: typeof data.code === 'string' ? data.code : null,
      }),
      {
        status: response.status,
        upstreamStatus: data.upstreamStatus || null,
        retryAfterSeconds: Number.isFinite(data.retryAfterSeconds) ? data.retryAfterSeconds : null,
        retryAt: typeof data.retryAt === 'string' ? data.retryAt : null,
        requestId: typeof data.requestId === 'string' ? data.requestId : null,
        approvalStatus: typeof data.approvalStatus === 'string' ? data.approvalStatus : null,
        canReissue: data.canReissue === true,
        approval: data.approval && typeof data.approval === 'object' ? data.approval : null,
      },
    )
  }
  return data
}

// Idempotent-submit auto-retry: chat submits carry a client_message_id
// the server dedupes on, so replaying after a 5xx/network drop can
// never duplicate the job. The user sees a neutral reconnecting state,
// not a red 500 banner, unless every attempt fails (owner exam
// 2026-12-17: first 500 went straight to the banner, no retry).
export const SUBMIT_RETRY_DELAYS_MS = [700, 1800, 4000]
export async function submitWithAutoRetry(submit, {
  delays = SUBMIT_RETRY_DELAYS_MS,
  onRetry = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await submit()
    } catch (error) {
      lastError = error
      const status = error?.status ?? null
      const retryable = error?.retryable === true && error?.name !== 'AbortError'
      // A long server-mandated wait (rate limit) is shown with its
      // countdown instead of silently blocking the composer.
      const longWait = Number.isFinite(error?.retryAfterSeconds) && error.retryAfterSeconds > 10
      if (!retryable || longWait || attempt === delays.length) throw error
      const wait = Number.isFinite(error?.retryAfterSeconds) && error.retryAfterSeconds > 0
        ? Math.min(10_000, error.retryAfterSeconds * 1000)
        : delays[attempt]
      if (onRetry) {
        try { onRetry({ attempt: attempt + 1, status, waitMs: wait }) } catch {}
      }
      await sleep(wait)
    }
  }
  throw lastError
}

export const api = {
  request,
  time: () => request('/api/time', { timeoutMs: 5000 }),
  auth: {
    getSession: () => request('/api/auth/get-session', { credentials: 'include' }),
    me: async () => {
      const session = await request('/api/auth/get-session', { credentials: 'include' })
      if (!session?.user) throw Object.assign(new Error('Authentication required'), { status: 401 })
      return { ...session.user, full_name: session.user.name }
    },
    signOut: () => request('/api/auth/sign-out', { method: 'POST', body: {} }),
    updateProfile: (fullName) => request('/api/profile', { method: 'PATCH', body: { full_name: fullName } }),
    signInSocial: ({ provider, callbackURL }) => request('/api/auth/sign-in/social', { method: 'POST', body: { provider, callbackURL } }),
    accountStatus: () => request('/api/account/status'),
    confirmAge18: () => request('/api/account/age-confirmation', { method: 'POST', body: { confirmed18: true } }),
    setAdsOptOut: (optOut) => request('/api/account/ads-preference', { method: 'POST', body: { optOut: Boolean(optOut) } }),
  },
  ads: {
    serve: ({ answerKey, contextHint, sensitive, adsOptOut }) => request('/api/ads/serve', { method: 'POST', body: { answerKey, contextHint, sensitive, adsOptOut: Boolean(adsOptOut) } }),
    guestServe: ({ answerKey, contextHint, sensitive, adsOptOut }) => request('/api/ads/guest/serve', { method: 'POST', credentials: 'omit', body: { answerKey, contextHint, sensitive, adsOptOut: Boolean(adsOptOut) } }),
    advertiser: () => request('/api/ads/advertiser'),
    createCampaign: (input) => request('/api/ads/campaigns', { method: 'POST', body: input }),
    setCampaignStatus: (id, status) => request(`/api/ads/campaigns/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: { status } }),
    adminCampaigns: () => request('/api/ads/admin/campaigns'),
    adminDecision: (id, decision, reason) => request(`/api/ads/admin/campaigns/${encodeURIComponent(id)}/decision`, { method: 'POST', body: { decision, reason } }),
  },
  linkedin: {
    status: () => request('/api/linkedin/status'),
    scheduled: () => request('/api/linkedin/scheduled'),
    cancelScheduled: ({ postId, batchId }) => request('/api/linkedin/scheduled/cancel', {
      method: 'POST', body: { postId, batchId },
    }),
    disconnect: () => request('/api/linkedin/disconnect', { method: 'DELETE' }),
    post: ({ text, approved, approvalId = undefined }) => request('/api/linkedin/post', {
      method: 'POST',
      body: { text, approved, approvalId },
    }),
    comments: (postId) => request(`/api/linkedin/comments?${new URLSearchParams({ postId })}`),
    reply: ({ commentId, text, approved, approvalId }) => request('/api/linkedin/reply', {
      method: 'POST',
      body: { commentId, text, approved, approvalId },
    }),
    searchPeople: (query) => request(`/api/linkedin/search?${new URLSearchParams({ query })}`),
  },
  mcp: {
    list: () => request('/api/mcp/servers'),
    runnerStatus: () => request('/api/mcp/runner/status'),
    createRunnerPairing: () => request('/api/mcp/runner/pairings', { method: 'POST', body: {} }),
    revokeRunnerPairing: (id) => request(`/api/mcp/runner/pairings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    connect: ({ name, url, apiKey, headers }) => request('/api/mcp/servers', {
      method: 'POST',
      body: { name, url, api_key: apiKey, headers },
    }),
    importConfig: (config) => request('/api/mcp/servers/import', {
      method: 'POST',
      body: { config },
    }),
    tools: (id) => request(`/api/mcp/servers/${encodeURIComponent(id)}/tools`),
    setToolEnabled: (id, name, enabled) => request(
      `/api/mcp/servers/${encodeURIComponent(id)}/tools/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: { enabled } },
    ),
    test: (id) => request(`/api/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} }),
    disconnect: (id) => request(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  gmail: {
    status: () => request('/api/gmail/status'),
    connect: ({ email, appPassword }) => request('/api/gmail/connect', {
      method: 'POST',
      body: { email, app_password: appPassword },
    }),
    disconnect: () => request('/api/gmail/disconnect', { method: 'DELETE' }),
  },
  oauth: {
    status: () => request('/api/oauth/status'),
    disconnect: (service) => request(`/api/oauth/google/${encodeURIComponent(service)}`, { method: 'DELETE' }),
  },
  settings: {
    get: () => request('/api/settings'),
    coder: () => request('/api/settings/coder'),
    saveCoderCredential: ({ provider, token, accountId = undefined }) => request(
      `/api/settings/coder/${encodeURIComponent(provider)}`,
      { method: 'PUT', body: { token, ...(accountId ? { account_id: accountId } : {}) } },
    ),
    removeCoderCredential: (provider) => request(`/api/settings/coder/${encodeURIComponent(provider)}`, { method: 'DELETE' }),
    update: (preferences) => request('/api/settings', { method: 'PATCH', body: preferences }),
    plan: () => request('/api/settings/plan'),
  },
  admin: {
    overview: () => request('/api/admin/overview'),
    cancelJob: (jobId) => request(`/api/admin/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} }),
    deleteConversation: (conversationId) => request(`/api/admin/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' }),
    users: (search = '') => request(`/api/admin/users${search ? `?search=${encodeURIComponent(search)}` : ''}`),
    banUser: (userId, reason = '') => request(`/api/admin/users/${encodeURIComponent(userId)}/ban`, { method: 'POST', body: { reason } }),
    unbanUser: (userId) => request(`/api/admin/users/${encodeURIComponent(userId)}/unban`, { method: 'POST', body: {} }),
    setMode: (enabled) => request('/api/admin/mode', { method: 'POST', body: { enabled: Boolean(enabled) } }),
    userConversations: (userId) => request(`/api/admin/users/${encodeURIComponent(userId)}/conversations`),
    conversationMessages: (conversationId) => request(`/api/admin/conversations/${encodeURIComponent(conversationId)}/messages`),
  },
  providers: {
    list: () => request('/api/providers'),
    test: (providerId) => request(`/api/providers/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: {},
    }),
  },
  proactivity: {
    // Idempotent server-side: ensures the 2-hourly Gmail/Calendar scan
    // and daily morning brief exist for this user (Duet-style watch).
    schedule: ({ timezone }) => request('/api/proactivity/schedule', { method: 'POST', body: { timezone } }),
    scheduleMorningBrief: ({ timezone }) => request('/api/briefing/morning/schedule', { method: 'POST', body: { timezone } }),
  },
  chat: (body, { onRetry = null, retryDelays = undefined } = {}) => (
    body?.client_message_id
      ? submitWithAutoRetry(() => request('/api/chat', { method: 'POST', body }),
        { onRetry, ...(retryDelays ? { delays: retryDelays } : {}) })
      : request('/api/chat', { method: 'POST', body })
  ),
  guest: {
    chat: ({ message, timezone, guestToken, clientMessageId, onRetry = null, retryDelays = undefined }) => submitWithAutoRetry(() => request('/api/guest/chat', {
      method: 'POST',
      credentials: 'omit',
      body: {
        message,
        timezone,
        ...(guestToken ? { guest_token: guestToken } : {}),
        ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
      },
    }), { onRetry, delays: clientMessageId ? (retryDelays || SUBMIT_RETRY_DELAYS_MS) : [] }),
    job: (id, guestToken, signal) => request(`/api/guest/jobs/${encodeURIComponent(id)}`, {
      credentials: 'omit',
      signal,
      headers: { 'x-guest-token': guestToken },
    }),
    resetSession: (guestToken) => request('/api/guest/session/reset', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'x-guest-token': guestToken },
      body: {},
    }),
    cancel: (id, guestToken) => request(`/api/guest/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'x-guest-token': guestToken },
      body: {},
    }),
    file: async (path) => {
      if (typeof path !== 'string' || !/^\/api\/guest\/files\/[a-f0-9-]{36}(?:\?preview=1)?$/i.test(path)) {
        throw new Error('The guest file URL is invalid.')
      }
      const response = await fetch(`${API_BASE_URL}${path}`, {
        credentials: 'omit',
        cache: 'no-store',
        signal: withRequestTimeout(null, 60_000),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw toApiError(
          describeApiError({ status: response.status, serverMessage: data.error || data.message || null }),
          { status: response.status },
        )
      }
      return response.blob()
    },
  },
  jobs: {
    get: (id, signal) => request(`/api/jobs/${encodeURIComponent(id)}`, { signal }),
    streamUrl: (id) => `${API_BASE_URL}/api/jobs/${encodeURIComponent(id)}/stream`,
    cancel: (id) => request(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
    recentNotifications: () => request('/api/jobs/recent-notifications'),
    active: () => request('/api/jobs/active'),
  },
  push: {
    status: () => request('/api/push/config'),
    subscribe: (subscription) => request('/api/push/subscriptions', {
      method: 'POST',
      body: { subscription },
    }),
    unsubscribe: (endpoint) => request('/api/push/subscriptions', {
      method: 'DELETE',
      body: { endpoint },
    }),
  },
  computer: {
    liveFrame: async (streamId, fetchImpl = fetch, liveFrameUrl = null, jobId = null, guestToken = null, sinceTimestamp = null) => {
      const expectedPath = `/api/computer/live/${encodeURIComponent(streamId)}/frame${
        jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''
      }`
      const framePath = liveFrameUrl === expectedPath ? liveFrameUrl : expectedPath
      const response = await fetchImpl(
        `${API_BASE_URL}${framePath}`,
        {
          cache: 'no-store',
          credentials: 'include',
          signal: withRequestTimeout(null, 15_000),
          headers: { accept: 'image/jpeg', ...(guestToken ? { 'x-guest-token': guestToken } : {}), ...(sinceTimestamp ? { 'x-frame-since': String(sinceTimestamp) } : {}) },
        },
      )
      if (response.status === 204) return null
      if (!response.ok) {
        const body = await response.text()
        let errorMessage = `The Biz Computer stream endpoint ${framePath} returned HTTP ${response.status}.`
        if (body) {
          try {
            const data = JSON.parse(body)
            if (typeof data.error === 'string') errorMessage = data.error
          } catch {
            errorMessage += ` ${body.slice(0, 200)}`
          }
        }
        throw new Error(errorMessage)
      }
      const frame = await response.blob()
      if (!frame.size) return null
      Object.assign(frame, { frameTimestamp: response.headers?.get?.('x-frame-timestamp') || null })
      return frame
    },
    // HTTP control fallback: the Pages proxy does not deliver the
    // viewer WebSocket upgrade, so critical live controls (approve /
    // reject / apply edits / stop / takeover) also POST here and the
    // API forwards them to the worker producer with an ack.
    liveControl: async (streamId, jobId, control, guestToken = null) => {
      const response = await fetch(
        `${API_BASE_URL}/api/computer/live/${encodeURIComponent(streamId)}/control?jobId=${encodeURIComponent(jobId || '')}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            ...(guestToken ? { 'x-guest-token': guestToken } : {}),
          },
          body: JSON.stringify(control),
          signal: withRequestTimeout(null, 10_000),
        },
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.delivered !== true) {
        throw new Error(data.error || `Live control was not delivered (HTTP ${response.status}).`)
      }
      return data
    },
    bizComputer: {
      health: () => request('/api/computer/health'),
      status: () => request('/api/biz-computer/status'),
      restart: () => request('/api/biz-computer/restart', { method: 'POST', body: {} }),
      screenshot: async (signal) => {
        const response = await fetch(`${API_BASE_URL}/api/biz-computer/screenshot`, {
          credentials: 'include',
          cache: 'no-store',
          signal: withRequestTimeout(signal, 20_000),
          headers: { accept: 'image/png' },
        })
        if (!response.ok) {
          const body = await response.json().catch(() => ({}))
          throw new Error(body.error || `Biz Computer screenshot returned HTTP ${response.status}.`)
        }
        return response.blob()
      },
      open: (url) => request('/api/biz-computer/open', { method: 'POST', body: { url } }),
      scroll: (pixels) => request('/api/biz-computer/scroll', { method: 'POST', body: { pixels } }),
      click: ({ x, y }) => request('/api/biz-computer/click', { method: 'POST', body: { x, y } }),
      type: (text) => request('/api/biz-computer/type', { method: 'POST', body: { text } }),
      text: () => request('/api/biz-computer/text'),
      findText: (searchText) => request('/api/biz-computer/find-text', {
        method: 'POST',
        body: { searchText },
      }),
    },
    createPairing: () => request('/api/computer/pairings', { method: 'POST', body: {} }),
    pairingStatus: (id) => request(`/api/computer/pairings/${encodeURIComponent(id)}`),
    authorizePairing: ({ code, laptopName }) => request('/api/computer/pairings/authorize', {
      method: 'POST',
      body: { code, laptop_name: laptopName },
    }),
    claimPairing: ({ code, laptopName }) => request('/api/computer/pairings/claim', {
      method: 'POST',
      body: { code, laptop_name: laptopName },
    }),
    unpair: (id) => request(`/api/computer/pairings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    claim: (agentId, agentNonce, pairingId = null) => request('/api/computer/commands/claim', {
      method: 'POST',
      body: { agent_id: agentId, agent_nonce: agentNonce, ...(pairingId ? { pairing_id: pairingId } : {}) },
    }),
    get: (commandId) => request(`/api/computer/commands/${encodeURIComponent(commandId)}`),
    complete: (commandId, agentId, result) => request(
      `/api/computer/commands/${encodeURIComponent(commandId)}/result`,
      { method: 'POST', body: { agent_id: agentId, ...result } },
    ),
  },
  approvals: {
    list: () => request('/api/approvals'),
    reissue: (id) => request(`/api/approvals/${encodeURIComponent(id)}/reissue`, { method: 'POST', body: {} }),
    remove: (id) => request(`/api/approvals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    edit: (id, input) => request(`/api/approvals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { input },
    }),
    decide: (id, decision, rememberForWorkspace = false, computerScreenshotBefore = null) => request(`/api/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: {
        decision,
        remember_for_workspace: rememberForWorkspace,
        ...(computerScreenshotBefore ? { computer_screenshot_before: computerScreenshotBefore } : {}),
      },
    }),
  },
  toolPermissions: {
    list: () => request('/api/tool-permissions'),
    revoke: (toolId) => request(`/api/tool-permissions/${encodeURIComponent(toolId)}`, { method: 'DELETE' }),
  },
  skills: {
    list: () => request('/api/skills'),
    /** @param {File} file @param {{ fallbackName?: string, ignoredFiles?: string[], supportingFiles?: Array<{ file: File, path: string }> }} [options] */
    install: (file, options = {}) => {
      const { fallbackName, ignoredFiles, supportingFiles } = options
      const body = new FormData()
      body.append('skill', file)
      if (fallbackName) body.append('skill_name', fallbackName)
      if (ignoredFiles?.length) body.append('ignored_files', JSON.stringify(ignoredFiles.slice(0, 20)))
      if (supportingFiles?.length) {
        body.append('supporting_paths', JSON.stringify(supportingFiles.map(({ path }) => path)))
        supportingFiles.forEach(({ file: supportingFile }) => body.append('supportingFiles', supportingFile))
      }
      return request('/api/skills/install', { method: 'POST', body })
    },
    setEnabled: (name, enabled) => request(`/api/skills/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: { enabled },
    }),
    remove: (name) => request(`/api/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    pendingApprovals: () => request('/api/skills/approvals'),
    decideApproval: (id, decision) => request(`/api/skills/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: { decision },
    }),
    removeApproval: (id) => request(`/api/skills/approvals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  plugins: {
    list: () => request('/api/plugins'),
    install: (definition) => request('/api/plugins', { method: 'POST', body: definition }),
    setEnabled: (id, enabled) => request(`/api/plugins/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { enabled },
    }),
    remove: (id) => request(`/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  memories: {
    list: () => request('/api/memories'),
    create: (memory) => request('/api/memories', { method: 'POST', body: memory }),
    update: (id, memory) => request(`/api/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: memory }),
    remove: (id) => request(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    removeAll: () => request('/api/memories', { method: 'DELETE' }),
  },
  projects: {
    list: () => request('/api/projects'),
    get: (id) => request(`/api/projects/${encodeURIComponent(id)}`),
    create: (project) => request('/api/projects', { method: 'POST', body: project }),
    remove: (id) => request(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  tasks: {
    create: (task) => request('/api/tasks', { method: 'POST', body: task }),
    setStatus: (id, status) => request(`/api/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } }),
  },
  automations: {
    list: () => request('/api/automations'),
    get: (id) => request(`/api/automations/${encodeURIComponent(id)}`),
    create: (automation) => request('/api/automations', { method: 'POST', body: automation }),
    update: (id, patch) => request(`/api/automations/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    remove: (id) => request(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    run: (id) => request(`/api/automations/${encodeURIComponent(id)}/run`, { method: 'POST' }),
    runs: (id) => request(`/api/automations/${encodeURIComponent(id)}/runs`),
    controlRoom: () => request('/api/automations/control-room'),
    fromChat: (body) => request('/api/automations/from-chat', { method: 'POST', body }),
  },
  portfolio: () => request('/api/portfolio'),
  agents: {
    // Dedicated roster endpoint (backend slice may not be merged yet).
    // Callers must fall back to the derived roster from portfolio +
    // active jobs + approvals + projects on any failure, incl. 404.
    roster: () => request('/api/agents', { timeoutMs: 8000 }),
    reissueAssignment: (id) => request(`/api/agent-assignments/${encodeURIComponent(id)}/reissue`, { method: 'POST', body: {} }),
    dismissAssignment: (id) => request(`/api/agent-assignments/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
  },
  workflows: {
    list: () => request('/api/workflows'),
    compile: (body) => request('/api/workflows/compile', { method: 'POST', body }),
    create: (body) => request('/api/workflows', { method: 'POST', body }),
    approve: (id, graphHash) => request(`/api/workflows/${encodeURIComponent(id)}/approve`, { method: 'POST', body: { graphHash } }),
    update: (id, patch) => request(`/api/workflows/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    remove: (id) => request(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    run: (id, body = {}) => request(`/api/workflows/${encodeURIComponent(id)}/run`, { method: 'POST', body }),
    dryRun: (id, body = {}) => request(`/api/workflows/${encodeURIComponent(id)}/dry-run`, { method: 'POST', body }),
    runs: (id) => request(`/api/workflows/${encodeURIComponent(id)}/runs`),
    runDetail: (runId) => request(`/api/workflows/runs/${encodeURIComponent(runId)}`),
    replay: (runId, fromStep) => request(`/api/workflows/runs/${encodeURIComponent(runId)}/replay`, { method: 'POST', body: { fromStep } }),
    control: (runId, action) => request(`/api/workflows/runs/${encodeURIComponent(runId)}/control`, { method: 'POST', body: { action } }),
  },
  conversations: {
    list: ({ search = '', cursor = null } = {}) => {
      const params = new URLSearchParams()
      if (search) params.set('search', search)
      if (cursor) params.set('cursor', cursor)
      return request(`/api/conversations?${params}`)
    },
    get: (id) => request(`/api/conversations/${encodeURIComponent(id)}`),
    messages: (id) => request(`/api/conversations/${encodeURIComponent(id)}/messages`),
    delete: (id) => request(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    bulkDelete: (ids) => request('/api/conversations/bulk-delete', { method: 'POST', body: { ids } }),
  },
  upload: (file) => {
    const body = new FormData()
    body.append('file', file)
    return request('/api/files', { method: 'POST', body })
  },
}
