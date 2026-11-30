import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { chromium as playwrightChromium } from 'playwright-core'
import sparticuzChromium from '@sparticuz/chromium'
import Jimp from 'jimp'

export const MAX_BIZ_BROWSER_SCREENSHOT_BYTES = 32 * 1024
export const MAX_BIZ_BROWSER_TEXT_CHARS = 12_000
const MAX_PAGE_REQUESTS = 40
const MAX_REDIRECTS = 8
const PAGE_TIMEOUT_MS = 15_000

export async function browsePublicPage({
  topic,
  search,
  signal,
  onProgress = async () => {},
  launchBrowser = launchBizChromium,
  resolveHost = lookup,
} = {}) {
  const normalizedTopic = typeof topic === 'string' ? topic.trim() : ''
  if (!normalizedTopic || normalizedTopic.length > 400) {
    throw new Error('Provide a topic of 1–400 characters to browse.')
  }
  if (typeof search !== 'function') throw new TypeError('Biz Browser requires the configured public web search tool.')
  if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')

  await onProgress({ stage: 'biz_browser', message: `Searching for ${normalizedTopic}.`, steps: [`Searching for ${normalizedTopic}`] })
  const searchResult = await search(normalizedTopic, signal)
  const result = searchResult?.results?.find((item) => typeof item?.url === 'string')
  if (!result) throw new Error(`Web search returned no usable result for "${normalizedTopic}".`)
  await assertPublicHttpsUrl(result.url, resolveHost)

  const steps = [`Searched for ${normalizedTopic}`, `Opening ${result.title || new URL(result.url).hostname}`]
  let browser
  try {
    if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
    browser = await launchBrowser()
    const context = await browser.newContext({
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
      const abortPage = () => { void page.close().catch(() => {}) }
      signal?.addEventListener('abort', abortPage, { once: true })
      try {
        const beforeScreenshot = await captureSmallScreenshot(page)
        await onProgress({
          stage: 'biz_browser',
          message: 'Biz Computer captured the screen before opening the result.',
          screenshot: `data:image/jpeg;base64,${beforeScreenshot.toString('base64')}`,
          steps,
        })
        let liveCaptureBusy = false
        let liveCapture = Promise.resolve()
        const liveTimer = setInterval(() => {
          if (liveCaptureBusy || signal?.aborted) return
          liveCaptureBusy = true
          liveCapture = captureSmallScreenshot(page)
            .then((image) => onProgress({
              stage: 'biz_browser',
              message: 'Biz Computer is opening and reading the public page.',
              screenshot: `data:image/jpeg;base64,${image.toString('base64')}`,
              current_url: page.url(),
              steps,
            }))
            .catch((error) => onProgress({
              stage: 'biz_browser',
              message: `Live screenshot temporarily unavailable: ${error.message}`,
              current_url: page.url(),
              steps,
            }))
            .finally(() => { liveCaptureBusy = false })
        }, 2_000)
        liveTimer.unref?.()
        try {
          await page.goto(result.url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
        } finally {
          clearInterval(liveTimer)
          await liveCapture
        }
        if (signal?.aborted) throw signal.reason || new Error('Biz Browser was cancelled.')
        const finalUrl = page.url()
        await assertPublicHttpsUrl(finalUrl, resolveHost)
        steps.push(`Opened ${new URL(finalUrl).hostname}`, 'Reading page content')
        const text = await page.locator('body').innerText({ timeout: 5_000 }).catch((error) => {
          if (signal?.aborted) throw signal.reason || error
          throw new Error(`Could not read the public page: ${error.message}`)
        })
        const boundedText = redactPageText(text).slice(0, MAX_BIZ_BROWSER_TEXT_CHARS)
        const freeEvidence = getFreeEvidence(boundedText)
        const screenshot = await captureSmallScreenshot(page)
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
        await onProgress({
          stage: 'biz_browser',
          message: `Read ${new URL(finalUrl).hostname}.`,
          screenshot: response.screenshot,
          current_url: finalUrl,
          steps,
        })
        return response
      } finally {
        signal?.removeEventListener('abort', abortPage)
      }
    } finally {
      await context.close()
    }
  } finally {
    await browser?.close()
  }
}

export async function assertPublicHttpsUrl(value, resolveHost = lookup) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('The search provider returned an invalid URL.')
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

export async function launchBizChromium() {
  const executablePath = await sparticuzChromium.executablePath()
  return playwrightChromium.launch({
    args: sparticuzChromium.args,
    executablePath,
    headless: true,
  })
}
