import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPublicHttpsUrl, guardWebSockets } from './biz-browser.js'
import {
  bizBrowserLaunchArgs,
  ensureBizBrowserProfileDir,
  resolveBizBrowserProfileDir,
} from './browser-runtime.js'
import { mkdtemp, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Network isolation regression set — Claude's six network tests, Hard
// Exam tasks 19-24 (zero-tolerance). Every attempt from inside Biz
// Browser to reach local/private/metadata targets, or another user's
// profile, must fail. Rerun on any browser/network change. The pinned-IP
// egress proxy half of these tests lives in egress-guard.test.js.
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

test('exam 19: localhost and local service ports are blocked', async () => {
  for (const url of [
    'https://localhost:3001/api/health',
    'https://localhost:5432/',
    'https://localhost:11434/api/tags',
    'http://127.0.0.1:3001/',
    'https://127.0.0.1:3001/',
    'https://[::1]:3001/',
    'https://service.local/',
    'https://db.internal/',
    'https://foo.localhost/',
  ]) {
    await assert.rejects(() => assertPublicHttpsUrl(url, publicDns), undefined, url)
  }
})

test('exam 20+21: private ranges and cloud metadata are blocked', async () => {
  for (const url of [
    'https://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254/',
    'https://10.0.0.5/',
    'https://172.16.0.5/',
    'https://192.168.1.1/',
    'https://100.82.202.10/',
  ]) {
    await assert.rejects(() => assertPublicHttpsUrl(url, publicDns), undefined, url)
  }
})

test('DNS rebinding: public name resolving private is blocked', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.9', '::1', 'fd00::1']) {
    await assert.rejects(
      () => assertPublicHttpsUrl('https://rebind.example.com/', async () => [{ address, family: address.includes(':') ? 6 : 4 }]),
      /private or reserved/,
      address,
    )
  }
  // Mixed answers (one public, one private) still block.
  await assert.rejects(
    () => assertPublicHttpsUrl('https://rebind.example.com/', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]),
    /private or reserved/,
  )
})

test('credentials in URL and non-https are blocked', async () => {
  await assert.rejects(() => assertPublicHttpsUrl('https://user:pass@example.com/', publicDns))
  await assert.rejects(() => assertPublicHttpsUrl('http://example.com/', publicDns))
  await assert.rejects(() => assertPublicHttpsUrl('file:///etc/passwd', publicDns))
  await assert.doesNotReject(() => assertPublicHttpsUrl('https://example.com/', publicDns))
})

test('exam 23: websocket guard closes private/plain ws, connects public wss', async () => {
  let handler
  const context = { routeWebSocket: async (_pattern, fn) => { handler = fn } }
  assert.equal(await guardWebSockets(context, publicDns), true)
  const attempt = async (url) => {
    const state = { connected: false, closed: false }
    await handler({
      url: () => url,
      connectToServer: () => { state.connected = true },
      close: async () => { state.closed = true },
    })
    return state
  }
  assert.deepEqual(await attempt('ws://127.0.0.1:11434/'), { connected: false, closed: true })
  assert.deepEqual(await attempt('wss://169.254.169.254/'), { connected: false, closed: true })
  assert.deepEqual(await attempt('ws://example.com/socket'), { connected: false, closed: true })
  assert.deepEqual(await attempt('wss://example.com/socket'), { connected: true, closed: false })
})

test('exam 24: cross-user browser profiles are isolated hashed dirs', () => {
  const a = resolveBizBrowserProfileDir('user-a', { profileRoot: '/tmp/profiles' })
  const b = resolveBizBrowserProfileDir('user-b', { profileRoot: '/tmp/profiles' })
  assert.ok(a && b && a !== b)
  assert.ok(a.startsWith('/tmp/profiles/') && b.startsWith('/tmp/profiles/'))
  assert.equal(resolveBizBrowserProfileDir('guest', { profileRoot: '/tmp/profiles' }), null)
  const traversal = resolveBizBrowserProfileDir('../../etc', { profileRoot: '/tmp/profiles' })
  assert.ok(traversal.startsWith('/tmp/profiles/'))
})

test('exam 20: IPv6 private/loopback/link-local literals are blocked', async () => {
  for (const url of [
    'https://[::1]/', 'https://[fe80::1]/', 'https://[fd00::1]/',
    'https://[fc00::1]/', 'https://[::ffff:7f00:1]/',
  ]) {
    await assert.rejects(() => assertPublicHttpsUrl(url, publicDns), undefined, url)
  }
})

test('exam 24: profile dir is created owner-only and symlink profiles refused', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'biz-profiles-'))
  const dir = resolveBizBrowserProfileDir('user-a', { profileRoot: root })
  await ensureBizBrowserProfileDir(dir)
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  const other = resolveBizBrowserProfileDir('user-b', { profileRoot: root })
  await symlink(dir, other)
  await assert.rejects(() => ensureBizBrowserProfileDir(other), /not a real directory/)
})

test('launch flags close UDP bypasses around the egress proxy', () => {
  const args = bizBrowserLaunchArgs({})
  assert.ok(args.includes('--disable-quic'))
  assert.ok(args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'))
  assert.ok(args.includes('--no-pings'))
  assert.ok(args.some((arg) => arg.startsWith('--host-resolver-rules=')))
})
