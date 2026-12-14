import test from 'node:test'
import assert from 'node:assert/strict'
import { createProcessGuards, retryWithBackoff } from './process-guards.js'

test('unhandled rejection is logged with its reason and does not exit the process', () => {
  const logs = []
  let exits = 0
  const guards = createProcessGuards({
    name: 'job-worker',
    exit: () => { exits += 1 },
    logImpl: (level, event, fields) => logs.push({ level, event, fields }),
  })
  guards.onUnhandledRejection(Object.assign(new Error('stray provider failure'), { code: 'EPIPE' }))
  assert.equal(exits, 0)
  assert.equal(logs[0].event, 'job-worker.unhandled_rejection')
  assert.equal(logs[0].fields.error.message, 'stray provider failure')
})

test('uncaught exception logs, runs graceful shutdown hook, then exits non-zero once', async () => {
  const logs = []
  const exitCodes = []
  let fatalCalls = 0
  const guards = createProcessGuards({
    name: 'api',
    onFatal: async () => { fatalCalls += 1 },
    exit: (code) => exitCodes.push(code),
    logImpl: (level, event, fields) => logs.push({ level, event, fields }),
  })
  guards.onUncaughtException(new Error('undefined state'))
  guards.onUncaughtException(new Error('second one is ignored'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fatalCalls, 1)
  assert.deepEqual(exitCodes, [1])
  assert.equal(logs[0].event, 'api.uncaught_exception')
})

test('retryWithBackoff survives transient DB failure and caps the delay', async () => {
  const sleeps = []
  let attempts = 0
  const result = await retryWithBackoff(async () => {
    attempts += 1
    if (attempts < 4) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    return 'connected'
  }, {
    name: 'job-worker.boot', initialDelayMs: 100, maxDelayMs: 250,
    sleep: async (ms) => sleeps.push(ms), logImpl: () => {},
  })
  assert.equal(result, 'connected')
  assert.deepEqual(sleeps, [100, 200, 250])
})
