import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateQuota, getQuotaDecision, parseQuotaConfig } from './quota.js'

test('under soft caps the decision is allow with usage reported', () => {
  const decision = evaluateQuota({ userRequests: 3, providerRequests: 40, now: 1_000_000 })
  assert.equal(decision.decision, 'allow')
  assert.equal(decision.retryAfterMs, 0)
  assert.equal(decision.usage.userSoftLimit, 120)
})

test('over the user soft cap queues honestly instead of rejecting', () => {
  const now = 10_000_000
  const decision = evaluateQuota({
    userRequests: 120,
    providerRequests: 10,
    now,
    oldestInWindowAt: now - 50 * 60_000,
  })
  assert.equal(decision.decision, 'queue')
  assert.deepEqual(decision.cappedBy, ['user'])
  assert.equal(decision.retryAfterMs, 10 * 60_000)
  assert.match(decision.message, /queued/i)
  assert.match(decision.message, /nothing was rejected/i)
})

test('provider cap alone queues and delay is clamped to the max', () => {
  const now = 10_000_000
  const decision = evaluateQuota({
    userRequests: 1,
    providerRequests: 600,
    now,
    oldestInWindowAt: now,
  })
  assert.equal(decision.decision, 'queue')
  assert.deepEqual(decision.cappedBy, ['provider'])
  assert.equal(decision.retryAfterMs, 15 * 60_000)
})

test('quota config comes from env with safe fallbacks', () => {
  const config = parseQuotaConfig({
    BIZ_QUOTA_USER_SOFT_PER_WINDOW: '5',
    BIZ_QUOTA_PROVIDER_SOFT_PER_WINDOW: 'nope',
    BIZ_QUOTA_WINDOW_MINUTES: '30',
  })
  assert.equal(config.userSoftLimit, 5)
  assert.equal(config.providerSoftLimit, 600)
  assert.equal(config.windowMs, 30 * 60_000)
})

test('getQuotaDecision counts the window from ai_usage_events', async () => {
  const now = Date.now()
  const database = {
    query: async (sql, params) => {
      assert.match(sql, /ai_usage_events/)
      assert.equal(params[0], 'user-1')
      return {
        rows: [{
          user_requests: 121,
          provider_requests: 200,
          oldest_in_window: new Date(now - 55 * 60_000),
          user_input_tokens: '1000',
          user_output_tokens: '500',
        }],
      }
    },
  }
  const decision = await getQuotaDecision({ userId: 'user-1', database, env: {}, now })
  assert.equal(decision.decision, 'queue')
  assert.equal(decision.degraded, false)
  assert.deepEqual(decision.userTokens, { input: 1000, output: 500 })
})

test('accounting read failure fails open degraded, never dead-ends', async () => {
  const database = { query: async () => { throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' }) } }
  const decision = await getQuotaDecision({ userId: 'user-1', database, env: {} })
  assert.equal(decision.decision, 'allow')
  assert.equal(decision.degraded, true)
  assert.equal(decision.degradedReason, 'ECONNREFUSED')
})

test('owner/admin bypass: over-cap usage is reported but never queued', async () => {
  const decision = evaluateQuota({ userRequests: 160, providerRequests: 700, bypass: true })
  assert.equal(decision.decision, 'allow')
  assert.equal(decision.bypass, true)
  assert.deepEqual(decision.cappedBy, [])
  assert.equal(decision.usage.userRequests, 160)
  assert.equal(decision.message, null)
})

test('getQuotaDecision bypasses queueing for a verified admin owner over the soft cap', async () => {
  const now = Date.now()
  const database = {
    query: async () => ({
      rows: [{
        user_requests: 160,
        provider_requests: 200,
        oldest_in_window: new Date(now - 10 * 60_000),
        user_input_tokens: '1000',
        user_output_tokens: '500',
      }],
    }),
  }
  const owner = { id: 'owner-1', email: 'owner@example.com', emailVerified: true, role: 'user' }
  const decision = await getQuotaDecision({
    userId: owner.id, user: owner, database, env: { SUPREME_ADMIN_EMAIL: 'owner@example.com' }, now,
  })
  assert.equal(decision.decision, 'allow')
  assert.equal(decision.bypass, true)
  assert.equal(decision.usage.userRequests, 160)

  const regular = { id: 'user-2', email: 'user@example.com', emailVerified: true, role: 'user' }
  const queued = await getQuotaDecision({
    userId: regular.id, user: regular, database, env: { SUPREME_ADMIN_EMAIL: 'owner@example.com' }, now,
  })
  assert.equal(queued.decision, 'queue')
})
