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

test('auth guard blocks disposable sign-up before Better Auth handler', async () => {
  let handled = false
  const guard = createAuthGuard({
    handler: async () => { handled = true; return new Response('{}', { status: 200 }) },
    validateReal: (email) => validateRealEmail(email, { lookupMx: mxOk }),
    mailStatus: () => ({ configured: true, provider: 'resend' }),
  })
  const res = mockRes()
  await guard(mockReq({ path: '/api/auth/sign-up/email', body: { email: 'x@mailinator.com', password: 'long-password' } }), res, (e) => { throw e })
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.code, 'disposable_email')
  assert.equal(handled, false)
})

test('auth guard normalizes email and proxies verified request', async () => {
  let seen
  const guard = createAuthGuard({
    handler: async (request) => { seen = await request.json(); return Response.json({ ok: true }) },
    validateReal: (email) => validateRealEmail(email, { lookupMx: mxOk }),
    mailStatus: () => ({ configured: true, provider: 'resend' }),
  })
  const res = mockRes()
  await guard(mockReq({ path: '/api/auth/sign-up/email', body: { email: ' Person@Gmail.com ', password: 'long-password' } }), res, (e) => { throw e })
  assert.equal(res.statusCode, 200)
  assert.equal(seen.email, 'person@gmail.com')
})

test('OTP resend is enumeration-safe when mail is missing and rate limited', async () => {
  const guard = createAuthGuard({
    handler: async () => Response.json({ success: true }),
    validateReal: (email) => validateRealEmail(email, { lookupMx: mxOk }),
    mailStatus: () => ({ configured: false, provider: null }),
  })
  for (const email of ['exists@gmail.com', 'missing@gmail.com']) {
    const res = mockRes()
    await guard(mockReq({ path: '/api/auth/email-otp/send-verification-otp', body: { email, type: 'email-verification' }, ip: email }), res, (e) => { throw e })
    assert.equal(res.statusCode, 503)
    assert.equal(res.body.code, 'email_sending_not_configured')
  }
  const check = createAuthRateLimiter({ now: () => 1000 })
  assert.equal(check('k', 2, 1000).allowed, true)
  assert.equal(check('k', 2, 1000).allowed, true)
  assert.equal(check('k', 2, 1000).allowed, false)
})

test('unused OTP sign-in surface is blocked', async () => {
  const guard = createAuthGuard({ handler: async () => Response.json({ ok: true }) })
  const res = mockRes()
  await guard(mockReq({ path: '/api/auth/sign-in/email-otp', body: { email: 'a@gmail.com', otp: '123456' } }), res, (e) => { throw e })
  assert.equal(res.statusCode, 404)
})
