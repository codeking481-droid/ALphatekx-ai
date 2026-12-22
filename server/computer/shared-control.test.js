import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireSharedControl, finalizeSharedControl, retainSharedCloser } from './shared-control.js'

test('parallel tasks share one control; finalisation waits for handback and closers run after', async () => {
  const a = acquireSharedControl('job-race-1')
  const b = acquireSharedControl('job-race-1')
  assert.equal(a.control, b.control)
  let closed = false
  retainSharedCloser('job-race-1', async () => { closed = true })
  a.control.handle({ type: 'control', action: 'takeover' })
  let finalized = false
  const pending = finalizeSharedControl('job-race-1').then(() => { finalized = true })
  await new Promise((r) => setTimeout(r, 250))
  assert.equal(finalized, false, 'job must not finalise while takeover held')
  assert.equal(closed, false, 'panel/session must not close while takeover held')
  b.control.handle({ type: 'control', action: 'handback' })
  await pending
  assert.equal(finalized, true)
  assert.equal(closed, true)
  a.release(); b.release()
})
