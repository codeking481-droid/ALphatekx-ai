import test from 'node:test'
import assert from 'node:assert/strict'
import { getTool } from './registry.js'
import { registerTimeNowTool, isTimeNowRequest } from './time-now.js'
import { getSpecialistAttemptLimit } from '../agents/specialist-runner.js'

test('time_now returns real confirmed time and timezone', () => {
  const unregister = registerTimeNowTool()
  try {
    const tool = getTool('time_now')
    assert.equal(tool.requiresApproval, false)
    assert.equal(tool.readOnly, true)
    assert.equal(tool.permissions.includes('tool:read'), true)

    const before = Date.now()
    const result = tool.execute({ input: { timezone: 'America/Chicago' } })
    const after = Date.now()
    assert.equal(result.source, 'tool')
    assert.equal(result.timezone, 'America/Chicago')
    assert.ok(Date.parse(result.iso) >= before && Date.parse(result.iso) <= after)
    assert.equal(tool.verifyResult(result), true)
  } finally {
    unregister()
  }
})

test('time_now chat requests are detected and invalid timezone input is rejected', () => {
  const unregister = registerTimeNowTool()
  try {
    const tool = getTool('time_now')
    assert.equal(isTimeNowRequest('What time is it now?'), true)
    assert.equal(isTimeNowRequest('Tell me a joke'), false)
    assert.equal(tool.validate({ timezone: 'America/Chicago' }), true)
    assert.equal(tool.validate({}), false)
    assert.equal(tool.validate({ timezone: 'Not/A-Timezone' }), false)
    assert.throws(() => tool.execute({ input: {} }), /Please provide your timezone/)
  } finally {
    unregister()
  }
})

test('specialist retry limits are capped at three', () => {
  const task = {
    id: 'bounded-retry',
    type: 'analysis',
    requiredInputs: [{ kind: 'user_request', description: 'User request.' }],
    requiredCapability: 'reasoning',
    specialistRole: 'general',
    maxAttempts: 5,
  }
  assert.equal(getSpecialistAttemptLimit(task), 3)
})
