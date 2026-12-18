import assert from 'node:assert/strict'
import test from 'node:test'
import {
  abortableDelay,
  combineCancellation,
  raceCancellation,
  throwIfStopped,
  userStoppedError,
  executeTakeoverInput,
  waitWhileTakeover,
} from './cancellation.js'
import { createAgentControl, executeAction } from './agent-loop.js'
import { runDeterministicStep } from './deterministic-browser-steps.js'

test('live-view Stop aborts the control signal and flushes queues', () => {
  const control = createAgentControl()
  control.takeoverQueue.push({ kind: 'click', x: 0.5, y: 0.5 })
  control.redirects.push('open pricing')
  assert.equal(control.signal.aborted, false)
  control.handle({ type: 'control', action: 'stop' })
  assert.equal(control.stopped, true)
  assert.equal(control.signal.aborted, true)
  assert.equal(control.signal.reason.code, 'USER_STOPPED')
  assert.equal(control.takeoverQueue.length, 0)
  assert.equal(control.redirects.length, 0)
  assert.throws(() => throwIfStopped(null, control), /Stopped by the user/)
})

test('combined token fires from either job signal or live-view stop', async () => {
  const job = new AbortController()
  const control = createAgentControl()
  const combined = combineCancellation(job.signal, control)
  control.handle({ action: 'stop' })
  assert.equal(combined.aborted, true)

  const job2 = new AbortController()
  const combined2 = combineCancellation(job2.signal, createAgentControl())
  job2.abort(userStoppedError())
  assert.equal(combined2.aborted, true)
})

test('abortable delay and race settle promptly on stop', async () => {
  const controller = new AbortController()
  const started = Date.now()
  const delay = abortableDelay(10_000, controller.signal)
  setTimeout(() => controller.abort(userStoppedError()), 20)
  await assert.rejects(delay, /Stopped by the user/)
  assert.ok(Date.now() - started < 1000)

  const control = createAgentControl()
  const raced = raceCancellation(
    () => new Promise((resolve) => setTimeout(() => resolve('late'), 10_000)),
    null, control,
  )
  // Legacy control without signal path is covered by combined signal:
  const combined = combineCancellation(null, control)
  const raced2 = raceCancellation(
    () => new Promise((resolve) => setTimeout(() => resolve('late'), 10_000)),
    combined, control,
  )
  setTimeout(() => control.handle({ action: 'stop' }), 20)
  await assert.rejects(raced2, /Stopped by the user/)
  raced.catch(() => {})
})

test('deterministic step stops mid-navigation and never continues', async () => {
  const control = createAgentControl()
  const navigations = []
  const session = {
    page: {
      evaluate: async () => ({}),
      waitForTimeout: async () => {},
    },
    navigate: async (url) => {
      navigations.push(url)
      control.handle({ action: 'stop' })
      await new Promise((resolve) => setTimeout(resolve, 50))
      return {}
    },
    screenshot: async () => Buffer.from('x'),
  }
  await assert.rejects(
    runDeterministicStep({
      step: { topic: 'youtube', goal: 'search for volcanoes, report titles' },
      session,
      signal: combineCancellation(null, control),
      control,
    }),
    /Stopped by the user/,
  )
  assert.equal(navigations.length, 1)
})

test('executeAction checks stop before clicking/typing', async () => {
  const control = createAgentControl()
  control.handle({ action: 'stop' })
  let clicks = 0
  const page = {
    mouse: { move: async () => {}, click: async () => { clicks += 1 } },
    keyboard: { type: async () => {}, press: async () => {} },
  }
  await assert.rejects(
    executeAction(page, { action: 'click', index: 0 }, { x: 10, y: 10 }, {
      showCursor: async () => {},
      navigate: async () => {},
      signal: control.signal,
      control,
      cursorDelayMs: 0,
    }),
    /Stopped by the user/,
  )
  assert.equal(clicks, 0)
})

test('takeover typing focuses an editable field before typing visibly', async () => {
  const calls = []
  const page = {
    evaluate: async () => { calls.push('focus-editable'); return true },
    keyboard: { type: async (text, opts) => calls.push(['type', text, opts.delay]) },
  }
  await executeTakeoverInput(page, { kind: 'type', text: 'hello' })
  assert.deepEqual(calls, ['focus-editable', ['type', 'hello', 35]])
})

test('deterministic queued extracts pause during takeover until handback', async () => {
  const control = createAgentControl()
  let evaluates = 0
  const session = {
    page: { evaluate: async () => { evaluates += 1; return { title: 'x', url: 'https://example.com', links: [], text: 'x'.repeat(300) } } },
    navigate: async () => { control.handle({ action: 'takeover' }); return {} },
    screenshot: async () => Buffer.from('x'),
  }
  const run = runDeterministicStep({
    step: { topic: 'jumia nigeria', goal: 'search for AirPods Pro, report price' },
    session, control, signal: combineCancellation(null, control),
  })
  await new Promise((resolve) => setTimeout(resolve, 250))
  const during = evaluates
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(evaluates, during, 'no queued deterministic extract ran during takeover')
  control.handle({ action: 'handback' })
  setTimeout(() => control.handle({ action: 'stop' }), 50)
  await run.catch(() => null)
})
