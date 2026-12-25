import test from 'node:test'
import assert from 'node:assert/strict'
import { smoothScrollSteps, smoothWheel } from './smooth-scroll.js'

test('smooth scroll steps ease and sum exactly to the requested distance', async () => {
  const steps = smoothScrollSteps(0, 600)
  assert.ok(steps.length >= 8, '600px is many small steps, not one teleport')
  assert.equal(steps.reduce((sum, step) => sum + step.dy, 0), 600)
  assert.ok(Math.max(...steps.map((step) => Math.abs(step.dy))) < 120)
  assert.deepEqual(smoothScrollSteps(0, 0), [])
  const calls = []
  const page = { mouse: { wheel: async (dx, dy) => calls.push([dx, dy]) } }
  await smoothWheel(page, 0, -300, { sleep: async () => {} })
  assert.equal(calls.reduce((sum, [, dy]) => sum + dy, 0), -300)
  assert.ok(calls.length > 1)
})
