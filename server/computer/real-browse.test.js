// Real-browse fountain regressions (2026-12-17).
// History: the road that rendered real YouTube (MrBeast channel, Done)
// was the agent-task lane — JS on since f741073. The plain lane had JS
// off since 7263017, a 40-request cap, and 13fb714 added wall
// classification on the first (still-rendering) frame with no wait, so
// real pages became Partial fallback cards. These tests pin the fix:
// shared JS-on context, render waits, link-title observation, evidence
// gate, per-navigation budget, meaningful screenshot, and Partial
// decoupled from execution-report completeness.
import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import {
  bizBrowserContextOptions,
  coherentUserAgent,
} from './browser-runtime.js'
import {
  captureSmallScreenshot,
  pickFallbackResult,
  verifiedLiveEvidence,
  waitForPageContent,
} from './biz-browser.js'
import { installEgressRouteGuard, isTelemetryRequest } from './egress-guard.js'
import {
  observationCorpus,
  planDeterministicAction,
  verifyStep,
  waitForObservation,
} from './agent-loop.js'
import { buildBrowserPresentation } from '../intelligence/orchestrator.js'

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

test('shared context: JS on, en-NG, Africa/Lagos, 1280x800, coherent UA from actual Chromium', () => {
  const options = bizBrowserContextOptions({ chromiumVersion: '131.0.6778.204' })
  assert.equal(options.javaScriptEnabled, true)
  assert.equal(options.locale, 'en-NG')
  assert.equal(options.timezoneId, 'Africa/Lagos')
  assert.deepEqual(options.viewport, { width: 1280, height: 800 })
  assert.match(options.userAgent, /Chrome\/131\.0\.0\.0/)
  assert.doesNotMatch(options.userAgent, /Headless/)
  assert.equal(coherentUserAgent('Chromium 140.0.7339.80').includes('Chrome/140.0.0.0'), true)
  // Unknown version: no invented UA.
  assert.equal(coherentUserAgent(''), null)
  assert.equal('userAgent' in bizBrowserContextOptions({}), false)
})

test('wait-for-content: slow JS render is not classified blank on first frame', async () => {
  let reads = 0
  const page = {
    url: () => 'https://www.youtube.com/results?search_query=mrbeast',
    title: async () => (reads < 3 ? 'www.youtube.com' : 'mrbeast - YouTube'),
    locator: () => ({
      innerText: async () => {
        reads += 1
        return reads < 3 ? '' : 'MrBeast 340M subscribers. I Built a House video results here.'
      },
    }),
  }
  const snapshot = await waitForPageContent(page, { timeoutMs: 5_000, pollMs: 20 })
  assert.match(snapshot.text, /MrBeast/)
  assert.equal(snapshot.title, 'mrbeast - YouTube')
  assert.ok(reads >= 3)
})

test('agent first observation waits through blank render before wall classify', async () => {
  let reads = 0
  const page = {
    url: () => 'https://www.youtube.com/',
    title: async () => (reads < 3 ? 'www.youtube.com' : 'YouTube'),
    evaluate: async () => {
      reads += 1
      return reads < 3
        ? { elements: [], links: [], headings: [], text: '' }
        : {
            elements: [{ index: 0, kind: 'searchbox', role: 'searchbox', name: 'Search', x: 10, y: 10 }],
            links: [{ title: 'MrBeast', url: 'https://www.youtube.com/@MrBeast' }],
            headings: [],
            text: 'MrBeast channel videos and subscribers listed here now.',
          }
    },
  }
  const observation = await waitForObservation(page, { timeoutMs: 5_000, pollMs: 20 })
  assert.match(observation.text, /MrBeast/)
  assert.equal(observation.links[0].title, 'MrBeast')
})

test('observation corpus + verification include link titles, headings, title, URL', () => {
  const after = {
    url: 'https://www.youtube.com/@MrBeast',
    title: 'MrBeast - YouTube',
    text: 'Videos',
    headings: ['MrBeast'],
    links: [{ title: 'I Built a House', url: 'https://www.youtube.com/watch?v=abc' }],
    elements: [{ name: 'Subscribe', href: '' }],
  }
  assert.match(observationCorpus(after), /i built a house/)
  assert.equal(verifyStep({
    action: { action: 'click', expectedText: 'I Built a House' },
    before: { url: 'https://www.youtube.com/', title: 'YouTube', text: '', links: [], elements: [] },
    after,
  }), true)
})

test('verified-live evidence gate: real page passes, blank/generic fails', () => {
  const real = verifiedLiveEvidence({
    snapshot: {
      url: 'https://www.youtube.com/@MrBeast',
      title: 'MrBeast - YouTube',
      text: 'MrBeast 340M subscribers and latest videos listed here.',
      links: [{ title: 'Video', url: 'https://www.youtube.com/watch?v=x' }],
      headings: ['MrBeast'],
    },
    screenshotBytes: 12_000,
    expectedHost: 'www.youtube.com',
  })
  assert.equal(real.verified, true)
  assert.equal(real.evidence.link_count, 1)
  const blank = verifiedLiveEvidence({
    snapshot: { url: 'https://www.youtube.com/', title: 'www.youtube.com', text: '', links: [], headings: [] },
    screenshotBytes: 12_000,
  })
  assert.equal(blank.verified, false)
  assert.ok(blank.reasons.length >= 2)
})

test('route guard: data/blob/about allowed, telemetry blocked, budget per navigation', async () => {
  let handler
  const target = { route: async (_pattern, fn) => { handler = fn } }
  await installEgressRouteGuard(target, {
    resolveHost: publicDns, maxRequestsPerNavigation: 3, pinnedProxy: true,
  })
  const attempt = async ({ url, method = 'GET', resourceType = 'fetch' }) => {
    const state = { continued: false, aborted: false }
    await handler({
      request: () => ({
        url: () => url, method: () => method, resourceType: () => resourceType,
        isNavigationRequest: () => resourceType === 'document',
        redirectedFrom: () => null,
      }),
      continue: async () => { state.continued = true },
      abort: async () => { state.aborted = true },
    })
    return state
  }
  assert.equal((await attempt({ url: 'data:image/png;base64,AAAA' })).continued, true)
  assert.equal((await attempt({ url: 'blob:https://example.com/123' })).continued, true)
  assert.equal((await attempt({ url: 'about:blank' })).continued, true)
  assert.equal(isTelemetryRequest('https://www.google-analytics.com/g/collect?v=2'), true)
  assert.equal((await attempt({ url: 'https://www.google-analytics.com/g/collect?v=2', method: 'POST' })).aborted, true)
  // Budget: 3 per navigation, reset by next document load.
  assert.equal((await attempt({ url: 'https://example.com/', resourceType: 'document' })).continued, true)
  assert.equal((await attempt({ url: 'https://example.com/a.js', resourceType: 'script' })).continued, true)
  assert.equal((await attempt({ url: 'https://example.com/b.js', resourceType: 'script' })).continued, true)
  assert.equal((await attempt({ url: 'https://example.com/c.js', resourceType: 'script' })).aborted, true)
  assert.equal((await attempt({ url: 'https://example.com/next', resourceType: 'document' })).continued, true)
  assert.equal((await attempt({ url: 'https://example.com/d.js', resourceType: 'script' })).continued, true)
  // POST subresource (SPA content fetch) allowed to public HTTPS.
  assert.equal((await attempt({ url: 'https://example.com/api', method: 'POST' })).continued, true)
})

test('route guard DNS cache only when pinned proxy on', async () => {
  const run = async (pinnedProxy) => {
    let handler
    let dnsCalls = 0
    const countingDns = async () => { dnsCalls += 1; return [{ address: '93.184.216.34', family: 4 }] }
    await installEgressRouteGuard(
      { route: async (_p, fn) => { handler = fn } },
      { resolveHost: countingDns, pinnedProxy },
    )
    for (let i = 0; i < 3; i += 1) {
      await handler({
        request: () => ({
          url: () => 'https://example.com/x.js', method: () => 'GET',
          resourceType: () => 'script', isNavigationRequest: () => false,
          redirectedFrom: () => null,
        }),
        continue: async () => {}, abort: async () => {},
      })
    }
    return dnsCalls
  }
  assert.equal(await run(true), 1, 'pinned proxy: cached')
  assert.equal(await run(false), 3, 'no pinned proxy: fresh DNS every request')
})

test('screenshot capture never shrinks the live viewport', async () => {
  const big = await new Jimp(1280, 800, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)
  let viewport = { width: 1280, height: 800 }
  const viewportSets = []
  const page = {
    viewportSize: () => viewport,
    setViewportSize: async (next) => { viewportSets.push(next); viewport = next },
    screenshot: async () => big,
  }
  const shot = await captureSmallScreenshot(page)
  assert.ok(shot.length <= 32 * 1024)
  assert.deepEqual(viewport, { width: 1280, height: 800 })
  assert.equal(viewportSets.length, 0)
})

test('fallback result pick: exact channel wins', () => {
  const results = [
    { kind: 'video', title: 'Some video', url: 'https://www.youtube.com/watch?v=1' },
    { kind: 'channel', title: 'MrBeast', url: 'https://www.youtube.com/channel/UCx' },
  ]
  assert.equal(pickFallbackResult(results, 'mrbeast').kind, 'channel')
  assert.equal(pickFallbackResult(results, 'alphatekx').kind, 'video')
})

test('presentation Partial decoupled from execution-report completeness', () => {
  const output = {
    url: 'https://www.youtube.com/@MrBeast',
    title: 'MrBeast - YouTube',
    verified_page: true,
    partial: false,
    screenshot_meaningful: true,
    agent: { verified: true },
    fallback_results: [{ kind: 'channel', title: 'MrBeast', url: 'https://www.youtube.com/@MrBeast' }],
  }
  const presentation = buildBrowserPresentation(output, { complete: false, status: 'partial' })
  assert.equal(presentation.status, 'done')
  assert.equal(presentation.verifiedPage, true)
  assert.equal(presentation.screenshotMeaningful, true)
  const partial = buildBrowserPresentation(
    { ...output, verified_page: false, partial: true, agent: { verified: false } },
    { complete: true, status: 'completed' },
  )
  assert.equal(partial.status, 'partial')
})

test('deterministic planner: "search youtube for X" types X, not "youtube for X"', () => {
  const observation = {
    url: 'https://www.youtube.com/', title: 'YouTube', text: 'Home Shorts Subscriptions',
    headings: [], links: [],
    elements: [{ index: 0, kind: 'searchbox', role: 'searchbox', name: 'Search', x: 10, y: 10 }],
  }
  for (const goal of [
    'search youtube for mrbeast and open the channel',
    'search for alphatekx on youtube and report results',
    'open youtube search kangaroo sanctuary',
  ]) {
    const action = planDeterministicAction({ goal, observation, history: [] })
    assert.equal(action.action, 'type', goal)
    assert.doesNotMatch(action.text, /youtube/i, goal)
  }
  assert.equal(planDeterministicAction({
    goal: 'search youtube for mrbeast and open the channel', observation, history: [],
  }).text, 'mrbeast')
})

test('deterministic planner: thin results page with link titles finishes done, not planner_failed', () => {
  const observation = {
    url: 'https://www.youtube.com/results?search_query=alphatekx',
    title: 'alphatekx - YouTube',
    text: 'Filters',
    headings: [],
    links: [{ title: 'AlphaTekx Digital intro', url: 'https://www.youtube.com/watch?v=1' }],
    elements: [{ index: 0, kind: 'searchbox', role: 'searchbox', name: 'Search', x: 10, y: 10 }],
  }
  const action = planDeterministicAction({
    goal: 'search youtube for alphatekx and report the results',
    observation,
    history: [{ action: 'type', label: 'Search', verified: true }],
  })
  assert.equal(action.action, 'done')
  assert.match(action.text, /AlphaTekx|alphatekx/i)
})
