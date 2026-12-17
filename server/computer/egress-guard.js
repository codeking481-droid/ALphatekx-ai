// Biz Browser egress guard — the network-isolation fountain.
//
// Layers (defense in depth, each one alone blocks the private targets):
//   1. assertPublicHttpsUrl: every navigation/subresource/redirect hop and
//      every WebSocket must be public HTTPS/WSS whose DNS answers are ALL
//      public addresses. IP literals, localhost/*.local/*.internal and
//      credentialed URLs are refused outright.
//   2. Pinned-IP CONNECT proxy (createEgressProxy): Chromium is launched
//      with --proxy-server pointing here, so the browser never resolves
//      hostnames itself. The proxy resolves ONCE, validates every answer,
//      then dials that exact validated IP. That kills the DNS-rebinding
//      TOCTOU window (guard checks public answer, browser re-resolves and
//      gets a private one) because there is no second resolution.
//      TLS stays end-to-end: CONNECT tunnels bytes, Chromium still
//      validates the certificate against the real hostname.
//   3. Launch flags (browser-runtime.js): QUIC and non-proxied WebRTC UDP
//      disabled so UDP cannot walk around the TCP proxy, loopback proxy
//      bypass removed, local names NXDOMAIN at the resolver.
//   4. Host layer (scripts/browser-egress/ + docs/browser-isolation.md):
//      dedicated `bizbrowser` OS user + nftables skuid egress rules, so
//      even a Chromium renderer exploit cannot reach loopback/private/
//      metadata addresses. Scripts are dry-run by default; applying them
//      on the live host is an operator step, never done by app code.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import net, { isIP } from 'node:net'

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa']

export function isPublicAddress(address) {
  const version = isIP(address)
  if (version === 4) {
    const octets = address.split('.').map(Number)
    const [a, b, c] = octets
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 && (c === 0 || c === 2) || b === 88 && c === 99 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) ||
      (a === 203 && b === 0 && c === 113))
  }
  if (version === 6) {
    const groups = expandIpv6Address(address)
    if (!groups) return false
    const value = groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n)
    const inPrefix = (prefix, bits) => value >> BigInt(128 - bits) === prefix
    // Only global unicast 2000::/3, minus documentation/benchmark/6to4
    // ranges. This excludes ::1, fe80::/10, fc00::/7, ::ffff:0:0/96
    // (IPv4-mapped, incl. ::ffff:127.0.0.1) and the unspecified address.
    return inPrefix(1n, 3) &&
      !inPrefix(0x100080n, 23) &&
      !inPrefix(0x20010db8n, 32) &&
      !inPrefix(0x2002n, 16) &&
      !inPrefix(0x3fff0n, 20)
  }
  return false
}

function expandIpv6Address(address) {
  const [left, right, ...extra] = String(address).toLowerCase().split('::')
  if (extra.length) return null
  const leftGroups = left ? left.split(':') : []
  const rightGroups = right ? right.split(':') : []
  const zeroCount = 8 - leftGroups.length - rightGroups.length
  if (zeroCount < 0 || (address.includes('::') && zeroCount < 1) ||
    (!address.includes('::') && zeroCount !== 0)) return null
  const groups = [...leftGroups, ...Array(zeroCount).fill('0'), ...rightGroups]
  return groups.length === 8 && groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))
    ? groups
    : null
}

export function normalizeHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

export function isLocalHostname(hostname) {
  const host = normalizeHostname(hostname)
  return !host || host === 'localhost' || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

// Resolve a hostname and require EVERY answer to be public. Returns the
// validated address list so callers can pin the connection to one of them
// instead of resolving a second time (the rebinding TOCTOU fix).
export async function resolvePublicAddresses(hostname, resolveHost = lookup) {
  const host = normalizeHostname(hostname)
  if (isIP(host)) {
    throw new Error('Biz Browser only opens public HTTPS websites.')
  }
  if (isLocalHostname(host)) {
    throw new Error('Biz Browser cannot open local or private network addresses.')
  }
  let addresses
  try {
    addresses = await resolveHost(host, { all: true, verbatim: true })
  } catch (cause) {
    throw new Error(`Could not verify the public address for ${host}: ${cause.message}`)
  }
  if (!Array.isArray(addresses) || addresses.length === 0 ||
    addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('Biz Browser blocked a website that resolves to a private or reserved network address.')
  }
  return addresses
}

export async function assertPublicHttpsUrl(value, resolveHost = lookup) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Biz Browser received an invalid URL.')
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Biz Browser only opens public HTTPS websites.')
  }
  await resolvePublicAddresses(url.hostname, resolveHost)
  return url
}

// Telemetry/ads beacons: blocked so a JS-on page's request budget and the
// small VM are spent on content, not trackers. Content CDNs are NOT here.
const TELEMETRY_HOST = /(^|\.)(google-analytics\.com|googletagmanager\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|facebook\.net|hotjar\.com|segment\.io|segment\.com|mixpanel\.com|amplitude\.com|clarity\.ms|bat\.bing\.com|scorecardresearch\.com|quantserve\.com|fullstory\.com|mouseflow\.com|loggly\.com|sentry\.io)$/i
const TELEMETRY_PATH = /\/(collect|g\/collect|tr\?|pixel|beacon|telemetry|analytics)(\/|\?|$)/i

export function isTelemetryRequest(urlValue) {
  try {
    const url = new URL(urlValue)
    return TELEMETRY_HOST.test(url.hostname) ||
      (TELEMETRY_PATH.test(url.pathname + url.search) &&
        /(analytics|telemetry|tracking|pixel|beacon|collect)/i.test(url.hostname))
  } catch {
    return false
  }
}

// Per-request guard for navigations, subresources (including iframe loads
// and page-script fetch/XHR) and every redirect hop: Playwright routing
// fires for each of those, so a public page redirecting to — or embedding —
// a private target is aborted before any bytes flow.
//
// Real-browse fountain (2026-12-17): a JS-on page legitimately fires
// hundreds of subresource requests, so the budget is PER NAVIGATION (reset
// on each main-frame document load), not a tiny session total that starved
// rendering at 40. data:/blob:/about: URLs never leave the page and are
// allowed without DNS. Telemetry is blocked without eating the budget.
// DNS answers are cached ONLY when the pinned-IP proxy is on: with the
// proxy, the proxy re-resolves and pins the real connection, so a cached
// guard answer cannot reopen the rebinding window; without it, every
// request resolves fresh.
export async function installEgressRouteGuard(target, {
  resolveHost = lookup,
  maxRequests = 400,
  maxRequestsPerNavigation = null,
  maxSessionRequests = 6_000,
  maxRedirects = 8,
  allowedMethods = ['GET', 'HEAD', 'POST'],
  dnsCache = null,
  pinnedProxy = null,
  env = process.env,
} = {}) {
  const routable = target?.route ? target : null
  if (!routable) return false
  const perNavigationBudget = maxRequestsPerNavigation ?? maxRequests
  const useDnsCache = dnsCache ?? (pinnedProxy ?? egressProxyConfig(env).enabled)
  const cache = useDnsCache ? new Map() : null
  const cachedResolveHost = cache
    ? async (host, options) => {
        const key = normalizeHostname(host)
        const hit = cache.get(key)
        if (hit && hit.expiresAt > Date.now()) return hit.addresses
        const addresses = await resolveHost(host, options)
        if (cache.size >= 256) cache.delete(cache.keys().next().value)
        cache.set(key, { addresses, expiresAt: Date.now() + 60_000 })
        return addresses
      }
    : resolveHost
  let navigationCount = 0
  let sessionCount = 0
  await routable.route('**/*', async (route) => {
    const request = route.request()
    const url = request.url()
    // In-page URLs: no network, no DNS, no budget.
    if (/^(data|blob|about):/i.test(url)) return route.continue()
    if (isTelemetryRequest(url)) return route.abort('blockedbyclient')
    const isMainNavigation = request.resourceType?.() === 'document' &&
      (typeof request.isNavigationRequest !== 'function' || request.isNavigationRequest())
    if (isMainNavigation && redirectCount(request) === 0) navigationCount = 0
    navigationCount += 1
    sessionCount += 1
    if (navigationCount > perNavigationBudget || sessionCount > maxSessionRequests ||
        redirectCount(request) > maxRedirects) {
      return route.abort('blockedbyclient')
    }
    if (!allowedMethods.includes(request.method())) return route.abort('blockedbyclient')
    try {
      await assertPublicHttpsUrl(url, cachedResolveHost)
      await route.continue()
    } catch {
      await route.abort('blockedbyclient')
    }
  })
  return true
}

function redirectCount(request) {
  let count = 0
  for (let previous = request.redirectedFrom?.(); previous; previous = previous.redirectedFrom()) count += 1
  return count
}

// WebSocket egress guard: page.route does not cover WebSockets, so a
// hostile page could otherwise open ws://127.0.0.1:11434 (Ollama) or
// the metadata service. Only public wss:// endpoints that pass the
// same public-HTTPS check are connected through; everything else is
// closed before any bytes flow. (wss also tunnels via the CONNECT
// proxy, which re-validates and pins the address.)
export async function guardWebSockets(context, resolveHost = lookup) {
  if (!context || typeof context.routeWebSocket !== 'function') return false
  await context.routeWebSocket('**/*', async (ws) => {
    try {
      const url = new URL(ws.url())
      if (url.protocol !== 'wss:') throw new Error('only wss')
      await assertPublicHttpsUrl(`https://${url.host}${url.pathname}`, resolveHost)
      ws.connectToServer()
    } catch {
      await ws.close({ code: 1008, reason: 'Blocked by Biz Browser network isolation.' }).catch(() => {})
    }
  })
  return true
}

export function egressProxyConfig(env = process.env) {
  const enabled = !/^(0|off|false|no)$/i.test(String(env.BIZ_BROWSER_EGRESS_PROXY ?? 'on').trim())
  const port = clampPort(env.BIZ_BROWSER_EGRESS_PROXY_PORT, 0)
  const allowedPorts = String(env.BIZ_BROWSER_EGRESS_ALLOWED_PORTS || '443')
    .split(',').map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0 && value <= 65_535)
  return {
    enabled,
    host: '127.0.0.1',
    port,
    allowedPorts: allowedPorts.length ? [...new Set(allowedPorts)] : [443],
    runAsUser: String(env.BIZ_BROWSER_RUN_AS_USER || '').trim() || null,
  }
}

function clampPort(value, fallback) {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 && number <= 65_535 ? number : fallback
}

export function egressProxyLaunchArgs(proxyAddress) {
  if (!proxyAddress) return []
  return [
    `--proxy-server=http://${proxyAddress.host}:${proxyAddress.port}`,
    // Remove Chromium's implicit loopback proxy bypass: even localhost
    // must go through the proxy, where it is refused.
    '--proxy-bypass-list=<-loopback>',
  ]
}

// Pinned-IP CONNECT proxy. Only CONNECT to an allowed port (443 default)
// for a public hostname is tunnelled; plain-HTTP proxying is refused so
// the proxy can never be used to fetch http://169.254.169.254/ etc.
export function createEgressProxy({
  resolveHost = lookup,
  connectImpl = (options) => net.connect(options),
  allowedPorts = [443],
  host = '127.0.0.1',
  port = 0,
  maxTunnels = 64,
  tunnelTimeoutMs = 120_000,
  onDecision = null,
} = {}) {
  const stats = { allowed: 0, blocked: 0, activeTunnels: 0 }
  const decide = (allowed, target, reason) => {
    if (allowed) stats.allowed += 1
    else stats.blocked += 1
    onDecision?.({ allowed, target, reason })
  }

  const server = http.createServer((request, response) => {
    decide(false, request.url, 'plain-http-proxy-refused')
    response.writeHead(403, { 'content-type': 'text/plain' })
    response.end('Biz Browser egress proxy only tunnels public HTTPS (CONNECT).')
  })

  server.on('connect', async (request, clientSocket, head) => {
    const authority = String(request.url || '')
    const fail = (status, reason) => {
      decide(false, authority, reason)
      if (!clientSocket.destroyed) {
        clientSocket.end(`HTTP/1.1 ${status} Blocked by Biz Browser network isolation\r\n\r\n`)
      }
    }
    const match = /^([^:\s]+):(\d{1,5})$/.exec(authority)
    if (!match) return fail(400, 'malformed-authority')
    const hostname = normalizeHostname(match[1])
    const targetPort = Number(match[2])
    if (!allowedPorts.includes(targetPort)) return fail(403, 'port-not-allowed')
    if (stats.activeTunnels >= maxTunnels) return fail(503, 'tunnel-cap')
    let addresses
    try {
      addresses = await resolvePublicAddresses(hostname, resolveHost)
    } catch (error) {
      return fail(403, error.message)
    }
    // Dial the validated addresses only — never re-resolve the name.
    let upstream = null
    let lastError = null
    for (const { address, family } of addresses) {
      try {
        upstream = await dialPinned(connectImpl, address, family, targetPort)
        break
      } catch (error) {
        lastError = error
      }
    }
    if (!upstream) return fail(502, `upstream-connect-failed: ${lastError?.message || 'unknown'}`)
    decide(true, authority, 'public-https-pinned')
    stats.activeTunnels += 1
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head?.length) upstream.write(head)
    upstream.setTimeout?.(tunnelTimeoutMs, () => upstream.destroy())
    clientSocket.setTimeout?.(tunnelTimeoutMs, () => clientSocket.destroy())
    const done = () => { stats.activeTunnels = Math.max(0, stats.activeTunnels - 1) }
    upstream.once('close', done)
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
    upstream.pipe(clientSocket)
    clientSocket.pipe(upstream)
  })

  return {
    stats,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.unref() // never keep the API/test process alive by itself
          server.removeListener('error', reject)
          resolve(this.address())
        })
      })
    },
    address() {
      const bound = server.address()
      return bound ? { host, port: bound.port } : null
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

function dialPinned(connectImpl, address, family, port) {
  return new Promise((resolve, reject) => {
    const socket = connectImpl({ host: address, port, family })
    const onError = (error) => { socket.destroy?.(); reject(error) }
    socket.once('error', onError)
    socket.once('connect', () => {
      socket.removeListener('error', onError)
      resolve(socket)
    })
  })
}

// One shared proxy per process (browser tasks are serialized anyway).
// Fail closed: if the proxy cannot start, Chromium does not launch
// unproxied — unless the operator explicitly set
// BIZ_BROWSER_EGRESS_PROXY=off (documented rollback lever).
let sharedProxy = null
let sharedProxyKey = null

export async function ensureEgressProxy({ env = process.env, resolveHost = lookup } = {}) {
  const config = egressProxyConfig(env)
  if (!config.enabled) return null
  const key = `${config.port}:${config.allowedPorts.join(',')}`
  if (sharedProxy && sharedProxyKey === key) return sharedProxy.address()
  if (sharedProxy) await sharedProxy.close().catch(() => {})
  sharedProxy = createEgressProxy({
    resolveHost,
    allowedPorts: config.allowedPorts,
    host: config.host,
    port: config.port,
  })
  sharedProxyKey = key
  return sharedProxy.listen()
}

export async function closeEgressProxyForTests() {
  if (sharedProxy) await sharedProxy.close().catch(() => {})
  sharedProxy = null
  sharedProxyKey = null
}
