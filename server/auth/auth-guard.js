import { createHash } from 'node:crypto'
import { normalizeEmail, validateEmailSyntax, validateRealEmail } from './email-validation.js'
import { mailConfiguration } from './mail.js'

const BLOCKED_PATHS = new Set([
  '/api/auth/sign-in/email-otp',
  '/api/auth/email-otp/request-password-reset',
  '/api/auth/forget-password/email-otp',
  '/api/auth/email-otp/reset-password',
  '/api/auth/email-otp/request-email-change',
  '/api/auth/email-otp/change-email',
  '/api/auth/email-otp/check-verification-otp',
])

const POLICIES = new Map([
  ['/api/auth/sign-up/email', { limit: 8, windowMs: 60 * 60_000, validate: 'real' }],
  ['/api/auth/sign-in/email', { limit: 20, windowMs: 15 * 60_000, validate: 'syntax-generic' }],
  ['/api/auth/email-otp/send-verification-otp', { limit: 6, windowMs: 15 * 60_000, validate: 'real', needsMail: true }],
  ['/api/auth/email-otp/verify-email', { limit: 15, windowMs: 15 * 60_000, validate: 'syntax' }],
  ['/api/auth/request-password-reset', { limit: 6, windowMs: 60 * 60_000, validate: 'syntax', needsMail: true }],
  ['/api/auth/reset-password', { limit: 10, windowMs: 15 * 60_000, validate: 'none' }],
])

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
  validateReal = validateRealEmail,
  mailStatus = mailConfiguration,
  rateCheck = createAuthRateLimiter(),
} = {}) {
  if (typeof handler !== 'function') throw new TypeError('Auth guard requires a handler.')
  return async function authGuard(req, res, next) {
    try {
      const path = String(req.path || req.url || '').split('?')[0]
      if (BLOCKED_PATHS.has(path)) {
        return sendJson(res, 404, { error: 'Not found.', code: 'not_found' })
      }
      const rawBody = await readBody(req)
      let body = null
      let outboundBody = rawBody
      const policy = req.method === 'POST' ? POLICIES.get(path) : null
      if (policy) {
        try { body = rawBody?.length ? JSON.parse(rawBody.toString('utf8')) : {} } catch {
          return sendJson(res, 400, { error: 'Invalid request.', code: 'invalid_request' })
        }
        const email = normalizeEmail(body?.email)
        const ip = req.ip || req.socket?.remoteAddress || 'unknown'
        const keys = [
          `${path}:ip:${hashIdentifier(ip)}`,
          ...(email ? [`${path}:email:${hashIdentifier(email)}`] : []),
        ]
        for (const key of keys) {
          const result = rateCheck(key, policy.limit, policy.windowMs)
          if (!result.allowed) {
            return sendJson(res, 429, {
              error: 'Too many attempts. Wait a moment, then try again.',
              code: 'auth_rate_limited',
              retryAfterSeconds: result.retryAfterSeconds,
            }, { 'Retry-After': String(result.retryAfterSeconds) })
          }
        }
        if (policy.needsMail && !mailStatus().configured) {
          return sendJson(res, 503, {
            error: 'Email sending is not configured on this Biz server yet. No code was sent and no email was verified.',
            code: 'email_sending_not_configured',
          })
        }
        if (policy.validate === 'real') {
          const checked = await validateReal(email)
          if (!checked.ok) return sendJson(res, 400, { error: checked.message, code: checked.code })
          body.email = checked.email
        } else if (policy.validate === 'syntax' || policy.validate === 'syntax-generic') {
          const checked = validateEmailSyntax(email)
          if (!checked.ok) {
            if (policy.validate === 'syntax-generic') {
              return sendJson(res, 401, { error: 'Invalid email or password.', code: 'invalid_credentials' })
            }
            return sendJson(res, 400, { error: checked.message, code: checked.code })
          }
          body.email = checked.email
        }
        if (path === '/api/auth/email-otp/send-verification-otp' && body.type !== 'email-verification') {
          return sendJson(res, 400, { error: 'Invalid verification request.', code: 'invalid_request' })
        }
        if (path === '/api/auth/email-otp/verify-email' && !/^\d{6}$/.test(String(body.otp || ''))) {
          return sendJson(res, 400, { error: 'Enter the 6-digit code from your email.', code: 'invalid_otp' })
        }
        outboundBody = Buffer.from(JSON.stringify(body))
      }

      const protocol = req.protocol || 'http'
      const host = req.get?.('host') || req.headers?.host || 'localhost'
      const url = `${protocol}://${host}${req.originalUrl || req.url}`
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers || {})) {
        if (value === undefined || ['host', 'content-length', 'connection'].includes(key.toLowerCase())) continue
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, item))
        else headers.set(key, value)
      }
      if (outboundBody?.length && !headers.has('content-type')) headers.set('content-type', 'application/json')
      const response = await handler(new Request(url, {
        method: req.method,
        headers,
        body: outboundBody?.length ? outboundBody : undefined,
        redirect: 'manual',
      }))
      res.status(response.status)
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') res.setHeader(key, value)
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
