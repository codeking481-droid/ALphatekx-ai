import { createHash } from 'node:crypto'
import { config } from '../config.js'
import { HANDOFF_PREFIX, getDefaultHandoffStore } from './oauth-handoff.js'

const BLOCKED_PREFIXES = [
  '/api/auth/sign-in/email',
  '/api/auth/sign-up/email',
  '/api/auth/sign-in/email-otp',
  '/api/auth/email-otp/',
  '/api/auth/forget-password',
  '/api/auth/request-password-reset',
  '/api/auth/reset-password',
  '/api/auth/verify-email',
  '/api/auth/send-verification-email',
  '/api/auth/change-email',
  '/api/auth/change-password',
  '/api/auth/set-password',
  '/api/auth/two-factor/',
]

export function hashIdentifier(value) {
  return createHash('sha256').update(String(value || '')).digest('hex')
}

export function createAuthRateLimiter({ now = Date.now } = {}) {
  const buckets = new Map()
  return function check(key, limit, windowMs) {
    const current = now()
    let bucket = buckets.get(key)
    if (!bucket || current >= bucket.resetAt) {
      if (buckets.size > 20_000) {
        for (const [id, entry] of buckets) if (current >= entry.resetAt) buckets.delete(id)
      }
      bucket = { count: 0, resetAt: current + windowMs }
      buckets.set(key, bucket)
    }
    bucket.count += 1
    return {
      allowed: bucket.count <= limit,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - current) / 1000)),
    }
  }
}

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 64 * 1024) {
      const error = new Error('Request body is too large.')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function sendJson(res, status, body, headers = {}) {
  res.status(status)
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value)
  res.json(body)
}

export function createAuthGuard({
  handler,
  rateCheck = createAuthRateLimiter(),
  trustedOrigins = config.trustedOrigins,
  handoffStore = null,
} = {}) {
  const resolveHandoffStore = async () => handoffStore || getDefaultHandoffStore()
  if (typeof handler !== 'function') throw new TypeError('Auth guard requires a handler.')
  return async function authGuard(req, res, next) {
    try {
      const path = String(req.path || req.url || '').split('?')[0]
      if (BLOCKED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix))) {
        return sendJson(res, 404, {
          error: 'Biz accounts use Continue with Google only.',
          code: 'google_only_auth',
        })
      }
      const rawBody = await readBody(req)
      if (req.method === 'POST' && path === '/api/auth/sign-in/social') {
        let body
        try { body = rawBody?.length ? JSON.parse(rawBody.toString('utf8')) : {} } catch {
          return sendJson(res, 400, { error: 'Invalid request.', code: 'invalid_request' })
        }
        if (body.provider !== 'google') {
          return sendJson(res, 404, { error: 'Biz accounts use Continue with Google only.', code: 'google_only_auth' })
        }
        if (body.callbackURL) {
          let callback
          try { callback = new URL(body.callbackURL) } catch {
            return sendJson(res, 400, { error: 'Invalid callback URL.', code: 'invalid_callback_url' })
          }
          if (!trustedOrigins.includes(callback.origin)) {
            return sendJson(res, 400, { error: 'Invalid callback URL.', code: 'invalid_callback_url' })
          }
        }
        const ip = req.ip || req.socket?.remoteAddress || 'unknown'
        const result = rateCheck(`google-sign-in:ip:${hashIdentifier(ip)}`, 30, 15 * 60_000)
        if (!result.allowed) {
          return sendJson(res, 429, {
            error: 'Too many attempts. Wait a moment, then try again.',
            code: 'auth_rate_limited',
            retryAfterSeconds: result.retryAfterSeconds,
          }, { 'Retry-After': String(result.retryAfterSeconds) })
        }
      }
      if (path.startsWith('/api/auth/callback/') && path !== '/api/auth/callback/google' && path !== '/api/auth/callback/google/oauth-proxy') {
        return sendJson(res, 404, { error: 'Biz accounts use Continue with Google only.', code: 'google_only_auth' })
      }

      const protocol = req.protocol || 'http'
      const host = req.get?.('host') || req.headers?.host || 'localhost'
      // Behind the Pages proxy the Host header is the API origin, not
      // the front door the user is on. When the Origin header names a
      // trusted front door, present that as the request origin so
      // Better Auth (and its OAuth proxy) can tell alphabiz sign-ins
      // from alphatekx-ai sign-ins and land the session correctly.
      const originHeader = req.get?.('origin') || req.headers?.origin
      const base = originHeader && trustedOrigins.includes(originHeader)
        ? originHeader
        : `${protocol}://${host}`
      let url = `${base}${req.originalUrl || req.url}`
      // OAuth-proxy completion arriving with a short handoff code:
      // swap it back for the stashed encrypted payload so Better Auth
      // sees exactly what it issued. Unknown/expired codes pass
      // through untouched and Better Auth rejects them honestly.
      if (path === '/api/auth/callback/google/oauth-proxy') {
        try {
          const parsed = new URL(url)
          const profile = parsed.searchParams.get('profile') || ''
          if (profile.startsWith(HANDOFF_PREFIX)) {
            const payload = await (await resolveHandoffStore()).take(profile.slice(HANDOFF_PREFIX.length))
            if (payload) {
              parsed.searchParams.set('profile', payload)
              url = parsed.toString()
            }
          }
        } catch { /* fall through with the original URL */ }
      }
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers || {})) {
        if (value === undefined || ['host', 'content-length', 'connection'].includes(key.toLowerCase())) continue
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, item))
        else headers.set(key, value)
      }
      if (rawBody?.length && !headers.has('content-type')) headers.set('content-type', 'application/json')
      const response = await handler(new Request(url, {
        method: req.method,
        headers,
        body: rawBody?.length ? rawBody : undefined,
        redirect: 'manual',
      }))
      // OAuth-proxy redirect leaving with the whole encrypted profile
      // in the Location URL: stash it and pass only a short one-time
      // code. The raw header is several KB and nginx rejects it
      // ("upstream sent too big header" -> Cloudflare 502, no
      // session). If the stash fails, keep the original redirect;
      // enlarged nginx buffers are the second line of defence.
      let location = response.headers.get('location')
      if (location && location.includes('/oauth-proxy')) {
        try {
          const parsed = new URL(location)
          const profile = parsed.searchParams.get('profile') || ''
          if (profile.length > 512) {
            const code = await (await resolveHandoffStore()).put(profile)
            parsed.searchParams.set('profile', `${HANDOFF_PREFIX}${code}`)
            location = parsed.toString()
          }
        } catch { location = response.headers.get('location') }
      }
      res.status(response.status)
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') return
        res.setHeader(key, key.toLowerCase() === 'location' && location ? location : value)
      })
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
      if (cookies.length) res.setHeader('set-cookie', cookies)
      const payload = Buffer.from(await response.arrayBuffer())
      if (payload.length) res.send(payload)
      else res.end()
    } catch (error) {
      if (error?.status === 413) return sendJson(res, 413, { error: error.message, code: 'request_too_large' })
      next(error)
    }
  }
}
