import { createHash } from 'node:crypto'
import { config } from '../config.js'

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
} = {}) {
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
      if (path.startsWith('/api/auth/callback/') && path !== '/api/auth/callback/google') {
        return sendJson(res, 404, { error: 'Biz accounts use Continue with Google only.', code: 'google_only_auth' })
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
      if (rawBody?.length && !headers.has('content-type')) headers.set('content-type', 'application/json')
      const response = await handler(new Request(url, {
        method: req.method,
        headers,
        body: rawBody?.length ? rawBody : undefined,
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
