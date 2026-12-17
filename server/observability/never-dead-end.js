// Global never-dead-end fountain (owner directive 2026-12-17: Biz must
// be hard to fail and must never return a bare error / "could not
// complete"). Every route/tool/MCP/model/browser/coding failure that
// reaches a user passes through here: plain reason, what Biz tried,
// evidence kept, and a concrete next step. Raw stacks, SQL, provider
// payloads and secrets never reach the user; generic strings are
// replaced, never forwarded.

const GENERIC = [
  /^the task failed\.?$/i,
  /^task failed\.?$/i,
  /^could not complete( the| this)?( task| request)?\.?$/i,
  /^(the )?(server|worker|guest task|request) could not complete/i,
  /^something went wrong\.?$/i,
  /^internal server error\.?$/i,
  /^unknown error\.?$/i,
  /^error\.?$/i,
  /^failed\.?$/i,
]

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /sk-or-v1-[A-Za-z0-9_-]+/gi,
  /AIzaSy[A-Za-z0-9_-]+/g,
  /gsk_[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._~-]+/gi,
  /(api[_-]?key|password|secret|token)\s*[:=]\s*\S+/gi,
]

export function isGenericFailureMessage(message) {
  const text = String(message || '').trim()
  if (!text) return true
  return GENERIC.some((pattern) => pattern.test(text))
}

export function sanitizeFailureReason(error) {
  let text = String(error?.message || error || '').trim()
  // Stack traces / SQL / file paths are diagnostics, not user reasons.
  text = text.split('\n')[0].trim()
  if (/\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/i.test(text) ||
      /\/home\/|\/usr\/|node_modules|at\s+\w+\s+\(/.test(text)) {
    return 'Biz hit an internal problem while working on it.'
  }
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]')
  text = text.replace(/^The task failed:\s*/i, '').trim()
  if (isGenericFailureMessage(text)) {
    return 'Biz hit a problem it could not recover from automatically this time.'
  }
  return text.slice(0, 500)
}

export function classifyFailure(error) {
  const code = String(error?.code || '')
  const status = Number(error?.upstreamStatus || error?.status || 0)
  const message = String(error?.message || '')
  if (error?.uncertain === true || error?.toolExecution?.uncertain === true ||
      /uncertain|outcome (was )?not recorded|timeout after send/i.test(message)) {
    return { category: 'uncertain', retryable: false, autoRetry: false,
      next: 'Check the result before retrying — Biz will not repeat an action whose outcome is uncertain, so nothing gets sent or posted twice.' }
  }
  if (code === 'missing_required_information' || /missing required information/i.test(message)) {
    return { category: 'missing_information', retryable: true, autoRetry: false,
      next: 'Give Biz the missing detail, or tap Retry and Biz will use the browser / another road that does not need it.' }
  }
  if (/approval/i.test(message) || code === 'approval_required') {
    return { category: 'approval', retryable: false, autoRetry: false,
      next: 'Approve or decline the pending action in Approvals to continue.' }
  }
  if (status === 401 || status === 403 || code === 'access_denied') {
    return { category: 'auth', retryable: false, autoRetry: false,
      next: 'Check the sign-in or connection involved, then tap Retry.' }
  }
  if (status === 429 || code === 'rate_limited' || /rate limit|too many requests/i.test(message)) {
    return { category: 'quota', retryable: true, autoRetry: true,
      next: 'Wait a moment for the limit to clear, then tap Retry — Biz already tried its fallback lanes.' }
  }
  if (code === 'GUEST_TIMEOUT' || code === 'JOB_TIMEOUT') {
    return { category: 'timeout', retryable: true, autoRetry: false,
      next: 'Tap Retry — Biz resumes from its checkpoint instead of starting blind.' }
  }
  if (/timeout|timed out|deadline/i.test(message) || code.includes('TIMEOUT') || status === 408 || status === 504) {
    return { category: 'timeout', retryable: true, autoRetry: true,
      next: 'Tap Retry — Biz resumes from its checkpoint instead of starting blind.' }
  }
  if (/fetch failed|network|econnreset|econnrefused|enotfound|socket/i.test(message) || status >= 500) {
    return { category: 'network', retryable: true, autoRetry: true,
      next: 'Check the connection, then tap Retry — your message and progress are kept.' }
  }
  if (error?.retryable === true) {
    return { category: 'transient', retryable: true, autoRetry: true,
      next: 'Tap Retry — Biz will try another road from its checkpoint.' }
  }
  if (error?.retryable === false) {
    return { category: 'terminal', retryable: false, autoRetry: false,
      next: 'Adjust the request using the reason above, then send it again.' }
  }
  // Unknown internal failure: one automatic retry is safe only when no
  // consequential execution is attached; the worker enforces that.
  return { category: 'internal', retryable: true, autoRetry: true,
    next: 'Tap Retry — Biz resumes from its checkpoint and tries another road. Nothing was faked as done.' }
}

/** Safe automatic retry gate: never for uncertain/consequential work. */
export function shouldAutoRetry(error, { attempt = 1, maxAttempts = 3, consequential = false } = {}) {
  if (attempt >= maxAttempts || consequential) return false
  if (error?.name === 'AbortError' && /cancel/i.test(error?.message || '')) return false
  return classifyFailure(error).autoRetry === true
}

/**
 * The one user-visible failure envelope. `kept` is evidence/partial
 * work that survived; it is reported, never discarded.
 */
export function failureEnvelope(error, { tried = [], kept = null, partial = null } = {}) {
  const classified = classifyFailure(error)
  const reason = sanitizeFailureReason(error)
  const triedList = [...new Set((Array.isArray(tried) ? tried : []).filter(Boolean).map(String))].slice(0, 6)
  const keptText = typeof kept === 'string' && kept.trim() ? kept.trim().slice(0, 2000) : null
  const message = [
    `I could not finish that one yet. Reason: ${reason}`,
    triedList.length ? `What I tried: ${triedList.join('; ')}.` : '',
    keptText ? `Work kept so far:\n${keptText}` : '',
    'Nothing was faked as done, and nothing extra was sent or posted.',
    `Next step: ${classified.next}`,
  ].filter(Boolean).join('\n\n')
  return {
    message,
    reason,
    code: typeof error?.code === 'string' ? error.code : classified.category,
    category: classified.category,
    retryable: classified.retryable,
    next: classified.next,
    tried: triedList,
    ...(partial ? { partial } : {}),
    ...(Array.isArray(error?.partialDrafts) && error.partialDrafts.length
      ? { partialDrafts: error.partialDrafts } : {}),
  }
}
