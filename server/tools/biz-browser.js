import { getTool, registerTool } from './registry.js'
import { browsePublicPage, captureBizBrowserPreview } from '../computer/biz-browser.js'

export function registerBizBrowserTool(options = {}) {
  return registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Search for a topic, open the first public HTTPS result in Biz’s isolated headless browser, read its public page text, and return a small screenshot plus evidence. It never uses the paired laptop and requires approval before navigating.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 400 },
      },
      required: ['topic'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 60_000,
    describeAction: ({ topic }) => `Biz Computer will search the public web for "${topic}" and open the first result in its isolated browser. No laptop or external account will be used.`,
    prepareApproval: async () => ({ screenshot: await captureBizBrowserPreview(options.launchBrowser) }),
    auditDetails: ({ topic }) => ({ topic }),
    validate: (input) => typeof input?.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400,
    execute: async ({ input, userId, database, signal, onProgress }) => {
      const searchTool = getTool('web_search')
      if (!searchTool) throw new Error('Web search is unavailable. Configure Tavily or a read-only Pipedream web-search tool first.')
      const { screenshot, screenshot_bytes, ...result } = await browsePublicPage({
        topic: input.topic,
        signal,
        onProgress,
        launchBrowser: options.launchBrowser,
        resolveHost: options.resolveHost,
        search: (query, searchSignal) => searchTool.execute({
          input: { query, max_results: 5 },
          userId,
          database,
          signal: searchSignal,
        }),
      })
      if (!screenshot || screenshot_bytes > 32 * 1024) throw new Error('Biz Browser returned an invalid screenshot.')
      return result
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.url === 'string' &&
      typeof result.text === 'string' &&
      ['yes', 'no', 'unclear'].includes(result.free)),
  })
}
