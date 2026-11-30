import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { chromium as playwrightChromium } from 'playwright-core'
import Jimp from 'jimp'
import { promisify } from 'node:util'
import { log } from '../observability/logger.js'

export const MAX_BIZ_BROWSER_SCREENSHOT_BYTES = 32 * 1024
export const MAX_BIZ_BROWSER_TEXT_CHARS = 12_000
const MAX_PAGE_REQUESTS = 40
const MAX_REDIRECTS = 8
const PAGE_TIMEOUT_MS = 15_000
const execFileAsync = promisify(execFile)

export async function browsePublicPage({
  topic,
  search,
  signal,
  onProgress = async () => {},
  framePublisher = null,
  streamId = null,
  jobId = null,
  liveFrameUrl = null,
  streamUnavailable = false,
  streamUnavailableReason = null,
  launchBrowser = launchBizChromium,
  resolveHost = lookup,
  fallbackSearch = searchDuckDuckGo,
  liveSessionDurationMs = 60_000,
  onLiveSessionRetained = () => {},
} = {}) {
  const normalizedTopic = typeof topic === 'string' ? topic.trim() : ''
  const activeStreamId = framePublisher?.streamId || streamId
  const activeLiveFrameUrl = liveFrameUrl ||
    (activeStreamId
      ? `/api/computer/live/${encodeURIComponent(activeStreamId)}/frame${jobId ? `?jobId=${encodeURIComponent(jobId)}` : ''}`
      : null)
  const streamProgress = activeStreamId
    ? {
        stream_id: activeStreamId,
        streamId: activeStreamId,
        live_frame_url: activeLiveFrameUrl,
        liveFrameUrl: activeLiveFrameUrl,
      }
    : {}
  const emitProgress = (progress) => onProgress({ ...streamProgress, ...progress })
  if (!normalizedTopic || normalizedTopic.length > 400) {
    throw new Error('Provide a topic of 1–400 characters to browse.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

  const directUrl = extractDirectHttpsUrl(normalizedTopic)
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
      try {
        const searchResult = await search(normalizedTopic, signal)
        result = searchResult?.results?.find((item) => typeof item?.url === 'string')
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
    }

    if (!result) {
      await emitProgress({
        stage: 'biz_browser',
        message: 'Web search unavailable; trying DuckDuckGo.',
        steps: [`Searching DuckDuckGo for ${normalizedTopic}`],
      })
      try {
        const searchResult = await fallbackSearch(normalizedTopic, { signal, resolveHost })
        result = searchResult?.results?.find((item) => typeof item?.url === 'string')
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
      }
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
  let fallbackTimer = null
  let unsubscribeStreamStatus
  let abortPage
  let latestScreenshot = null
  let pageReady = false
  let liveSessionRetained = false
  let liveSessionCleanupTimer
  const closeRetainedSession = async () => {
    clearInterval(fallbackTimer)
    unsubscribeStreamStatus?.()
    signal?.removeEventListener('abort', abortPage)
    try {
      await screencast?.stop()
    } finally {
      try {
        await context?.close()
      } finally {
        try {
          await browser?.close()
        } finally {
          framePublisher?.close()
        }
      }
    }
  }
  try {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    browser = await launchBrowser()
    context = await browser.newContext({
      viewport: { width: 800, height: 600 },
      javaScriptEnabled: false,
      acceptDownloads: false,
      serviceWorkers: 'block',
    })
    try {
      const page = await context.newPage()
      let requestCount = 0
      await page.route('**/*', async (route) => {
        requestCount += 1
        if (requestCount > MAX_PAGE_REQUESTS || getRedirectCount(route.request()) > MAX_REDIRECTS) {
          return route.abort('blockedbyclient')
        }
        const request = route.request()
        if (!['GET', 'HEAD'].includes(request.method())) return route.abort('blockedbyclient')
        try {
          await assertPublicHttpsUrl(request.url(), resolveHost)
          await route.continue()
        } catch {
          await route.abort('blockedbyclient')
        }
      })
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
        let fallbackCaptureBusy = false
        let fallbackCapture = Promise.resolve()
        let liveStreamFailed = false
        const captureFallback = async (message) => {
          if (liveStreamFailed) return
          liveStreamFailed = true
          await emitProgress({
            stage: 'biz_browser',
            message: 'Live video unavailable, showing screenshot.',
            live_stream_unavailable: true,
            ...(message ? { live_video_error: message.slice(0, 200) } : {}),
            ...(latestScreenshot
              ? { screenshot: `data:image/jpeg;base64,${latestScreenshot.toString('base64')}` }
              : {}),
            current_url: page.url(),
            steps,
          })
          if (fallbackTimer) return
          fallbackTimer = setInterval(() => {
            if (!pageReady || fallbackCaptureBusy || signal?.aborted) return
            fallbackCaptureBusy = true
            fallbackCapture = captureSmallScreenshot(page)
              .then((image) => emitProgress({
                stage: 'biz_browser',
                message: 'Live video unavailable, showing screenshot.',
                live_stream_unavailable: true,
                screenshot: `data:image/jpeg;base64,${image.toString('base64')}`,
                current_url: page.url(),
                steps,
              }))
              .catch((error) => emitProgress({
                stage: 'biz_browser',
                message: 'Live video unavailable, and the fallback screenshot could not be refreshed.',
                live_stream_unavailable: true,
                live_video_error: error.message.slice(0, 200),
                current_url: page.url(),
                steps,
              }))
              .finally(() => { fallbackCaptureBusy = false })
          }, 2_000)
          fallbackTimer.unref?.()
        }
        const resumeLiveVideo = async () => {
          if (!screencast || !liveStreamFailed || !framePublisher?.connected) return
          liveStreamFailed = false
          if (fallbackTimer) {
            clearInterval(fallbackTimer)
            fallbackTimer = null
            await fallbackCapture
          }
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
            }))
          } else if (screencast) {
            void captureFallback('The live video stream disconnected.').catch(() => {})
          }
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
        latestScreenshot = await captureSmallScreenshot(page)
        pageReady = true
        const finalUrl = page.url()
        await assertPublicHttpsUrl(finalUrl, resolveHost)
        steps.push(`Opened ${new URL(finalUrl).hostname}`, 'Reading page content')
        await emitProgress({
          stage: 'biz_browser',
          message: liveStreamFailed ? 'Page loaded; showing screenshot fallback.' : 'Page loaded in Biz Computer.',
          ...((streamUnavailable || !framePublisher || liveStreamFailed)
            ? { live_stream_unavailable: true }
            : { live_stream_unavailable: false }),
          screenshot: `data:image/jpeg;base64,${latestScreenshot.toString('base64')}`,
          current_url: finalUrl,
          steps,
        })
        await fallbackCapture
        const text = await page.locator('body').innerText({ timeout: 5_000 }).catch((error) => {
          if (signal?.aborted) throw signal.reason || error
          throw new Error(`Could not read the public page: ${error.message}`)
        })
        const boundedText = redactPageText(text).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
        const freeEvidence = getFreeEvidence(boundedText)
        const screenshot = latestScreenshot
        steps.push(freeEvidence.status === 'unclear'
          ? 'No clear free-plan evidence found'
          : `Found: ${freeEvidence.status === 'yes' ? 'free plan' : 'paid-only evidence'}`)
        const response = {
          topic: normalizedTopic,
          title: result.title || finalUrl,
          url: finalUrl,
          screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
          screenshot_bytes: screenshot.length,
          text: boundedText,
          free: freeEvidence.status,
          free_evidence: freeEvidence.evidence,
          steps,
        }
        await emitProgress({
          stage: 'biz_browser',
          message: `Read ${new URL(finalUrl).hostname}.`,
          ...(liveStreamFailed ? { live_stream_unavailable: true } : {}),
          ...(liveStreamFailed ? { screenshot: response.screenshot } : {}),
          current_url: finalUrl,
          steps,
        })
        if (framePublisher && liveSessionDurationMs > 0) {
          clearInterval(fallbackTimer)
          unsubscribeStreamStatus?.()
          signal?.removeEventListener('abort', abortPage)
          liveSessionRetained = true
          onLiveSessionRetained()
          liveSessionCleanupTimer = setTimeout(() => {
            void closeRetainedSession().catch((error) => log('error', 'computer.biz_browser_session.cleanup_failed', {
              error: { name: error.name || 'Error', message: error.message || 'Biz Browser session cleanup failed.' },
            }))
          }, liveSessionDurationMs)
          liveSessionCleanupTimer.unref?.()
        }
        return response
      } finally {
        if (!liveSessionRetained) {
          clearInterval(fallbackTimer)
          unsubscribeStreamStatus?.()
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
      await browser?.close()
    }
  }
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
  return { results: parseDuckDuckGoResults(html), provider: 'duckduckgo' }
}

function extractDirectHttpsUrl(value) {
  const match = value.match(/https:\/\/[^\s<>"']+/i)
  if (!match) return null
  const candidate = match[0].replace(/[),.!?;]+$/g, '')
  try {
    return new URL(candidate).href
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
  if (/\bdreamina\b/i.test(topic)) {
    return { title: 'Dreamina', url: 'https://dreamina.capcut.com' }
  }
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
    if (!frame.length || frame.length > 128 * 1024) return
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

export async function assertPublicHttpsUrl(value, resolveHost = lookup) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Biz Browser received an invalid URL.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || isIP(url.hostname)) {
    throw new Error('Biz Browser only opens public HTTPS websites.')
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Biz Browser cannot open local or private network addresses.')
  }
  let addresses
  try {
    addresses = await resolveHost(hostname, { all: true, verbatim: true })
  } catch (cause) {
    throw new Error(`Could not verify the public address for ${hostname}: ${cause.message}`)
  }
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('Biz Browser blocked a website that resolves to a private or reserved network address.')
  }
  return url
}

export async function captureBizBrowserPreview(launchBrowser = launchBizChromium) {
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    const screenshot = await captureSmallScreenshot(page)
    return `data:image/jpeg;base64,${screenshot.toString('base64')}`
  } finally {
    await browser.close()
  }
}

function isPublicAddress(address) {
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

function getFreeEvidence(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const evidence = lines.filter((line) =>
    /\b(?:free plan|free tier|free forever|free to use|free version|start free|free trial|no cost)\b/i.test(line) ||
    /\b(?:paid plans?|pricing starts|starts at \$|subscription required)\b/i.test(line))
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

function getRedirectCount(request) {
  let count = 0
  for (let previous = request.redirectedFrom(); previous; previous = previous.redirectedFrom()) count += 1
  return count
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
    const executableDiagnostics = await inspectExecutable(executablePath)
    if (executableDiagnostics.stderr?.trim()) {
      launchOutput.push(`Chromium stderr: ${executableDiagnostics.stderr.trim()}`)
    }
    return await chromium.launch({
      ...(overridePath ? { executablePath: overridePath } : {}),
      headless: true,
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
  try {
    executablePath = getBizChromiumExecutablePath({ chromium, env })
    const browser = await launchBrowser()
    await browser.close()
    return { ok: true, executablePath }
  } catch (error) {
    return {
      ok: false,
      ...(executablePath ? { executablePath } : {}),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
