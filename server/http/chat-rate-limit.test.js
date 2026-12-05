import test from 'node:test'
import assert from 'node:assert/strict'
import { createRateLimiter } from './rate-limit.js'
import { createChatSubmissionRateLimiter, hasChatSubmissionContent, isToolJobRequest } from './chat-rate-limit.js'

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    statusCode: 200,
    status(value) { this.statusCode = value; return this },
    json(value) { this.body = value; return this },
  }
}

test('ordinary chat and tool-job requests use separate per-user limits', () => {
  const chat = createRateLimiter({ limit: 1, windowMs: 60_000 })
  const jobs = createRateLimiter({ limit: 1, windowMs: 60_000 })
  const limiter = createChatSubmissionRateLimiter({ chatRateLimit: chat, toolJobRateLimit: jobs })
  const user = { user: { id: 'user-1' } }
  let nextCalls = 0
  for (const message of ['hello', 'are you smart']) limiter({ ...user, body: { message } }, response(), () => { nextCalls += 1 })
  const blockedChat = response()
  limiter({ ...user, body: { message: 'hi again' } }, blockedChat, () => { nextCalls += 1 })
  assert.equal(blockedChat.statusCode, 429)
  limiter({ ...user, body: { message: 'create a music track' } }, response(), () => { nextCalls += 1 })
  const blockedJob = response()
  limiter({ ...user, body: { message: 'generate a video' } }, blockedJob, () => { nextCalls += 1 })
  assert.equal(blockedJob.statusCode, 429)
  assert.equal(nextCalls, 2)
})

test('empty submissions do not consume chat quota and polling or notifications have no chat content', () => {
  const chat = createRateLimiter({ limit: 1, windowMs: 60_000 })
  const jobs = createRateLimiter({ limit: 1, windowMs: 60_000 })
  const limiter = createChatSubmissionRateLimiter({ chatRateLimit: chat, toolJobRateLimit: jobs })
  let calls = 0
  limiter({ user: { id: 'user-1' }, body: {} }, response(), () => { calls += 1 })
  limiter({ user: { id: 'user-1' }, body: { message: '  ' } }, response(), () => { calls += 1 })
  assert.equal(hasChatSubmissionContent({}), false)
  assert.equal(hasChatSubmissionContent({ message: 'hello' }), true)
  assert.equal(isToolJobRequest('Please create a music track'), true)
  assert.equal(isToolJobRequest('Are you okay?'), false)
  const first = response()
  limiter({ user: { id: 'user-1' }, body: { message: 'hello' } }, first, () => { calls += 1 })
  assert.equal(first.statusCode, 200)
  assert.equal(calls, 3)
})
