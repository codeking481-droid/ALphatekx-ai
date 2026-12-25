import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { access } from 'node:fs/promises'
import { chromium as playwrightChromium } from 'playwright-core'
import Jimp from 'jimp'
import { promisify } from 'node:util'
import { MAX_BIZ_BROWSER_FRAME_BYTES as MAX_FRAME_BYTES } from './biz-browser-stream.js'
import { log } from '../observability/logger.js'
import {
  BIZ_BROWSER_VIEWPORT,
  bizBrowserContextOptions,
  bizBrowserLaunchArgs,
  coherentUserAgent,
  clearStaleBizBrowserProfileLock,
  createBrowserTaskQueue,
  ensureBizBrowserProfileDir,
  getBizBrowserLimits,
  removeEphemeralBizBrowserProfileDir,
  resolveBizBrowserProfileDir,
  resolveEphemeralBizBrowserProfileDir,
} from './browser-runtime.js'
import {
  assertPublicHttpsUrl,
  egressProxyLaunchArgs,
  ensureEgressProxy,
  guardWebSockets,
  installEgressRouteGuard,
} from './egress-guard.js'
import {
  candidateDirectUrls,
  pageMatchesSiteName,
  resolveKnownSiteUrl,
} from './site-resolution.js'
import {
  classifyInterstitial,
  interstitialFailureMessage,
  resolveInterstitialFallback,
} from './site-fallbacks.js'
import { mergeWebSearchResults, filterWebSearchResults, normalizeWebSearchQuery } from './web-search-recovery.js'
import { EXTRACT_VISIBLE_HEADINGS_SOURCE } from './visible-heading.js'
import { gateTakeover, raceCancellation, registerTakeoverPage, runWithTakeoverFreeze, takeoverHappenedSince, takeoverSnapshot, throwIfStopped } from './cancellation.js'

export { assertPublicHttpsUrl, guardWebSockets } from './egress-guard.js'

export { bizBrowserContextOptions, bizBrowserLaunchArgs, coherentUserAgent, getBizBrowserLimits, resolveBizBrowserProfileDir }

export const MAX_BIZ_BROWSER_SCREENSHOT_BYTES = 32 * 1024
export { MAX_BIZ_BROWSER_FRAME_BYTES } from './biz-browser-stream.js'
export const MAX_BIZ_BROWSER_TEXT_CHARS = 12_000
// Per-navigation subresource budget (route guard resets it on each
// main-frame load). 40 starved JS-on pages mid-render; telemetry is
// blocked separately and never eats this budget.
const MAX_PAGE_REQUESTS = 400
export const BIZ_BROWSER_CONTENT_WAIT_MS = 9_000
const MAX_REDIRECTS = 8
const PAGE_TIMEOUT_MS = 15_000
const execFileAsync = promisify(execFile)
const sessionsByUser = new Map()
// One browser task at a time by default: the co-tenant VM cannot afford two
// Chromiums at once. Limit is re-read from env on every task.
const browserTaskQueue = createBrowserTaskQueue()

async function runQueuedBrowserTask(task, signal) {
  browserTaskQueue.setMaxConcurrent(getBizBrowserLimits().maxConcurrent)
  return browserTaskQueue.run(task, signal)
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// One read of what is actually on the page: title, URL, visible text,
// link titles+hrefs, headings. Link titles matter — video/channel cards
// often carry their title only in the anchor, not in body text order.
export async function readPageSnapshot(page) {
  const url = typeof page?.url === 'function' ? page.url() : ''
  let snapshot = null
  if (typeof page?.evaluate === 'function') {
    snapshot = await page.evaluate((extractSource) => {
      const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()
      const links = []
      const seen = new Set()
      for (const node of document.querySelectorAll('a[href]')) {
        if (links.length >= 60) break
        const href = node.href || ''
        if (!/^https:\/\//i.test(href)) continue
        const title = clean(node.getAttribute('aria-label') || node.getAttribute('title') ||
          node.innerText || node.querySelector('img')?.alt || '').slice(0, 200)
        if (!title || seen.has(`${title}|${href}`)) continue
        seen.add(`${title}|${href}`)
        links.push({ title, url: href })
      }
      // Visible-heading fountain: hidden/off-canvas headings are
      // never evidence (innerText alone would leak them).
      let headings = []
      let h1 = ''
      try {
        const extractVisible = new Function(`return (${extractSource})`)()
        const visible = extractVisible({})
        headings = visible.headings
        h1 = visible.h1
      } catch { /* no headings is honest; hidden ones are not */ }
      return {
        title: clean(document.title).slice(0, 200),
        text: String(document.body?.innerText || '').slice(0, 20_000),
        links,
        headings,
        h1,
      }
    }, EXTRACT_VISIBLE_HEADINGS_SOURCE).catch(() => null)
  }
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.text !== 'string') {
    const text = typeof page?.locator === 'function'
      ? await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '')
      : ''
    snapshot = { title: '', text: String(text || ''), links: [], headings: [] }
  }
  const title = snapshot.title || await getPageTitle(page, url)
  return {
    url,
    title,
    text: redactPageText(snapshot.text || ''),
    links: Array.isArray(snapshot.links) ? snapshot.links : [],
    headings: Array.isArray(snapshot.headings) ? snapshot.headings : [],
    h1: snapshot.h1 || '',
  }
}

export function snapshotHasContent(snapshot) {
  if (!snapshot) return false
  const text = String(snapshot.text || '').trim()
  return text.length >= 20 || (snapshot.links?.length || 0) >= 3 ||
    (snapshot.headings?.length || 0) >= 1 && text.length >= 10
}

// Wait-for-content: JS-on pages render over seconds (YouTube ~5.5s on
// Oracle). Poll until real content appears or the budget ends, BEFORE any
// wall classification — classifying the first blank frame was the bug.
// A wall with readable text (bot/consent/login) returns immediately: it
// is a real wall, not a slow render. Blank/thin keeps polling.
export async function waitForPageContent(page, {
  timeoutMs = BIZ_BROWSER_CONTENT_WAIT_MS,
  pollMs = 400,
  signal = null,
  classify = classifyInterstitial,
  control = null,
  onProgress = async () => {},
} = {}) {
  registerTakeoverPage(control, page)
  await gateTakeover({ page, control, signal, onProgress })
  let startedAt = Date.now()
  let snapshot = await readPageSnapshot(page)
  if (control?.mode === 'takeover') {
    await gateTakeover({ page, control, signal, onProgress })
    startedAt = Date.now()
    snapshot = await readPageSnapshot(page)
  }
  let lastSignature = `${snapshot.url}|${snapshot.title}|${snapshot.text.length}|${snapshot.links.length}`
  let stablePolls = 0
  // A page we cannot read at all (no evaluate/locator) cannot be waited
  // on; real Playwright pages always expose both.
  if (typeof page?.evaluate !== 'function' && typeof page?.locator !== 'function') {
    return { ...snapshot, waitedMs: 0 }
  }
  while (true) {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    if (control?.mode === 'takeover') {
      // Freeze the render wait under owner control; restart the
      // budget after hand-back and re-read their page.
      await gateTakeover({ page, control, signal, onProgress })
      startedAt = Date.now()
      snapshot = await readPageSnapshot(page)
      lastSignature = `${snapshot.url}|${snapshot.title}|${snapshot.text.length}|${snapshot.links.length}`
      stablePolls = 0
      continue
    }
    const wall = classify({ title: snapshot.title, text: snapshot.text, url: snapshot.url })
    if (!wall && snapshotHasContent(snapshot)) break
    if (wall && wall.kind !== 'blank' && String(snapshot.text || '').trim().length >= 20) break
    // Settled thin page (some text, unchanged across polls): rendered,
    // just sparse. Blank (0 chars) never settles — it keeps waiting.
    if (String(snapshot.text || '').trim().length >= 10 && stablePolls >= 2) break
    if (Date.now() - startedAt >= timeoutMs) break
    await sleepMs(Math.min(pollMs, Math.max(10, timeoutMs - (Date.now() - startedAt))))
    snapshot = await readPageSnapshot(page)
    const signature = `${snapshot.url}|${snapshot.title}|${snapshot.text.length}|${snapshot.links.length}`
    stablePolls = signature === lastSignature ? stablePolls + 1 : 0
    lastSignature = signature
  }
  return { ...snapshot, waitedMs: Date.now() - startedAt }
}

// Verified-live evidence gate: "verified_page" may only be claimed when
// the live page itself proved it — public HTTPS final URL, a real title,
// readable content or link titles, no interstitial wall, and a
// meaningful screenshot. Anything else is fallback/partial, said plainly.
export function verifiedLiveEvidence({ snapshot, screenshotBytes = 0, expectedHost = null } = {}) {
  const reasons = []
  let host = ''
  try {
    const parsed = new URL(snapshot?.url || '')
    host = parsed.hostname
    if (parsed.protocol !== 'https:') reasons.push('final URL is not HTTPS')
  } catch {
    reasons.push('final URL is invalid')
  }
  if (expectedHost && host && !matchesExpectedHost(snapshot.url, expectedHost)) {
    reasons.push(`final host ${host} does not match ${expectedHost}`)
  }
  const title = String(snapshot?.title || '').trim()
  if (!title || title.toLowerCase() === host.toLowerCase()) reasons.push('page title is missing or generic')
  const wall = classifyInterstitial({ title, text: snapshot?.text || '', url: snapshot?.url || '' })
  if (wall) reasons.push(`page is a ${wall.kind} interstitial`)
  if (!snapshotHasContent(snapshot)) reasons.push('no readable content or link titles on the page')
  if (!(screenshotBytes > 0)) reasons.push('no meaningful screenshot captured')
  return {
    verified: reasons.length === 0,
    reasons,
    evidence: {
      url: snapshot?.url || '',
      title,
      text_chars: String(snapshot?.text || '').trim().length,
      link_count: snapshot?.links?.length || 0,
      heading_count: snapshot?.headings?.length || 0,
      screenshot_bytes: screenshotBytes,
    },
  }
}

// Open a context the shared real-browse way for either lane. The UA is
// derived from the actual Chromium: browser.version() for ephemeral,
// the executable's --version for persistent profiles (context options
// must be known before launchPersistentContext).
export function plainBrowserLaunchError(error) {
  const raw = String(error?.message || error || '')
  if (/launchPersistentContext|SingletonLock|profile.*(?:lock|in use)|user data directory/i.test(raw)) {
    return 'Biz Computer could not open its saved browser profile. Biz retried and tried a fresh browser session; please retry the task.'
  }
  if (/launch|chromium|executable|spawn|ENOENT|EACCES/i.test(raw)) {
    return 'Biz Computer could not start its browser. Biz retried automatically; please retry the task.'
  }
  return raw.replace(/browserType\.\w+/g, 'browser').slice(0, 300)
}

// Wrap close so an ephemeral profile dir is removed once its
// browser/context is closed (never while Chromium still owns it).
function withEphemeralCleanup(browser, context, profileDir) {
  if (!profileDir) return { browser, context }
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    await removeEphemeralBizBrowserProfileDir(profileDir).catch((error) => {
      log('warn', 'biz_browser.ephemeral_profile_cleanup_failed', {
        error: String(error?.message || error).slice(0, 300),
      })
    })
  }
  const originalContextClose = context.close?.bind(context)
  if (originalContextClose) {
    context.close = async (...args) => {
      try { return await originalContextClose(...args) } finally { await cleanup() }
    }
  }
  const originalBrowserClose = browser?.close?.bind(browser)
  if (browser && originalBrowserClose) {
    browser.close = async (...args) => {
      try { return await originalBrowserClose(...args) } finally { await cleanup() }
    }
  }
  return { browser, context }
}

async function openBizBrowserContext({ userId, profileRoot, launchBrowser, launchPersistentContext, ephemeral = false }) {
  // Ephemeral lanes (every read-only task, guest or signed-in) get a
  // UNIQUE profile under the bizbrowser root when one is configured:
  // plain launch() puts its temp profile in the app user's /tmp,
  // where Chromium-as-bizbrowser cannot create SingletonLock (the
  // 2026-12-18 signed-in Guardian failure). Injected launchBrowser
  // (tests) without a persistent launcher stays plain ephemeral.
  const ephemeralDir = ephemeral && (launchPersistentContext || !launchBrowser)
    ? resolveEphemeralBizBrowserProfileDir({
        profileRoot: profileRoot ||
          (launchPersistentContext ? 'workspace/biz-browser-profiles' : undefined),
      })
    : null
  const profileDir = ephemeral
    ? ephemeralDir
    : resolveBizBrowserProfileDir(userId, { profileRoot })
  if (profileDir && (launchPersistentContext || !launchBrowser)) {
    const chromiumVersion = launchPersistentContext ? null : await chromiumVersionForUa().catch(() => null)
    const launchPersistent = launchPersistentContext || launchBizPersistentContext
    let lastError = null
    // A stale profile lock / half-closed Chromium must not kill the
    // task: clear Singleton locks only when no Chromium owns the
    // profile, retry once, then fall back to a fresh ephemeral
    // session (guest-parity road) so browsing still happens live.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const context = await launchPersistent(
          profileDir, bizBrowserContextOptions({ chromiumVersion }))
        const browser = context.browser?.() || { close: async () => {} }
        return withEphemeralCleanup(browser, context, ephemeral ? profileDir : null)
      } catch (error) {
        lastError = error
        log('warn', 'biz_browser.persistent_launch_failed', {
          attempt: attempt + 1, ephemeral: Boolean(ephemeral),
          error: String(error?.message || error).slice(0, 500),
        })
        if (attempt === 0) {
          await clearStaleBizBrowserProfileLock(profileDir).catch(() => {})
          await sleepMs(750)
        }
      }
    }
    if (ephemeral) {
      await removeEphemeralBizBrowserProfileDir(profileDir).catch(() => {})
      throw new Error(plainBrowserLaunchError(lastError), { cause: lastError })
    }
    try {
      // Omit the persistent launcher: with an injected launchBrowser
      // (tests) the fallback is plain ephemeral; in production both
      // are undefined and the ephemeral road is a unique profile
      // under the bizbrowser root.
      const fallback = await openBizBrowserContext({
        userId, profileRoot, launchBrowser, ephemeral: true,
      })
      log('warn', 'biz_browser.persistent_fallback_ephemeral', {})
      return { ...fallback, profileFallback: true }
    } catch {
      throw new Error(plainBrowserLaunchError(lastError), { cause: lastError })
    }
  }
  try {
    const browser = await (launchBrowser || launchBizChromium)()
    let chromiumVersion = null
    try { chromiumVersion = typeof browser.version === 'function' ? browser.version() : null } catch { /* omit UA */ }
    const context = await browser.newContext(bizBrowserContextOptions({ chromiumVersion }))
    return { browser, context }
  } catch (error) {
    throw new Error(plainBrowserLaunchError(error), { cause: error })
  }
}

let cachedChromiumVersion = null
async function chromiumVersionForUa() {
  if (cachedChromiumVersion) return cachedChromiumVersion
  const executablePath = getBizChromiumExecutablePath()
  const { stdout } = await inspectChromiumExecutable(executablePath)
  cachedChromiumVersion = String(stdout || '').trim() || null
  return cachedChromiumVersion
}

export async function browsePublicPage(options = {}) {
  return runQueuedBrowserTask(() => browsePublicPageInternal(options), options.signal)
}

async function browsePublicPageInternal({
  topic,
  url,
  action = 'open',
  target,
  text: inputText,
  direction = 'down',
  userId = null,
  search,
  signal,
  onProgress = async () => {},
  framePublisher = null,
  streamId = null,
  jobId = null,
  liveFrameUrl = null,
  streamUnavailable = false,
  streamUnavailableReason = null,
  launchBrowser,
  launchPersistentContext,
  profileRoot,
  resolveHost = lookup,
  fallbackSearch = searchDuckDuckGo,
  alternateSearch = searchAlternateWeb,
  directProbe = probeDirectSiteCandidates,
  fetchImpl = globalThis.fetch,
  interstitialFallback = resolveInterstitialFallback,
  liveSessionDurationMs,
  contentWaitMs = BIZ_BROWSER_CONTENT_WAIT_MS,
  onLiveSessionRetained = () => {},
  control = null,
  ephemeral = true,
} = {}) {
  if (action !== 'open') {
    return performBizBrowserActionInternal({
      userId,
      action,
      target,
      text: inputText,
      direction,
      signal,
      onProgress,
      control,
    })
  }
  const gate = (page = null) => gateTakeover({ page, control, signal, onProgress })
  const limits = getBizBrowserLimits()
  const idleTimeoutMs = liveSessionDurationMs === undefined ? limits.idleTimeoutMs : liveSessionDurationMs
  if (userId) await closeBizBrowserSession(userId)
  // Cap retained Chromium sessions (default 1): evict other users' idle
  // sessions before launching a new browser so memory stays bounded.
  while (sessionsByUser.size >= limits.maxSessions) {
    const [oldestUserId, oldest] = sessionsByUser.entries().next().value
    if (oldest.busy) break
    await closeBizBrowserSession(oldestUserId)
  }
  const normalizedTopic = typeof topic === 'string' && topic.trim()
    ? topic.trim()
    : typeof url === 'string' ? url.trim() : ''
  const activeStreamId = framePublisher?.streamId || streamId
  const activeLiveFrameUrl = liveFrameUrl ||
    (activeStreamId
      ? `/api/computer/live/${encodeURIComponent(activeStreamId)}/frame${jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''}`
      : null)
  const activeStreamUrl = activeStreamId
    ? `/api/computer/live/${encodeURIComponent(activeStreamId)}`
    : null
  const streamProgress = activeStreamId
    ? {
        stream_id: activeStreamId,
        streamId: activeStreamId,
        stream_url: activeStreamUrl,
        streamUrl: activeStreamUrl,
        live_frame_url: activeLiveFrameUrl,
        liveFrameUrl: activeLiveFrameUrl,
      }
    : {}
  const emitProgress = async (progress) => {
    if (control?.mode === 'takeover' && progress?.agent_state !== 'takeover' && !control.stopped) {
      await gate(control._takeoverPage || null)
    }
    return onProgress({ ...streamProgress, ...progress })
  }
  if (!normalizedTopic || normalizedTopic.length > 400) {
    throw new Error('Provide a topic of 1–400 characters to browse.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

  const directUrl = normalizeBizBrowserUrl(url || normalizedTopic)
  // Known site names/editions navigate directly — search is never the
  // first road for "Guardian international" or "BBC" (Task 9 lesson).
  const knownUrl = !directUrl && normalizedTopic.split(/\s+/).length <= 4
    ? resolveKnownSiteUrl(normalizedTopic)
    : null
  let result
  let steps
  if (directUrl || knownUrl) {
    const targetUrl = directUrl || knownUrl
    result = { title: new URL(targetUrl).hostname, url: targetUrl }
    steps = [`Opening ${result.url}`]
  } else {
    await emitProgress({
      stage: 'biz_browser',
      message: `Searching for ${normalizedTopic}.`,
      steps: [`Searching for ${normalizedTopic}`],
    })
    let ambiguousError = null
    const searchCandidateUrls = []
    const selectOrRemember = (results) => {
      searchCandidateUrls.push(...results.map((item) => item?.url).filter(Boolean))
      try { return selectSearchResult(normalizedTopic, results) } catch (error) {
        ambiguousError = error
        return null
      }
    }
    if (typeof search === 'function') {
      let searchResult = null
      try {
        await gate()
        searchResult = await search(normalizedTopic, signal)
        await gate()
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
      if (searchResult?.results?.length) result = selectOrRemember(searchResult.results)
    }

    if (!result) {
      await emitProgress({
        stage: 'biz_browser',
        message: 'Web search unavailable; trying DuckDuckGo.',
        steps: [`Searching DuckDuckGo for ${normalizedTopic}`],
      })
      let searchResult = null
      try {
        await gate()
        searchResult = await fallbackSearch(normalizedTopic, { signal, resolveHost })
        await gate()
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
      if (searchResult?.results?.length) result = selectOrRemember(searchResult.results)
    }

    if (!result && typeof alternateSearch === 'function') {
      await emitProgress({
        stage: 'biz_browser',
        message: 'Search was challenged; trying another search road.',
        steps: [`Trying alternate search for ${normalizedTopic}`],
      })
      try {
        await gate()
        const searchResult = await alternateSearch(normalizedTopic, { signal, resolveHost, fetchImpl })
        await gate()
        if (searchResult?.results?.length) result = selectOrRemember(searchResult.results)
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
    }

    if (!result && typeof directProbe === 'function' && normalizedTopic.split(/\s+/).length <= 4) {
      await emitProgress({
        stage: 'biz_browser',
        message: `Opening ${normalizedTopic} directly.`,
        steps: [`Trying the direct site address for ${normalizedTopic}`],
      })
      try {
        await gate()
        result = await directProbe(normalizedTopic, { signal, resolveHost, fetchImpl, corroboratingUrls: searchCandidateUrls })
        await gate()
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
    }

    if (!result && ambiguousError) throw ambiguousError
    if (result) {
      steps = [`Searched for ${normalizedTopic}`, `Opening ${result.title || new URL(result.url).hostname}`]
    } else {
      result = createLastResortSearchResult(normalizedTopic)
      steps = [
        'Search providers unavailable',
        `Opening ${result.title}`,
      ]
      await emitProgress({
        stage: 'biz_browser',
        message: `Search providers unavailable; opening ${result.title}.`,
        steps,
      })
    }
  }
  await assertPublicHttpsUrl(result.url, resolveHost)

  let browser
  let context
  let screencast
  let unsubscribeStreamStatus
  let unsubscribeStreamError
  let abortPage
  let latestScreenshot = null
  let liveSessionRetained = false
  let liveSessionCleanupTimer
  let retainedSessionRecord = null
  const closeRetainedSession = async () => {
    if (userId && sessionsByUser.get(userId) === retainedSessionRecord) {
      sessionsByUser.delete(userId)
    }
    clearTimeout(liveSessionCleanupTimer)
    unsubscribeStreamStatus?.()
    unsubscribeStreamError?.()
    signal?.removeEventListener('abort', abortPage)
    try {
      await screencast?.stop()
    } finally {
      try {
        await context?.close()
      } finally {
        try {
          await browser?.close().catch(() => {})
        } finally {
          framePublisher?.close()
        }
      }
    }
  }
  try {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    // Signed-in users get a persistent per-user profile (logins survive
    // restarts, isolated per user); guests get an ephemeral context. An
    // injected launchBrowser (tests) stays ephemeral unless a persistent
    // launcher is injected too.
    // Shared real-browse context: JS on, en-NG/Africa-Lagos, 1280x800,
    // coherent UA (see browser-runtime.js). Signed-in users get a
    // persistent per-user profile; guests ephemeral.
    ;({ browser, context } = await openBizBrowserContext({
      userId, profileRoot, launchBrowser, launchPersistentContext, ephemeral,
    }))
    // Cap pages per context so popups/extra tabs cannot grow memory.
    context.on?.('page', (extraPage) => {
      if ((context.pages?.().length || 0) > limits.maxPages) {
        void extraPage.close().catch(() => {})
      }
    })
    try {
      const page = await context.newPage()
      registerTakeoverPage(control, page)
      const gotoFrozen = async (url) => {
        await gate(page)
        const snapshot0 = takeoverSnapshot(control)
        try {
          await raceCancellation(
            () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS }),
            signal, control,
          )
        } catch (error) {
          if (control?.mode === 'takeover' && !control.stopped && !signal?.aborted) {
            await gate(page)
            // Owner froze the load; resume the goal navigation once
            // after hand-back if we are not already on the target.
            let host = ''; let targetHost = ''
            try { host = new URL(page.url()).hostname; targetHost = new URL(url).hostname } catch {}
            if (host !== targetHost) {
              await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
            }
          } else throw error
        }
        if (takeoverHappenedSince(control, snapshot0) || control?.mode === 'takeover') {
          await gate(page)
          let host = ''; let targetHost = ''
          try { host = new URL(page.url()).hostname; targetHost = new URL(url).hostname } catch {}
          if (host && targetHost && host !== targetHost && !control?.stopped) {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
            await gate(page)
          }
        }
        throwIfStopped(signal, control)
      }
      await installEgressRouteGuard(context.route ? context : page, {
        resolveHost, maxRequestsPerNavigation: MAX_PAGE_REQUESTS, maxRedirects: MAX_REDIRECTS,
        // POST allowed: JS-on SPAs fetch their content with POST XHR;
        // blocking it re-blanks the page. Public-HTTPS guard still applies
        // to every request; this lane never clicks/types/submits.
        allowedMethods: ['GET', 'HEAD', 'POST'],
      })
      await guardWebSockets(context, resolveHost)
      page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS)
      abortPage = () => { void page.close().catch(() => {}) }
      signal?.addEventListener('abort', abortPage, { once: true })
      try {
        await emitProgress({
          stage: 'biz_browser',
          message: framePublisher ? 'Starting Biz Computer Live Video.' : 'Opening Biz Computer.',
          ...(streamUnavailable || !framePublisher ? { live_stream_unavailable: true } : {}),
          steps,
        })
        let liveStreamFailed = false
        let liveStreamError = streamUnavailableReason
        const captureFallback = async (message, { replaceExisting = false } = {}) => {
          if (liveStreamFailed && !replaceExisting) return
          liveStreamFailed = true
          if (message) liveStreamError = message
          const endpoint = activeStreamUrl || '/api/computer/live/:streamId'
          await emitProgress({
            stage: 'biz_browser',
            message: 'Live video unavailable, showing screenshot.',
            live_stream_unavailable: true,
            live_video_error: `${liveStreamError || 'No live-video frames are available.'} Endpoint: ${endpoint}.`.slice(0, 400),
            ...(latestScreenshot
              ? { screenshot: `data:image/jpeg;base64,${latestScreenshot.toString('base64')}` }
              : {}),
            current_url: page.url(),
            steps,
          })
        }
        const resumeLiveVideo = async () => {
          if (!screencast || !liveStreamFailed || !framePublisher?.connected) return
          liveStreamFailed = false
          liveStreamError = null
          await emitProgress({
            stage: 'biz_browser',
            message: 'Biz Computer Live Video is streaming.',
            live_stream_unavailable: false,
            current_url: page.url(),
            steps,
          })
        }
        unsubscribeStreamStatus = framePublisher?.onStatus?.((connected) => {
          if (connected) {
            void resumeLiveVideo().catch((error) => emitProgress({
              stage: 'biz_browser',
              message: 'Live video unavailable, showing screenshot.',
              live_stream_unavailable: true,
              live_video_error: error.message.slice(0, 200),
              current_url: page.url(),
              steps,
            })).catch((progressError) => log('error', 'computer.biz_browser_stream.progress_failed', {
              streamId: activeStreamId,
              jobId,
              error: { name: progressError.name, message: progressError.message },
            }))
          } else if (screencast && !liveStreamError) {
            void captureFallback('The live video stream disconnected.').catch((error) =>
              log('error', 'computer.biz_browser_stream.fallback_progress_failed', {
                streamId: activeStreamId,
                jobId,
                error: { name: error.name, message: error.message },
              }))
          }
        })
        unsubscribeStreamError = framePublisher?.onError?.((error) => {
          void captureFallback(error, { replaceExisting: true }).catch((progressError) =>
            log('error', 'computer.biz_browser_stream.fallback_progress_failed', {
              streamId: activeStreamId,
              jobId,
              error: { name: progressError.name, message: progressError.message },
            }))
        })
        if (framePublisher && !streamUnavailable) {
          try {
            screencast = await startBizBrowserScreencast(page, framePublisher, (error) =>
              captureFallback(error.message))
            if (framePublisher.connected) {
              await emitProgress({
                stage: 'biz_browser',
                message: 'Biz Computer Live Video is streaming.',
                live_stream_unavailable: false,
                current_url: page.url(),
                steps,
              })
            } else {
              await captureFallback('Connecting to the live video service.')
            }
          } catch (error) {
            await captureFallback(error.message)
          }
        } else {
          await captureFallback(streamUnavailableReason || 'Biz Browser live video is not configured.')
        }
        await resumeLiveVideo()
        await gotoFrozen(result.url)
        // Wait for the JS-on page to actually render BEFORE classifying
        // walls or verifying the title (YouTube needs ~5.5s on Oracle;
        // the old fixed 2s + first-frame read called real pages blank).
        let snapshot = await waitForPageContent(page, { timeoutMs: contentWaitMs, signal, control, onProgress: emitProgress })
        if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
        let finalUrl = snapshot.url || page.url()
        await assertPublicHttpsUrl(finalUrl, resolveHost)
        const expectedHost = new URL(result.url).hostname
        let pageTitle = snapshot.title || result.title || finalUrl
        if (directUrl && !matchesExpectedHost(finalUrl, expectedHost)) {
          await emitProgress({
            stage: 'biz_browser',
            message: `The page resolved to ${new URL(finalUrl).hostname}, not ${expectedHost}; wrong site, fixing.`,
            current_url: finalUrl,
            steps,
          })
          await gotoFrozen(directUrl)
          snapshot = await waitForPageContent(page, { timeoutMs: contentWaitMs, signal, control, onProgress: emitProgress })
          finalUrl = snapshot.url || page.url()
          await assertPublicHttpsUrl(finalUrl, resolveHost)
          pageTitle = snapshot.title || pageTitle
          if (!matchesExpectedHost(finalUrl, expectedHost)) {
            throw new Error(`Biz Browser could not verify ${expectedHost}: the page URL or title did not match the requested site.`)
          }
        } else if (!matchesExpectedHost(finalUrl, expectedHost)) {
          throw new Error(`Biz Browser refused to open a search result that redirected from ${expectedHost} to ${new URL(finalUrl).hostname}.`)
        }
        let boundedText = snapshot.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
        let fallback = null
        let fallbackVerifiedLive = false
        let wall = classifyInterstitial({ title: pageTitle, text: boundedText, url: finalUrl })
        if (!wall && directUrl && !titleMatchesSite(pageTitle, expectedHost) && !snapshotHasContent(snapshot)) {
          throw new Error(`Biz Browser could not verify ${expectedHost}: the page URL or title did not match the requested site.`)
        }
        if (wall) {
          // Host matched but no real content after the full render wait:
          // never call that ready. Road ladder: reject-first consent
          // dismissal (never auto-accept), re-wait, then fallback roads,
          // then re-verify the top fallback result live in this browser.
          steps.push(`Page hit a ${wall.kind} interstitial after waiting for content; dismissing consent (reject first) and re-reading`)
          await gate(page)
          await dismissGenericConsent(page).catch(() => {})
          await gate(page)
          snapshot = await waitForPageContent(page, { timeoutMs: Math.min(contentWaitMs, 6_000), signal, control, onProgress: emitProgress })
          finalUrl = snapshot.url || page.url()
          await assertPublicHttpsUrl(finalUrl, resolveHost)
          boundedText = snapshot.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
          pageTitle = snapshot.title || pageTitle
          wall = classifyInterstitial({ title: pageTitle, text: boundedText, url: finalUrl })
          if (wall) {
            steps.push(`Still ${wall.kind}; trying fallback roads`)
            await emitProgress({
              stage: 'biz_browser',
              message: `The page ${wall.kind === 'blank' ? 'stayed blank' : `hit a ${wall.kind}`}; Biz is trying another road instead of giving up.`,
              current_url: finalUrl,
              steps,
            })
            await gate(page)
            const fallbackSnapshot = takeoverSnapshot(control)
            fallback = await interstitialFallback({
              url: result.url,
              topic: normalizedTopic,
              wall,
              search: (query, options) => fallbackSearch(query, options),
              fetchImpl,
              resolveHost,
              signal,
            }).catch((error) => {
              if (signal?.aborted) throw signal.reason || error
              return { road: null, results: [], tried: [`fallback roads errored: ${error.message}`] }
            })
            if (takeoverHappenedSince(control, fallbackSnapshot) || control?.mode === 'takeover') {
              await gate(page)
              // Owner may have cleared the wall themselves: re-read
              // before using stale fallback results.
              const recheck = await waitForPageContent(page, { timeoutMs: Math.min(contentWaitMs, 6_000), signal, control, onProgress: emitProgress }).catch(() => null)
              if (recheck && !classifyInterstitial({ title: recheck.title, text: recheck.text, url: recheck.url })) {
                snapshot = recheck
                finalUrl = recheck.url || page.url()
                pageTitle = recheck.title || pageTitle
                boundedText = recheck.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
                wall = null
                fallback = null
                steps.push('Owner cleared the page during takeover; continuing on the live page')
              }
            }
            if (fallback && (!fallback?.road || !fallback.results?.length)) {
              throw new Error(interstitialFailureMessage({
                host: expectedHost, wall, tried: fallback?.tried || [],
              }))
            }
            if (fallback) steps.push(`Fallback road worked: ${fallback.road} (${fallback.results.length} real results)`)
            // Re-verify separately: open the most relevant fallback
            // result in the live browser and wait for it to render. If
            // it is real, the page IS verified live — no Partial label
            // for a page the owner can see working.
            const topResult = fallback ? pickFallbackResult(fallback.results, normalizedTopic) : null
            if (topResult?.url) {
              try {
                await assertPublicHttpsUrl(topResult.url, resolveHost)
                await gotoFrozen(topResult.url)
                const verifySnapshot = await waitForPageContent(page, { timeoutMs: contentWaitMs, signal, control, onProgress: emitProgress })
                const verifyShot = await captureSmallScreenshot(page).catch(() => null)
                await gate(page)
                const evidenceGate = verifiedLiveEvidence({
                  snapshot: verifySnapshot,
                  screenshotBytes: verifyShot?.length || 0,
                })
                if (evidenceGate.verified) {
                  fallbackVerifiedLive = true
                  snapshot = verifySnapshot
                  finalUrl = verifySnapshot.url
                  pageTitle = verifySnapshot.title
                  boundedText = redactPageText(
                    `${fallback.notice} Biz then opened the top result live and verified it in the browser.\n\n${fallback.text}\n\nLive page text:\n${verifySnapshot.text}`,
                  ).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
                  latestScreenshot = verifyShot
                  steps.push(`Opened and verified live: ${topResult.title}`)
                } else {
                  steps.push(`Fallback result did not verify live (${evidenceGate.reasons.join('; ')})`)
                }
              } catch (error) {
                if (signal?.aborted) throw signal.reason || error
                steps.push(`Fallback result could not be opened live: ${error.message}`)
              }
            }
            if (fallback && !fallbackVerifiedLive) {
              boundedText = redactPageText(`${fallback.notice}\n\n${fallback.text}`).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
              pageTitle = fallback.title || pageTitle
              finalUrl = fallback.url || finalUrl
            }
          }
        }
        await gate(page)
        if (!latestScreenshot) latestScreenshot = await captureSmallScreenshot(page)
        if (control?.mode === 'takeover') {
          await gate(page)
          latestScreenshot = await captureSmallScreenshot(page).catch(() => latestScreenshot)
          if (!fallback) {
            snapshot = await waitForPageContent(page, { timeoutMs: Math.min(contentWaitMs, 6_000), signal, control, onProgress: emitProgress }).catch(() => snapshot)
            finalUrl = snapshot.url || page.url()
            pageTitle = snapshot.title || pageTitle
            boundedText = snapshot.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
          }
        }
        steps.push(`Opened ${new URL(finalUrl).hostname}`, 'Reading page content')
        await emitProgress({
          stage: 'biz_browser',
          message: liveStreamFailed ? 'Page loaded; showing screenshot fallback.' : 'Page loaded in Biz Computer.',
          ...((streamUnavailable || !framePublisher || liveStreamFailed)
            ? { live_stream_unavailable: true }
            : { live_stream_unavailable: false }),
          ...(liveStreamFailed && liveStreamError
            ? { live_video_error: `${liveStreamError} Endpoint: ${activeStreamUrl || '/api/computer/live/:streamId'}.`.slice(0, 400) }
            : {}),
          screenshot: `data:image/jpeg;base64,${latestScreenshot.toString('base64')}`,
          current_url: finalUrl,
          steps,
        })
        const freeEvidence = getFreeEvidence(boundedText)
        const screenshot = latestScreenshot
        // Evidence gate decides verified vs partial — not the lane, not
        // the execution report, not hope.
        const liveGate = verifiedLiveEvidence({
          snapshot: { ...snapshot, url: finalUrl, title: pageTitle, text: snapshot.text },
          screenshotBytes: screenshot.length,
          expectedHost: fallbackVerifiedLive ? null : expectedHost,
        })
        const verifiedPage = fallback ? fallbackVerifiedLive : liveGate.verified
        steps.push(freeEvidence.status === 'unclear'
          ? 'No clear free-plan evidence found'
          : `Found: ${freeEvidence.status === 'yes' ? 'free plan' : 'paid-only evidence'}`)
        const response = {
          topic: normalizedTopic,
          title: pageTitle,
          url: finalUrl,
          screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
          screenshot_bytes: screenshot.length,
          screenshot_meaningful: verifiedPage || snapshotHasContent(snapshot),
          text: boundedText,
          links: snapshot.links || [],
          headings: snapshot.headings || [],
          evidence: liveGate.evidence,
          free: freeEvidence.status,
          free_evidence: freeEvidence.evidence,
          steps,
          ...(fallback ? {
            fallback_notice: fallback.notice,
            fallback_road: fallback.road,
            fallback_results: fallback.results,
            wall_kind: wall?.kind || null,
            verified_page: verifiedPage,
            partial: !verifiedPage,
          } : { verified_page: verifiedPage, partial: !verifiedPage }),
        }
        await emitProgress({
          stage: 'biz_browser',
          message: `Read ${new URL(finalUrl).hostname}.`,
          ...(liveStreamFailed ? { live_stream_unavailable: true } : {}),
          ...(liveStreamFailed && liveStreamError
            ? { live_video_error: `${liveStreamError} Endpoint: ${activeStreamUrl || '/api/computer/live/:streamId'}.`.slice(0, 400) }
            : {}),
          ...(liveStreamFailed ? { screenshot: response.screenshot } : {}),
          current_url: finalUrl,
          steps,
        })
        if ((!wall || fallbackVerifiedLive) && idleTimeoutMs > 0 && (userId || framePublisher)) {
          signal?.removeEventListener('abort', abortPage)
          liveSessionRetained = true
          retainedSessionRecord = {
            page,
            browser,
            context,
            screencast,
            framePublisher,
            streamId: activeStreamId,
            jobId,
            liveFrameUrl: activeLiveFrameUrl,
            streamUnavailableReason,
            latestScreenshot,
            title: pageTitle,
            url: finalUrl,
            text: boundedText,
            steps: [...steps],
            control,
            close: closeRetainedSession,
            get busy() { return this._busy === true },
            set busy(value) { this._busy = value },
            resolveHost,
          }
          if (userId) {
            sessionsByUser.set(userId, retainedSessionRecord)
            const expire = () => {
              void closeRetainedSession().catch((error) => log('error', 'computer.biz_browser_session.cleanup_failed', {
                error: { name: error.name || 'Error', message: error.message || 'Biz Browser session cleanup failed.' },
              }))
            }
            retainedSessionRecord.refreshExpiry = () => {
              clearTimeout(liveSessionCleanupTimer)
              liveSessionCleanupTimer = setTimeout(expire, idleTimeoutMs)
              liveSessionCleanupTimer.unref?.()
            }
            retainedSessionRecord.refreshExpiry()
          } else {
            liveSessionCleanupTimer = setTimeout(() => {
              void closeRetainedSession().catch((error) => log('error', 'computer.biz_browser_session.cleanup_failed', {
                error: { name: error.name || 'Error', message: error.message || 'Biz Browser session cleanup failed.' },
              }))
            }, idleTimeoutMs)
            liveSessionCleanupTimer.unref?.()
          }
          onLiveSessionRetained()
        }
        const urlBeforeFinalFreeze = page.url()
        if (await gate(page)) {
          if (!fallback && page.url() !== urlBeforeFinalFreeze) {
            snapshot = await waitForPageContent(page, { timeoutMs: Math.min(contentWaitMs, 6_000), signal, control, onProgress: emitProgress }).catch(() => snapshot)
            finalUrl = snapshot.url || page.url()
            pageTitle = snapshot.title || pageTitle
            boundedText = snapshot.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
            latestScreenshot = await captureSmallScreenshot(page).catch(() => latestScreenshot)
            response.title = pageTitle
            response.url = finalUrl
            response.text = boundedText
            response.links = snapshot.links || []
            response.headings = snapshot.headings || []
            response.screenshot = `data:image/jpeg;base64,${latestScreenshot.toString('base64')}`
            response.screenshot_bytes = latestScreenshot.length
            if (retainedSessionRecord) {
              retainedSessionRecord.latestScreenshot = latestScreenshot
              retainedSessionRecord.title = pageTitle
              retainedSessionRecord.url = finalUrl
              retainedSessionRecord.text = boundedText
            }
          }
        }
        throwIfStopped(signal, control)
        return response
      } finally {
        if (!liveSessionRetained) {
          unsubscribeStreamStatus?.()
          unsubscribeStreamError?.()
          signal?.removeEventListener('abort', abortPage)
          await screencast?.stop()
        }
      }
    } finally {
      if (!liveSessionRetained) await context.close()
    }
  } finally {
    if (!liveSessionRetained) {
      clearTimeout(liveSessionCleanupTimer)
      await browser?.close().catch(() => {})
    }
  }
}

export async function performBizBrowserAction(options = {}) {
  return runQueuedBrowserTask(() => performBizBrowserActionInternal(options), options.signal)
}

async function performBizBrowserActionInternal({
  userId,
  action,
  target,
  text,
  direction = 'down',
  signal,
  onProgress = async () => {},
  control = null,
} = {}) {
  const session = typeof userId === 'string' ? sessionsByUser.get(userId) : null
  if (!session) {
    throw new Error('No active Biz Browser page is available for this account. Open a public website first.')
  }
  if (session.busy) throw new Error('Biz Browser is already handling an action on the current page.')
  if (!['click', 'type', 'scroll', 'screenshot'].includes(action)) {
    throw new Error(`Unsupported Biz Browser action: ${String(action)}.`)
  }
  if (action === 'click' && !isValidActionText(target)) {
    throw new Error('Name the visible button or link you want Biz Browser to click.')
  }
  if (action === 'type' && (!isValidActionText(target) || typeof text !== 'string' || !text.trim() || text.length > 2_000)) {
    throw new Error('For typing, provide a visible field name and text of 1–2,000 characters.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

  const actionControl = control || session.control || null
  registerTakeoverPage(actionControl, session.page)
  const gate = () => gateTakeover({ page: session.page, control: actionControl, signal, onProgress })
  session.busy = true
  try {
    session.refreshExpiry?.()
    await gate()
    throwIfStopped(signal, actionControl)
    if (action === 'click') await clickVisibleControl(session.page, target, { control: actionControl, signal, onProgress })
    if (action === 'type') await fillVisibleField(session.page, target, text, { control: actionControl, signal, onProgress })
    if (action === 'scroll') {
      if (!['up', 'down'].includes(direction)) throw new Error('Scroll direction must be up or down.')
      await gate()
      await session.page.mouse.wheel(0, direction === 'up' ? -600 : 600)
    }
    await gate()
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    // Post-action render wait: a click/type can navigate to a JS-on page
    // that needs seconds; reading after 300ms read the blank frame.
    let snapshot = await waitForPageContent(session.page, {
      timeoutMs: action === 'screenshot' ? 1_500 : 6_000, signal,
      control: actionControl, onProgress,
    })
    await gate()
    let url = snapshot.url || session.page.url()
    await assertPublicHttpsUrl(url, session.resolveHost)
    let title = snapshot.title || url
    let screenshot = await captureSmallScreenshot(session.page)
    if (await gate()) {
      snapshot = await waitForPageContent(session.page, {
        timeoutMs: 6_000, signal, control: actionControl, onProgress,
      }).catch(() => snapshot)
      url = snapshot.url || session.page.url()
      title = snapshot.title || url
      screenshot = await captureSmallScreenshot(session.page).catch(() => screenshot)
    }
    const boundedText = snapshot.text.slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
    const liveGate = verifiedLiveEvidence({ snapshot, screenshotBytes: screenshot.length })
    const freeEvidence = getFreeEvidence(boundedText)
    const actionDescription = action === 'click'
      ? `Clicked "${target}"`
      : action === 'type'
        ? `Typed into "${target}"`
        : action === 'scroll'
          ? `Scrolled ${direction}`
          : 'Captured a screenshot'
    session.latestScreenshot = screenshot
    session.title = title
    session.url = url
    session.text = boundedText
    session.steps = [...session.steps, actionDescription, `Current page: ${new URL(url).hostname}`].slice(-12)
    session.refreshExpiry?.()
    const streamId = session.streamId
    const liveFrameUrl = session.liveFrameUrl
    const liveStreamUnavailable = !session.framePublisher?.connected
    const streamMetadata = streamId
      ? {
          stream_id: streamId,
          streamId,
          job_id: session.jobId,
          jobId: session.jobId,
          live_frame_url: liveFrameUrl,
          liveFrameUrl,
          stream_open: true,
        }
      : {}
    await gate()
    await onProgress({
      stage: 'biz_browser',
      message: liveStreamUnavailable ? 'Action completed; live video is unavailable.' : `${actionDescription}.`,
      ...streamMetadata,
      live_stream_unavailable: liveStreamUnavailable,
      ...(liveStreamUnavailable
        ? { live_video_error: session.streamUnavailableReason || 'The live video stream is not connected.' }
        : {}),
      screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
      current_url: url,
      steps: session.steps,
    })
    await gate()
    throwIfStopped(signal, actionControl)
    return {
      action,
      title,
      url,
      screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
      screenshot_bytes: screenshot.length,
      screenshot_meaningful: liveGate.verified || snapshotHasContent(snapshot),
      text: boundedText,
      links: snapshot.links || [],
      headings: snapshot.headings || [],
      evidence: liveGate.evidence,
      verified_page: liveGate.verified,
      partial: !liveGate.verified,
      free: freeEvidence.status,
      free_evidence: freeEvidence.evidence,
      steps: session.steps,
    }
  } finally {
    session.busy = false
  }
}

// Agent-task session (Skydive-class slice): same shared real-browse
// context as the plain lane (JS on, en-NG/Africa-Lagos, 1280x800,
// coherent UA), POSTs allowed, every request still passes the
// public-HTTPS guard, downloads blocked, consequential actions pause
// in the agent loop for owner approval.
export async function openBizBrowserAgentSession({
  userId = null,
  startUrl,
  framePublisher = null,
  signal,
  launchBrowser,
  launchPersistentContext,
  profileRoot,
  resolveHost = lookup,
  control = null,
  onProgress = async () => {},
  onQueueWait = null,
  ephemeral = true,
  startContentWaitMs = BIZ_BROWSER_CONTENT_WAIT_MS,
} = {}) {
  if (!startUrl) throw new Error('Biz Computer agent session needs a start URL.')
  await assertPublicHttpsUrl(startUrl, resolveHost)
  if (userId) await closeBizBrowserSession(userId).catch(() => {})
  // Resource limit: agent sessions hold the same one-Chromium queue
  // lease as plain browse for their whole life (released on close),
  // so parallel jobs cannot launch two Chromiums on the small VM.
  browserTaskQueue.setMaxConcurrent(getBizBrowserLimits().maxConcurrent)
  const releaseQueueLease = await browserTaskQueue.acquire(signal, { onWait: onQueueWait })
  let browser
  let context
  try {
    ;({ browser, context } = await openBizBrowserContext({
      userId, profileRoot, launchBrowser, launchPersistentContext, ephemeral,
    }))
  } catch (error) {
    releaseQueueLease()
    throw error
  }
  const page = await context.newPage()
  registerTakeoverPage(control, page)
  // One Chrome, one tab (owner direction): a link that opens a new tab
  // is folded back into the live page so the agent and the owner keep
  // watching the same screen instead of losing the task in a popup.
  context.on?.('page', (extraPage) => {
    if (extraPage === page) return
    void (async () => {
      try {
        if (signal?.aborted) { await extraPage.close().catch(() => {}); return }
        await extraPage.waitForLoadState?.('domcontentloaded', { timeout: 5_000 }).catch(() => {})
        const target = extraPage.url?.() || ''
        await extraPage.close().catch(() => {})
        if (!signal?.aborted && control?.mode !== 'takeover' && /^https:\/\//i.test(target)) {
          await assertPublicHttpsUrl(target, resolveHost)
          await gateTakeover({ page, control, signal, onProgress })
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS }).catch(() => {})
          await gateTakeover({ page, control, signal, onProgress })
        }
      } catch { /* popup recovery is best-effort; loop re-observes */ }
    })()
  })
  // Native dialogs (alert/confirm/beforeunload) must never hang the loop.
  page.on?.('dialog', (dialog) => { void dialog.dismiss().catch(() => {}) })
  await installEgressRouteGuard(context.route ? context : page, {
    resolveHost, maxRequestsPerNavigation: 500, maxRedirects: MAX_REDIRECTS,
    allowedMethods: ['GET', 'HEAD', 'POST'],
  })
  await guardWebSockets(context, resolveHost)
  page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS)
  let screencast = null
  if (framePublisher) {
    screencast = await startBizBrowserScreencast(page, framePublisher, () => {}).catch(() => null)
  }
  const abortSession = () => {
    // Hard interrupt: closing the page stops goto/evaluate/type now,
    // not at the 15s navigation timeout.
    void page.close().catch(() => {})
    void context.close().catch(() => {})
  }
  if (signal?.aborted) abortSession()
  else signal?.addEventListener?.('abort', abortSession, { once: true })
  const navigate = async (url, { contentWaitMs = BIZ_BROWSER_CONTENT_WAIT_MS } = {}) => {
    throwIfStopped(signal, control)
    await gateTakeover({ page, control, signal, onProgress })
    await raceCancellation(() => assertPublicHttpsUrl(url, resolveHost), signal, control)
    throwIfStopped(signal, control)
    const snapshot0 = takeoverSnapshot(control)
    try {
      await raceCancellation(
        () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS }),
        signal, control,
      )
    } catch (error) {
      if (control?.mode === 'takeover' && !control.stopped && !signal?.aborted) {
        await gateTakeover({ page, control, signal, onProgress })
        let host = ''; let targetHost = ''
        try { host = new URL(page.url()).hostname; targetHost = new URL(url).hostname } catch {}
        if (host !== targetHost) {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
        }
      } else throw error
    }
    if (takeoverHappenedSince(control, snapshot0) || control?.mode === 'takeover') {
      await gateTakeover({ page, control, signal, onProgress })
      let host = ''; let targetHost = ''
      try { host = new URL(page.url()).hostname; targetHost = new URL(url).hostname } catch {}
      if (host && targetHost && host !== targetHost && !control?.stopped) {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
        await gateTakeover({ page, control, signal, onProgress })
      }
    }
    throwIfStopped(signal, control)
    await assertPublicHttpsUrl(page.url(), resolveHost)
    // Render wait before anyone observes/classifies this page.
    return waitForPageContent(page, { timeoutMs: contentWaitMs, signal, control, onProgress })
  }
  try {
    await navigate(startUrl, { contentWaitMs: startContentWaitMs })
  } catch (error) {
    await screencast?.stop().catch(() => {})
    await context.close().catch(() => {})
    await browser?.close().catch(() => {})
    releaseQueueLease()
    throw error
  }
  let closed = false
  return {
    page,
    navigate,
    async screenshot() {
      throwIfStopped(signal, control)
      await gateTakeover({ page, control, signal, onProgress })
      const shot = await raceCancellation(() => captureSmallScreenshot(page), signal, control)
      if (await gateTakeover({ page, control, signal, onProgress })) {
        return raceCancellation(() => captureSmallScreenshot(page), signal, control)
      }
      return shot
    },
    async close() {
      if (closed) return
      closed = true
      signal?.removeEventListener?.('abort', abortSession)
      await screencast?.stop().catch(() => {})
      await context.close().catch(() => {})
      await browser?.close().catch(() => {})
      releaseQueueLease()
    },
  }
}

export async function showBizCursor(page, x, y, { pulse = false } = {}) {
  if (typeof page?.evaluate !== 'function') return
  await page.evaluate(({ x: cursorX, y: cursorY, pulse: doPulse }) => {
    let cursor = document.getElementById('__biz_live_cursor')
    if (!cursor) {
      cursor = document.createElement('div')
      cursor.id = '__biz_live_cursor'
      cursor.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2 L20 12 L12.5 13.5 L9 21 Z" fill="#10b981" stroke="#fff" stroke-width="1.6"/></svg><span style="position:absolute;left:16px;top:16px;background:#10b981;color:#04120b;font:700 10px system-ui;padding:1px 5px;border-radius:99px">Biz</span>'
      cursor.style.cssText = 'position:fixed;z-index:2147483647;width:26px;height:26px;pointer-events:none;filter:drop-shadow(0 2px 6px rgba(0,0,0,.55));transition:left 480ms cubic-bezier(.3,.7,.3,1),top 480ms cubic-bezier(.3,.7,.3,1);left:40px;top:40px;'
      document.body?.appendChild(cursor)
    }
    cursor.style.left = `${cursorX}px`
    cursor.style.top = `${cursorY}px`
    if (doPulse) {
      const ring = document.createElement('div')
      ring.style.cssText = `position:fixed;z-index:2147483646;left:${cursorX}px;top:${cursorY}px;width:14px;height:14px;border:3px solid #10b981;border-radius:9999px;pointer-events:none;transform:translate(-50%,-50%);transition:all 450ms ease-out;opacity:1;`
      document.body?.appendChild(ring)
      requestAnimationFrame(() => { ring.style.width = '52px'; ring.style.height = '52px'; ring.style.opacity = '0' })
      setTimeout(() => ring.remove(), 520)
    }
  }, { x, y, pulse })
}

export async function getBizBrowserSessionPreview(userId) {
  const session = sessionsByUser.get(userId)
  if (!session) {
    throw new Error('No active Biz Browser page is available for this account. Open a public website first.')
  }
  if (!session.latestScreenshot) return null
  return `data:image/jpeg;base64,${session.latestScreenshot.toString('base64')}`
}

export async function closeBizBrowserSession(userId) {
  const session = sessionsByUser.get(userId)
  if (!session) return
  if (session.busy) throw new Error('Biz Browser is still handling an action on the current page.')
  await session.close()
}

async function moveMouseToLocator(page, locator) {
  if (typeof locator?.scrollIntoViewIfNeeded === 'function') {
    await locator.scrollIntoViewIfNeeded({ timeout: 3_000 }).catch(() => {})
  }
  if (typeof page?.mouse?.move !== 'function' || typeof locator?.boundingBox !== 'function') return
  const box = await locator.boundingBox().catch(() => null)
  if (!box) return
  const targetX = Math.round(box.x + box.width / 2)
  const targetY = Math.round(box.y + box.height / 2)
  await page.mouse.move(targetX, targetY, { steps: 12 }).catch(() => {})
  if (typeof page.evaluate === 'function') {
    await page.evaluate(({ x, y }) => {
      let cursor = document.getElementById('__biz_live_cursor')
      if (!cursor) {
        cursor = document.createElement('div')
        cursor.id = '__biz_live_cursor'
        cursor.style.cssText = 'position:fixed;z-index:2147483647;width:14px;height:14px;border-radius:9999px;background:#10b981;border:2px solid #fff;box-shadow:0 0 12px rgba(16,185,129,0.85);pointer-events:none;transform:translate(-50%,-50%);transition:left 120ms ease,top 120ms ease;'
        document.body?.appendChild(cursor)
      }
      cursor.style.left = `${x}px`
      cursor.style.top = `${y}px`
    }, { x: targetX, y: targetY }).catch(() => {})
  }
}

async function clickVisibleControl(page, target, { control = null, signal = null, onProgress = async () => {} } = {}) {
  const gate = () => gateTakeover({ page, control, signal, onProgress })
  const matches = []
  for (const role of ['button', 'link', 'menuitem', 'tab']) {
    const locator = page.getByRole(role, { name: target })
    const count = await locator.count()
    for (let index = 0; index < count; index += 1) {
      const item = locator.nth(index)
      if (await item.isVisible()) matches.push({ role, item })
    }
  }
  if (matches.length === 0) {
    throw new Error(`Biz Browser could not find a visible button or link named "${target}".`)
  }
  if (matches.length > 1) {
    throw new Error(`Biz Browser found multiple visible controls named "${target}". Use a more specific label.`)
  }
  await gate()
  await moveMouseToLocator(page, matches[0].item)
  await gate()
  throwIfStopped(signal, control)
  await matches[0].item.click({ timeout: 5_000 })
  await gate()
}

async function typeIntoLocator(page, locator, text, { control = null, signal = null, onProgress = async () => {} } = {}) {
  const gate = () => gateTakeover({ page, control, signal, onProgress })
  await gate()
  await moveMouseToLocator(page, locator)
  await gate()
  if (typeof locator.pressSequentially === 'function') {
    await locator.click({ timeout: 5_000 }).catch(() => {})
    await gate()
    await locator.fill('', { timeout: 5_000 }).catch(() => {})
    // Chunked typing with takeover checkpoints between chunks.
    const chunkSize = control ? 4 : Math.max(text.length, 1)
    for (let offset = 0; offset < text.length; offset += chunkSize) {
      await gate()
      throwIfStopped(signal, control)
      await locator.pressSequentially(text.slice(offset, offset + chunkSize), { delay: 25, timeout: 10_000 })
    }
    await gate()
    return
  }
  await gate()
  await locator.fill(text, { timeout: 5_000 })
  await gate()
}

async function fillVisibleField(page, target, text, options = {}) {
  const byLabel = page.getByLabel(target)
  const labelCount = await byLabel.count()
  if (labelCount > 1) throw new Error(`Biz Browser found multiple fields labeled "${target}". Use a more specific label.`)
  if (labelCount === 1 && await byLabel.isVisible()) {
    await typeIntoLocator(page, byLabel, text, options)
    return
  }
  const byPlaceholder = page.getByPlaceholder(target)
  const placeholderCount = await byPlaceholder.count()
  if (placeholderCount > 1) throw new Error(`Biz Browser found multiple fields with placeholder "${target}". Use a more specific label.`)
  if (placeholderCount === 1 && await byPlaceholder.isVisible()) {
    await typeIntoLocator(page, byPlaceholder, text, options)
    return
  }
  throw new Error(`Biz Browser could not find a visible field labeled or placeholdered "${target}".`)
}

function isValidActionText(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200
}

function selectSearchResult(topic, results) {
  const candidates = (Array.isArray(results) ? results : [])
    .filter((item) => typeof item?.url === 'string')
    .map((item) => {
      let parsedUrl
      try {
        parsedUrl = new URL(item.url)
      } catch {
        return null
      }
      const queryTokens = getSiteTokens(topic)
      const titleTokens = getSiteTokens(item.title || '')
      const hostTokens = getSiteTokens(parsedUrl.hostname.replace(/^www\./i, ''))
      const score = queryTokens.reduce((total, token) =>
        total + (titleTokens.includes(token) || hostTokens.includes(token) ? 1 : 0), 0)
      return { item, score, hostname: parsedUrl.hostname }
    })
    .filter(Boolean)
  if (!candidates.length) return null
  const bestScore = Math.max(...candidates.map(({ score }) => score))
  const bestMatches = candidates.filter(({ score }) => score === bestScore)
  if (bestScore === 0 || bestMatches.length !== 1) {
    const suggestions = candidates.slice(0, 3)
      .map(({ item, hostname }) => `${item.title || hostname} (${hostname})`)
    throw new Error(`Biz Browser could not identify one exact site for "${topic}". Possible matches: ${suggestions.join('; ')}. Please provide the website URL or choose a specific name.`)
  }
  return bestMatches[0].item
}

export function selectBizBrowserSearchResult(topic, results) {
  return selectSearchResult(topic, results)
}

function getSiteTokens(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/https?:\/\//g, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token && !['open', 'visit', 'go', 'to', 'the', 'www', 'com', 'org', 'net', 'ai', 'app', 'site', 'website'].includes(token))
}

function getPageTitle(page, fallback) {
  if (typeof page.title !== 'function') return fallback
  // Navigation can destroy the execution context mid-read; that is a
  // render race to retry past, never a browse failure.
  return Promise.resolve()
    .then(() => page.title())
    .then((title) => String(title || '').trim() || fallback)
    .catch(() => fallback)
}

// Registrable site label: en.wikipedia.org -> wikipedia, www.youtube.com
// -> youtube. The old first-label check demanded "en" in the title.
export function expectedSiteLabel(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean)
  if (parts.length <= 2) return parts[0] || ''
  return parts[parts.length - 2]
}
export function titleMatchesSite(title, host) {
  const label = expectedSiteLabel(host)
  const t = String(title || '').toLowerCase()
  if (!label || !t) return false
  // Host is verified separately; hostname-as-title passes here and is
  // caught by isBlankInterstitial when there is no readable content.
  return t.includes(label)
}
// Blank/consent interstitial: matching host, generic/hostname title,
// essentially no readable text. Must never be reported ready.
export function isBlankInterstitial({ title, text, url } = {}) {
  return classifyInterstitial({ title, text, url }) !== null
}
// Most relevant fallback result to re-verify live: exact channel/title
// match for the query wins, else the first real result.
export function pickFallbackResult(results, topic = '') {
  const list = (Array.isArray(results) ? results : []).filter((item) => item?.url)
  if (!list.length) return null
  const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const query = norm(String(topic).replace(/^(?:open|search|find)\s+/i, ''))
  return list.find((item) => item.kind === 'channel' && norm(item.title) === query) ||
    list.find((item) => query && norm(item.title) === query) ||
    list[0]
}

async function dismissGenericConsent(page) {
  if (typeof page.getByRole !== 'function') return
  // Reject first, never Accept/Agree: accepting consent in a persistent
  // profile is a stored choice the owner never approved (agent lane
  // pauses accept for approval; browse lane has no approval channel).
  for (const name of [/reject all/i, /reject/i, /decline/i, /no thanks/i, /not now/i, /close/i, /dismiss/i]) {
    const btn = page.getByRole('button', { name })
    if (btn && typeof btn.first === 'function') {
      const first = btn.first()
      if (first && typeof first.click === 'function') {
        await first.click({ timeout: 1_500 })
        return
      }
    }
  }
}

function matchesExpectedHost(urlValue, expectedHost) {
  const expected = String(expectedHost || '').toLowerCase().replace(/^www\./, '')
  let actualHost
  try {
    actualHost = new URL(urlValue).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return false
  }
  return actualHost === expected || actualHost.endsWith(`.${expected}`)
}

export async function searchDuckDuckGo(topic, {
  signal,
  resolveHost = lookup,
  fetchImpl = globalThis.fetch,
} = {}) {
  topic = normalizeWebSearchQuery(topic)
  if (typeof fetchImpl !== 'function') throw new Error('DuckDuckGo search is unavailable in this runtime.')
  const searchUrl = new URL('https://html.duckduckgo.com/html/')
  searchUrl.searchParams.set('q', topic)
  await assertPublicHttpsUrl(searchUrl.href, resolveHost)

  let response
  let requestUrl = searchUrl
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    response = await fetchImpl(requestUrl.href, {
      headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0 (compatible; BizBrowser/1.0)' },
      redirect: 'manual',
      signal,
    })
    if (response.status < 300 || response.status >= 400) break
    const location = response.headers.get('location')
    if (!location || redirects === 3) throw new Error('DuckDuckGo search redirected too many times.')
    requestUrl = new URL(location, requestUrl)
    await assertPublicHttpsUrl(requestUrl.href, resolveHost)
  }
  if (!response?.ok) throw new Error(`DuckDuckGo search returned HTTP ${response?.status || 'unknown'}.`)
  const html = await response.text()
  if (html.length > 2_000_000) throw new Error('DuckDuckGo search response exceeded the size limit.')
  // DuckDuckGo serves its bot/anomaly challenge with HTTP 202 and no results.
  // That is a blocked road, not an empty result set — fail honestly so callers
  // try the next road instead of reporting "no results".
  if (response.status === 202 || /anomaly|captcha|bots use duckduckgo|complete the following challenge/i.test(html)) {
    throw new Error('DuckDuckGo search was challenged (bot/anomaly check) and returned no results.')
  }
  return { results: filterWebSearchResults(parseDuckDuckGoResults(html), topic, 10), provider: 'duckduckgo' }
}


// Alternate search roads for when DuckDuckGo challenges the search
// (Task 9: "Guardian international" died there). A challenged search
// engine is one blocked road — Bing, then DuckDuckGo Lite, then
// verified direct-domain navigation still remain.
async function fetchSearchHtml(url, { signal, resolveHost, fetchImpl, label }) {
  if (typeof fetchImpl !== 'function') throw new Error(`${label} search is unavailable in this runtime.`)
  let requestUrl = new URL(url)
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    await assertPublicHttpsUrl(requestUrl.href, resolveHost)
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    const timeout = AbortSignal.timeout(10_000)
    const response = await fetchImpl(requestUrl.href, {
      headers: {
        accept: 'text/html',
        'accept-language': 'en-US,en;q=0.9',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      },
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || redirects === 3) throw new Error(`${label} search redirected too many times.`)
      requestUrl = new URL(location, requestUrl)
      continue
    }
    if (!response.ok) throw new Error(`${label} search returned HTTP ${response.status}.`)
    const html = await response.text()
    if (html.length > 2_000_000) throw new Error(`${label} search response exceeded the size limit.`)
    return html
  }
  throw new Error(`${label} search failed.`)
}

function decodeBingRedirect(href) {
  try {
    const url = new URL(decodeSearchHtml(href), 'https://www.bing.com')
    if (url.hostname.endsWith('bing.com') && url.pathname.startsWith('/ck/')) {
      const encoded = url.searchParams.get('u') || ''
      const payload = encoded.startsWith('a1') ? encoded.slice(2) : encoded
      const decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
      return new URL(decoded)
    }
    return url
  } catch {
    return null
  }
}

const SEARCH_NAV_TITLE = /^(?:all|web|videos?|images?|news|maps?|shopping|more|search|settings|sign in|log in|privacy|terms|about|advertise|business|next|previous|related searches)$/i
function searchCardTitle(raw) {
  return decodeSearchHtml(String(raw || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}
export function parseBingResults(html) {
  const results = []; const seen = new Set()
  // Organic cards only: li.b_algo > h2 > a. Scope-bar/nav anchors
  // (Videos/Images/News) are outside b_algo and never enter.
  const cards = String(html || '').match(/<li\b[^>]*\bclass\s*=\s*(["'])[^"']*\bb_algo\b[^"']*\1[^>]*>[\s\S]*?(?=<li\b[^>]*\bclass\s*=\s*(["'])[^"']*\bb_algo\b|<\/ol>|$)/gi) || []
  for (const card of cards) {
    const match = /<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(card)
    if (!match) continue
    const href = match[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2]
    if (!href) continue
    const url = decodeBingRedirect(href)
    if (!url || url.protocol !== 'https:' || url.username || url.password) continue
    if (/(^|\.)bing\.com$/i.test(url.hostname)) continue
    const title = searchCardTitle(match[2])
    if (!title || SEARCH_NAV_TITLE.test(title) || seen.has(title.toLowerCase())) continue
    seen.add(title.toLowerCase())
    const snippet = searchCardTitle(/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(card)?.[1] || '')
    results.push({ title, url: url.href, snippet })
    if (results.length >= 10) break
  }
  return results
}

export function parseDuckDuckGoLiteResults(html) {
  const results = []; const seen = new Set()
  for (const match of String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const className = match[1].match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || ''
    if (!className.split(/\s+/).includes('result-link')) continue
    const href = match[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2]
    if (!href) continue
    let url
    try {
      url = new URL(decodeSearchHtml(href), 'https://lite.duckduckgo.com')
      if (url.hostname.endsWith('duckduckgo.com')) {
        const destination = url.searchParams.get('uddg')
        if (!destination) continue
        url = new URL(destination)
      }
    } catch { continue }
    if (url.protocol !== 'https:' || url.username || url.password) continue
    const title = searchCardTitle(match[2])
    if (!title || SEARCH_NAV_TITLE.test(title) || seen.has(title.toLowerCase())) continue
    seen.add(title.toLowerCase())
    results.push({ title, url: url.href, snippet: '' })
    if (results.length >= 10) break
  }
  return results
}

export async function searchAlternateWeb(topic, {
  signal,
  resolveHost = lookup,
  fetchImpl = globalThis.fetch,
  minResults = 1,
  existingResults = [],
} = {}) {
  topic = normalizeWebSearchQuery(topic)
  const roads = []
  // Count recovery: Bing alone returning some-but-too-few organic
  // titles does not end the search — DuckDuckGo Lite results merge
  // in (deduped) until minResults is met or both roads are partial.
  let merged = mergeWebSearchResults([], existingResults, 10, topic)
  const providers = []
  const bingUrl = new URL('https://www.bing.com/search')
  bingUrl.searchParams.set('q', topic)
  try {
    const html = await fetchSearchHtml(bingUrl.href, { signal, resolveHost, fetchImpl, label: 'Bing' })
    if (/captcha|verify (?:that )?you are (?:not a robot|human)|unusual traffic/i.test(html.slice(0, 20_000))) {
      throw new Error('Bing search was challenged and returned no results.')
    }
    const results = parseBingResults(html)
    if (results.length) {
      merged = mergeWebSearchResults(merged, results, 10, topic)
      providers.push('bing')
      if (merged.length >= minResults) return { results: merged, provider: providers.join('+'), partial: merged.length < minResults }
    } else roads.push('Bing returned no usable results')
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error
    roads.push(error.message)
  }
  const liteUrl = new URL('https://lite.duckduckgo.com/lite/')
  liteUrl.searchParams.set('q', topic)
  try {
    const html = await fetchSearchHtml(liteUrl.href, { signal, resolveHost, fetchImpl, label: 'DuckDuckGo Lite' })
    if (/anomaly|captcha|bots use duckduckgo|complete the following challenge/i.test(html)) {
      throw new Error('DuckDuckGo Lite search was challenged and returned no results.')
    }
    const results = parseDuckDuckGoLiteResults(html)
    if (results.length) {
      merged = mergeWebSearchResults(merged, results, 10, topic)
      providers.push('duckduckgo-lite')
    } else roads.push('DuckDuckGo Lite returned no usable results')
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error
    roads.push(error.message)
  }
  if (merged.length) {
    return { results: merged, provider: providers.join('+') || 'alternate', partial: merged.length < minResults, roads }
  }
  throw new Error(`Alternate search roads failed: ${roads.join('; ')}`)
}

/**
 * Direct-navigation fallback for a site NAME: probe candidate domains
 * (guarded, redirect-checked) and accept only a page that actually
 * carries the site's name — never a parked or unrelated domain.
 */
export async function probeDirectSiteCandidates(topic, {
  signal,
  resolveHost = lookup,
  fetchImpl = globalThis.fetch,
  corroboratingUrls = [],
} = {}) {
  if (typeof fetchImpl !== 'function') return null
  // A single-word name is brand-ambiguous (many companies share one
  // word): direct-domain probing needs search corroboration of the
  // host, otherwise Biz could verify-open the wrong company.
  const tokens = String(topic || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const corroboratedHosts = new Set((corroboratingUrls || []).map((value) => {
    try { return new URL(value).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
  }).filter(Boolean))
  const candidates = candidateDirectUrls(topic).filter((candidate) => {
    if (tokens.length > 1) return true
    try {
      const host = new URL(candidate).hostname.toLowerCase().replace(/^www\./, '')
      return corroboratedHosts.has(host)
    } catch { return false }
  })
  if (!candidates.length) return null
  for (const candidate of candidates) {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    try {
      let requestUrl = new URL(candidate)
      let response = null
      for (let redirects = 0; redirects <= 3; redirects += 1) {
        await assertPublicHttpsUrl(requestUrl.href, resolveHost)
        const timeout = AbortSignal.timeout(6_000)
        response = await fetchImpl(requestUrl.href, {
          headers: {
            accept: 'text/html',
            'accept-language': 'en-US,en;q=0.9',
            'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
          },
          redirect: 'manual',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          if (!location || redirects === 3) break
          requestUrl = new URL(location, requestUrl)
          continue
        }
        break
      }
      if (!response || response.status === 404 || response.status >= 500) continue
      const html = await response.text().catch(() => '')
      if (html.length > 2_000_000) continue
      const title = decodeSearchHtml(
        /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/<[^>]*>/g, ' ') || '',
      ).replace(/\s+/g, ' ').trim()
      const text = decodeSearchHtml(html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ').trim()
      if (pageMatchesSiteName(topic, { title, url: requestUrl.href, text })) {
        return { title: title || topic, url: requestUrl.href, snippet: '' }
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      // Candidate did not resolve/verify; try the next domain shape.
    }
  }
  return null
}

export function normalizeBizBrowserUrl(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  const explicit = raw.match(/https:\/\/[^\s<>"']+/i)
  let candidate = explicit?.[0] || raw
  if (!explicit) {
    candidate = candidate.replace(/^(?:please\s+)?(?:(?:open|go\s+to|visit|browse|navigate\s+to)\s+)/i, '')
  }
  candidate = candidate.replace(/[),.!?;]+$/g, '')
  try {
    if (/^https:\/\//i.test(candidate)) return new URL(candidate).href
    if (/^(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[^\s]*)?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i.test(candidate)) {
      return new URL(`https://${candidate}`).href
    }
    return null
  } catch {
    return null
  }
}

function parseDuckDuckGoResults(html) {
  const results = []
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attributes = match[1]
    const className = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || ''
    if (!className.split(/\s+/).includes('result__a')) continue
    const href = attributes.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2]
    if (!href) continue

    let url
    try {
      url = new URL(decodeSearchHtml(href), 'https://html.duckduckgo.com')
      if (url.hostname.endsWith('duckduckgo.com') && url.pathname === '/l/') {
        const destination = url.searchParams.get('uddg')
        if (!destination) continue
        url = new URL(destination)
      }
    } catch {
      continue
    }
    if (url.protocol !== 'https:' || url.username || url.password) continue
    const title = decodeSearchHtml(match[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
    if (!title || SEARCH_NAV_TITLE.test(title) || results.some((r) => r.title.toLowerCase() === title.toLowerCase())) continue
    results.push({ title, url: url.href, snippet: '' })
    if (results.length >= 10) break
  }
  return results
}

function decodeSearchHtml(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function createLastResortSearchResult(topic) {
  const url = new URL('https://www.google.com/search')
  url.searchParams.set('q', topic)
  return { title: 'Google search results', url: url.href }
}

export async function startBizBrowserScreencast(page, framePublisher, onFailure = () => {}, {
  heartbeatMs = 900,
} = {}) {
  const context = page.context()
  if (typeof context?.newCDPSession !== 'function') {
    throw new Error('Chromium does not support Biz Browser live video streaming.')
  }
  const session = await context.newCDPSession(page)
  let stopped = false
  let reportedFailure = false
  let lastFrameAt = Date.now()
  let heartbeatInFlight = false
  const publish = (frame) => {
    lastFrameAt = Date.now()
    if (!framePublisher.sendFrame(frame) && !reportedFailure) {
      reportedFailure = true
      void Promise.resolve(onFailure(new Error('The live video stream disconnected.'))).catch(() => {})
    }
  }
  const onFrame = ({ data, sessionId }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    if (stopped || typeof data !== 'string') return
    const frame = Buffer.from(data, 'base64')
    if (!frame.length || frame.length > MAX_FRAME_BYTES) return
    publish(frame)
  }
  session.on('Page.screencastFrame', onFrame)
  try {
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 48,
      maxWidth: BIZ_BROWSER_VIEWPORT.width,
      maxHeight: BIZ_BROWSER_VIEWPORT.height,
      everyNthFrame: 1,
    })
  } catch (error) {
    session.removeListener('Page.screencastFrame', onFrame)
    await session.detach().catch(() => {})
    throw error
  }
  // Heartbeat: CDP screencast only emits on repaint. A static results
  // page (or a fast saved-recipe replay between steps) would starve
  // the viewer, whose no-frame fallback then flickered over the page.
  // If no frame has flowed for heartbeatMs, publish a fresh screenshot
  // of the same page so the live view always shows real current frames.
  const heartbeat = heartbeatMs > 0 && typeof page.screenshot === 'function'
    ? setInterval(() => {
        if (stopped || heartbeatInFlight) return
        if (Date.now() - lastFrameAt < heartbeatMs) return
        heartbeatInFlight = true
        page.screenshot({ type: 'jpeg', quality: 48, timeout: 5_000 })
          .then((frame) => {
            if (!stopped && frame?.length && frame.length <= MAX_FRAME_BYTES) publish(frame)
          })
          .catch(() => {})
          .finally(() => { heartbeatInFlight = false })
      }, Math.min(heartbeatMs, 450))
    : null
  heartbeat?.unref?.()
  return {
    async stop() {
      if (stopped) return
      stopped = true
      if (heartbeat) clearInterval(heartbeat)
      session.removeListener('Page.screencastFrame', onFrame)
      await session.send('Page.stopScreencast').catch(() => {})
      await session.detach().catch(() => {})
    },
  }
}

export async function captureBizBrowserPreview(launchBrowser = launchBizChromium) {
  return runQueuedBrowserTask(async () => {
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage(bizBrowserContextOptions())
    const screenshot = await captureSmallScreenshot(page)
    return `data:image/jpeg;base64,${screenshot.toString('base64')}`
  } finally {
    await browser.close().catch(() => {})
  }
  })
}

export async function captureSmallScreenshot(page) {
  // Never shrink the live viewport to fit the byte cap (that left the
  // retained session at 360px wide — the viewport-shrink bug). Capture
  // at the real viewport, then resize the IMAGE down the ladder.
  const originalViewport = typeof page.viewportSize === 'function' ? page.viewportSize() : null
  try {
    const source = await page.screenshot({ type: 'jpeg', quality: 70, timeout: 5_000 })
    if (source.length <= MAX_BIZ_BROWSER_SCREENSHOT_BYTES) return source
    let image = await Jimp.read(source)
    for (const width of [1280, 1024, 800, 640, 480, 360]) {
      const resized = image.bitmap.width > width ? image.clone().resize(width, Jimp.AUTO) : image.clone()
      for (const quality of [60, 45, 30, 20]) {
        const encoded = await resized.clone().quality(quality).getBufferAsync(Jimp.MIME_JPEG)
        if (encoded.length <= MAX_BIZ_BROWSER_SCREENSHOT_BYTES) return encoded
      }
    }
    throw new Error('Biz Browser could not reduce its screenshot below 32 KB.')
  } finally {
    // Defensive restore: if anything ever changed the viewport, put the
    // real one back so the live view and next actions keep 1280x800.
    if (originalViewport && typeof page.setViewportSize === 'function') {
      const current = typeof page.viewportSize === 'function' ? page.viewportSize() : null
      if (current && (current.width !== originalViewport.width || current.height !== originalViewport.height)) {
        await page.setViewportSize(originalViewport).catch(() => {})
      }
    }
  }
}

export function getFreeEvidence(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const evidence = lines.filter((line) =>
    /\b(?:free plan|free tier|free forever|free to use|free version|start free|free trial|no cost)\b/i.test(line) ||
    /\b(?:paid plans?|pricing starts|starts at \$|subscription required)\b/i.test(line) ||
    /(?:[$€£]\s?\d[\d,.]*(?:\s*(?:\/|per)\s*(?:month|year|mo|yr))?|\b\d[\d,.]*\s*(?:USD|EUR|GBP)\b)/i.test(line))
    .slice(0, 5)
    .map((line) => line.slice(0, 280))
  if (evidence.some((line) => /\b(?:free plan|free tier|free forever|free to use|free version|start free|free trial|no cost)\b/i.test(line))) {
    return { status: 'yes', evidence }
  }
  if (evidence.some((line) => /\b(?:paid plans?|pricing starts|starts at \$|subscription required)\b/i.test(line))) {
    return { status: 'no', evidence }
  }
  return { status: 'unclear', evidence }
}

function redactPageText(text) {
  return String(text || '')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?[^,\s"']+/gi, '$1=[redacted]')
}


export function getBizChromiumExecutablePath({
  chromium = playwrightChromium,
  env = process.env,
} = {}) {
  return env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || chromium.executablePath()
}

export async function launchBizChromium({
  chromium = playwrightChromium,
  env = process.env,
  reportError = log,
  inspectExecutable = inspectChromiumExecutable,
  findSystemExecutable = findInstalledChromiumExecutable,
  ensureProxy = ensureEgressProxy,
  contextOptions = {},
} = {}) {
  const launchOutput = []
  let executablePath = null
  const logger = {
    isEnabled: () => true,
    log: (name, severity, message, args = []) => {
      if (launchOutput.length >= 50) return
      const details = [message instanceof Error ? message.stack : String(message), ...args.map(String)]
      launchOutput.push(`${name} ${severity}: ${details.join(' ')}`.slice(0, 2_000))
    },
  }

  try {
    const overridePath = env.PLAYWRIGHT_CHROMIUM_PATH?.trim()
    executablePath = overridePath || chromium.executablePath()
    let useExplicitExecutable = Boolean(overridePath)
    let executableDiagnostics
    try {
      executableDiagnostics = await inspectExecutable(executablePath)
    } catch (bundledError) {
      if (overridePath) throw bundledError
      const systemExecutable = await findSystemExecutable()
      if (!systemExecutable) throw bundledError
      executablePath = systemExecutable
      useExplicitExecutable = true
      executableDiagnostics = await inspectExecutable(executablePath)
    }
    if (executableDiagnostics.stderr?.trim()) {
      launchOutput.push(`Chromium stderr: ${executableDiagnostics.stderr.trim()}`)
    }
    // Fail closed: no egress proxy, no launch (unless operator set
    // BIZ_BROWSER_EGRESS_PROXY=off). Chromium must never resolve or
    // dial targets itself — see egress-guard.js.
    const proxyAddress = await ensureProxy({ env })
    const launchArgs = [...bizBrowserLaunchArgs(env), ...egressProxyLaunchArgs(proxyAddress)]
    // Wrapper road (Chromium as bizbrowser): plain launch() temp
    // profile is in the app user's /tmp and SingletonLock fails.
    // Use a unique ephemeral profile under the browser root and
    // remove it on close; facade keeps the browser-shaped API.
    const ephemeralDir = resolveEphemeralBizBrowserProfileDir({ env })
    if (ephemeralDir && typeof chromium.launchPersistentContext === 'function') {
      await ensureBizBrowserProfileDir(ephemeralDir, { env })
      let context
      try {
        context = await chromium.launchPersistentContext(ephemeralDir, {
          ...(useExplicitExecutable ? { executablePath } : {}),
          headless: true,
          args: launchArgs,
          logger,
          ...contextOptions,
        })
      } catch (error) {
        await removeEphemeralBizBrowserProfileDir(ephemeralDir, { env }).catch(() => {})
        throw error
      }
      const realBrowser = context.browser?.() || null
      let closed = false
      const facade = {
        version: () => realBrowser?.version?.() || null,
        newContext: async () => context,
        newPage: (...args) => context.newPage(...args),
        contexts: () => [context],
        close: async () => {
          if (closed) return
          closed = true
          try { await context.close() } catch { /* already closed */ }
          try { await realBrowser?.close() } catch { /* already closed */ }
          await removeEphemeralBizBrowserProfileDir(ephemeralDir, { env }).catch(() => {})
        },
      }
      return facade
    }
    return await chromium.launch({
      ...(useExplicitExecutable ? { executablePath } : {}),
      headless: true,
      args: launchArgs,
      logger,
    })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    const chromiumOutput = [
      stderr ? `Chromium stderr: ${stderr}` : '',
      ...launchOutput,
    ].filter(Boolean).join('\n')
    const message = error instanceof Error ? error.message : String(error)
    reportError('error', 'biz_browser.chromium_launch_failed', {
      executablePath,
      error: error instanceof Error ? error.stack || message : message,
      chromiumOutput: chromiumOutput || undefined,
    })
    throw new Error(plainBrowserLaunchError(error), { cause: error })
  }
}

export async function launchBizPersistentContext(profileDir, contextOptions = {}, {
  chromium = playwrightChromium,
  env = process.env,
  ensureProxy = ensureEgressProxy,
} = {}) {
  const overridePath = env.PLAYWRIGHT_CHROMIUM_PATH?.trim()
  await ensureBizBrowserProfileDir(profileDir)
  const proxyAddress = await ensureProxy({ env })
  try {
    return await chromium.launchPersistentContext(profileDir, {
    ...(overridePath ? { executablePath: overridePath } : {}),
    headless: true,
      args: [...bizBrowserLaunchArgs(env), ...egressProxyLaunchArgs(proxyAddress)],
      ...contextOptions,
    })
  } catch (error) {
    log('error', 'biz_browser.persistent_launch_failed', {
      error: String(error?.stack || error?.message || error).slice(0, 1000),
    })
    throw new Error(plainBrowserLaunchError(error), { cause: error })
  }
}

async function findInstalledChromiumExecutable() {
  const candidates = process.platform === 'win32'
    ? [
        `${process.env.PROGRAMFILES || 'C:\\Program Files'}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env.LOCALAPPDATA || ''}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env.PROGRAMFILES || 'C:\\Program Files'}\\Microsoft\\Edge\\Application\\msedge.exe`,
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge']
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      await access(candidate)
      return candidate
    } catch {
      // Keep checking the known system browser locations.
    }
  }
  return null
}

async function inspectChromiumExecutable(executablePath) {
  const { stdout, stderr } = await execFileAsync(executablePath, ['--version'], {
    timeout: 5_000,
    maxBuffer: 16 * 1024,
    windowsHide: true,
  })
  return { stdout, stderr }
}

export async function getBizBrowserHealth({
  chromium = playwrightChromium,
  env = process.env,
  launchBrowser = launchBizChromium,
} = {}) {
  let executablePath = null
  let browser = null
  try {
    executablePath = getBizChromiumExecutablePath({ chromium, env })
    browser = await launchBrowser()
    await probeBizBrowserScreencast(browser)
    return {
      ok: true,
      executablePath,
      screencast: true,
      screencastActive: true,
      streamUrl: '/api/computer/live/:streamId?role=viewer&jobId=:jobId',
      frameUrl: '/api/computer/live/:streamId/frame?jobId=:jobId',
    }
  } catch (error) {
    return {
      ok: false,
      ...(executablePath ? { executablePath } : {}),
      screencast: false,
      screencastActive: false,
      streamUrl: '/api/computer/live/:streamId?role=viewer&jobId=:jobId',
      frameUrl: '/api/computer/live/:streamId/frame?jobId=:jobId',
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await browser?.close().catch(() => {})
  }
}

async function probeBizBrowserScreencast(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 240 } })
  const context = page.context()
  if (typeof context?.newCDPSession !== 'function') {
    throw new Error('Chromium does not support Biz Browser live video streaming.')
  }
  const session = await context.newCDPSession(page)
  let timeout
  const frame = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Chromium screencast probe timed out without a frame.')), 2_500)
    const onFrame = ({ data, sessionId }) => {
      void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.alloc(0)
      if (bytes.length > 0 && bytes.length <= MAX_FRAME_BYTES) {
        session.removeListener('Page.screencastFrame', onFrame)
        resolve()
      }
    }
    session.on('Page.screencastFrame', onFrame)
  })
  try {
    await page.setContent('<!doctype html><title>Biz Browser health</title><body>Live video probe</body>')
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 40,
      maxWidth: 320,
      maxHeight: 240,
      everyNthFrame: 1,
    })
    await frame
  } finally {
    clearTimeout(timeout)
    await session.send('Page.stopScreencast').catch(() => {})
    await session.detach().catch(() => {})
  }
}
