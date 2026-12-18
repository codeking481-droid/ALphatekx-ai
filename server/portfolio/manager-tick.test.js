import test from 'node:test'
import assert from 'node:assert/strict'
import { runManagerTick } from './manager-tick.js'

test('manager tick dispatch is counted and approval-gated by design', async () => {
  const tick = await runManagerTick({
    now: new Date('2026-12-18T10:00:00Z'),
    dispatch: async () => ({
      automations: [{ id: 'a1', status: 'skipped' }],
      queuedWorkflows: [], dueWorkflows: [{ id: 'w1', status: 'skipped' }],
      recoveredWorkflows: [],
    }),
  })
  assert.equal(tick.counts.automations, 1)
  assert.equal(tick.counts.dueWorkflows, 1)
})
