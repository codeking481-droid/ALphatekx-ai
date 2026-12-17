#!/usr/bin/env node
// Staging-only fault-injection runner.
//
//   BIZ_ENV=staging BIZ_FAULT_INJECTION=1 node scripts/fault-injection.mjs [--scenario worker-kill|provider-down|clock-skew|all]
//
// Refuses to run in production or without the explicit staging gate
// (see server/faults/harness.js). Prints a JSON report; exit code is
// non-zero on refusal or any failed assertion.
import { runFaultScenarios, FAULT_SCENARIOS } from '../server/faults/harness.js'

const args = process.argv.slice(2)
const scenarioIndex = args.indexOf('--scenario')
const requested = scenarioIndex >= 0 ? args[scenarioIndex + 1] : 'all'
const scenarios = !requested || requested === 'all' ? Object.keys(FAULT_SCENARIOS) : [requested]

try {
  const report = runFaultScenarios({ scenarios })
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.ok ? 0 : 1)
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, code: error.code || null }, null, 2))
  process.exit(1)
}
