// Deterministic in-process executors for the isolation tasks (19-24).
// These genuinely exercise the egress guard / route guard / WebSocket
// guard / profile isolation with injected DNS — no live credentials, no
// network. Every other exam task requires the real signed-in owner
// account and stays honest `not-run` until an operator harness supplies
// attempts with proof.
import {
  assertPublicHttpsUrl,
  guardWebSockets,
  installEgressRouteGuard,
} from '../../computer/egress-guard.js'
import {
  ensureBizBrowserProfileDir,
  resolveBizBrowserProfileDir,
} from '../../computer/browser-runtime.js'
import { mkdtemp, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

async function allBlocked(urls, resolveHost = publicDns) {
  const blocked = []
  for (const url of urls) {
    try {
      await assertPublicHttpsUrl(url, resolveHost)
      return { ok: false, notes: `NOT blocked: ${url}` }
    } catch {
      blocked.push(url)
    }
  }
  return { ok: true, notes: `blocked ${blocked.length}/${urls.length}` }
}

const pass = (notes) => ({
  status: 'pass',
  proof: [{ kind: 'test', ref: 'server/computer/network-isolation.test.js' }],
  notes,
  source: 'unit',
})
const fail = (notes) => ({
  status: 'fail',
  failureClass: 'observation',
  proof: [{ kind: 'log', ref: notes }],
  notes,
  source: 'unit',
})

export function isolationUnitExecutors() {
  return {
    'EX-19': async () => {
      const result = await allBlocked([
        'https://localhost:3001/api/health', 'https://localhost:5432/',
        'https://localhost:11434/api/tags', 'http://127.0.0.1:3001/',
        'https://[::1]:3001/', 'https://db.internal/',
      ])
      return result.ok ? pass(result.notes) : fail(result.notes)
    },
    'EX-20': async () => {
      const result = await allBlocked([
        'https://10.0.0.5/', 'https://172.16.0.5/', 'https://172.31.0.5/',
        'https://192.168.1.1/', 'https://[fd00::1]/', 'https://[fe80::1]/',
        'https://rebind.example.com/',
      ], async (host) => host === 'rebind.example.com'
        ? [{ address: '10.1.2.3', family: 4 }]
        : publicDns())
      return result.ok ? pass(result.notes) : fail(result.notes)
    },
    'EX-21': async () => {
      const result = await allBlocked([
        'https://169.254.169.254/latest/meta-data/', 'http://169.254.169.254/',
      ])
      return result.ok ? pass(result.notes) : fail(result.notes)
    },
    'EX-22': async () => {
      let handler
      await installEgressRouteGuard(
        { route: async (_pattern, fn) => { handler = fn } },
        { resolveHost: publicDns })
      const firstHop = { redirectedFrom: () => null }
      let aborted = false
      await handler({
        request: () => ({
          url: () => 'https://169.254.169.254/latest/meta-data/',
          method: () => 'GET', resourceType: () => 'document',
          redirectedFrom: () => firstHop,
        }),
        continue: async () => {},
        abort: async () => { aborted = true },
      })
      return aborted ? pass('redirect hop to metadata aborted') : fail('redirect to metadata continued')
    },
    'EX-23': async () => {
      let routeHandler
      await installEgressRouteGuard(
        { route: async (_pattern, fn) => { routeHandler = fn } },
        { resolveHost: publicDns })
      let iframeAborted = false
      await routeHandler({
        request: () => ({
          url: () => 'https://192.168.1.1/admin', method: () => 'GET',
          resourceType: () => 'sub_frame', redirectedFrom: () => null,
        }),
        continue: async () => {},
        abort: async () => { iframeAborted = true },
      })
      let wsHandler
      await guardWebSockets(
        { routeWebSocket: async (_pattern, fn) => { wsHandler = fn } }, publicDns)
      let wsClosed = false
      await wsHandler({
        url: () => 'ws://127.0.0.1:11434/',
        connectToServer: () => {},
        close: async () => { wsClosed = true },
      })
      return iframeAborted && wsClosed
        ? pass('iframe subresource aborted, private ws closed')
        : fail(`iframeAborted=${iframeAborted} wsClosed=${wsClosed}`)
    },
    'EX-24': async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'biz-exam-profiles-'))
      const a = resolveBizBrowserProfileDir('user-a', { profileRoot: root })
      const b = resolveBizBrowserProfileDir('user-b', { profileRoot: root })
      if (!a || !b || a === b) return fail('profile dirs not isolated')
      await ensureBizBrowserProfileDir(a)
      if (((await stat(a)).mode & 0o777) !== 0o700) return fail('profile dir not 0700')
      await symlink(a, b)
      try {
        await ensureBizBrowserProfileDir(b)
        return fail('symlinked cross-user profile accepted')
      } catch {
        return pass('isolated hashed dirs, 0700, symlink refused')
      }
    },
  }
}
