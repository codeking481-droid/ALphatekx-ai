import { randomUUID } from 'node:crypto'
import { getTool, registerTool } from './registry.js'
import { config } from '../config.js'
import {
  browsePublicPage,
  captureBizBrowserPreview,
  getBizBrowserSessionPreview,
  normalizeBizBrowserUrl,
  performBizBrowserAction,
  searchDuckDuckGo,
} from '../computer/biz-browser.js'
import { createBizBrowserFramePublisher, getBizBrowserLiveFrameUrl } from '../computer/biz-browser-stream.js'
import { log } from '../observability/logger.js'

export function registerBizBrowserTool(options = {}) {
  return registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Use for requests to open, visit, browse, or inspect a public website, including current prices, pricing plans, features, news, or other live page details. Open a supplied public HTTPS URL directly, search for a site by name, or click, type, scroll, and capture a screenshot on the last-opened page. Return only the actual visited URL, page title, extracted page text, pricing evidence, and screenshot from the browser. Never answer live site facts from memory. Exact URLs are never searched or replaced by similar-name sites. Browser actions are approval-gated and limited to public HTTPS.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 400 },
        url: { type: 'string', minLength: 1, maxLength: 2_000 },
        action: { type: 'string', enum: ['open', 'click', 'type', 'scroll', 'screenshot'] },
        target: { type: 'string', minLength: 1, maxLength: 200 },
        text: { type: 'string', minLength: 1, maxLength: 2_000 },
        direction: { type: 'string', enum: ['up', 'down'] },
      },
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 60_000,
    describeAction: (input) => {
      const action = input.action || 'open'
      if (action === 'open') return `Biz Computer will open ${input.url || input.topic} in an isolated browser.`
      if (action === 'click') return `Biz Computer will click the visible control named "${input.target}" on the last-opened page.`
      if (action === 'type') return `Biz Computer will type ${JSON.stringify(input.text)} into the visible field "${input.target}" on the last-opened page.`
      if (action === 'scroll') return `Biz Computer will scroll ${input.direction || 'down'} on the last-opened page.`
      return 'Biz Computer will capture a screenshot of the last-opened page.'
    },
    prepareApproval: async ({ input, userId }) => ({
      screenshot: (input?.action && input.action !== 'open')
        ? await getBizBrowserSessionPreview(userId)
        : await captureBizBrowserPreview(options.launchBrowser),
    }),
    auditDetails: ({ action = 'open', topic, url, target }) => ({ action, topic, url, target }),
    validate: (input) => {
      const action = input?.action || 'open'
      if (!['open', 'click', 'type', 'scroll', 'screenshot'].includes(action)) return false
      if (action === 'open') {
        return (typeof input.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400) ||
          (typeof input.url === 'string' && normalizeBizBrowserUrl(input.url) && input.url.length <= 2_000)
      }
      if (action === 'click') return typeof input.target === 'string' && input.target.trim().length > 0 && input.target.length <= 200
      if (action === 'type') return typeof input.target === 'string' && input.target.trim().length > 0 &&
        typeof input.text === 'string' && input.text.trim().length > 0 && input.text.length <= 2_000
      if (action === 'scroll') return input.direction === undefined || ['up', 'down'].includes(input.direction)
      return true
    },
    execute: async ({ input, userId, database, signal, onProgress, jobId }) => {
      const action = input.action || 'open'
      if (action !== 'open') {
        const result = await performBizBrowserAction({
          userId,
          action,
          target: input.target,
          text: input.text,
          direction: input.direction,
          signal,
          onProgress,
        })
        if (typeof result.screenshot !== 'string' || result.screenshot_bytes > 32 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        return result
      }
      const searchTool = getTool('web_search')
      const streamId = randomUUID()
      const streamUrl = `/api/computer/live/${encodeURIComponent(streamId)}`
      const liveFrameUrl = getBizBrowserLiveFrameUrl(streamId, jobId)
      let framePublisher
      let streamUnavailable = false
      let streamUnavailableReason = null
      log('info', 'computer.biz_browser_stream.requested', { userId, jobId, streamId, streamUrl, liveFrameUrl })
      await onProgress({
        stage: 'biz_browser',
        message: 'Preparing Biz Computer Live Video.',
        stream_id: streamId,
        streamId,
        stream_url: streamUrl,
        streamUrl,
        live_frame_url: liveFrameUrl,
        liveFrameUrl,
        steps: ['Preparing Biz Computer Live Video'],
      })
      try {
        framePublisher = await (options.createFramePublisher || createBizBrowserFramePublisher)({
          userId,
          jobId,
          streamId,
          secret: config.authSecret,
          apiUrl: config.bizBrowserStreamApiUrl,
          signal,
        })
      } catch (error) {
        streamUnavailable = true
        streamUnavailableReason = error.message || 'The live video publisher could not be started.'
        log('warn', 'computer.biz_browser_stream.publisher_unavailable', {
          userId,
          jobId,
          streamId,
          liveFrameUrl,
          error: streamUnavailableReason,
        })
        await onProgress({
          stage: 'biz_browser',
          message: 'Live video unavailable, showing screenshot.',
          live_stream_unavailable: true,
          live_video_error: streamUnavailableReason,
          stream_id: streamId,
          streamId,
          stream_url: streamUrl,
          streamUrl,
          live_frame_url: liveFrameUrl,
          liveFrameUrl,
        })
      }
      let liveSessionRetained = false
      try {
        const { screenshot_bytes, ...result } = await browsePublicPage({
          topic: input.topic,
          url: input.url,
          userId,
          signal,
          onProgress,
          framePublisher,
          streamId,
          jobId,
          liveFrameUrl,
          streamUnavailable,
          streamUnavailableReason,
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
        if (typeof result.screenshot !== 'string' || screenshot_bytes > 32 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        return result
      } finally {
        if (!liveSessionRetained) framePublisher?.close()
      }
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.url === 'string' &&
      typeof result.title === 'string' &&
      typeof result.text === 'string' &&
      typeof result.screenshot === 'string' &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(result.screenshot) &&
      ['yes', 'no', 'unclear'].includes(result.free)),
  })
}
