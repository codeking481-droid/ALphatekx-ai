import test from 'node:test'
import assert from 'node:assert/strict'
import { createProgressCoalescer } from './progress-coalescer.js'

function harness(intervalMs = 120) {
  const writes = []
  let now = 0
  let timerFn = null
  const coalescer = createProgressCoalescer({
    intervalMs,
    write: async (progress) => writes.push(progress),
    now: () => now,
    setTimer: (fn) => { timerFn = fn; return { unref() {} } },
    clearTimer: () => { timerFn = null },
  })
  return {
    writes,
    coalescer,
    advance: (ms) => { now += ms },
    fireTimer: async () => { const fn = timerFn; timerFn = null; fn?.(); await Promise.resolve() },
  }
}

test('burst of streaming progress coalesces to first + latest, repeats dropped', async () => {
  const { writes, coalescer, advance, fireTimer } = harness()
  await coalescer.push({ stage: 'thinking', partialReply: 'a' })
  for (let i = 0; i < 50; i += 1) {
    advance(2)
    await coalescer.push({ stage: 'thinking', partialReply: `a${i}` })
  }
  assert.equal(writes.length, 1, 'burst inside one interval writes once')
  advance(120)
  await fireTimer()
  assert.equal(writes.length, 2)
  assert.equal(writes[1].partialReply, 'a49', 'latest value wins, none lost')
  await coalescer.push({ stage: 'thinking', partialReply: 'a49' })
  assert.equal(writes.length, 2, 'exact repeat dropped')
  assert.ok(coalescer.stats().dropped >= 1)
})

test('browser/approval/recovery stages flush immediately; flush drains pending', async () => {
  const { writes, coalescer, advance } = harness()
  await coalescer.push({ stage: 'thinking', message: 'one' })
  advance(10)
  await coalescer.push({ stage: 'thinking', message: 'two' })
  advance(10)
  await coalescer.push({ stage: 'biz_browser', message: 'live', streamId: 's1' })
  assert.deepEqual(writes.map((w) => w.stage), ['thinking', 'biz_browser'])
  advance(10)
  await coalescer.push({ stage: 'thinking', message: 'three' })
  await coalescer.flush()
  assert.equal(writes.at(-1).message, 'three')
  assert.equal(coalescer.stats().pending, false)
})
