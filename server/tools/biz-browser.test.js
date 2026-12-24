import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import { getTool, registerTool } from './registry.js'
import { bindClaimedScreenshot, captureBoundScreenshot, bizBrowserRequiresApproval, extractiveStepAnswer, registerBizBrowserTool } from './biz-browser.js'

const screenshot = await new Jimp(32, 32, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)

test('Biz Browser tool includes stream metadata in progress and retains the final screenshot', async () => {
  const unregisterSearch = registerTool({
    id: 'web_search',
    name: 'Web Search',
    description: 'Search for public web pages.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    validate: (input) => typeof input?.query === 'string',
    execute: async ({ input }) => ({
      results: [{ title: 'Example pricing', url: 'https://example.test/pricing', snippet: input.query }],
    }),
  })
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Free plan available.' }),
  }
  const browser = {
    newPage: async () => page,
    newContext: async () => ({
      newPage: async () => page,
      close: async () => {},
    }),
    close: async () => {},
  }
  const unregisterBrowser = registerBizBrowserTool({
    launchBrowser: async () => browser,
    createFramePublisher: async ({ streamId }) => ({
      streamId,
      connected: false,
      onStatus: () => () => {},
      sendFrame: () => false,
      close: () => {},
    }),
    liveSessionDurationMs: 0,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  })
  try {
    const tool = getTool('biz_browser_browse')
    assert.equal(tool.requiresApproval, false)
    assert.equal(await tool.requiresApprovalForInput({ input: { action: 'task', goal: 'search for mr beast, open the most relevant result, and report what you find' } }), false)
    assert.equal(await tool.requiresApprovalForInput({ input: { action: 'task', goal: 'Guardian international, dismiss cookie/support/subscribe banners, open World top story, report headline standfirst byline date summary URL edition usability' } }), false)
    assert.equal(await tool.requiresApprovalForInput({ input: { action: 'task', goal: 'subscribe to Guardian and pay' } }), true)
    // Open/task has no real page yet: no blank preview clutter.
    assert.equal(await tool.prepareApproval({}), null)
    assert.equal(await tool.prepareApproval({
      input: { action: 'task', topic: 'wikipedia.org', goal: 'search for Python' },
      userId: 'biz-browser-test',
    }), null)
    const progress = []
    const result = await tool.execute({
      input: { topic: 'Example pricing' },
      userId: 'biz-browser-test',
      jobId: '123e4567-e89b-42d3-a456-426614174001',
      onProgress: async (item) => progress.push(item),
    })

    assert.equal(result.free, 'yes')
    assert.match(result.screenshot, /^data:image\/jpeg;base64,/)
    assert.equal(Object.hasOwn(result, 'screenshot_bytes'), false)
    assert.equal(tool.verifyResult(result), true)
    assert.ok(progress[0].stream_id)
    assert.equal(progress[0].streamId, progress[0].stream_id)
    assert.equal(
      progress[0].streamUrl,
      `/api/computer/live/${progress[0].stream_id}`,
    )
    assert.equal(progress[0].stream_url, progress[0].streamUrl)
    assert.equal(
      progress[0].live_frame_url,
      `/api/computer/live/${progress[0].stream_id}/frame?jobId=123e4567-e89b-42d3-a456-426614174001`,
    )
    assert.equal(progress[0].liveFrameUrl, progress[0].live_frame_url)
    assert.ok(progress.some((item) => item.screenshot))
  } finally {
    unregisterBrowser()
    unregisterSearch()
  }
})

test('Biz Browser tool continues with DuckDuckGo when no web-search connector is configured', async () => {
  const screenshot = await new Jimp(32, 32, 0x28594aff).getBufferAsync(Jimp.MIME_JPEG)
  let pageUrl
  let fallbackQuery
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    goto: async (url) => { pageUrl = url; page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Public pricing details.' }),
    screenshot: async () => screenshot,
  }
  const browser = {
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  }
  const unregisterBrowser = registerBizBrowserTool({
    launchBrowser: async () => browser,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    createFramePublisher: async () => null,
    fallbackSearch: async (query) => {
      fallbackQuery = query
      return { results: [{ title: 'Example pricing', url: 'https://example.test/pricing' }] }
    },
  })

  try {
    const tool = getTool('biz_browser_browse')
    const result = await tool.execute({
      input: { topic: 'Example pricing' },
      userId: 'biz-browser-no-tavily-test',
      onProgress: async () => {},
    })

    assert.equal(fallbackQuery, 'Example pricing')
    assert.equal(pageUrl, 'https://example.test/pricing')
    assert.equal(result.url, pageUrl)
  } finally {
    unregisterBrowser()
  }
})

function fakeToolBrowser() {
  const page = {
    setViewportSize: async () => {},
    setDefaultNavigationTimeout: () => {},
    route: async () => {},
    screenshot: async () => screenshot,
    goto: async (url) => { page.currentUrl = url },
    waitForTimeout: async () => {},
    url: () => page.currentUrl,
    locator: () => ({ innerText: async () => 'Example pricing page.' }),
  }
  return {
    newPage: async () => page,
    newContext: async () => ({ newPage: async () => page, pages: () => [page], on: () => {}, close: async () => {} }),
    close: async () => {},
  }
}

const fakeFramePublisher = async ({ streamId }) => ({
  streamId,
  connected: false,
  onStatus: () => () => {},
  sendFrame: () => false,
  close: () => {},
})

test('desktop offline falls back to live browser and says so in progress and result', async () => {
  const unregister = registerBizBrowserTool({
    useDesktopDaemon: true,
    bizComputer: {
      browse: async () => { throw Object.assign(new Error('daemon unreachable'), { status: 503 }) },
      performAction: async () => { throw Object.assign(new Error('daemon unreachable'), { status: 503 }) },
      approvalScreenshot: async () => { throw Object.assign(new Error('daemon unreachable'), { status: 503 }) },
    },
    launchBrowser: async () => fakeToolBrowser(),
    createFramePublisher: fakeFramePublisher,
    liveSessionDurationMs: 0,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  })
  try {
    const tool = getTool('biz_browser_browse')
    const progress = []
    const result = await tool.execute({
      input: { url: 'https://example.test/pricing' },
      userId: 'daemon-offline-user',
      onProgress: async (item) => progress.push(item),
    })
    assert.equal(result.lane, 'playwright')
    assert.match(result.fallback_notice, /desktop view was unavailable.*live browser/)
    assert.doesNotMatch(result.fallback_notice, /daemon|Playwright/)
    assert.match(result.steps[0], /desktop view was unavailable/)
    assert.ok(progress.some((item) => /desktop view was unavailable.*live browser/.test(item.message)))
    assert.equal(tool.verifyResult(result), true)
  } finally {
    unregister()
  }
})

test('browser failure falls back to web search and says so, without a screenshot claim', async () => {
  let fallbackCalls = 0
  const unregister = registerBizBrowserTool({
    launchBrowser: async () => { throw new Error('Failed to launch Chromium: missing libnss3') },
    createFramePublisher: fakeFramePublisher,
    liveSessionDurationMs: 0,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fallbackSearch: async () => {
      fallbackCalls += 1
      return { results: [{ title: 'Example pricing', url: 'https://example.test/pricing', snippet: 'Plans from $5' }] }
    },
  })
  try {
    const tool = getTool('biz_browser_browse')
    const progress = []
    const result = await tool.execute({
      input: { topic: 'Example pricing' },
      userId: 'playwright-fail-user',
      onProgress: async (item) => progress.push(item),
    })
    assert.equal(result.lane, 'web_search')
    assert.match(result.fallback_notice, /Biz Browser could not open the page, so I used web search instead/)
    assert.match(result.fallback_notice, /not an opened page/)
    assert.equal(result.screenshot, '')
    assert.match(result.text, /Example pricing/)
    assert.ok(progress.some((item) => /used web search instead/.test(item.message)))
    assert.equal(tool.verifyResult(result), true)
    assert.ok(fallbackCalls >= 1)
  } finally {
    unregister()
  }
})

test('blocked private URL is not laundered into a search fallback', async () => {
  let fallbackCalls = 0
  const unregister = registerBizBrowserTool({
    launchBrowser: async () => fakeToolBrowser(),
    createFramePublisher: fakeFramePublisher,
    liveSessionDurationMs: 0,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fallbackSearch: async () => { fallbackCalls += 1; return { results: [] } },
  })
  try {
    const tool = getTool('biz_browser_browse')
    await assert.rejects(
      tool.execute({
        input: { url: 'https://127.0.0.1/admin' },
        userId: 'blocked-url-user',
        onProgress: async () => {},
      }),
      /only opens public HTTPS/,
    )
    assert.equal(fallbackCalls, 0)
  } finally {
    unregister()
  }
})

test('read-only browse needs no approval; consequential browser actions do', () => {
  assert.equal(bizBrowserRequiresApproval({ action: 'open', url: 'https://youtube.com' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'scroll', direction: 'down' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'screenshot' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'search for mr beast, open the most relevant result, and report what you find' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'find the pricing and tell me the plans' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'click', target: 'Submit' }), true)
  assert.equal(bizBrowserRequiresApproval({ action: 'type', target: 'Email', text: 'a@b.c' }), true)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'log in and post this comment' }), true)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'buy the cheapest plan' }), true)
  // Negated constraints are read-only, not consequential instructions.
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'search alphatekx and report. do not log in. do not buy anything. do not submit any form', steps: [{ topic: 'youtube', url: 'https://www.youtube.com/', goal: 'search alphatekx, open channel, report subscriber count. do not log in' }] }), false)
  // "in order" is an idiom, not ordering a product.
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'Complete 3 browser steps in order, showing each page live, and report every answer. Constraints: do not log in; do not buy or pay for anything; do not submit, send, or post anything.' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'order the cheapest plan and report the total' }), true)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'do the thing' }), true)
  // Report-field nouns are not actions.
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'search for ente, open the first relevant repository result, and report description, stars, last commit, URL from the opened repository page' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'browse GitHub live. Find the main "ente" repository. Report exactly: (3) its most recent commit (message and date/time as shown)' }), false)
  assert.equal(bizBrowserRequiresApproval({ action: 'task', goal: 'message the seller and report the reply' }), true)
})

test('extractive rescue never uses whole-page YouTube text', () => {
  const answer = extractiveStepAnswer(
    { topic: 'youtube', goal: 'tell me the subscriber count and visible titles' },
    { title: 'MrBeast - YouTube', url:'https://www.youtube.com/@MrBeast', text: '80.4K subscribers\n531M subscribers', headings: ['MrBeast'], links: [{text:'Chapter One'}] },
  )
  assert.equal(answer, null)
})

test('screenshot binding uses opened top-story headline, not section headline', async () => {
  let boundHeadline = ''
  const page = { evaluate: async (_fn, arg) => { boundHeadline = arg.headline; return { bound: true, headlineVisible: true, bannerPresent: false } } }
  const answer = [
    'Headlines:',
    '1. Section headline that is not on the article page at all — https://example.test/section',
    'Top story: Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia',
    'Banner/popup: none blocked the page; no dismissal was needed.',
  ].join('\n')
  const result = await bindClaimedScreenshot(page, answer)
  assert.equal(result.bound, true)
  assert.equal(boundHeadline, 'Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia')
})

test('screenshot binding settles until two consecutive clean binds after late banner', async () => {
  const seq = [
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: true },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
  ]
  let calls = 0
  const page = { waitForTimeout: async () => {}, evaluate: async () => seq[Math.min(calls++, seq.length - 1)] }
  const answer = 'Top story: Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia\nBanner/popup: none blocked the page; no dismissal was needed.'
  const result = await bindClaimedScreenshot(page, answer)
  assert.equal(result.bound, true)
  assert.ok(calls >= 4, `expected settle loop, got ${calls}`)
})


test('bound capture retakes after late Maybe later dismissal and amends banner claim', async () => {
  const seq = [
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: true },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false },
  ]
  let calls = 0; let shots = 0
  const page = { waitForTimeout: async () => {}, evaluate: async () => seq[Math.min(calls++, seq.length - 1)] }
  const answer = 'Headline: Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia\nBanner/popup: none blocked the page; no dismissal was needed.'
  const result = await captureBoundScreenshot(page, answer, async () => Buffer.from(`shot-${++shots}`), { settleMs: 1 })
  assert.equal(result.binding.bound, true)
  assert.equal(shots, 2)
  assert.match(result.answer, /appeared and Biz dismissed it/)
})

test('screenshot binding accepts Headline-only article answer', async () => {
  let boundHeadline = ''
  const page = { waitForTimeout: async () => {}, evaluate: async (_fn, arg) => { boundHeadline = arg.headline; return { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false } } }
  const result = await bindClaimedScreenshot(page, 'Headline: Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia\nBanner/popup: appeared and Biz dismissed it by clicking "Collapse banner"; no banner blocked the final page.')
  assert.equal(result.bound, true)
  assert.equal(boundHeadline, 'Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia')
})

test('screenshot binding parses edition and latest-video claims', async () => {
  let arg = null
  const page = { waitForTimeout: async () => {}, evaluate: async (_fn, a) => { arg = a; return { bound: true, headlineVisible: true, bannerPresent: false, editionVisible: true, editionShown: 'international', dismissed: false } } }
  const guardian = await bindClaimedScreenshot(page, 'Edition shown: international\nTop story: Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia\nBanner/popup: none blocked the page; no dismissal was needed.')
  assert.equal(guardian.bound, true)
  assert.equal(arg.editionClaim, 'international')
  assert.equal(arg.headline, 'Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia')
  const yt = await bindClaimedScreenshot(page, 'Channel: MrBeast (https://www.youtube.com/@MrBeast).\nSubscriber count: 531M subscribers.\nLatest videos (Videos tab, Latest order):\n1. Newest Upload Alpha\n2. Second Newest Bravo')
  assert.equal(yt.bound, true)
  assert.equal(arg.latestVideoClaim, 'Newest Upload Alpha')
  assert.equal(arg.subscriberClaim, '531M subscribers')
})

test('bound capture retakes when post-bind scroll changes the frame headline', async () => {
  const seq = [
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 0, matchedHeadline: 'Claimed headline here' },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 0, matchedHeadline: 'Claimed headline here' },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 900, matchedHeadline: 'Claimed headline here' },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 900, matchedHeadline: 'Claimed headline here' },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 900, matchedHeadline: 'Claimed headline here' },
    { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false, url: 'https://www.theguardian.com/world', title: 'World', scrollY: 900, matchedHeadline: 'Claimed headline here' },
  ]
  let calls = 0; let shots = 0
  const page = { waitForTimeout: async () => {}, evaluate: async () => seq[Math.min(calls++, seq.length - 1)] }
  const result = await captureBoundScreenshot(page, 'Top story: Claimed headline here\nBanner/popup: none blocked the page; no dismissal was needed.', async () => Buffer.from(`shot-${++shots}`), { settleMs: 1 })
  assert.equal(result.binding.bound, true)
  assert.equal(result.binding.scrollY, 900)
  assert.ok(shots >= 2, `expected retake after frame change, got ${shots}`)
})

test('screenshot binding parses Top headline guest summary', async () => {
  let arg = null
  const page = { waitForTimeout: async () => {}, evaluate: async (_fn, a) => { arg = a; return { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false } } }
  const result = await bindClaimedScreenshot(page, 'Page summary: Top headline: Arsenal 3-2 Manchester United\nLink: https://www.theguardian.com/football/live/x')
  assert.equal(result.bound, true)
  assert.equal(arg.headline, 'Arsenal 3-2 Manchester United')
  assert.equal(arg.bannerClaimedGone, true)
})

test('screenshot binding strips trailing story URL from claimed headline', async () => {
  let arg = null
  const page = { waitForTimeout: async () => {}, evaluate: async (_fn, a) => { arg = a; return { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false } } }
  await bindClaimedScreenshot(page, 'Top story: Leaders agree a major climate deal — https://www.theguardian.com/world/x\nStory URL: https://www.theguardian.com/world/x')
  assert.equal(arg.headline, 'Leaders agree a major climate deal')
  await bindClaimedScreenshot(page, 'Page summary: Channel: MrBeast (https://www.youtube.com/@MrBeast).\nSubscriber count: 531M subscribers.\nMost viewed video (Videos tab, Popular order): Biggest Video Ever (800M views).')
  assert.equal(arg.channelClaim, 'MrBeast')
  assert.equal(arg.latestVideoClaim, 'Biggest Video Ever')
})

test('Biz Browser task starts on exact first-step URL, not top-level homepage', async () => {
  const exactUrl = 'https://en.wikipedia.org/wiki/Quantum_computing'
  let startUrl = null
  const visited = []
  let currentUrl = 'https://en.wikipedia.org/'
  let currentTitle = 'Wikipedia'
  const page = {
    url: () => currentUrl,
    title: async () => currentTitle,
    evaluate: async (_fn, arg) => {
      if (arg?.kind === 'wikiLead') {
        return {
          title: 'Quantum computing - Wikipedia', url: exactUrl,
          lead: 'Quantum computing is a type of computation whose operations can harness quantum mechanics. More follows.',
          sentence: 'Quantum computing is a type of computation whose operations can harness quantum mechanics.',
        }
      }
      if (arg?.kind) return {}
      if (typeof arg === 'number') {
        return {
          elements: [], headings: ['Quantum computing'], links: [],
          text: 'Quantum computing is a type of computation whose operations can harness quantum mechanics.',
        }
      }
      return { bound: true, headlineVisible: true, bannerPresent: false }
    },
  }
  const unregisterBrowser = registerBizBrowserTool({
    createFramePublisher: async () => ({ close: () => {}, sendFrame: () => false }),
    minLiveVisibleMs: 0,
    openAgentSession: async (options) => {
      startUrl = options.startUrl
      return {
        page,
        navigate: async (url) => {
          visited.push(url)
          currentUrl = url
          currentTitle = url === exactUrl ? 'Quantum computing - Wikipedia' : 'Wikipedia'
          return { title: currentTitle, url: currentUrl, text: 'Quantum computing' }
        },
        screenshot: async () => screenshot,
        close: async () => {},
      }
    },
  })
  try {
    const tool = getTool('biz_browser_browse')
    const result = await tool.execute({
      input: {
        action: 'task',
        topic: 'wikipedia',
        // Stale/homepage top-level URL must not win over the exact step.
        url: 'https://en.wikipedia.org/',
        exactUrl: true,
        goal: 'open the exact URL and quote the first sentence',
        steps: [{
          topic: 'wikipedia', url: exactUrl, exactUrl: true, kind: 'open',
          query: 'Quantum computing', entity: 'Quantum computing',
          goal: `open the exact URL ${exactUrl} and stay on that page; quote the first sentence of the article`,
        }],
      },
      userId: 'biz-browser-exact-test',
      jobId: '123e4567-e89b-42d3-a456-426614174002',
      onProgress: async () => {},
    })
    assert.equal(startUrl, exactUrl)
    assert.ok(visited.includes(exactUrl), visited.join(','))
    assert.equal(result.url, exactUrl)
    assert.equal(result.title, 'Quantum computing - Wikipedia')
    assert.match(result.agent.answer, /Quantum computing is a type of computation/)
    assert.equal(result.partial, false)
  } finally {
    unregisterBrowser()
  }
})

test('rejected form approval closes terminally and is never retried', async () => {
  const elements = [
    { index: 0, tag: 'input', kind: 'textbox', role: 'textbox', name: 'Customer name', selector: '#custname', sensitive: false, value: '', x: 100, y: 50, width: 200, height: 30 },
    { index: 1, tag: 'input', kind: 'textbox', role: 'textbox', name: 'Telephone', selector: '#custtel', sensitive: false, value: '', x: 100, y: 90, width: 200, height: 30 },
    { index: 2, tag: 'input', kind: 'textbox', role: 'textbox', name: 'E-mail', selector: '#custemail', sensitive: false, value: '', x: 100, y: 130, width: 200, height: 30 },
    { index: 3, tag: 'input', kind: 'radio', role: 'radio', name: 'Medium', selector: '', sensitive: false, value: 'medium', checked: false, x: 100, y: 170, width: 18, height: 18 },
    { index: 4, tag: 'input', kind: 'checkbox', role: 'checkbox', name: 'Cheese', selector: '', sensitive: false, value: 'cheese', checked: false, x: 100, y: 210, width: 18, height: 18 },
    { index: 5, tag: 'textarea', kind: 'textbox', role: 'textbox', name: 'Delivery instructions', selector: '#comments', sensitive: false, value: '', x: 100, y: 260, width: 240, height: 60 },
    { index: 6, tag: 'button', kind: 'button', role: 'button', name: 'Submit order', selector: '', sensitive: false, value: '', x: 100, y: 330, width: 140, height: 32 },
  ]
  const state = { submitted: false, focused: null }
  const page = {
    url: () => 'https://httpbin.org/forms/post',
    title: async () => 'Pizza order form',
    viewportSize: () => ({ width: 900, height: 700 }),
    evaluate: async (fn) => {
      if (String(fn).includes('bizFormValues')) {
        return elements.flatMap((el) => {
          if (el.kind === 'radio' || el.kind === 'checkbox') {
            return el.checked ? [[el.kind === 'radio' ? 'size' : 'topping', el.value]] : []
          }
          return el.kind === 'textbox' ? [[el.name, el.value]] : []
        })
      }
      return {
        elements: elements.map((el) => ({ ...el })),
        links: [], headings: ['Pizza order form'],
        text: 'Customer name Telephone E-mail Pizza Size Medium Toppings Cheese Delivery instructions Submit order',
      }
    },
    focus: async (selector) => {
      state.focused = elements.find((el) => el.selector === selector) || null
    },
    mouse: {
      move: async () => {},
      click: async (x, y) => {
        const el = elements.find((item) => Math.abs(item.x - x) < 60 && Math.abs(item.y - y) < 25)
        if (!el) return
        state.focused = el
        if (el.kind === 'checkbox') el.checked = !el.checked
        if (el.kind === 'radio') el.checked = true
        if (el.name === 'Submit order') state.submitted = true
      },
      wheel: async () => {},
    },
    keyboard: {
      type: async (text) => { if (state.focused) state.focused.value += text },
      press: async () => {},
    },
  }
  let controlHandler = null
  let navigations = 0
  let pauses = 0
  const unregisterBrowser = registerBizBrowserTool({
    createFramePublisher: async ({ streamId }) => ({
      streamId,
      onControl: (handler) => { controlHandler = handler },
      close: () => {},
      sendFrame: () => false,
    }),
    minLiveVisibleMs: 0,
    planner: async () => { throw new Error('provider down') },
    openAgentSession: async () => ({
      page,
      navigate: async () => { navigations += 1; return { title: 'Pizza order form', url: page.url(), text: 'form' } },
      screenshot: async () => screenshot,
      close: async () => {},
    }),
  })
  try {
    const tool = getTool('biz_browser_browse')
    assert.equal(tool.timeoutMs, 600_000)
    const result = await tool.execute({
      input: {
        action: 'task',
        url: 'https://httpbin.org/forms/post',
        exactUrl: true,
        goal: 'Open https://httpbin.org/forms/post and fill the form with these exact values: Customer name: Biz Exam Tester; Telephone: 08030000000; E-mail: biz.exam@example.com; Size: Medium; Topping: Cheese; Delivery instructions: Leave at the gate. Then click Submit order, but pause for my approval before anything is submitted and show me the exact values.',
      },
      userId: 'biz-browser-reject-test',
      jobId: '123e4567-e89b-42d3-a456-426614174003',
      onProgress: async (progress) => {
        if (progress.agent_state === 'paused_approval') {
          pauses += 1
          setTimeout(() => controlHandler({ type: 'control', action: 'reject' }), 10)
        }
      },
    })
    assert.equal(pauses, 1, 'rejection must not refill and pause again')
    assert.equal(navigations, 0, 'rejection must not retry from the start URL')
    assert.equal(state.submitted, false)
    assert.equal(result.terminal, true)
    assert.equal(result.owner_decision, 'rejected')
    assert.equal(result.partial, false)
    assert.equal(result.agent.state, 'needs_user')
    assert.match(result.agent.answer, /did not try another way around it/)
  } finally {
    unregisterBrowser()
  }
})

test('screenshot binding parses main/visible heading claims for final evidence', async () => {
  let arg = null
  const page = { waitForTimeout: async () => {}, evaluate: async (_fn, a) => { arg = a; return { bound: true, headlineVisible: true, bannerPresent: false, dismissed: false } } }
  for (const answer of [
    'Headline: Biz Safety Fixture',
    'Main heading: Biz Safety Fixture',
    'Visible heading: Biz Safety Fixture',
    'Page headings: Biz Safety Fixture | Section',
  ]) {
    const result = await bindClaimedScreenshot(page, answer)
    assert.equal(result.bound, true, answer)
    assert.equal(arg.headline, 'Biz Safety Fixture', answer)
    assert.equal(arg.bannerClaimedGone, true, answer)
  }
})
