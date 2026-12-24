import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequireUser } from './session.js'

function response() {
  return {
    statusCode: 200,
    status(value) { this.statusCode = value; return this },
    json(value) { this.body = value; return this },
  }
}
const noState = async () => null

test('authorization middleware rejects missing sessions', async () => {
  const middleware = createRequireUser(async () => null, { getState: noState })
  const res = response()
  let nextCalled = false
  await middleware({ headers: {} }, res, () => { nextCalled = true })
  assert.equal(res.statusCode, 401)
  assert.equal(nextCalled, false)
})

test('verified user attaches identity and passes', async () => {
  const session = { user: { id: 'user-1', emailVerified: true }, session: { id: 'session-1' } }
  const middleware = createRequireUser(async () => session, { getState: noState })
  const req = { headers: {} }
  let nextCalled = false
  await middleware(req, response(), () => { nextCalled = true })
  assert.equal(req.user.id, 'user-1')
  assert.equal(req.session, session.session)
  assert.equal(nextCalled, true)
})

test('new unverified user is blocked from platform APIs', async () => {
  const session = { user: { id: 'new', emailVerified: false }, session: { id: 's' } }
  const middleware = createRequireUser(async () => session, { getState: noState })
  const res = response()
  let nextCalled = false
  await middleware({ headers: {} }, res, () => { nextCalled = true })
  assert.equal(res.statusCode, 403)
  assert.equal(res.body.code, 'email_verification_required')
  assert.equal(nextCalled, false)
})

test('legacy grandfathered owner is not locked out and not marked verified', async () => {
  const session = { user: { id: 'owner', emailVerified: false }, session: { id: 's' } }
  const middleware = createRequireUser(async () => session, {
    getState: async () => ({ id: 'owner', emailVerified: false, authGrandfatheredAt: new Date(), plan: 'free' }),
  })
  const req = { headers: {} }
  let nextCalled = false
  await middleware(req, response(), () => { nextCalled = true })
  assert.equal(nextCalled, true)
  assert.equal(req.user.emailVerified, false)
  assert.equal(req.accountAccess.grandfathered, true)
  assert.equal(req.accountAccess.verificationPrompt, true)
})

test('allowUnverified session route lets verification page read status', async () => {
  const session = { user: { id: 'new', emailVerified: false }, session: { id: 's' } }
  const middleware = createRequireUser(async () => session, { getState: noState, allowUnverified: true })
  let nextCalled = false
  await middleware({ headers: {} }, response(), () => { nextCalled = true })
  assert.equal(nextCalled, true)
})

test('banned user is blocked with account disabled message', async () => {
  const session = { user: { id: 'u1', emailVerified: true }, session: { id: 's' } }
  const middleware = createRequireUser(async () => session, {
    getState: async () => ({ id: 'u1', emailVerified: true, plan: 'free', bannedAt: new Date(), banReason: 'Abuse' }),
  })
  const res = response()
  let nextCalled = false
  await middleware({ headers: {} }, res, () => { nextCalled = true })
  assert.equal(res.statusCode, 403)
  assert.equal(res.body.error, 'Your account has been disabled.')
  assert.equal(res.body.code, 'account_disabled')
  assert.equal(nextCalled, false)
})
