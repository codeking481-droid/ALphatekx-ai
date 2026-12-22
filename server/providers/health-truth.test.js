import test from 'node:test'
import assert from 'node:assert/strict'
import { enrichProvidersWithHealthTruth, providerQuotaTruth } from './health-truth.js'

const now = Date.parse('2026-12-20T21:40:00Z')
const provider = {
  id: 'openrouter_gemma', configured: true, available: true,
  healthyKeysCount: 1, coolingDownKeysCount: 0,
  lane: { dailyRequestBudget: 50 },
}

test('configured is not quota proof: unverified lane keeps quota unknown', () => {
  const truth = providerQuotaTruth(provider, null, null, now)
  assert.equal(truth.state, 'configured_unverified')
  assert.equal(truth.quotaRemaining, 'unknown')
  assert.equal(truth.configuredDailyRequestBudget, 50)
  assert.equal(truth.budgetSource, 'internal_estimate_not_provider_confirmed')
})

test('observed quota exhaustion in worker events makes lane unavailable', () => {
  const truth = providerQuotaTruth(provider, {
    lastSuccessAt: '2026-12-20T20:00:00Z',
    lastFailureAt: '2026-12-20T21:30:00Z',
    lastErrorClass: 'quota_exhausted',
    requestsToday: 50,
  }, null, now)
  assert.equal(truth.state, 'quota_exhausted')
  assert.equal(truth.quotaState, 'quota_exhausted_observed')
  assert.equal(truth.available, false)
  assert.equal(truth.observedRequestsToday, 50)
})

test('recent success after rate limit reads observed working, quota still unknown', () => {
  const truth = providerQuotaTruth(provider, {
    lastFailureAt: '2026-12-20T21:35:00Z',
    lastSuccessAt: '2026-12-20T21:39:00Z',
    lastErrorClass: 'rate_limited',
    successesLastHour: 3,
    failuresLastHour: 1,
  }, null, now)
  assert.equal(truth.state, 'observed_working')
  assert.equal(truth.available, true)
  assert.equal(truth.quotaRemaining, 'unknown')
})

test('older failure after success never reads observed working', () => {
  const truth = providerQuotaTruth(provider, {
    lastSuccessAt: '2026-12-20T11:25:00Z',
    lastFailureAt: '2026-12-20T18:52:00Z',
    lastErrorClass: 'timeout',
  }, null, now)
  assert.equal(truth.state, 'configured_unverified')
  assert.doesNotMatch(truth.availableMeaning, /last observed invocation succeeded/)
})

test('enrichment overrides configured availability with observed truth', () => {
  const [enriched] = enrichProvidersWithHealthTruth(
    [provider],
    new Map([['openrouter_gemma', {
      lastFailureAt: '2026-12-20T21:30:00Z',
      lastErrorClass: 'access_denied',
    }]]),
    [],
    now,
  )
  assert.equal(enriched.available, false)
  assert.equal(enriched.health.state, 'access_denied')
})
