import test from 'node:test'
import assert from 'node:assert/strict'
import {
  failureEnvelope, isGenericFailureMessage, sanitizeFailureReason, shouldAutoRetry,
} from './never-dead-end.js'

test('generic failures never reach the user verbatim', () => {
  for (const generic of ['The task failed', 'Could not complete', 'Something went wrong.',
    'Internal server error', 'Unknown error', '', null]) {
    assert.equal(isGenericFailureMessage(generic), true, String(generic))
    const env = failureEnvelope(new Error(generic || ''))
    assert.doesNotMatch(env.message, /^The task failed|^Could not complete|^Something went wrong/)
    assert.match(env.message, /Reason:/)
    assert.match(env.message, /Next step:/)
    assert.match(env.message, /Nothing was faked as done/)
  }
})

test('missing-information MCP error keeps reason and offers another road', () => {
  const env = failureEnvelope(Object.assign(
    new Error('The Read Video Session action is missing required information; no action was submitted for approval.'),
    { code: 'missing_required_information' }))
  assert.match(env.message, /Read Video Session/)
  assert.match(env.message, /browser \/ another road/)
  assert.equal(env.retryable, true)
})

test('secrets, SQL and stacks are sanitized out of user reasons', () => {
  assert.doesNotMatch(sanitizeFailureReason(new Error('key sk-abcdefghijklmnop failed')), /sk-abcdefgh/)
  assert.doesNotMatch(sanitizeFailureReason(new Error('SELECT * FROM jobs WHERE id=1')), /SELECT/)
  assert.equal(sanitizeFailureReason(new Error('boom\n at run (/home/x/y.js:1:1)')), 'boom')
})

test('auto-retry only for safe transient classes, never uncertain/consequential', () => {
  assert.equal(shouldAutoRetry(Object.assign(new Error('fetch failed'), {}), { attempt: 1 }), true)
  assert.equal(shouldAutoRetry(new Error('timeout after send'), { attempt: 1 }), false)
  assert.equal(shouldAutoRetry(Object.assign(new Error('fetch failed'), { uncertain: true }), { attempt: 1 }), false)
  assert.equal(shouldAutoRetry(new Error('fetch failed'), { attempt: 1, consequential: true }), false)
  assert.equal(shouldAutoRetry(new Error('fetch failed'), { attempt: 3, maxAttempts: 3 }), false)
  assert.equal(shouldAutoRetry(Object.assign(new Error('nope'), { retryable: false }), { attempt: 1 }), false)
})

test('partial evidence is kept in the envelope, never discarded', () => {
  const env = failureEnvelope(new Error('provider down'), {
    tried: ['fallback lanes', 'browser road'], kept: 'Draft 1 ready', partial: { stage: 'x' },
  })
  assert.match(env.message, /Work kept so far:\nDraft 1 ready/)
  assert.match(env.message, /What I tried: fallback lanes; browser road/)
  assert.deepEqual(env.partial, { stage: 'x' })
})
