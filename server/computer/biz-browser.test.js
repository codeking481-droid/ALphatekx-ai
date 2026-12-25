import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import Jimp from 'jimp'
import {
  assertPublicHttpsUrl,
  browsePublicPage,
  closeBizBrowserSession,
  expectedSiteLabel,
  isBlankInterstitial,
  titleMatchesSite,
  getBizChromiumExecutablePath,
  getBizBrowserHealth,
  launchBizChromium,
  MAX_BIZ_BROWSER_FRAME_BYTES,
  MAX_BIZ_BROWSER_SCREENSHOT_BYTES,
  normalizeBizBrowserUrl,
  openBizBrowserAgentSession,
  performBizBrowserAction,
  searchDuckDuckGo,
  startBizBrowserScreencast,
} from './biz-browser.js'

const screenshot = await new Jimp(32, 32, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]

test('Biz Browser uses Playwright Chromium by default and honors PLAYWRIGHT_CHROMIUM_PATH', () => {
  const chromium = {
    executablePath: () => '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome',
  }

  assert.equal(
    getBizChromiumExecutablePath({ chromium, env: {} }),
    '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome',
  )
  assert.equal(
    getBizChromiumExecutablePath({ chromium, env: { PLAYWRIGHT_CHROMIUM_PATH: ' /custom/chromium ' } }),
    '/custom/chromium',
  )
})

test('Biz Browser reports the executable and Chromium launch diagnostics', async () => {
  const launchError = new Error('Target page, context or browser has been closed')
  let options
  const diagnostics = []
  const chromium = {
    executablePath: () => '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome',
    launch: async (launchOptions) => {
      options = launchOptions
      launchOptions.logger.log(
        'browser',
        'error',
        'error while loading shared libraries: libnss3.so',
        [],
        {},
      )
      throw launchError
    },
  }

  await assert.rejects(
    launchBizChromium({
      chromium,
      env: { PLAYWRIGHT_CHROMIUM_PATH: '/custom/chromium' },
      inspectExecutable: async () => ({ stdout: 'Chromium 143', stderr: '' }),
      reportError: (...entry) => diagnostics.push(entry),
    }),
    /Failed to launch Chromium at \/custom\/chromium:[\s\S]*libnss3\.so/,
  )

  assert.equal(options.executablePath, '/custom/chromium')
  assert.equal(options.headless, true)
  assert.equal(diagnostics[0][0], 'error')
  assert.equal(diagnostics[0][1], 'biz_browser.chromium_launch_failed')
  assert.match(diagnostics[0][2].chromiumOutput, /libnss3\.so/)
})

test('Biz Browser falls back to installed Chrome when bundled Chromium cannot launch', async () => {
  let launchOptions
  const inspectedPaths = []
  const browser = { close: async () => {} }
  const launched = await launchBizChromium({
    chromium: {
      executablePath: () => 'bundled-chromium.exe',
      launch: async (options) => { launchOptions = options; return browser },
    },
    env: {},
    inspectExecutable: async (executablePath) => {
      inspectedPaths.push(executablePath)
      if (executablePath === 'bundled-chromium.exe') throw new Error('bundled Chromium failed')
      return { stdout: 'Google Chrome 143', stderr: '' }
    },
    findSystemExecutable: async () => 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    reportError: () => {},
  })

  assert.equal(launched, browser)
  assert.deepEqual(inspectedPaths, [
    'bundled-chromium.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ])
  assert.equal(launchOptions.executablePath, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  assert.equal(launchOptions.headless, true)
})

test('Biz Browser surfaces missing Chromium libraries before attempting browser launch', async () => {
  let launched = false
  const diagnostics = []
  const missingLibrary = Object.assign(new Error('Chromium --version failed'), {
    stderr: 'error while loading shared libraries: libnss3.so: cannot open shared object file',
  })

  await assert.rejects(
    launchBizChromium({
      chromium: {
        executablePath: () => '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome',
        launch: async () => { launched = true },
      },
      env: {},
      inspectExecutable: async () => { throw missingLibrary },
      findSystemExecutable: async () => null,
      reportError: (...entry) => diagnostics.push(entry),
    }),
    /Chromium stderr: error while loading shared libraries: libnss3\.so/,
  )

  assert.equal(launched, false)
  assert.match(diagnostics[0][2].chromiumOutput, /libnss3\.so/)
})

test('Biz Browser health checks launchability and returns the resolved executable path', async () => {
  let closed = false
  const session = new EventEmitter()
  session.send = async (command) => {
    if (command === 'Page.startScreencast') {
      queueMicrotask(() => session.emit('Page.screencastFrame', {
        data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
        sessionId: 1,
      }))
    }
  }
  session.detach = async () => {}
  const page = {
    context: () => ({ newCDPSession: async () => session }),
    setContent: async () => {},
  }
  const health = await getBizBrowserHealth({
    chromium: { executablePath: () => '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome' },
    env: {},
    launchBrowser: async () => ({
      newPage: async () => page,
      close: async () => { closed = true },
    }),
  })

  assert.deepEqual(health, {
    ok: true,
    executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux/chrome',
    screencast: true,
    screencastActive: true,
    streamUrl: '/api/computer/live/:streamId?role=viewer&jobId=:jobId',
    frameUrl: '/api/computer/live/:streamId/frame?jobId=:jobId',
  })
  assert.equal(closed, true)
})

test('Biz Browser health returns the real launch failure', async () => {
  const health = await getBizBrowserHealth({
    chromium: { executablePath: () => '/custom/chromium' },
    env: {},
    launchBrowser: async () => { throw new Error('missing shared library libnss3.so') },
  })

  assert.deepEqual(health, {
    ok: false,
    executablePath: '/custom/chromium',
    screencast: false,
    screencastActive: false,
    streamUrl: '/api/computer/live/:streamId?role=viewer&jobId=:jobId',
    frameUrl: '/api/computer/live/:streamId/frame?jobId=:jobId',
    error: 'missing shared library libnss3.so',
  })
})

test('Biz Browser normalizes bare domains to HTTPS without matching similar names', () => {
  assert.equal(normalizeBizBrowserUrl('open muse.ai'), 'https://muse.ai/')
  assert.equal(normalizeBizBrowserUrl('https://example.com'), 'https://example.com/')
  assert.equal(normalizeBizBrowserUrl('openmuse.ai'), 'https://openmuse.ai/')
  assert.equal(normalizeBizBrowserUrl('Muse AI'), null)
})

test('Biz Browser searches, reads, and reports bounded evidence with JavaScript enabled (real browse)', async () => {
  const progress = []
  let browserClosed = false
  let contextClosed = false
  let javaScriptEnabled
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    goto: async (url) => {
      page.currentUrl = url
      await new Promise((resolve) => setTimeout(resolve, 2_050))
    },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Pricing\nFree plan available for personal projects.\nPro costs $18 per month.' }),
  }
  const browser = {
    newContext: async (options) => {
      javaScriptEnabled = options.javaScriptEnabled
      return {
        newPage: async () => page,
        close: async () => { contextClosed = true },
      }
    },
    close: async () => { browserClosed = true },
  }
  const result = await browsePublicPage({
    topic: 'Dreamina AI',
    search: async (query) => ({
      results: [{ title: 'Dreamina Pricing', url: 'https://dreamina.example/pricing', snippet: 'Plans' }],
      query,
    }),
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    onProgress: async (update) => progress.push(update),
  })

  assert.equal(result.free, 'yes')
  assert.match(result.free_evidence[0], /Free plan/)
  assert.ok(result.free_evidence.some((line) => line.includes('$18 per month')))
  assert.equal(result.url, 'https://dreamina.example/pricing')
  assert.ok(result.screenshot_bytes <= MAX_BIZ_BROWSER_SCREENSHOT_BYTES)
  assert.equal(javaScriptEnabled, true)
  assert.equal(browserClosed, true)
  assert.equal(contextClosed, true)
  assert.ok(progress.length >= 4)
  assert.ok(progress.every((item) => item.stage === 'biz_browser'))
})

test('Biz Browser opens a direct HTTPS URL without invoking web search', async () => {
  let searchCalls = 0
  let openedUrl
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { openedUrl = url; page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Dreamina offers a free plan.' }),
    screenshot: async () => screenshot,
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  const result = await browsePublicPage({
    topic: 'Open https://dreamina.capcut.com/pricing',
    search: async () => { searchCalls += 1; throw new Error('TAVILY_API_KEY is missing') },
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    liveSessionDurationMs: 0,
  })

  assert.equal(searchCalls, 0)
  assert.equal(openedUrl, 'https://dreamina.capcut.com/pricing')
  assert.equal(result.url, openedUrl)
  assert.equal(result.free, 'yes')
})

test('Biz Browser opens bare domains directly and verifies the actual title and URL', async () => {
  let searchCalls = 0
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    title: async () => 'Muse | Create and share videos',
    locator: () => ({ innerText: async () => 'Muse video platform.' }),
    screenshot: async () => screenshot,
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  const result = await browsePublicPage({
    topic: 'Open muse.ai',
    search: async () => { searchCalls += 1; return { results: [] } },
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    liveSessionDurationMs: 0,
  })

  assert.equal(searchCalls, 0)
  assert.equal(result.title, 'Muse | Create and share videos')
  assert.equal(new URL(result.url).hostname, 'muse.ai')
  assert.match(result.screenshot, /^data:image\/jpeg;base64,/)
})

test('Biz Browser refuses similar-name results rather than opening the first result', async () => {
  let launched = false
  await assert.rejects(() => browsePublicPage({
    topic: 'Muse',
    search: async () => ({
      results: [
        { title: 'OpenMuse', url: 'https://openmuse.example/' },
        { title: 'Museum of Modern Art', url: 'https://museum.example/' },
      ],
    }),
    resolveHost: publicDns,
    launchBrowser: async () => { launched = true },
  }), /could not identify one exact site for "Muse"/)
  assert.equal(launched, false)
})

test('Biz Browser falls back to DuckDuckGo HTML when Tavily is unavailable', async () => {
  let requestedUrl
  let openedUrl
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { openedUrl = url; page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Pricing information.' }),
    screenshot: async () => screenshot,
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }
  const fallbackSearch = (query, options) => searchDuckDuckGo(query, {
    ...options,
    fetchImpl: async (url, fetchOptions) => {
      requestedUrl = url
      assert.equal(fetchOptions.redirect, 'manual')
      return {
        ok: true,
        status: 200,
        text: async () => '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdreamina.capcut.com%2Fpricing">Dreamina &amp; Pricing</a>',
      }
    },
  })

  const result = await browsePublicPage({
    topic: 'Dreamina AI',
    search: async () => { throw new Error('Web search needs TAVILY_API_KEY in Connections / .env') },
    fallbackSearch,
    resolveHost: publicDns,
    launchBrowser: async () => browser,
  })

  assert.equal(requestedUrl, 'https://html.duckduckgo.com/html/?q=Dreamina+AI')
  assert.equal(openedUrl, 'https://dreamina.capcut.com/pricing')
  assert.equal(result.url, openedUrl)
  assert.ok(result.steps.some((step) => step.includes('Searched for Dreamina AI')))
})

test('DuckDuckGo anomaly challenge fails honestly instead of empty results', async () => {
  await assert.rejects(
    searchDuckDuckGo('anything', {
      resolveHost: publicDns,
      fetchImpl: async () => ({
        ok: true,
        status: 202,
        headers: { get: () => null },
        text: async () => '<div class="anomaly-modal">bots use DuckDuckGo too</div>',
      }),
    }),
    /challenged \(bot\/anomaly check\)/,
  )
})

test('Biz Browser uses Google search as the last resort when DuckDuckGo is unavailable', async () => {
  let openedUrl
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { openedUrl = url; page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Search results for a product.' }),
    screenshot: async () => screenshot,
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  const result = await browsePublicPage({
    topic: 'a unique product',
    search: async () => { throw new Error('Tavily is not configured') },
    fallbackSearch: async () => { throw new Error('DuckDuckGo search was challenged') },
    alternateSearch: async () => { throw new Error('alternate search challenged') },
    directProbe: async () => null,
    resolveHost: publicDns,
    launchBrowser: async () => browser,
  })

  assert.equal(openedUrl, 'https://www.google.com/search?q=a+unique+product')
  assert.equal(result.url, openedUrl)
  assert.doesNotMatch(result.steps.join(' '), /Tavily_API_KEY/i)
})

test('Biz Browser blocks non-public DNS results before launching Chromium', async () => {
  let launched = false
  await assert.rejects(() => browsePublicPage({
    topic: 'private host',
    search: async () => ({
      results: [{ title: 'Private', url: 'https://rebound.example/' }],
    }),
    resolveHost: async () => [{ address: '169.254.169.254', family: 4 }],
    launchBrowser: async () => { launched = true },
  }), /private or reserved network address/)
  assert.equal(launched, false)
})

test('Biz Browser rejects IPv4 documentation and reserved ranges', async () => {
  for (const address of [
    '0.0.0.1',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
  ]) {
    await assert.rejects(() => assertPublicHttpsUrl('https://example.test', async () => [
      { address, family: 4 },
    ]), /private or reserved network address/)
  }
})

test('Biz Browser blocks reserved and documentation IPv6 ranges', async () => {
  for (const address of ['::1', 'fc00::1', '2001::1', '2001:db8::1', '3fff::1', '2002::1']) {
    await assert.rejects(() => assertPublicHttpsUrl('https://example.test', async () => [
      { address, family: 6 },
    ]), /private or reserved network address/)
  }
  await assert.doesNotReject(() => assertPublicHttpsUrl('https://example.test', async () => [
    { address: '2001:4860:4860::8888', family: 6 },
  ]))
})

test('Biz Browser streams CDP screencast frames as JPEGs fitted to the 1280x800 viewport', async () => {
  const commands = []
  const frames = []
  class MockCdpSession extends EventEmitter {
    async send(command, payload) {
      commands.push({ command, payload })
      if (command === 'Page.startScreencast') {
        queueMicrotask(() => this.emit('Page.screencastFrame', {
          data: Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9]).toString('base64'),
          sessionId: 7,
        }))
      }
    }

    async detach() {}
  }
  const session = new MockCdpSession()
  const page = { context: () => ({ newCDPSession: async () => session }) }
  const publisher = { sendFrame: (frame) => { frames.push(frame); return true } }

  const stream = await startBizBrowserScreencast(page, publisher)
  await new Promise((resolve) => setImmediate(resolve))
  await stream.stop()

  const start = commands.find(({ command }) => command === 'Page.startScreencast')
  assert.equal(start.payload.quality, 48)
  assert.equal(start.payload.maxWidth, 1280)
  assert.equal(start.payload.maxHeight, 800)
  assert.equal(commands.find(({ command }) => command === 'Page.screencastFrameAck').payload.sessionId, 7)
  session.emit('Page.screencastFrame', {
    data: Buffer.alloc(MAX_BIZ_BROWSER_FRAME_BYTES + 1, 0x01).toString('base64'),
    sessionId: 8,
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(frames, [Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9])])
  assert.ok(commands.some(({ command }) => command === 'Page.stopScreencast'))
})

test('Biz Browser sends live CDP frames without falling back to screenshot progress', async () => {
  const progress = []
  const frames = []
  const session = new EventEmitter()
  session.send = async (command) => {
    if (command === 'Page.startScreencast') {
      queueMicrotask(() => session.emit('Page.screencastFrame', {
        data: Buffer.from([0xff, 0xd8, 0x02, 0xff, 0xd9]).toString('base64'),
        sessionId: 1,
      }))
    }
  }
  session.detach = async () => {}
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    context: () => ({ newCDPSession: async () => session }),
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Pricing information.' }),
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  await browsePublicPage({
    topic: 'Example',
    search: async () => ({ results: [{ url: 'https://example.test/' }] }),
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    framePublisher: {
      streamId: 'live-stream-1',
      connected: true,
      onStatus: (listener) => { listener(true); return () => {} },
      sendFrame: (frame) => { frames.push(frame); return true },
    },
    liveSessionDurationMs: 0,
    onProgress: async (update) => progress.push(update),
  })

  assert.deepEqual(frames, [Buffer.from([0xff, 0xd8, 0x02, 0xff, 0xd9])])
  assert.ok(progress.some((update) => update.message === 'Biz Computer Live Video is streaming.'))
  const afterLoad = progress.find((update) => update.screenshot)
  assert.ok(afterLoad)
  assert.match(afterLoad.current_url, /^https:\/\/example\.test\//)
  assert.ok(progress.every((update) => !update.live_stream_unavailable))
})

test('Biz Browser keeps the page and CDP frames alive for over five seconds, then closes the session', async () => {
  let browserClosed = false
  let contextClosed = false
  let publisherClosed = false
  let pageUrl = null
  let screenshotAfterNavigation = false
  let requestedWaitMs
  let frameCount = 0
  let frameTimer
  class Session extends EventEmitter {
    async send(command) {
      if (command === 'Page.startScreencast') {
        frameTimer = setInterval(() => {
          this.emit('Page.screencastFrame', {
            data: Buffer.from([0xff, 0xd8, 0x31, 0xff, 0xd9]).toString('base64'),
            sessionId: 1,
          })
        }, 100)
      } else if (command === 'Page.stopScreencast') {
        clearInterval(frameTimer)
      }
    }

    async detach() {
      clearInterval(frameTimer)
    }
  }
  const session = new Session()
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    setDefaultTimeout: () => {},
    route: async () => {},
    context: () => ({ newCDPSession: async () => session }),
    goto: async (url) => { pageUrl = url; page.currentUrl = url },
    waitForLoadState: async (state) => { assert.equal(state, 'networkidle') },
    waitForTimeout: async (milliseconds) => { requestedWaitMs = milliseconds },
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Page content after navigation.' }),
    screenshot: async () => {
      screenshotAfterNavigation = Boolean(page.currentUrl)
      return screenshot
    },
  }
  const browser = {
    newContext: async () => ({
      newPage: async () => page,
      close: async () => { contextClosed = true },
    }),
    close: async () => { browserClosed = true },
  }
  const publisher = {
    streamId: 'live-session-stream',
    connected: true,
    onStatus: (listener) => { listener(true); return () => {} },
    sendFrame: () => { frameCount += 1; return true },
    close: () => { publisherClosed = true },
  }

  const result = await browsePublicPage({
    topic: 'https://example.test/',
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    framePublisher: publisher,
    liveSessionDurationMs: 5_300,
    onProgress: async () => {},
  })

  assert.equal(result.url, 'https://example.test/')
  assert.equal(requestedWaitMs, undefined) // render wait polls content, no fixed sleep
  assert.equal(screenshotAfterNavigation, true)
  assert.equal(browserClosed, false)
  assert.equal(contextClosed, false)
  assert.equal(publisherClosed, false)

  await new Promise((resolve) => setTimeout(resolve, 5_050))
  assert.ok(frameCount > 5)
  assert.equal(browserClosed, false)
  assert.equal(contextClosed, false)
  assert.equal(publisherClosed, false)

  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(browserClosed, true)
  assert.equal(contextClosed, true)
  assert.equal(publisherClosed, true)
})

test('Biz Browser follow-up actions reuse the same user page and stream identity', async () => {
  const userId = 'biz-browser-follow-up-test'
  let clicked = false
  let scrollDelta = 0
  const progress = []
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    title: async () => 'Example Domain',
    locator: () => ({ innerText: async () => 'Example page with Login.' }),
    screenshot: async () => screenshot,
    mouse: { wheel: async (_x, y) => { scrollDelta = y } },
    getByRole: (role, { name }) => ({
      count: async () => role === 'button' && name === 'Login' ? 1 : 0,
      nth: () => ({
        isVisible: async () => true,
        click: async () => { clicked = true },
      }),
    }),
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  await browsePublicPage({
    topic: 'https://example.com',
    userId,
    streamId: 'original-stream',
    jobId: 'original-job',
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    onProgress: async () => {},
  })
  const result = await performBizBrowserAction({
    userId,
    action: 'click',
    target: 'Login',
    onProgress: async (update) => progress.push(update),
  })
  await performBizBrowserAction({
    userId,
    action: 'scroll',
    direction: 'down',
    onProgress: async () => {},
  })

  assert.equal(clicked, true)
  assert.equal(scrollDelta, 600)
  assert.equal(result.url, 'https://example.com/')
  assert.equal(progress[0].streamId, 'original-stream')
  assert.equal(progress[0].jobId, 'original-job')
  assert.equal(progress[0].stream_open, true)
  await closeBizBrowserSession(userId)
})

test('Biz Browser moves mouse smoothly to controls and types sequentially when typing into fields', async () => {
  const userId = 'user-live-mouse-type'
  const mouseMoves = []
  const typed = []
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async () => {},
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    url: () => 'https://example.com/',
    title: async () => 'Example Domain',
    screenshot: async () => screenshot,
    locator: () => ({ innerText: async () => 'Example Domain' }),
    mouse: {
      move: async (x, y, options) => { mouseMoves.push({ x, y, options }) },
      wheel: async () => {},
    },
    getByRole: (role) => role === 'button'
      ? {
          count: async () => 1,
          nth: () => ({
            isVisible: async () => true,
            boundingBox: async () => ({ x: 100, y: 200, width: 80, height: 40 }),
            click: async () => {},
          }),
        }
      : { count: async () => 0 },
    getByLabel: () => ({
      count: async () => 1,
      isVisible: async () => true,
      boundingBox: async () => ({ x: 50, y: 80, width: 200, height: 32 }),
      click: async () => {},
      fill: async () => {},
      pressSequentially: async (value, opts) => { typed.push({ value, opts }) },
    }),
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }

  await browsePublicPage({
    topic: 'https://example.com',
    userId,
    resolveHost: publicDns,
    launchBrowser: async () => browser,
    onProgress: async () => {},
  })
  await performBizBrowserAction({
    userId,
    action: 'click',
    target: 'Pricing',
    onProgress: async () => {},
  })
  await performBizBrowserAction({
    userId,
    action: 'type',
    target: 'Email',
    text: 'daniel@example.com',
    onProgress: async () => {},
  })

  assert.deepEqual(mouseMoves[0], { x: 140, y: 220, options: { steps: 12 } })
  assert.deepEqual(mouseMoves[1], { x: 150, y: 96, options: { steps: 12 } })
  assert.equal(typed[0].value, 'daniel@example.com')
  assert.equal(typed[0].opts.delay, 25)
  await closeBizBrowserSession(userId)
})

function fakeBrowsePage(overrides = {}) {
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Example page text.' }),
    ...overrides,
  }
  return page
}

test('signed-in users get a persistent per-user profile; guests stay ephemeral', async () => {
  const profileDirs = []
  const launchPersistentContext = async (profileDir) => {
    profileDirs.push(profileDir)
    const page = fakeBrowsePage()
    return {
      newPage: async () => page,
      pages: () => [page],
      on: () => {},
      browser: () => ({ close: async () => {} }),
      close: async () => {},
    }
  }
  const browse = (userId) => browsePublicPage({
    topic: 'https://example.test/pricing',
    userId,
    resolveHost: publicDns,
    launchPersistentContext,
    profileRoot: '/tmp/biz-profiles-test',
    liveSessionDurationMs: 0,
    ephemeral: false,
  })
  await browse('user-a')
  await browse('user-a')
  await browse('user-b')
  assert.equal(profileDirs.length, 3)
  assert.equal(profileDirs[0], profileDirs[1], 'same user reuses the same profile across restarts')
  assert.notEqual(profileDirs[0], profileDirs[2], 'different users get different profiles')

  let ephemeralLaunches = 0
  await browsePublicPage({
    topic: 'https://example.test/pricing',
    userId: null,
    resolveHost: publicDns,
    launchBrowser: async () => {
      ephemeralLaunches += 1
      const page = fakeBrowsePage()
      return {
        newContext: async () => ({ newPage: async () => page, pages: () => [page], on: () => {}, close: async () => {} }),
        close: async () => {},
      }
    },
    launchPersistentContext,
    profileRoot: '/tmp/biz-profiles-test',
    liveSessionDurationMs: 0,
  })
  // Guest/read-only ephemeral road under a configured profile root:
  // unique eph-* profile (wrapper-safe), never a per-user profile,
  // never plain launch() temp profile.
  assert.equal(ephemeralLaunches, 0)
  assert.equal(profileDirs.length, 4)
  assert.match(profileDirs[3], /\/eph-[a-f0-9]{32}$/)
})

test('concurrent browse requests serialize: one Chromium task at a time', async () => {
  let active = 0
  let maxActive = 0
  const launchBrowser = async () => {
    active += 1
    maxActive = Math.max(maxActive, active)
    const page = fakeBrowsePage({
      goto: async (url) => {
        page.currentUrl = url
        await new Promise((resolve) => setTimeout(resolve, 40))
      },
    })
    return {
      newContext: async () => ({ newPage: async () => page, pages: () => [page], on: () => {}, close: async () => {} }),
      close: async () => { active -= 1 },
    }
  }
  const browse = () => browsePublicPage({
    topic: 'https://example.test/pricing',
    resolveHost: publicDns,
    launchBrowser,
    liveSessionDurationMs: 0,
  })
  await Promise.all([browse(), browse(), browse()])
  assert.equal(maxActive, 1)
})

test('idle reaper closes a retained session after the idle timeout', async () => {
  let browserClosed = false
  const page = fakeBrowsePage()
  await browsePublicPage({
    topic: 'https://example.test/pricing',
    userId: 'idle-reaper-user',
    resolveHost: publicDns,
    launchBrowser: async () => ({
      newContext: async () => ({ newPage: async () => page, pages: () => [page], on: () => {}, close: async () => {} }),
      close: async () => { browserClosed = true },
    }),
    liveSessionDurationMs: 30,
  })
  assert.equal(browserClosed, false, 'session retained for follow-up actions')
  await new Promise((resolve) => setTimeout(resolve, 90))
  assert.equal(browserClosed, true, 'idle session reaped')
})

test('Chromium launch args include memory-limiting flags', async () => {
  let launchOptions
  await launchBizChromium({
    chromium: {
      executablePath: () => '/custom/chromium',
      launch: async (options) => { launchOptions = options; return { close: async () => {} } },
    },
    env: { PLAYWRIGHT_CHROMIUM_PATH: '/custom/chromium', BIZ_BROWSER_MAX_MEMORY_MB: '256' },
    inspectExecutable: async () => ({ stdout: 'Chromium', stderr: '' }),
    reportError: () => {},
  })
  assert.ok(launchOptions.args.includes('--disable-dev-shm-usage'))
  assert.ok(launchOptions.args.includes('--renderer-process-limit=1'))
  assert.ok(launchOptions.args.includes('--js-flags=--max-old-space-size=128'))
})

test('site label uses registrable label, not subdomain', () => {
  assert.equal(expectedSiteLabel('en.wikipedia.org'), 'wikipedia')
  assert.equal(expectedSiteLabel('www.youtube.com'), 'youtube')
  assert.equal(titleMatchesSite('Quantum computing - Wikipedia', 'en.wikipedia.org'), true)
  assert.equal(titleMatchesSite('www.youtube.com', 'www.youtube.com'), true) // blank check catches it with no text
})
test('blank interstitial never ready', () => {
  assert.equal(isBlankInterstitial({ title: 'www.youtube.com', text: '', url: 'https://www.youtube.com/results?search_query=mr+beast' }), true)
  assert.equal(isBlankInterstitial({ title: 'MrBeast - YouTube', text: 'x'.repeat(100), url: 'https://www.youtube.com/results?search_query=mr+beast' }), false)
  assert.equal(isBlankInterstitial({ title: 'Quantum computing - Wikipedia', text: 'Quantum computing is a type of computation whose operations can harness quantum mechanics.', url: 'https://en.wikipedia.org/wiki/Quantum_computing' }), false)
})

test('blank YouTube interstitial takes fallback road, honestly labelled, guest and persistent', async () => {
  const ytHtml = '{"videoRenderer":{"videoId":"abc123XYZ09","title":{"runs":[{"text":"I Built a House"}]},"ownerText":{"runs":[{"text":"MrBeast"}]},"viewCountText":{"simpleText":"10M views"}}}'
  const makePage = () => {
    const page = {
      setDefaultNavigationTimeout: () => {},
    setViewportSize: async () => {},
      setViewportSize: async () => {},
      route: async () => {},
      goto: async (url) => { page.currentUrl = url },
      waitForTimeout: async () => {},
      url: () => page.currentUrl,
      title: async () => 'www.youtube.com',
      locator: () => ({ innerText: async () => '' }),
      screenshot: async () => screenshot,
    }
    return page
  }
  const fetchImpl = async () => ({
    ok: true, status: 200, headers: new Headers(), text: async () => ytHtml,
  })
  // Guest ephemeral road.
  const guest = await browsePublicPage({
    url: 'https://www.youtube.com/results?search_query=mr+beast',
    resolveHost: publicDns,
    fetchImpl,
    launchBrowser: async () => ({
      newContext: async () => ({ newPage: async () => makePage(), close: async () => {} }),
      close: async () => {},
    }),
    liveSessionDurationMs: 0,
    contentWaitMs: 300,
  })
  assert.equal(guest.fallback_road, 'youtube-results-fetch')
  assert.equal(guest.verified_page, false)
  assert.match(guest.fallback_notice, /not verified live/)
  assert.match(guest.text, /I Built a House/)
  // Signed-in persistent-profile road: same ladder, session not retained
  // on a blank page.
  let persistentDir = null
  const owner = await browsePublicPage({
    url: 'https://www.youtube.com/results?search_query=alphatekx',
    userId: 'owner-1',
    resolveHost: publicDns,
    fetchImpl,
    launchPersistentContext: async (dir) => {
      persistentDir = dir
      return { newPage: async () => makePage(), close: async () => {}, browser: () => ({ close: async () => {} }) }
    },
    liveSessionDurationMs: 60_000,
    contentWaitMs: 300,
  })
  assert.ok(persistentDir)
  assert.equal(owner.fallback_road, 'youtube-results-fetch')
  await assert.rejects(() => performBizBrowserAction({ userId: 'owner-1', action: 'screenshot' }), /No active Biz Browser page/)
})

test('consent wall: reject clicked before accept, content then reads ready', async () => {
  const clicked = []
  let text = 'Before you continue to YouTube. Reject all Accept all'
  const page = {
    setDefaultNavigationTimeout: () => {},
    setViewportSize: async () => {},
      setViewportSize: async () => {},
    route: async () => {},
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    title: async () => (text.startsWith('Before') ? 'Before you continue' : 'mr beast - YouTube'),
    locator: () => ({ innerText: async () => text }),
    screenshot: async () => screenshot,
    getByRole: (role, { name }) => ({
      first: () => ({
        click: async () => {
          clicked.push(String(name))
          text = 'MrBeast 300M subscribers. Videos and channel content here.'
        },
      }),
    }),
  }
  const result = await browsePublicPage({
    url: 'https://www.youtube.com/results?search_query=mr+beast',
    resolveHost: publicDns,
    launchBrowser: async () => ({
      newContext: async () => ({ newPage: async () => page, close: async () => {} }),
      close: async () => {},
    }),
    liveSessionDurationMs: 0,
  })
  assert.match(clicked[0], /reject all/i)
  assert.equal(result.verified_page, true)
  assert.equal(result.fallback_road, undefined)
})

test('bot wall with every road failing is honest failure, never ready', async () => {
  const page = {
    setDefaultNavigationTimeout: () => {},
    setViewportSize: async () => {},
      setViewportSize: async () => {},
    route: async () => {},
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    title: async () => 'YouTube',
    locator: () => ({ innerText: async () => 'Our systems have detected unusual traffic. Are you a robot?' }),
    screenshot: async () => screenshot,
  }
  await assert.rejects(() => browsePublicPage({
    url: 'https://www.youtube.com/results?search_query=mr+beast',
    resolveHost: publicDns,
    fetchImpl: async () => ({ ok: false, status: 403, headers: new Headers(), text: async () => '' }),
    fallbackSearch: async () => ({ results: [] }),
    launchBrowser: async () => ({
      newContext: async () => ({ newPage: async () => page, close: async () => {} }),
      close: async () => {},
    }),
    liveSessionDurationMs: 0,
  }), /bot-check wall[\s\S]*Nothing was verified[\s\S]*Roads tried/)
})

// EX-48 popup folding: one Chrome, one tab. A link opening a new tab
// is folded back into the live page (extra page closed, main page
// navigates to the target); a non-HTTPS popup is closed and never
// navigated to.
test('Biz Browser folds popup tabs back into the one live page', async () => {
  const navigations = []
  let currentUrl = 'about:blank'
  const mainPage = {
    on() {},
    setDefaultNavigationTimeout() {},
    async goto(url) { navigations.push(url); currentUrl = url },
    url: () => currentUrl,
    async waitForLoadState() {},
  }
  let pageHandler = null
  const context = {
    on(event, handler) { if (event === 'page') pageHandler = handler },
    async newPage() { return mainPage },
    async route() {},
    async close() {},
  }
  const session = await openBizBrowserAgentSession({
    startUrl: 'https://example.com/',
    resolveHost: publicDns,
    launchBrowser: async () => ({
      async newContext() { return context },
      async close() {},
    }),
  })
  try {
    assert.equal(session.page, mainPage)
    assert.deepEqual(navigations, ['https://example.com/'])
    assert.equal(typeof pageHandler, 'function')

    let popupClosed = false
    pageHandler({
      async waitForLoadState() {},
      url: () => 'https://example.com/popup-target',
      async close() { popupClosed = true },
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(popupClosed, true, 'extra tab closed')
    assert.deepEqual(navigations, ['https://example.com/', 'https://example.com/popup-target'],
      'main live page folded to the popup target')

    let insecureClosed = false
    pageHandler({
      async waitForLoadState() {},
      url: () => 'http://example.com/insecure',
      async close() { insecureClosed = true },
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(insecureClosed, true)
    assert.equal(navigations.length, 2, 'non-HTTPS popup never navigated to')
  } finally {
    await session.close()
  }
})

// Slice A: static page = no CDP repaints. The screencast heartbeat must
// publish fresh screenshot frames so the live view never starves into
// the flickering fallback overlay, and must stop when the stream ends.
test('screencast heartbeat publishes frames when the page is static', async () => {
  const frames = []
  const session = new EventEmitter()
  session.send = async () => {}
  session.detach = async () => {}
  let screenshots = 0
  const page = {
    context: () => ({ newCDPSession: async () => session }),
    screenshot: async () => {
      screenshots += 1
      return Buffer.from([0xff, 0xd8, screenshots, 0xff, 0xd9])
    },
  }
  const publisher = { sendFrame: (frame) => { frames.push(frame); return true } }
  const stream = await startBizBrowserScreencast(page, publisher, () => {}, { heartbeatMs: 60 })
  await new Promise((resolve) => setTimeout(resolve, 260))
  await stream.stop()
  const countAtStop = frames.length
  assert.ok(countAtStop >= 2, `heartbeat frames published: ${countAtStop}`)
  await new Promise((resolve) => setTimeout(resolve, 160))
  assert.equal(frames.length, countAtStop, 'heartbeat stops with the stream')
})

test('persistent launch failure retries then falls back ephemeral, no raw error', async () => {
  let persistentAttempts = 0; let ephemeral = 0
  const page = fakeBrowsePage()
  const result = await browsePublicPage({
    topic: 'https://example.test/pricing', userId: 'lock-user',
    resolveHost: publicDns, profileRoot: '/tmp/biz-profiles-test', liveSessionDurationMs: 0, ephemeral: false,
    launchPersistentContext: async () => { persistentAttempts += 1; throw new Error('browserType.launchPersistentContext: SingletonLock held') },
    launchBrowser: async () => { ephemeral += 1; return { newContext: async () => ({ newPage: async () => page, pages: () => [page], on: () => {}, close: async () => {} }), close: async () => {} } },
  })
  assert.equal(persistentAttempts, 2)
  assert.equal(ephemeral, 1)
  assert.ok(result.url.includes('example.test'))
})

test('launchBizChromium under profile root uses unique ephemeral profile, never launch() temp', async () => {
  const dirs = []
  let plainLaunches = 0
  const browser = await launchBizChromium({
    chromium: {
      executablePath: () => '/custom/chromium',
      launch: async () => { plainLaunches += 1; return { close: async () => {} } },
      launchPersistentContext: async (dir) => {
        dirs.push(dir)
        return {
          newPage: async () => ({}),
          browser: () => ({ version: () => '131.0.0.0', close: async () => {} }),
          close: async () => {},
        }
      },
    },
    env: {
      PLAYWRIGHT_CHROMIUM_PATH: '/custom/chromium',
      BIZ_BROWSER_PROFILE_ROOT: '/tmp/biz-profiles-test',
    },
    inspectExecutable: async () => ({ stdout: 'Chromium 131.0.0.0', stderr: '' }),
    ensureProxy: async () => null,
    reportError: () => {},
  })
  assert.equal(plainLaunches, 0)
  assert.match(dirs[0], /\/eph-[a-f0-9]{32}$/)
  assert.equal(browser.version(), '131.0.0.0')
  await browser.close()
})
