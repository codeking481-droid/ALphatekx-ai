import test from 'node:test'
import assert from 'node:assert/strict'
import { createRateLimiter } from './rate-limit.js'

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    statusCode: 200,
    status(value) { this.statusCode = value; return this },
    json(value) { this.body = value; return this },
  }
}

test('rate limit is applied per user and resets after the configured window', () => {
  let time = 1000
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => time })
  const first = response()
  let nextCalls = 0
  limiter({ user: { id: 'user-1' } }, first, () => { nextCalls += 1 })
  assert.equal(nextCalls, 1)

  const blocked = response()
  limiter({ user: { id: 'user-1' }, requestId: 'request-1' }, blocked, () => { nextCalls += 1 })
  assert.equal(blocked.statusCode, 429)
  assert.equal(blocked.body.requestId, 'request-1')
  assert.match(blocked.body.error, /request limit was reached/i)
  assert.doesNotMatch(blocked.body.error, /try again shortly/i)
  assert.equal(blocked.headers['Retry-After'], '1')
  assert.equal(blocked.body.retryAfterSeconds, 1)
  assert.equal(blocked.body.retryAt, new Date(2000).toISOString())

  time += 1000
  limiter({ user: { id: 'user-1' } }, response(), () => { nextCalls += 1 })
  assert.equal(nextCalls, 2)
})

test('a user can send a chat message again after the full 60-second limit window', () => {
  let time = 1_000
  const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => time })
  let accepted = 0
  const submit = () => limiter({ user: { id: 'user-60s' } }, response(), () => { accepted += 1 })
  submit()
  const blocked = response()
  limiter({ user: { id: 'user-60s' } }, blocked, () => { accepted += 1 })
  assert.equal(blocked.statusCode, 429)
  assert.equal(blocked.body.retryAfterSeconds, 60)
  time += 60_000
  submit()
  assert.equal(accepted, 2)
})

test('rate limit does not share quotas between users', () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000 })
  for (const userId of ['user-1', 'user-2']) {
    const res = response()
    limiter({ user: { id: userId } }, res, () => {})
    assert.equal(res.statusCode, 200)
  }
})

test('owner/admin skip never blocks submission, regular users still limited', () => {
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 60_000,
    skip: (req) => req.user?.isOwner === true,
  })
  let accepted = 0
  for (let i = 0; i < 5; i += 1) {
    limiter({ user: { id: 'owner-1', isOwner: true } }, response(), () => { accepted += 1 })
  }
  assert.equal(accepted, 5)
  limiter({ user: { id: 'user-1' } }, response(), () => { accepted += 1 })
  const blocked = response()
  limiter({ user: { id: 'user-1' } }, blocked, () => { accepted += 1 })
  assert.equal(blocked.statusCode, 429)
  assert.equal(accepted, 6)
})
