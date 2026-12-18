import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import { getTool, registerTool } from './registry.js'
import { bizBrowserRequiresApproval, extractiveStepAnswer, registerBizBrowserTool } from './biz-browser.js'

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
