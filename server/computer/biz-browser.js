import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { access } from 'node:fs/promises'
import { chromium as playwrightChromium } from 'playwright-core'
import Jimp from 'jimp'
import { promisify } from 'node:util'
import { MAX_BIZ_BROWSER_FRAME_BYTES as MAX_FRAME_BYTES } from './biz-browser-stream.js'
import { log } from '../observability/logger.js'
import {
  bizBrowserLaunchArgs,
  createBrowserTaskQueue,
  ensureBizBrowserProfileDir,
  getBizBrowserLimits,
  resolveBizBrowserProfileDir,
} from './browser-runtime.js'
import {
  assertPublicHttpsUrl,
  egressProxyLaunchArgs,
  ensureEgressProxy,
  guardWebSockets,
  installEgressRouteGuard,
} from './egress-guard.js'
import {
  classifyInterstitial,
  interstitialFailureMessage,
  resolveInterstitialFallback,
} from './site-fallbacks.js'

export { assertPublicHttpsUrl, guardWebSockets } from './egress-guard.js'

export { bizBrowserLaunchArgs, getBizBrowserLimits, resolveBizBrowserProfileDir }

export const MAX_BIZ_BROWSER_SCREENSHOT_BYTES = 32 * 1024
export { MAX_BIZ_BROWSER_FRAME_BYTES } from './biz-browser-stream.js'
export const MAX_BIZ_BROWSER_TEXT_CHARS = 12_000
const MAX_PAGE_REQUESTS = 40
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
  fetchImpl = globalThis.fetch,
  interstitialFallback = resolveInterstitialFallback,
  liveSessionDurationMs,
  onLiveSessionRetained = () => {},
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
    })
  }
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
  const emitProgress = (progress) => onProgress({ ...streamProgress, ...progress })
  if (!normalizedTopic || normalizedTopic.length > 400) {
    throw new Error('Provide a topic of 1–400 characters to browse.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

  const directUrl = normalizeBizBrowserUrl(url || normalizedTopic)
  let result
  let steps
  if (directUrl) {
    result = { title: new URL(directUrl).hostname, url: directUrl }
    steps = [`Opening ${result.url}`]
  } else {
    await emitProgress({
      stage: 'biz_browser',
      message: `Searching for ${normalizedTopic}.`,
      steps: [`Searching for ${normalizedTopic}`],
    })
    if (typeof search === 'function') {
      let searchResult = null
      try {
        searchResult = await search(normalizedTopic, signal)
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
      if (searchResult?.results?.length) result = selectSearchResult(normalizedTopic, searchResult.results)
    }

    if (!result) {
      await emitProgress({
        stage: 'biz_browser',
        message: 'Web search unavailable; trying DuckDuckGo.',
        steps: [`Searching DuckDuckGo for ${normalizedTopic}`],
      })
      let searchResult = null
      try {
        searchResult = await fallbackSearch(normalizedTopic, { signal, resolveHost })
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
      if (searchResult?.results?.length) result = selectSearchResult(normalizedTopic, searchResult.results)
    }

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
    const profileDir = resolveBizBrowserProfileDir(userId, { profileRoot })
    const contextOptions = {
      viewport: { width: 800, height: 600 },
      javaScriptEnabled: false,
      acceptDownloads: false,
      serviceWorkers: 'block',
    }
    if (profileDir && (launchPersistentContext || !launchBrowser)) {
      context = await (launchPersistentContext || launchBizPersistentContext)(profileDir, contextOptions)
      browser = context.browser?.() || { close: async () => {} }
    } else {
      browser = await (launchBrowser || launchBizChromium)()
      context = await browser.newContext(contextOptions)
    }
    // Cap pages per context so popups/extra tabs cannot grow memory.
    context.on?.('page', (extraPage) => {
      if ((context.pages?.().length || 0) > limits.maxPages) {
        void extraPage.close().catch(() => {})
      }
    })
    try {
      const page = await context.newPage()
      await installEgressRouteGuard(context.route ? context : page, {
        resolveHost, maxRequests: MAX_PAGE_REQUESTS, maxRedirects: MAX_REDIRECTS,
        allowedMethods: ['GET', 'HEAD'],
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
        await page.goto(result.url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
        if (typeof page.waitForLoadState === 'function') {
          try {
            await page.waitForLoadState('networkidle', { timeout: 5_000 })
          } catch (error) {
            if (signal?.aborted) throw signal.reason || error
          }
        }
        if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
        if (typeof page.waitForTimeout === 'function') await page.waitForTimeout(2_000)
        else await new Promise((resolve) => setTimeout(resolve, 2_000))
        if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
        let finalUrl = page.url()
        await assertPublicHttpsUrl(finalUrl, resolveHost)
        const expectedHost = new URL(result.url).hostname
        let pageTitle = await getPageTitle(page, result.title || finalUrl)
        const matchesExpected = matchesExpectedHost(finalUrl, expectedHost) &&
          (!directUrl || titleMatchesSite(pageTitle, expectedHost))
        if (directUrl && !matchesExpected) {
          await emitProgress({
            stage: 'biz_browser',
            message: `The page resolved to ${new URL(finalUrl).hostname}, not ${expectedHost}; wrong site, fixing.`,
            current_url: finalUrl,
            steps,
          })
          await page.goto(directUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
          if (typeof page.waitForLoadState === 'function') {
            try {
              await page.waitForLoadState('networkidle', { timeout: 5_000 })
            } catch (error) {
              if (signal?.aborted) throw signal.reason || error
            }
          }
          finalUrl = page.url()
          await assertPublicHttpsUrl(finalUrl, resolveHost)
          pageTitle = await getPageTitle(page, result.title || finalUrl)
          if (!matchesExpectedHost(finalUrl, expectedHost)) {
            throw new Error(`Biz Browser could not verify ${expectedHost}: the page URL or title did not match the requested site.`)
          }
          // Host matches but title does not (consent/bot interstitial
          // titles like "Before you continue"): do not dead-end here.
          // The interstitial ladder below reads the text, dismisses
          // consent reject-first, or takes a fallback road; a non-wall
          // title mismatch still fails verification after the read.
        } else if (!matchesExpectedHost(finalUrl, expectedHost)) {
          throw new Error(`Biz Browser refused to open a search result that redirected from ${expectedHost} to ${new URL(finalUrl).hostname}.`)
        }
        latestScreenshot = await captureSmallScreenshot(page)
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
        const text = await page.locator('body').innerText({ timeout: 5_000 }).catch((error) => {
          if (signal?.aborted) throw signal.reason || error
          throw new Error(`Could not read the public page: ${error.message}`)
        })
        let boundedText = redactPageText(text).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
        let fallback = null
        let wall = classifyInterstitial({ title: pageTitle, text: boundedText, url: finalUrl })
        if (!wall && directUrl && !titleMatchesSite(pageTitle, expectedHost)) {
          throw new Error(`Biz Browser could not verify ${expectedHost}: the page URL or title did not match the requested site.`)
        }
        if (wall) {
          // Host matched but no real content (blank/consent/bot/login
          // interstitial, e.g. YouTube www title + 0 chars): never call
          // that ready. Road ladder: reject-first consent dismissal,
          // re-read, then site-native/search fallback roads, then an
          // honest failure naming every road tried.
          steps.push(`Page hit a ${wall.kind} interstitial; dismissing consent (reject first) and re-reading`)
          await dismissGenericConsent(page).catch(() => {})
          if (typeof page.waitForTimeout === 'function') await page.waitForTimeout(3_000).catch(() => {})
          finalUrl = page.url()
          await assertPublicHttpsUrl(finalUrl, resolveHost)
          const retryText = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '')
          boundedText = redactPageText(retryText).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
          pageTitle = await getPageTitle(page, pageTitle)
          wall = classifyInterstitial({ title: pageTitle, text: boundedText, url: finalUrl })
          if (wall) {
            steps.push(`Still ${wall.kind}; trying fallback roads`)
            await emitProgress({
              stage: 'biz_browser',
              message: `The page ${wall.kind === 'blank' ? 'stayed blank' : `hit a ${wall.kind}`}; Biz is trying another road instead of giving up.`,
              current_url: finalUrl,
              steps,
            })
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
            if (!fallback?.road || !fallback.results?.length) {
              throw new Error(interstitialFailureMessage({
                host: expectedHost, wall, tried: fallback?.tried || [],
              }))
            }
            steps.push(`Fallback road worked: ${fallback.road} (${fallback.results.length} real results, page itself not verified)`)
            boundedText = redactPageText(`${fallback.notice}\n\n${fallback.text}`).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
            pageTitle = fallback.title || pageTitle
            finalUrl = fallback.url || finalUrl
            latestScreenshot = await captureSmallScreenshot(page).catch(() => latestScreenshot)
          }
        }
        const freeEvidence = getFreeEvidence(boundedText)
        const screenshot = latestScreenshot
        steps.push(freeEvidence.status === 'unclear'
          ? 'No clear free-plan evidence found'
          : `Found: ${freeEvidence.status === 'yes' ? 'free plan' : 'paid-only evidence'}`)
        const response = {
          topic: normalizedTopic,
          title: pageTitle,
          url: finalUrl,
          screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
          screenshot_bytes: screenshot.length,
          text: boundedText,
          free: freeEvidence.status,
          free_evidence: freeEvidence.evidence,
          steps,
          ...(fallback ? {
            fallback_notice: fallback.notice,
            fallback_road: fallback.road,
            fallback_results: fallback.results,
            wall_kind: wall?.kind || null,
            verified_page: false,
          } : { verified_page: true }),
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
        if (!fallback && idleTimeoutMs > 0 && (userId || framePublisher)) {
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

  session.busy = true
  try {
    session.refreshExpiry?.()
    if (action === 'click') await clickVisibleControl(session.page, target)
    if (action === 'type') await fillVisibleField(session.page, target, text)
    if (action === 'scroll') {
      if (!['up', 'down'].includes(direction)) throw new Error('Scroll direction must be up or down.')
      await session.page.mouse.wheel(0, direction === 'up' ? -600 : 600)
    }
    if (action !== 'screenshot' && typeof session.page.waitForTimeout === 'function') {
      await session.page.waitForTimeout(300)
    }
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

    const url = session.page.url()
    await assertPublicHttpsUrl(url, session.resolveHost)
    const title = await getPageTitle(session.page, url)
    const screenshot = await captureSmallScreenshot(session.page)
    const pageText = await session.page.locator('body').innerText({ timeout: 5_000 })
    const boundedText = redactPageText(pageText).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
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
    return {
      action,
      title,
      url,
      screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
      screenshot_bytes: screenshot.length,
      text: boundedText,
      free: freeEvidence.status,
      free_evidence: freeEvidence.evidence,
      steps: session.steps,
    }
  } finally {
    session.busy = false
  }
}

// Agent-task session (Skydive-class slice): unlike the read-only browse
// lane (JS disabled, GET only), an owner-approved agent task needs real
// pages to work — JS enabled and same-flow POSTs allowed — while every
// request still passes the public-HTTPS guard, downloads stay blocked,
// and consequential actions pause in the agent loop for owner approval.
export async function openBizBrowserAgentSession({
  userId = null,
  startUrl,
  framePublisher = null,
  signal,
  launchBrowser,
  launchPersistentContext,
  profileRoot,
  resolveHost = lookup,
} = {}) {
  if (!startUrl) throw new Error('Biz Computer agent session needs a start URL.')
  await assertPublicHttpsUrl(startUrl, resolveHost)
  const limits = getBizBrowserLimits()
  if (userId) await closeBizBrowserSession(userId).catch(() => {})
  const profileDir = resolveBizBrowserProfileDir(userId, { profileRoot })
  const contextOptions = {
    viewport: { width: 800, height: 600 },
    javaScriptEnabled: true,
    acceptDownloads: false,
    serviceWorkers: 'block',
  }
  let browser
  let context
  if (profileDir && (launchPersistentContext || !launchBrowser)) {
    context = await (launchPersistentContext || launchBizPersistentContext)(profileDir, contextOptions)
    browser = context.browser?.() || { close: async () => {} }
  } else {
    browser = await (launchBrowser || launchBizChromium)()
    context = await browser.newContext(contextOptions)
  }
  const page = await context.newPage()
  // One Chrome, one tab (owner direction): a link that opens a new tab
  // is folded back into the live page so the agent and the owner keep
  // watching the same screen instead of losing the task in a popup.
  context.on?.('page', (extraPage) => {
    if (extraPage === page) return
    void (async () => {
      try {
        await extraPage.waitForLoadState?.('domcontentloaded', { timeout: 5_000 }).catch(() => {})
        const target = extraPage.url?.() || ''
        await extraPage.close().catch(() => {})
        if (/^https:\/\//i.test(target)) {
          await assertPublicHttpsUrl(target, resolveHost)
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS }).catch(() => {})
        }
      } catch { /* popup recovery is best-effort; loop re-observes */ }
    })()
  })
  // Native dialogs (alert/confirm/beforeunload) must never hang the loop.
  page.on?.('dialog', (dialog) => { void dialog.dismiss().catch(() => {}) })
  await installEgressRouteGuard(context.route ? context : page, {
    resolveHost, maxRequests: 600, maxRedirects: MAX_REDIRECTS,
    allowedMethods: ['GET', 'HEAD', 'POST'],
  })
  await guardWebSockets(context, resolveHost)
  page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS)
  let screencast = null
  if (framePublisher) {
    screencast = await startBizBrowserScreencast(page, framePublisher, () => {}).catch(() => null)
  }
  const navigate = async (url) => {
    await assertPublicHttpsUrl(url, resolveHost)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
    await assertPublicHttpsUrl(page.url(), resolveHost)
  }
  try {
    await navigate(startUrl)
    if (typeof page.waitForLoadState === 'function') {
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
    }
  } catch (error) {
    await screencast?.stop().catch(() => {})
    await context.close().catch(() => {})
    await browser?.close().catch(() => {})
    throw error
  }
  let closed = false
  return {
    page,
    navigate,
    async screenshot() {
      return captureSmallScreenshot(page)
    },
    async close() {
      if (closed) return
      closed = true
      await screencast?.stop().catch(() => {})
      await context.close().catch(() => {})
      await browser?.close().catch(() => {})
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

async function clickVisibleControl(page, target) {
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
  await moveMouseToLocator(page, matches[0].item)
  await matches[0].item.click({ timeout: 5_000 })
}

async function typeIntoLocator(page, locator, text) {
  await moveMouseToLocator(page, locator)
  if (typeof locator.pressSequentially === 'function') {
    await locator.click({ timeout: 5_000 }).catch(() => {})
    await locator.fill('', { timeout: 5_000 }).catch(() => {})
    await locator.pressSequentially(text, { delay: 25, timeout: 10_000 })
    return
  }
  await locator.fill(text, { timeout: 5_000 })
}

async function fillVisibleField(page, target, text) {
  const byLabel = page.getByLabel(target)
  const labelCount = await byLabel.count()
  if (labelCount > 1) throw new Error(`Biz Browser found multiple fields labeled "${target}". Use a more specific label.`)
  if (labelCount === 1 && await byLabel.isVisible()) {
    await typeIntoLocator(page, byLabel, text)
    return
  }
  const byPlaceholder = page.getByPlaceholder(target)
  const placeholderCount = await byPlaceholder.count()
  if (placeholderCount > 1) throw new Error(`Biz Browser found multiple fields with placeholder "${target}". Use a more specific label.`)
  if (placeholderCount === 1 && await byPlaceholder.isVisible()) {
    await typeIntoLocator(page, byPlaceholder, text)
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
  return Promise.resolve(page.title()).then((title) => String(title || '').trim() || fallback)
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
  return { results: parseDuckDuckGoResults(html), provider: 'duckduckgo' }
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
    if (/^(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[^\s]*)?$/i.test(candidate)) {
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
    if (!title) continue
    results.push({ title, url: url.href, snippet: '' })
    if (results.length >= 5) break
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

export async function startBizBrowserScreencast(page, framePublisher, onFailure = () => {}) {
  const context = page.context()
  if (typeof context?.newCDPSession !== 'function') {
    throw new Error('Chromium does not support Biz Browser live video streaming.')
  }
  const session = await context.newCDPSession(page)
  let stopped = false
  let reportedFailure = false
  const onFrame = ({ data, sessionId }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    if (stopped || typeof data !== 'string') return
    const frame = Buffer.from(data, 'base64')
    if (!frame.length || frame.length > MAX_FRAME_BYTES) return
    if (!framePublisher.sendFrame(frame) && !reportedFailure) {
      reportedFailure = true
      void Promise.resolve(onFailure(new Error('The live video stream disconnected.'))).catch(() => {})
    }
  }
  session.on('Page.screencastFrame', onFrame)
  try {
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 60,
      maxWidth: 800,
      maxHeight: 600,
      everyNthFrame: 1,
    })
  } catch (error) {
    session.removeListener('Page.screencastFrame', onFrame)
    await session.detach().catch(() => {})
    throw error
  }
  return {
    async stop() {
      if (stopped) return
      stopped = true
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
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    const screenshot = await captureSmallScreenshot(page)
    return `data:image/jpeg;base64,${screenshot.toString('base64')}`
  } finally {
    await browser.close().catch(() => {})
  }
  })
}

export async function captureSmallScreenshot(page) {
  for (const width of [800, 640, 480, 360]) {
    await page.setViewportSize({ width, height: Math.round(width * 0.75) })
    const source = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 5_000 })
    let image = await Jimp.read(source)
    image = image.quality(60)
    for (const quality of [60, 45, 30, 20]) {
      const encoded = await image.clone().quality(quality).getBufferAsync(Jimp.MIME_JPEG)
      if (encoded.length <= MAX_BIZ_BROWSER_SCREENSHOT_BYTES) return encoded
    }
  }
  throw new Error('Biz Browser could not reduce its screenshot below 32 KB.')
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
    return await chromium.launch({
      ...(useExplicitExecutable ? { executablePath } : {}),
      headless: true,
      args: [...bizBrowserLaunchArgs(env), ...egressProxyLaunchArgs(proxyAddress)],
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
    throw new Error(
      `Failed to launch Chromium${executablePath ? ` at ${executablePath}` : ''}: ${message}` +
        (chromiumOutput ? `\nChromium output:\n${chromiumOutput}` : ''),
      { cause: error },
    )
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
  return chromium.launchPersistentContext(profileDir, {
    ...(overridePath ? { executablePath: overridePath } : {}),
    headless: true,
    args: [...bizBrowserLaunchArgs(env), ...egressProxyLaunchArgs(proxyAddress)],
    ...contextOptions,
  })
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
