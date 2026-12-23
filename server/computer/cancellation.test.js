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
  runWithTakeoverFreeze,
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

test('takeover typing focuses, clicks inactive field, types visibly and verifies value', async () => {
  const calls = []
  let value = ''
  let focused = false
  const page = {
    evaluate: async (fn, arg) => {
      const src = String(fn)
      if (src.includes('wasActive') || src.includes('candidates')) {
        calls.push('focus-editable')
        const wasActive = focused
        focused = true
        return { focused: true, wasActive, before: value, x: 120, y: 40 }
      }
      if (arg !== undefined) { calls.push(['insert', arg]); value += arg; return true }
      calls.push('read-value')
      return value
    },
    mouse: { click: async (x, y) => calls.push(['click-field', x, y]) },
    keyboard: { type: async (text, opts) => { calls.push(['type', text, opts.delay]); value += text } },
  }
  const result = await executeTakeoverInput(page, { kind: 'type', text: 'hello' })
  assert.equal(result.typed, true)
  assert.equal(value, 'hello')
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'click-field'), 'inactive field gets a real click')
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'type' && c[1] === 'hello'))
})

test('takeover typing repairs only the missing suffix when first keys go nowhere', async () => {
  let value = ''
  let firstType = true
  const page = {
    evaluate: async (fn, arg) => {
      const src = String(fn)
      if (src.includes('wasActive') || src.includes('candidates')) return { focused: true, wasActive: true, before: value, selectionStart: value.length, selectionEnd: value.length, x: 10, y: 10 }
      if (arg !== undefined) { value = arg; return true }
      return value
    },
    mouse: { click: async () => {} },
    keyboard: {
      type: async (text) => { if (firstType) { firstType = false; value = 'hel'; return } value += text },
    },
  }
  const result = await executeTakeoverInput(page, { kind: 'type', text: 'hello' })
  assert.equal(value, 'hello', 'missing suffix only, no duplication')
  assert.equal(result.typed, true)
})

test('concurrent takeover gates share one drainer; neither lane advances until handback', async () => {
  const control = createAgentControl()
  const executed = []
  const page = {
    viewportSize: () => ({ width: 800, height: 600 }),
    mouse: { click: async (x, y) => executed.push(['click', x, y]), move: async () => {}, wheel: async () => {} },
    keyboard: { type: async () => {}, press: async () => {} },
    evaluate: async () => true,
  }
  control.handle({ type: 'control', action: 'takeover' })
  control.takeoverQueue.push({ kind: 'click', x: 0.5, y: 0.5 })
  let laneA = false; let laneB = false
  const a = waitWhileTakeover({ page, control }).then(() => { laneA = true })
  const b = waitWhileTakeover({ page, control }).then(() => { laneB = true })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(laneA, false)
  assert.equal(laneB, false)
  assert.equal(executed.length, 1, 'owner input executed once by the single drainer')
  control.handle({ type: 'control', action: 'handback' })
  await Promise.all([a, b])
  assert.equal(laneA, true)
  assert.equal(laneB, true)
})

test('runWithTakeoverFreeze freezes planner/web-search result until handback and flags it stale', async () => {
  const control = createAgentControl()
  let releaseOp
  const op = new Promise((resolve) => { releaseOp = resolve })
  let settled = false
  const run = runWithTakeoverFreeze(() => op, { page: null, control })
    .then((value) => { settled = true; return value })
  await new Promise((resolve) => setTimeout(resolve, 50))
  control.handle({ type: 'control', action: 'takeover' })
  releaseOp('stale-plan')
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(settled, false, 'final/planner result must not advance during takeover')
  control.handle({ type: 'control', action: 'handback' })
  const { result, tookOverDuring } = await run
  assert.equal(result, 'stale-plan')
  assert.equal(tookOverDuring, true)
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

test('handback drains queued owner typing before Biz resumes', async () => {
  const control = createAgentControl()
  let value = 'Leave at the gate.'
  let selected = false
  const page = {
    viewportSize: () => ({ width: 900, height: 700 }),
    evaluate: async (fn, arg) => {
      const src = String(fn)
      if (src.includes('selectNodeContents')) { selected = true; return true }
      if (src.includes('__bizTakeoverEditable = editable')) return true
      if (src.includes('wasActive') || src.includes('candidates')) {
        return { focused: true, wasActive: true, before: value, selectionStart: selected ? 0 : value.length, selectionEnd: value.length, x: 100, y: 260 }
      }
      if (arg !== undefined) { value = arg; return true }
      return value
    },
    mouse: { click: async () => {}, move: async () => {}, wheel: async () => {} },
    keyboard: {
      type: async (text) => {
        value = selected ? text : value + text
        selected = false
      },
      press: async () => {},
    },
  }
  control.handle({ type: 'control', action: 'takeover' })
  const gate = waitWhileTakeover({ page, control })
  control.handle({ type: 'control', action: 'takeover_click', x: 0.2, y: 0.4 })
  control.handle({ type: 'control', action: 'takeover_key', key: 'Control+A' })
  for (const char of 'Call me when you arrive.') {
    control.handle({ type: 'control', action: 'takeover_type', text: char })
  }
  control.handle({ type: 'control', action: 'handback' })
  assert.equal(await gate, true)
  assert.equal(value, 'Call me when you arrive.')
  assert.equal(control.takeoverQueue.length, 0)
})

test('takeover select-all then type repairs to exact value when keyboard events do not land', async () => {
  let value = 'Leave at the gate.'
  const page = {
    viewportSize: () => ({ width: 900, height: 700 }),
    evaluate: async (fn, arg) => {
      const src = String(fn)
      if (src.includes('wasActive') || src.includes('candidates')) {
        return { focused: true, wasActive: true, before: value, tagName: 'TEXTAREA', selectionStart: 0, selectionEnd: value.length, x: 100, y: 260 }
      }
      if (arg !== undefined) { value = arg; return true }
      return value
    },
    mouse: { click: async () => {} },
    keyboard: { type: async () => {}, press: async () => {} },
  }
  const result = await executeTakeoverInput(page, { kind: 'type', text: 'Call me when you arrive.' })
  assert.equal(value, 'Call me when you arrive.', 'exact replacement, not old text, not appended')
  assert.equal(result.typed, true)
})

test('takeover backspace on selected text repairs to exact value when key does not land', async () => {
  let value = 'Leave at the gate.'
  const page = {
    viewportSize: () => ({ width: 900, height: 700 }),
    evaluate: async (fn, arg) => {
      const src = String(fn)
      if (src.includes('wasActive') || src.includes('candidates')) {
        return { focused: true, wasActive: true, before: value, tagName: 'TEXTAREA', selectionStart: 0, selectionEnd: value.length, x: 100, y: 260 }
      }
      if (arg !== undefined) { value = arg; return true }
      return value
    },
    mouse: { click: async () => {} },
    keyboard: { type: async () => {}, press: async () => {} },
  }
  const result = await executeTakeoverInput(page, { kind: 'key', key: 'Backspace' })
  assert.equal(value, '')
  assert.equal(result.expected, '')
})
