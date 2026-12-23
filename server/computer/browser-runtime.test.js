import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  bizBrowserLaunchArgs,
  createBrowserTaskQueue,
  getBizBrowserLimits,
  resolveBizBrowserProfileDir,
} from './browser-runtime.js'

test('browser limits default to one task/session and clamp env overrides', () => {
  assert.deepEqual(getBizBrowserLimits({}), {
    maxConcurrent: 1,
    maxSessions: 1,
    maxPages: 2,
    idleTimeoutMs: 60_000,
    maxMemoryMb: 512,
  })
  const clamped = getBizBrowserLimits({
    BIZ_BROWSER_MAX_CONCURRENT: '99',
    BIZ_BROWSER_IDLE_TIMEOUT_MS: '1',
    BIZ_BROWSER_MAX_MEMORY_MB: '99999',
    BIZ_BROWSER_MAX_PAGES: 'bogus',
  })
  assert.equal(clamped.maxConcurrent, 4)
  assert.equal(clamped.idleTimeoutMs, 5_000)
  assert.equal(clamped.maxMemoryMb, 2_048)
  assert.equal(clamped.maxPages, 2)
})

test('launch args cap Chromium memory and renderer processes', () => {
  const args = bizBrowserLaunchArgs({})
  assert.ok(args.includes('--disable-dev-shm-usage'))
  assert.ok(args.includes('--renderer-process-limit=1'))
  assert.ok(args.includes('--js-flags=--max-old-space-size=256'))
  assert.ok(bizBrowserLaunchArgs({ BIZ_BROWSER_MAX_MEMORY_MB: '256' })
    .includes('--js-flags=--max-old-space-size=128'))
})

test('profile dir is stable per user, isolated between users, none for guests', () => {
  const root = '/tmp/biz-profiles'
  const first = resolveBizBrowserProfileDir('user-1', { profileRoot: root })
  assert.equal(first, resolveBizBrowserProfileDir('user-1', { profileRoot: root }))
  assert.notEqual(first, resolveBizBrowserProfileDir('user-2', { profileRoot: root }))
  assert.equal(path.dirname(first), root)
  for (const guest of [null, undefined, '', 'guest', 'anonymous']) {
    assert.equal(resolveBizBrowserProfileDir(guest, { profileRoot: root }), null)
  }
})

test('path traversal in userId cannot escape the profile root', () => {
  const root = '/tmp/biz-profiles'
  for (const hostile of ['../../etc/passwd', '..\\..\\windows', '/etc/passwd', 'a/b/c', '..']) {
    const dir = resolveBizBrowserProfileDir(hostile, { profileRoot: root })
    assert.equal(path.dirname(dir), root, hostile)
    assert.match(path.basename(dir), /^[0-9a-f]{64}$/)
  }
})

test('browser task queue serializes concurrent tasks FIFO', async () => {
  const queue = createBrowserTaskQueue()
  const order = []
  let active = 0
  let maxActive = 0
  const task = (name, delayMs) => queue.run(async () => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    active -= 1
    order.push(name)
    return name
  })
  const results = await Promise.all([task('first', 30), task('second', 5), task('third', 1)])
  assert.deepEqual(results, ['first', 'second', 'third'])
  assert.deepEqual(order, ['first', 'second', 'third'])
  assert.equal(maxActive, 1)
})

test('queued browser task rejects when aborted while waiting', async () => {
  const queue = createBrowserTaskQueue()
  const release = await queue.acquire()
  const controller = new AbortController()
  const waiting = queue.run(async () => 'never', controller.signal)
  controller.abort(new Error('cancelled by user'))
  await assert.rejects(waiting, /cancelled by user/)
  release()
  assert.equal(await queue.run(async () => 'after'), 'after')
})

test('browser task queue caps waiting tasks with honest busy error', async () => {
  const queue = createBrowserTaskQueue({ maxConcurrent: 1, maxWaiting: 1 })
  const release = await queue.acquire()
  const waiting = queue.acquire()
  await assert.rejects(queue.acquire(), /busy with queued tasks/)
  release()
  const release2 = await waiting
  release2()
})

test('ephemeral profile is unique eph-* under root, null without root, removal refuses user profiles', async () => {
  const {
    resolveEphemeralBizBrowserProfileDir,
    removeEphemeralBizBrowserProfileDir,
  } = await import('./browser-runtime.js')
  assert.equal(resolveEphemeralBizBrowserProfileDir({ env: {} }), null)
  const env = { BIZ_BROWSER_PROFILE_ROOT: '/var/lib/biz-browser/profiles' }
  const first = resolveEphemeralBizBrowserProfileDir({ env })
  const second = resolveEphemeralBizBrowserProfileDir({ env })
  assert.match(first, /^\/var\/lib\/biz-browser\/profiles\/eph-[a-f0-9]{32}$/)
  assert.notEqual(first, second)
  assert.equal(await removeEphemeralBizBrowserProfileDir(
    '/var/lib/biz-browser/profiles/' + 'a'.repeat(64), { env }), false)
})

test('guest ephemeral profile under bizbrowser root when egress layer configured', async () => {
  const { resolveBizBrowserProfileDir } = await import('./browser-runtime.js')
  assert.equal(resolveBizBrowserProfileDir(null, { env: {} }), null)
  const env = { BIZ_BROWSER_PROFILE_ROOT: '/var/lib/biz-browser/profiles' }
  const first = resolveBizBrowserProfileDir(null, { env })
  const second = resolveBizBrowserProfileDir('guest', { env })
  assert.match(first, /^\/var\/lib\/biz-browser\/profiles\/[a-f0-9]{64}$/)
  assert.notEqual(first, second)
})

test('browser task queue reports waiting position for concurrent chats', async () => {
  const queue = createBrowserTaskQueue({ maxConcurrent: 1 })
  const release = await queue.acquire()
  const positions = []
  const waiting = queue.acquire(null, { onWait: (position) => positions.push(position) })
  assert.deepEqual(positions, [1])
  release()
  const release2 = await waiting
  release2()
})
