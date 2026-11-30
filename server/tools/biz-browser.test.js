import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import { getTool, registerTool } from './registry.js'
import { registerBizBrowserTool } from './biz-browser.js'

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
    assert.equal(tool.requiresApproval, true)
    const preview = await tool.prepareApproval({})
    assert.match(preview.screenshot, /^data:image\/jpeg;base64,/)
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
