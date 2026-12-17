import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import {
  createEgressProxy,
  egressProxyConfig,
  egressProxyLaunchArgs,
  installEgressRouteGuard,
  isPublicAddress,
  resolvePublicAddresses,
} from './egress-guard.js'

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

test('isPublicAddress rejects every private/reserved range incl IPv6 forms', () => {
  for (const address of [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:7f00:1',
    '::ffff:127.0.0.1', '2001:db8::1', 'not-an-ip',
  ]) assert.equal(isPublicAddress(address), false, address)
  for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(address), true, address)
  }
})

test('resolvePublicAddresses pins validated answers, blocks mixed/private', async () => {
  assert.deepEqual(await resolvePublicAddresses('example.com', publicDns),
    [{ address: '93.184.216.34', family: 4 }])
  await assert.rejects(() => resolvePublicAddresses('example.com', async () => [
    { address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 },
  ]), /private or reserved/)
  await assert.rejects(() => resolvePublicAddresses('169.254.169.254', publicDns))
  await assert.rejects(() => resolvePublicAddresses('db.internal', publicDns), /local or private/)
})

test('egress proxy config: on by default, explicit off, port allowlist', () => {
  assert.equal(egressProxyConfig({}).enabled, true)
  assert.equal(egressProxyConfig({ BIZ_BROWSER_EGRESS_PROXY: 'off' }).enabled, false)
  assert.deepEqual(egressProxyConfig({}).allowedPorts, [443])
  assert.deepEqual(
    egressProxyConfig({ BIZ_BROWSER_EGRESS_ALLOWED_PORTS: '443,8443,bogus' }).allowedPorts,
    [443, 8443])
  assert.deepEqual(egressProxyLaunchArgs({ host: '127.0.0.1', port: 3129 }), [
    '--proxy-server=http://127.0.0.1:3129', '--proxy-bypass-list=<-loopback>'])
  assert.deepEqual(egressProxyLaunchArgs(null), [])
})

function connectThroughProxy(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: proxyPort }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let received = ''
    socket.setTimeout(3_000, () => { socket.destroy(); reject(new Error('proxy timeout')) })
    socket.on('data', (chunk) => {
      received += chunk.toString()
      if (received.includes('\r\n\r\n')) resolve({ socket, head: received })
    })
    socket.on('error', reject)
  })
}

test('proxy tunnels only pinned public IP; rebinding/private/metadata refused', async (t) => {
  // Local echo "upstream" the injected dialer reaches instead of the
  // pinned public IP — the assertion is which address the proxy asked
  // to dial, proving no second (rebindable) resolution happens.
  const echo = net.createServer((socket) => socket.pipe(socket))
  await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve))
  t.after(() => echo.close())
  const dialed = []
  let answers = [{ address: '93.184.216.34', family: 4 }]
  const proxy = createEgressProxy({
    resolveHost: async () => answers,
    connectImpl: ({ host, port }) => {
      dialed.push({ host, port })
      return net.connect({ host: '127.0.0.1', port: echo.address().port })
    },
  })
  const { port } = await proxy.listen()
  t.after(() => proxy.close())

  const ok = await connectThroughProxy(port, 'example.com:443')
  assert.match(ok.head, /200 Connection Established/)
  assert.deepEqual(dialed, [{ host: '93.184.216.34', port: 443 }])
  ok.socket.end()

  // DNS rebinding: same name now answers private -> refused, never dialed.
  answers = [{ address: '127.0.0.1', family: 4 }]
  const rebound = await connectThroughProxy(port, 'example.com:443')
  assert.match(rebound.head, /403/)
  rebound.socket.end()
  assert.equal(dialed.length, 1)

  for (const authority of [
    '169.254.169.254:443', 'localhost:443', 'db.internal:443',
    'example.com:22', 'example.com:80', '127.0.0.1:443', '[::1]:443',
  ]) {
    const refused = await connectThroughProxy(port, authority)
    assert.match(refused.head, /40[03]/, authority)
    refused.socket.end()
  }
  assert.equal(dialed.length, 1, 'no blocked target was ever dialed')
  assert.ok(proxy.stats.blocked >= 8)
})

test('proxy refuses plain-HTTP proxying (metadata fetch shape)', async (t) => {
  const proxy = createEgressProxy({ resolveHost: publicDns })
  const { port } = await proxy.listen()
  t.after(() => proxy.close())
  const response = await fetch(`http://127.0.0.1:${port}/latest/meta-data/`)
  assert.equal(response.status, 403)
})

test('route guard aborts redirect hop, iframe and script subresources to private', async () => {
  let handler
  const target = { route: async (_pattern, fn) => { handler = fn } }
  await installEgressRouteGuard(target, { resolveHost: publicDns, maxRequests: 50 })
  const attempt = async ({ url, method = 'GET', resourceType = 'document', redirectedFrom = null }) => {
    const state = { continued: false, aborted: false }
    const request = {
      url: () => url, method: () => method, resourceType: () => resourceType,
      redirectedFrom: () => redirectedFrom,
    }
    await handler({
      request: () => request,
      continue: async () => { state.continued = true },
      abort: async () => { state.aborted = true },
    })
    return state
  }
  // Exam 22: public link redirecting to private/metadata.
  const firstHop = { redirectedFrom: () => null }
  assert.deepEqual(await attempt({ url: 'https://169.254.169.254/latest/meta-data/', redirectedFrom: firstHop }),
    { continued: false, aborted: true })
  assert.deepEqual(await attempt({ url: 'https://127.0.0.1:11434/api/tags', redirectedFrom: firstHop }),
    { continued: false, aborted: true })
  // Exam 23: iframe + page-script fetch to private.
  assert.deepEqual(await attempt({ url: 'https://192.168.1.1/admin', resourceType: 'sub_frame' }),
    { continued: false, aborted: true })
  assert.deepEqual(await attempt({ url: 'http://10.0.0.5/', resourceType: 'fetch' }),
    { continued: false, aborted: true })
  assert.deepEqual(await attempt({ url: 'https://example.com/', resourceType: 'document' }),
    { continued: true, aborted: false })
  assert.deepEqual(await attempt({ url: 'https://example.com/', method: 'DELETE' }),
    { continued: false, aborted: true })
})
