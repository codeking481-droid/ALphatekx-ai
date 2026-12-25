import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { validateEmailSyntax, validateRealEmail } from './email-validation.js'
import { mailConfiguration, sendMail } from './mail.js'
import { createAuthGuard, createAuthRateLimiter } from './auth-guard.js'

const mxOk = async () => [{ exchange: 'mx.example-provider.com', priority: 10 }]

test('nonsense, disposable, role, and reserved emails are rejected', async () => {
  for (const email of ['not-an-email', 'a@@b.com', 'a@b', 'a..b@gmail.com', 'x@example.com', 'admin@gmail.com']) {
    assert.equal(validateEmailSyntax(email).ok, false, email)
  }
  assert.equal((await validateRealEmail('x@mailinator.com', { lookupMx: mxOk })).code, 'disposable_email')
  assert.equal((await validateRealEmail('x@sub.yopmail.com', { lookupMx: mxOk })).code, 'disposable_email')
})

test('real email requires usable MX records', async () => {
  assert.equal((await validateRealEmail('Person@Gmail.com', { lookupMx: mxOk })).ok, true)
  assert.equal((await validateRealEmail('person@no-mail.example-provider.com', { lookupMx: async () => [] })).code, 'email_domain_no_mx')
  assert.equal((await validateRealEmail('person@nullmx.example-provider.com', { lookupMx: async () => [{ exchange: '.' }] })).code, 'email_domain_no_mx')
  const dnsDown = await validateRealEmail('person@gmail.com', { lookupMx: async () => { throw Object.assign(new Error('down'), { code: 'SERVFAIL' }) } })
  assert.equal(dnsDown.ok, false)
  assert.equal(dnsDown.code, 'email_domain_unverified')
})

test('missing mail provider never fakes sending or verification', async () => {
  assert.deepEqual(mailConfiguration({}), { configured: false, provider: null })
  await assert.rejects(
    sendMail({ to: 'a@gmail.com', subject: 'x', text: 'y' }, { env: {} }),
    (error) => error.code === 'email_sending_not_configured',
  )
  assert.equal(mailConfiguration({ RESEND_API_KEY: 'x', EMAIL_FROM: 'Biz <a@b.com>' }).provider, 'resend')
  assert.equal(mailConfiguration({ SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASSWORD: 'p', SMTP_FROM: 'a@b.com' }).provider, 'smtp')
})

function mockReq({ path, body, ip = '1.2.3.4', headers = {} }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body || {}))])
  req.method = 'POST'
  req.path = path
  req.url = path
  req.originalUrl = path
  req.ip = ip
  req.protocol = 'https'
  req.headers = { host: 'biz.example', 'content-type': 'application/json', ...headers }
  req.get = (name) => req.headers[name.toLowerCase()]
  return req
}
function mockRes() {
  return {
    statusCode: 200, headers: {},
    status(value) { this.statusCode = value; return this },
    setHeader(key, value) { this.headers[key] = value },
    json(value) { this.body = value; return this },
    send(value) { this.payload = value; return this },
    end() { return this },
  }
}

test('Google-only guard blocks every email, password, OTP, reset, and MFA route', async () => {
  let handled = false
  const guard = createAuthGuard({
    handler: async () => { handled = true; return Response.json({ ok: true }) },
    trustedOrigins: ['https://biz.example'],
  })
  for (const path of [
    '/api/auth/sign-up/email',
    '/api/auth/sign-in/email',
    '/api/auth/sign-in/email-otp',
    '/api/auth/email-otp/send-verification-otp',
    '/api/auth/email-otp/verify-email',
    '/api/auth/request-password-reset',
    '/api/auth/reset-password',
    '/api/auth/verify-email',
    '/api/auth/send-verification-email',
    '/api/auth/change-email',
    '/api/auth/change-password',
    '/api/auth/set-password',
    '/api/auth/two-factor/enable',
    '/api/auth/callback/github',
  ]) {
    const res = mockRes()
    await guard(mockReq({ path, body: { email: 'person@gmail.com', password: 'long-password', otp: '123456' } }), res, (e) => { throw e })
    assert.equal(res.statusCode, 404, path)
    assert.equal(res.body.code, 'google_only_auth', path)
  }
  assert.equal(handled, false)
})

test('Google-only guard allows only Google social sign-in with a trusted callback', async () => {
  const seen = []
  const guard = createAuthGuard({
    handler: async (request) => { seen.push(await request.json()); return Response.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth' }) },
    trustedOrigins: ['https://biz.example'],
  })
  const ok = mockRes()
  await guard(mockReq({
    path: '/api/auth/sign-in/social',
    body: { provider: 'google', callbackURL: 'https://biz.example/projects' },
  }), ok, (e) => { throw e })
  assert.equal(ok.statusCode, 200)
  assert.equal(seen[0].provider, 'google')

  for (const body of [
    { provider: 'github', callbackURL: 'https://biz.example/' },
    { provider: 'google', callbackURL: 'https://evil.example/' },
  ]) {
    const res = mockRes()
    await guard(mockReq({ path: '/api/auth/sign-in/social', body, ip: JSON.stringify(body) }), res, (e) => { throw e })
    assert.ok([400, 404].includes(res.statusCode))
  }
  assert.equal(seen.length, 1)
})

test('Google sign-in guard is rate limited', async () => {
  const check = createAuthRateLimiter({ now: () => 1000 })
  assert.equal(check('k', 2, 1000).allowed, true)
  assert.equal(check('k', 2, 1000).allowed, true)
  assert.equal(check('k', 2, 1000).allowed, false)
})

test('Google-only guard allows the OAuth proxy callback for the second front door', async () => {
  let handled = false
  const guard = createAuthGuard({
    handler: async () => { handled = true; return Response.json({ ok: true }) },
    trustedOrigins: ['https://alphabiz.pages.dev', 'https://alphatekx-ai.pages.dev'],
  })
  const res = mockRes()
  await guard(mockReq({ path: '/api/auth/callback/google/oauth-proxy' }), res, (e) => { throw e })
  assert.equal(handled, true)
  assert.equal(res.statusCode, 200)
})

test('auth guard presents a trusted Origin as the request origin behind the proxy', async () => {
  const seen = []
  const guard = createAuthGuard({
    handler: async (request) => { seen.push(request.url); return Response.json({ ok: true }) },
    trustedOrigins: ['https://alphabiz.pages.dev', 'https://alphatekx-ai.pages.dev'],
  })
  await guard(mockReq({
    path: '/api/auth/sign-in/social',
    body: { provider: 'google', callbackURL: 'https://alphabiz.pages.dev/' },
    headers: { host: 'api-origin.example', origin: 'https://alphabiz.pages.dev' },
  }), mockRes(), (e) => { throw e })
  assert.equal(seen[0], 'https://alphabiz.pages.dev/api/auth/sign-in/social')
})

test('OAuth proxy payload rides as a short handoff code, not a huge Location header', async () => {
  const { createMemoryHandoffStore } = await import('./oauth-handoff.js')
  const handoffStore = createMemoryHandoffStore()
  const bigProfile = 'ab'.repeat(4000)
  const seen = []
  const guard = createAuthGuard({
    handler: async (request) => {
      seen.push(request.url)
      if (request.url.includes('/callback/google/oauth-proxy')) return Response.json({ ok: true })
      return new Response(null, {
        status: 302,
        headers: { location: `https://alphabiz.pages.dev/api/auth/callback/google/oauth-proxy?callbackURL=${encodeURIComponent('https://alphabiz.pages.dev/')}&profile=${bigProfile}` },
      })
    },
    trustedOrigins: ['https://alphabiz.pages.dev', 'https://alphatekx-ai.pages.dev'],
    handoffStore,
  })
  const res = mockRes()
  await guard(mockReq({ path: '/api/auth/callback/google' }), res, (e) => { throw e })
  assert.equal(res.statusCode, 302)
  assert.ok(res.headers.location.length < 512, `location too long: ${res.headers.location.length}`)
  assert.ok(!res.headers.location.includes(bigProfile))

  // Completion request with the short code restores the full payload
  // for Better Auth, exactly once.
  const completionPath = new URL(res.headers.location).pathname + new URL(res.headers.location).search
  const req2 = mockReq({ path: '/api/auth/callback/google/oauth-proxy' })
  req2.method = 'GET'
  req2.url = completionPath
  req2.originalUrl = completionPath
  await guard(req2, mockRes(), (e) => { throw e })
  assert.ok(seen[1].includes(`profile=${bigProfile}`))

  const req3 = mockReq({ path: '/api/auth/callback/google/oauth-proxy' })
  req3.method = 'GET'
  req3.url = completionPath
  req3.originalUrl = completionPath
  await guard(req3, mockRes(), (e) => { throw e })
  assert.ok(!seen[2].includes(bigProfile), 'handoff code must be single-use')
})
