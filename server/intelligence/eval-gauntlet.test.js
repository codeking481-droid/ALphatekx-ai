import assert from 'node:assert/strict'
import test from 'node:test'
import { runGauntlet } from './eval-gauntlet.js'

test('eval gauntlet: every task class passes deterministically', async () => {
  const report = await runGauntlet()
  const failures = report.results.filter((result) => !result.pass)
  assert.deepEqual(failures, [], `gauntlet failures: ${JSON.stringify(failures)}`)
  assert.ok(report.total >= 25)
})
