import assert from 'node:assert/strict'
import test from 'node:test'
import { budgetMessages, createProviderHealth, estimateChars } from './provider-health.js'

test('rate-limit and access-denied failures open the circuit immediately', () => {
  let now = 1_000
  const health = createProviderHealth({ now: () => now })
  health.recordFailure('groq', { code: 'rate_limited', upstreamStatus: 429 })
  assert.equal(health.isOpen('groq'), true)
  health.recordFailure('gemini', { code: 'access_denied', upstreamStatus: 403 })
  assert.equal(health.isOpen('gemini'), true)
  now += 61_000
  assert.equal(health.isOpen('groq'), false)
})

test('transient failures open after repeats and success resets', () => {
  const health = createProviderHealth({ now: () => 0 })
  health.recordFailure('openrouter', { upstreamStatus: 500 })
  health.recordFailure('openrouter', { upstreamStatus: 500 })
  assert.equal(health.isOpen('openrouter'), false)
  health.recordFailure('openrouter', { upstreamStatus: 500 })
  assert.equal(health.isOpen('openrouter'), true)
  health.recordSuccess('openrouter')
  assert.equal(health.isOpen('openrouter'), false)
  assert.equal(health.snapshot()[0].successes, 1)
})

test('context budgeting prevents oversized payloads and keeps latest user message', () => {
  const messages = [
    { role: 'system', content: 's'.repeat(5_000) },
    { role: 'user', content: 'old '.repeat(10_000) },
    { role: 'assistant', content: 'reply '.repeat(10_000) },
    { role: 'user', content: 'Plan my week' },
  ]
  const budgeted = budgetMessages(messages, { maxChars: 20_000 })
  assert.ok(estimateChars(budgeted) <= 20_000)
  assert.equal(budgeted.at(-1).content, 'Plan my week')
  assert.match(budgeted[1].content, /trimmed/)
})
