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

function mockReq({ path, body, ip = '1.2.3.4' }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body || {}))])
  req.method = 'POST'
  req.path = path
  req.url = path
  req.originalUrl = path
  req.ip = ip
  req.protocol = 'https'
  req.headers = { host: 'biz.example', 'content-type': 'application/json' }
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
