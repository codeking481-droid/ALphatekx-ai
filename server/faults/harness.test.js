import test from 'node:test'
import assert from 'node:assert/strict'
import { assertFaultInjectionAllowed, runFaultScenarios } from './harness.js'

const staging = { BIZ_ENV: 'staging', BIZ_FAULT_INJECTION: '1', NODE_ENV: 'staging' }

test('fault injection refuses production even with the flag set', () => {
  assert.throws(
    () => assertFaultInjectionAllowed({ ...staging, NODE_ENV: 'production' }),
    /refused.*NODE_ENV=production/,
  )
  assert.throws(
    () => assertFaultInjectionAllowed({ BIZ_ENV: 'production', BIZ_FAULT_INJECTION: '1' }),
    /refused/,
  )
})

test('fault injection is OFF by default and staging-only', () => {
  assert.throws(() => assertFaultInjectionAllowed({ BIZ_ENV: 'staging' }), /default OFF/)
  assert.throws(() => assertFaultInjectionAllowed({ BIZ_FAULT_INJECTION: '1', BIZ_ENV: 'development' }), /not staging/)
  assert.throws(() => runFaultScenarios({ env: {} }), /refused/)
  assert.equal(assertFaultInjectionAllowed(staging), true)
})

test('all staging scenarios pass their checkpoint-resume assertions', () => {
  const report = runFaultScenarios({ env: staging })
  assert.equal(report.ok, true)
  assert.deepEqual(report.scenarios.map((scenario) => scenario.name), ['worker-kill', 'provider-down', 'clock-skew'])
  for (const scenario of report.scenarios) {
    assert.ok(scenario.assertions.length >= 5, scenario.name)
    assert.ok(scenario.assertions.every((assertion) => assertion.ok), scenario.name)
  }
  assert.match(report.boundary, /no real worker, provider, or user job/)
})

test('single scenario selection works and unknown scenarios fail loudly', () => {
  const report = runFaultScenarios({ env: staging, scenarios: ['clock-skew'] })
  assert.equal(report.scenarios.length, 1)
  assert.throws(() => runFaultScenarios({ env: staging, scenarios: ['nope'] }), /Unknown fault scenario/)
})
