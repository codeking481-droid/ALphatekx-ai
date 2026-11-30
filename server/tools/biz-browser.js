import { getTool, registerTool } from './registry.js'
import { config } from '../config.js'
import { browsePublicPage, captureBizBrowserPreview, searchDuckDuckGo } from '../computer/biz-browser.js'
import { createBizBrowserFramePublisher } from '../computer/biz-browser-stream.js'

export function registerBizBrowserTool(options = {}) {
  return registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Open a supplied public HTTPS URL directly, or search for a topic and open a public HTTPS result in Biz’s isolated headless browser. Tavily is optional; DuckDuckGo and a public search-page fallback are available. Read page text and evidence, then stream Biz Computer Live Video in Chat after approval.',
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
    describeAction: ({ topic }) => `Biz Computer will open the supplied HTTPS URL or search the public web for "${topic}" and open a result. Tavily is optional; no laptop or external account will be used.`,
    prepareApproval: async () => ({ screenshot: await captureBizBrowserPreview(options.launchBrowser) }),
    auditDetails: ({ topic }) => ({ topic }),
    validate: (input) => typeof input?.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400,
    execute: async ({ input, userId, database, signal, onProgress, jobId }) => {
      const searchTool = getTool('web_search')
      let framePublisher
      let streamUnavailable = false
      try {
        framePublisher = await (options.createFramePublisher || createBizBrowserFramePublisher)({
          userId,
          jobId,
          secret: config.authSecret,
          apiUrl: config.bizBrowserStreamApiUrl,
          signal,
        })
      } catch {
        streamUnavailable = true
        await onProgress({
          stage: 'biz_browser',
          message: 'Live video unavailable, showing screenshot.',
          live_stream_unavailable: true,
        })
      }
      let liveSessionRetained = false
      try {
        const { screenshot, screenshot_bytes, ...result } = await browsePublicPage({
          topic: input.topic,
          signal,
          onProgress,
          framePublisher,
          streamUnavailable,
          launchBrowser: options.launchBrowser,
          resolveHost: options.resolveHost,
          search: searchTool
            ? (query, searchSignal) => searchTool.execute({
                input: { query, max_results: 5 },
                userId,
                database,
                signal: searchSignal,
              })
            : undefined,
          fallbackSearch: options.fallbackSearch || searchDuckDuckGo,
          liveSessionDurationMs: options.liveSessionDurationMs,
          onLiveSessionRetained: () => { liveSessionRetained = true },
        })
        if (!screenshot || screenshot_bytes > 32 * 1024) throw new Error('Biz Browser returned an invalid screenshot.')
        return result
      } finally {
        if (!liveSessionRetained) framePublisher?.close()
      }
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.url === 'string' &&
      typeof result.text === 'string' &&
      ['yes', 'no', 'unclear'].includes(result.free)),
  })
}
