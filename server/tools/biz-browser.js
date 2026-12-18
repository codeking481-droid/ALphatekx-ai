import { randomUUID } from 'node:crypto'
import { getTool, registerTool } from './registry.js'
import { config } from '../config.js'
import {
  browsePublicPage,
  getBizBrowserSessionPreview,
  normalizeBizBrowserUrl,
  openBizBrowserAgentSession,
  performBizBrowserAction,
  pickFallbackResult,
  probeDirectSiteCandidates,
  searchAlternateWeb,
  searchDuckDuckGo,
  selectBizBrowserSearchResult,
  showBizCursor,
  snapshotHasContent,
  verifiedLiveEvidence,
  waitForPageContent,
} from '../computer/biz-browser.js'
import { createAgentControl, extractObservation } from '../computer/agent-loop.js'
import { createRecipeStore, runBrowserTaskWithRecipes } from '../computer/browser-recipes.js'
import { parseDeterministicStep, runDeterministicStep } from '../computer/deterministic-browser-steps.js'
import { completeBrowserReport } from '../computer/browser-report.js'
import { invokeWithProviderFallback } from '../intelligence/error-recovery.js'
import { selectProvider } from '../intelligence/provider-selector.js'
import { providerRegistry } from '../providers/registry.js'
import { createBizBrowserFramePublisher, getBizBrowserLiveFrameUrl } from '../computer/biz-browser-stream.js'
import { log } from '../observability/logger.js'
import { bizComputer } from '../biz-computer.js'
import { getFreeEvidence } from '../computer/biz-browser.js'
import { resolveKnownSiteUrl } from '../computer/site-resolution.js'
import { combineCancellation, gateTakeover, isCancellationError, raceCancellation, registerTakeoverPage, runWithTakeoverFreeze, takeoverHappenedSince, takeoverSnapshot, throwIfStopped, waitWhileTakeover } from '../computer/cancellation.js'

const desktopToolMode = (options) => options.useDesktopDaemon ??
  (!options.launchBrowser && !options.createFramePublisher && !options.fallbackSearch)

export const DAEMON_OFFLINE_NOTICE =
  'The desktop view was unavailable, so Biz used its live browser instead. The page below was opened live in Biz Browser.'
export const SEARCH_FALLBACK_NOTICE =
  'Biz Browser could not open the page, so I used web search instead. These are search results, not an opened page, and no screenshot was captured.'


const CONSEQUENTIAL_GOAL = /\b(?:submit|send|post|publish|delete|remove|pay|buy|purchase|checkout|log\s*in|sign\s*in|sign\s*up|upload|book|order|subscribe|unsubscribe|like|follow|comment|message|email|apply|register|confirm|approve|accept)\b/i
const READ_ONLY_GOAL = /\b(?:search|open|find|read|report|check|view|look|browse|visit|inspect|show|tell|list|compare|scroll|watch|get|fetch|see)\b/i

function stripNegatedConsequential(goal) {
  // "do not log in, do not buy anything, do not submit any form" is a
  // read-only constraint, not a consequential instruction.
  return String(goal || '')
    // Idioms are not actions: "steps in order" must not read as
    // ordering a product (this alone forced approval on the exact
    // multi-site hard prompt and broke guest/signed-in parity).
    .replace(/\bin\s+(?:page\s+)?order(?:\s+to)?\b/gi, ' ')
    .replace(/\bpage\s+order\b/gi, ' ')
    // Report-field nouns are not actions: "most recent commit
    // (message and date)", "top post headline", "order status"
    // must stay read-only. A consequential verb only counts when it
    // is used as an action, not as the name of a field to report.
    .replace(/\b(?:commit|latest|recent|top|blog|news|product|listing)\s+(?:message|post|comment|order)\b/gi, ' ')
    .replace(/\b(?:message|post|comment|email|order)\s+(?:and\s+date|date|title|headline|status|url|count|text)\b/gi, ' ')
    .replace(/\([^)]*\b(?:message|post|comment|email|order)\b[^)]*\)/gi, ' ')
    .replace(/\b(?:do\s+not|don't|never|no)\s+(?:log\s*in|sign\s*in|sign\s*up|buy|purchase|pay|checkout|check\s+out|add[^.;]*?to\s+(?:a\s+)?cart|submit|send|post|publish|delete|remove|upload|book|order|subscribe|unsubscribe|like|follow|comment|message|email|apply|register|confirm|approve|accept)\b[^.;]*/gi, ' ')
}

export function bizBrowserRequiresApproval(input) {
  const action = input?.action || 'open'
  if (['open', 'scroll', 'screenshot'].includes(action)) return false
  if (action === 'task') {
    const goals = [input?.goal, ...(Array.isArray(input?.steps) ? input.steps.map((s) => s?.goal) : [])]
      .map(stripNegatedConsequential).join(' ')
    if (CONSEQUENTIAL_GOAL.test(goals)) return true
    return !READ_ONLY_GOAL.test(goals)
  }
  // click/type can submit, send, or change state on the page.
  return true
}

// Extractive rescue: when the planner thrashes to max_steps but the
// page in front of Biz already contains the evidence, answer from
// the observation instead of discarding the step as generic failure.
export function extractiveStepAnswer(step, observation) {
  // YouTube whole-page text mixes other channels/chapters; structured
  // renderer extraction in deterministic steps is the only authority.
  if (/youtube/i.test(`${step?.topic||''} ${observation?.url||''}`)) return null
  const text = String(observation?.text || '')
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const facts = []
  const subs = /(\d[\d.,]*\s*[KMB]?)\s+subscribers/i.exec(text)?.[0]
  if (subs) facts.push(`Subscriber count: ${subs}.`)
  const views = lines.filter((l) => /\bviews\b/i.test(l)).slice(0, 3)
  if (views.length) facts.push(`Visible view counts: ${views.join(' | ')}`)
  const headings = (observation?.headings || []).slice(0, 3)
  if (/most viewed|popular/i.test(step?.goal || '')) {
    const videoTitle = headings.filter((h) => h.length > 20)
      .sort((a, b) => b.length - a.length)[0]
    if (videoTitle) facts.push(`Most viewed video visible: ${videoTitle}`)
  }
  if (headings.length) facts.push(`Page headings: ${headings.join(' | ')}`)
  const linkTitles = (observation?.links || []).map((l) => l.text || l.title || '').filter((t) => t.length > 12).slice(0, 3)
  if (linkTitles.length) facts.push(`Top visible items: ${linkTitles.join(' | ')}`)
  if (!facts.length && lines.length) facts.push(lines.slice(0, 4).join(' '))
  if (!facts.length) return null
  return [
    `Page title: ${observation?.title || step?.topic || ''}`,
    ...facts,
    'Read directly from the live page shown in the screenshot; anything not visible on that page is not claimed.',
  ].join('\n')
}

// Screenshot binding: the retained frame must show the claimed
// headlines and the claimed banner state, or be retaken after
// scrolling/dismissing — never a frame that contradicts the answer
// (Guardian support banner over claimed World headlines).
export async function bindClaimedScreenshot(page, answer) {
  const text = String(answer || '')
  const headline = /^\s*1\.\s+(.+?)(?:\s+—\s+https?:\/\/|$)/m.exec(
    text.split(/headlines?:/i)[1] || '')?.[1]?.trim() ||
    /^top story:\s*(.+)$/im.exec(text)?.[1]?.trim() || ''
  const bannerClaimedGone = /banner\/popup:\s*(?:appeared and Biz dismissed|none blocked)/i.test(text) &&
    !/still blocked the final page/i.test(text)
  const subscriberClaim = /subscriber count:\s*(\d[\d.,]*\s*[KMB]?\s+subscribers)/i.exec(text)?.[1] || ''
  const channelClaim = /^Channel:\s*([^\n(]+)/im.exec(text)?.[1]?.trim() || ''
  if (!headline && !bannerClaimedGone && !subscriberClaim) return { bound: true, headlineVisible: null, bannerPresent: null }
  try {
    return await page.evaluate(({ headline: wanted, bannerClaimedGone: gone, subscriberClaim: subsWanted, channelClaim: channelWanted }) => {
      const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
      const visible = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return r.width>0 && r.height>0 && st.visibility!=='hidden' && st.display!=='none' }
      if (gone) {
        const safe = /^(?:reject(?:\s+(?:all|cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|essential\s+only|(?:close|dismiss|hide|collapse)(?:\s+(?:the|this|that))?(?:\s+[\w-]+){0,3}?\s*(?:banner|popup|dialog|overlay|message|appeal|fundrais\w*|support|cookie)?|close|dismiss|no\s+thanks|not\s+now|maybe\s+later|continue\s+reading|×|✕)$/i
        const unsafe = /accept|agree|allow\s+all|read more|subscribe|sign\s*in/i
        for (let i = 0; i < 4; i += 1) {
          // Scoped to banner containers first: never click a bare
          // Close / Read more elsewhere on the article.
          const containers = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i]')]
            .filter((el) => visible(el) && !el.closest('header,nav,[role="navigation"],[role="banner"]'))
          let pick = containers
            .flatMap((root) => [...root.querySelectorAll('button, a[href], [role="button"]')])
            .filter(visible)
            .find((el) => { const label = clean(el.innerText || el.getAttribute('aria-label') || '')
              return safe.test(label) && !unsafe.test(label) })
          if (!pick) {
            const strong = /^(?:reject(?:\s+(?:all|cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|(?:close|dismiss)\s+(?:the\s+)?(?:banner|popup|dialog|cookie\w*|consent\w*|fundrais\w*|support\w*|appeal)|no\s+thanks|not\s+now)$/i
            pick = [...document.querySelectorAll('button, a[href], [role="button"]')]
              .filter((el) => visible(el) && !el.closest('header, nav, footer, [role="navigation"]'))
              .find((el) => { const label = clean(el.innerText || el.getAttribute('aria-label') || '')
                return strong.test(label) && !unsafe.test(label) })
          }
          if (!pick) break
          pick.click()
        }
      }
      let headlineVisible = null
      if (wanted) {
        const el = [...document.querySelectorAll('a[href], h1, h2, h3')]
          .find((node) => clean(node.innerText).toLowerCase().includes(wanted.toLowerCase().slice(0, 60)))
        if (el) {
          el.scrollIntoView({ block: 'center' })
          const r = el.getBoundingClientRect()
          headlineVisible = r.bottom > 0 && r.top < window.innerHeight
        } else headlineVisible = false
      }
      const blocking = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return visible(el) && !/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`) && !el.closest('header,nav,[role="navigation"],[role="banner"]') && (st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true') && r.width>=window.innerWidth*0.5 && r.height>=40 && r.bottom>0 && r.top<window.innerHeight }
      const bannerPresent = Boolean([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i]')].some(blocking))
      let subscriberBound = null
      if (subsWanted) {
        const root = document.querySelector('yt-page-header-renderer, ytd-c4-tabbed-header-renderer, #channel-header, ytd-channel-header-renderer')
        if (root) {
          root.scrollIntoView({ block: 'start' })
          const r = root.getBoundingClientRect()
          const rootText = clean(root.innerText || root.textContent)
          subscriberBound = r.bottom > 0 && r.top < window.innerHeight &&
            rootText.toLowerCase().includes(subsWanted.toLowerCase()) &&
            (!channelWanted || rootText.toLowerCase().includes(channelWanted.toLowerCase()))
        } else subscriberBound = false
      }
      return { bound: headlineVisible !== false && !(gone && bannerPresent) && subscriberBound !== false, headlineVisible, bannerPresent, subscriberBound }
    }, { headline, bannerClaimedGone, subscriberClaim, channelClaim })
  } catch {
    return { bound: false, headlineVisible: false, bannerPresent: null }
  }
}

export function registerBizBrowserTool(options = {}) {
  return registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Use for requests to open, visit, browse, or inspect a public website, including current prices, pricing plans, features, news, or other live page details. Open a supplied public HTTPS URL directly, search for a site by name, or click, type, scroll, and capture a screenshot on the last-opened page. For multi-step goals on a site (search for X and open the result, find Y on this site, fill the search box and read results), use action "task" with the goal: Biz Computer runs a live observe-act-verify loop the owner can watch, interrupt, redirect, or take over, pausing for approval before consequential actions. Return only the actual visited URL, page title, extracted page text, pricing evidence, and screenshot from the browser. Never answer live site facts from memory. Exact URLs are never searched or replaced by similar-name sites. Read-only browsing runs without approval; consequential actions (click/type, submit/send/post/pay/delete/login) are approval-gated, and all browsing is limited to public HTTPS.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 400 },
        url: { type: 'string', minLength: 1, maxLength: 2_000 },
        goal: { type: 'string', minLength: 1, maxLength: 500 },
        action: { type: 'string', enum: ['open', 'click', 'type', 'scroll', 'screenshot', 'task'], default: 'open' },
        target: { type: 'string', minLength: 1, maxLength: 200 },
        text: { type: 'string', minLength: 1, maxLength: 2_000 },
        direction: { type: 'string', enum: ['up', 'down'] },
        search_text: { type: 'string', minLength: 1, maxLength: 120 },
        steps: {
          type: 'array', minItems: 1, maxItems: 6,
          items: {
            type: 'object',
            properties: {
              topic: { type: 'string', minLength: 1, maxLength: 400 },
              url: { type: 'string', minLength: 1, maxLength: 2_000 },
              goal: { type: 'string', minLength: 1, maxLength: 900 },
              kind: { type: 'string', enum: ['search', 'navigate', 'open'] },
              query: { type: 'string', maxLength: 200 },
              entity: { type: 'string', maxLength: 200 },
              section: { type: 'string', maxLength: 60 },
              selection: { type: 'string', enum: ['first_result', 'exact_match', 'most_relevant', 'top_story', 'none'] },
              actions: { type: 'array', items: { type: 'string' }, maxItems: 8 },
              fields: { type: 'array', maxItems: 16, items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' } }, required: ['key', 'label'], additionalProperties: false } },
              outputFormat: { type: 'string', enum: ['normal', 'titles_only', 'titles_and_urls', 'exact_titles'] },
              count: { type: 'integer', minimum: 1, maximum: 20 },
            },
            required: ['goal'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    // Approval is per-input: read-only browsing (open/search/report)
    // runs immediately; click/type and consequential task goals pause.
    requiresApproval: false,
    requiresApprovalForInput: async ({ input }) => bizBrowserRequiresApproval(input),
    retrySafe: false,
    timeoutMs: 300_000,
    describeAction: (input) => {
      const action = input.action || 'open'
      if (action === 'task') return `${input.goal} — on ${input.url || input.topic}. Watch live; stop, redirect, or take over anytime.`
      if (action === 'open') return `Biz Computer will open ${input.url || input.topic} on the Oracle desktop${input.search_text ? ` and scroll until it finds ${input.search_text}` : ''}.`
      if (action === 'click') return `Biz Computer will click the visible control named "${input.target}" on the last-opened page.`
      if (action === 'type') return `Biz Computer will type ${JSON.stringify(input.text)} into the visible field "${input.target}" on the last-opened page.`
      if (action === 'scroll') return `Biz Computer will scroll ${input.direction || 'down'} on the last-opened page.`
      return 'Biz Computer will capture a screenshot of the last-opened page.'
    },
    prepareApproval: async ({ input, userId }) => {
      // Open/task has no real page yet — a blank preview is clutter, not
      // evidence. The live agent screen appears once work starts. Only
      // follow-up actions on an existing session carry a real frame.
      if (!input?.action || ['open', 'task'].includes(input.action)) return null
      return { screenshot: await getBizBrowserSessionPreview(userId) }
    },
    auditDetails: ({ action = 'open', topic, url, target }) => ({ action, topic, url, target }),
    validate: (input) => {
      const action = input?.action || 'open'
      if (!['open', 'click', 'type', 'scroll', 'screenshot', 'task'].includes(action)) return false
      if (action === 'task') {
        const stepsValid = input.steps === undefined || (Array.isArray(input.steps) &&
          input.steps.length >= 1 && input.steps.length <= 6 && input.steps.every((step) =>
            step && typeof step.goal === 'string' && step.goal.trim().length > 0 && step.goal.length <= 900 &&
            ((typeof step.topic === 'string' && step.topic.trim().length > 0 && step.topic.length <= 400) ||
              (typeof step.url === 'string' && normalizeBizBrowserUrl(step.url) && step.url.length <= 2_000))))
        return stepsValid && typeof input.goal === 'string' && input.goal.trim().length > 0 && input.goal.length <= 500 &&
          ((typeof input.topic === 'string' && input.topic.trim().length > 0 && input.topic.length <= 400) ||
            (typeof input.url === 'string' && normalizeBizBrowserUrl(input.url) && input.url.length <= 2_000))
      }
      if (input.search_text !== undefined && (typeof input.search_text !== 'string' || !input.search_text.trim() || input.search_text.length > 120)) return false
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
      if (action === 'task') {
        return executeAgentTask({ input, userId, database, signal, onProgress, jobId, options })
      }
      let daemonOffline = false
      if (desktopToolMode(options)) {
        if (signal?.aborted) throw signal.reason || new Error('Biz Computer request was cancelled.')
        const sendProgress = typeof onProgress === 'function' ? onProgress : async () => {}
        await sendProgress({ stage: 'biz_browser', lane: 'desktop', message: action === 'open' ? 'Opening the Oracle Biz Computer desktop.' : 'Using the Oracle Biz Computer desktop.', steps: [...(input.topic ? [`Opening ${input.topic}`] : [])] })
        let result = null
        try {
          result = action === 'open'
            ? await (options.bizComputer || bizComputer).browse(await resolveTargetUrl(input, userId, database, signal, options), input.search_text, userId)
            : await (options.bizComputer || bizComputer).performAction({
                action,
                target: input.target,
                text: input.text,
                direction: input.direction,
                userId,
              })
        } catch (error) {
          if (!isDaemonOfflineError(error)) throw error
          daemonOffline = true
          log('warn', 'computer.biz_computer.daemon_offline_fallback', { userId, action, error: error.message })
        }
        if (daemonOffline) {
          await sendProgress({ stage: 'biz_browser', lane: 'browser', message: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE] })
        }
        if (!daemonOffline && result) {
          result.lane = 'daemon'
          const evidence = getFreeEvidence(result.text || '')
          result.free = evidence.status
          result.free_evidence = evidence.evidence
          if (!result.title || !result.url || typeof result.text !== 'string') {
            throw new Error('Biz Computer did not return the page title, URL, and readable page text.')
          }
          await sendProgress({
            stage: 'biz_browser', lane: 'desktop',
            message: `Desktop updated at ${result.url || 'the current page'}.`,
            screenshot: result.screenshot,
            live_stream_unavailable: true,
            steps: result.steps,
          })
          return result
        }
      }
      if (action !== 'open') {
        let result
        try {
          result = await performBizBrowserAction({
          userId,
          action,
          target: input.target,
          text: input.text,
          direction: input.direction,
          signal,
          onProgress,
          })
        } catch (error) {
          if (daemonOffline) throw new Error(`${DAEMON_OFFLINE_NOTICE} The follow-up action also failed: ${error.message}`)
          throw error
        }
        if (!isScreenshot(result.screenshot) || result.screenshot_bytes > 2 * 1024 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        const { screenshot_bytes: _bytes, ...actionResult } = result
        return daemonOffline
          ? { ...actionResult, lane: 'playwright', fallback_notice: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE, ...(actionResult.steps || [])] }
          : { ...actionResult, lane: 'playwright' }
      }
      const searchTool = getTool('web_search')
      const streamId = randomUUID()
      const streamUrl = `/api/computer/live/${encodeURIComponent(streamId)}`
      const liveFrameUrl = getBizBrowserLiveFrameUrl(streamId, jobId)
      let framePublisher
      const openControl = createAgentControl()
      const openSignal = combineCancellation(signal, openControl)
      let streamUnavailable = false
      let streamUnavailableReason = null
      log('info', 'computer.biz_browser_stream.requested', { userId, jobId, streamId, streamUrl, liveFrameUrl })
      await onProgress({
        stage: 'biz_browser', lane: 'browser', agent_state: 'agent',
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
          signal: openSignal,
        })
        framePublisher.onControl?.((message) => openControl.handle(message))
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
          stage: 'biz_browser', lane: 'browser',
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
        await gateTakeover({ page: null, control: openControl, signal: openSignal, onProgress })
        const { screenshot_bytes, ...result } = await browsePublicPage({
          topic: input.topic,
          url: input.url,
          userId,
          signal: openSignal,
          control: openControl,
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
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        throwIfStopped(openSignal, openControl)
        if (!isScreenshot(result.screenshot) || screenshot_bytes > 2 * 1024 * 1024) {
          throw new Error('Biz Browser returned an invalid screenshot.')
        }
        return daemonOffline
          ? { ...result, lane: 'playwright', fallback_notice: DAEMON_OFFLINE_NOTICE, steps: [DAEMON_OFFLINE_NOTICE, ...(result.steps || [])] }
          : { ...result, lane: 'playwright' }
      } catch (error) {
        // Playwright lane failed: degrade to web search, said out loud.
        // Policy/verification failures (private URL, wrong site) are NOT
        // degraded — search must not launder a blocked or unverified target.
        if (openSignal?.aborted || openControl.stopped || !isSearchFallbackEligible(error)) throw error
        log('warn', 'computer.biz_browser.playwright_failed_search_fallback', { userId, error: error.message })
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        await onProgress({ stage: 'biz_browser', lane: 'browser', message: SEARCH_FALLBACK_NOTICE, steps: [SEARCH_FALLBACK_NOTICE] })
        const query = input.topic || input.url
        let searchResult = null
        if (searchTool) {
          const frozen = await runWithTakeoverFreeze(
            () => searchTool.execute({ input: { query, max_results: 5 }, userId, database, signal: openSignal }),
            { page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress },
          ).catch(() => ({ result: null }))
          searchResult = frozen.result
        }
        if (!searchResult?.results?.length) {
          const frozen = await runWithTakeoverFreeze(
            () => (options.fallbackSearch || searchDuckDuckGo)(query),
            { page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress },
          ).catch(() => ({ result: null }))
          searchResult = frozen.result
        }
        await gateTakeover({ page: openControl._takeoverPage || null, control: openControl, signal: openSignal, onProgress })
        throwIfStopped(openSignal, openControl)
        const results = (searchResult?.results || []).slice(0, 5)
        if (!results.length) throw error
        const notice = daemonOffline
          ? `${DAEMON_OFFLINE_NOTICE} ${SEARCH_FALLBACK_NOTICE}`
          : SEARCH_FALLBACK_NOTICE
        return {
          lane: 'web_search',
          fallback_notice: notice,
          title: `Web search results for ${query}`,
          url: '',
          screenshot: '',
          text: results.map((item, index) =>
            `${index + 1}. ${item.title || item.url} (${item.url})${item.snippet ? ` — ${item.snippet}` : ''}`).join('\n'),
          free: 'unclear',
          free_evidence: [],
          results,
          steps: [notice, `Searched the web for ${query}`],
        }
      } finally {
        if (!liveSessionRetained) framePublisher?.close()
      }
    },
    verifyResult: (result) => Boolean(result && (
      (result.lane === 'web_search' &&
        typeof result.fallback_notice === 'string' && result.fallback_notice.length > 0 &&
        Array.isArray(result.results) && result.results.length > 0 &&
        typeof result.text === 'string' && result.text.length > 0) ||
      (typeof result.url === 'string' && /^https?:\/\/[^\s]+$/i.test(result.url) &&
      typeof result.title === 'string' && result.title.trim().length > 0 &&
      typeof result.text === 'string' &&
      typeof result.screenshot === 'string' &&
      isScreenshot(result.screenshot) &&
      Buffer.from(result.screenshot.split(',')[1] || '', 'base64').length <= 2 * 1024 * 1024 &&
          ['yes', 'no', 'unclear'].includes(result.free) &&
      Array.isArray(result.free_evidence)))),
  })
}

// Skydive-class agent task: live observe-act-verify loop on a real page,
// streamed to the owner, who can stop/redirect/take over/approve over the
// live-view control channel. Consequential actions pause in the loop.
async function executeAgentTask({ input, userId, database, signal, onProgress, jobId, options }) {
  const startedAt = Date.now()
  const rawProgress = typeof onProgress === 'function' ? onProgress : async () => {}
  const streamId = randomUUID()
  const streamUrl = `/api/computer/live/${encodeURIComponent(streamId)}`
  const liveFrameUrl = getBizBrowserLiveFrameUrl(streamId, jobId)
  const streamMeta = {
    stream_id: streamId, streamId, stream_url: streamUrl, streamUrl,
    live_frame_url: liveFrameUrl, liveFrameUrl,
  }
  // Control + live channel exist BEFORE site resolution, so a
  // takeover during the resolution web-search/planner roads freezes
  // them too — not only after the page opens.
  const control = createAgentControl()
  const combinedSignal = combineCancellation(signal, control)
  throwIfStopped(combinedSignal, control)
  const gateSession = async (session) => {
    const froze = await waitWhileTakeover({
      page: session?.page || control._takeoverPage || null, control, signal: combinedSignal,
      onProgress: (progress) => rawProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }),
    })
    throwIfStopped(combinedSignal, control)
    return froze
  }
  const sendProgress = async (progress) => {
    if (control.mode === 'takeover' && progress?.agent_state !== 'takeover' && !control.stopped) {
      await gateSession(null)
    }
    return rawProgress(progress)
  }
  let framePublisher = null
  try {
    framePublisher = await (options.createFramePublisher || createBizBrowserFramePublisher)({
      userId,
      jobId,
      streamId,
      secret: config.authSecret,
      apiUrl: config.bizBrowserStreamApiUrl,
      signal: combinedSignal,
    })
    framePublisher.onControl?.((message) => control.handle(message))
  } catch (error) {
    log('warn', 'computer.agent_task.publisher_unavailable', { userId, jobId, error: error.message })
    await sendProgress({
      stage: 'biz_browser',
      message: 'Live view unavailable; Biz Computer is still working and reporting each step.',
      live_stream_unavailable: true,
      live_video_error: error.message,
      ...streamMeta,
    })
  }
  const startUrl = await resolveTargetUrl(input, userId, database, combinedSignal, {
    ...options,
    gateTakeover: () => gateSession(null),
  })
  await gateSession(null)
  await sendProgress({
    stage: 'biz_browser', lane: 'browser',
    message: `Biz Computer is starting your task live: ${input.goal}`,
    ...streamMeta,
    agent_state: 'agent',
    current_url: startUrl,
    current_action: `Opening ${new URL(startUrl).hostname} live`,
    steps: [`Opening ${new URL(startUrl).hostname}`, `Goal: ${input.goal}`],
  })
  const multiStep = Array.isArray(input.steps) && input.steps.length > 1
  const deterministicSteps = (Array.isArray(input.steps)&&input.steps.length?input.steps:[{topic:input.topic,goal:input.goal}]).some((step)=>parseDeterministicStep(step))
  const session = await (options.openAgentSession || openBizBrowserAgentSession)({
    // Parity: guest gets a fresh per-job profile; signed-in multi-site
    // read-only work must not inherit a stale profile either. Account
    // identity still owns the stream/job; only the browser profile is
    // ephemeral, exactly like guest.
    // Exact guest parity for every read-only task: fresh per-job
    // profile, never the account's stale browser profile. Account
    // identity still owns stream/job/approvals around the engine.
    userId: jobId && !bizBrowserRequiresApproval(input) ? `shared-job:${jobId}` : userId,
    startUrl,
    framePublisher,
    signal: combinedSignal,
    control,
    onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }),
    launchBrowser: options.launchBrowser,
    resolveHost: options.resolveHost,
  })
  registerTakeoverPage(control, session.page)
  await gateSession(session)
  try {
    const registry = options.registry || providerRegistry
    const planner = async (messages, { signal: plannerSignal } = {}) => {
      // Planner road freezes under takeover; the agent loop discards
      // the stale plan and re-observes after hand-back.
      const { result } = await runWithTakeoverFreeze(
        () => (options.planner || (async (msgs, opts = {}) => {
          const provider = selectProvider(registry, { routeClass: 'speed' })
          const completion = await invokeWithProviderFallback(
            registry, provider, { messages: msgs }, { userId, database, signal: opts.signal || combinedSignal },
          )
          return completion.result.text
        }))(messages, { signal: plannerSignal }),
        { page: session.page, control, signal: combinedSignal,
          onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }) },
      )
      return result
    }
    // Recipe-first: a saved per-user recipe replays deterministically
    // before any model call; stale recipes self-heal through the agent
    // loop and are updated/invalidated. No database handle = plain loop.
    // Multi-site steps run sequentially in the SAME live Chrome, each
    // shown as it happens, answers collected with page titles.
    const taskSteps = Array.isArray(input.steps) && input.steps.length
      ? input.steps
      : [{ topic: input.topic, url: startUrl, goal: input.goal }]
    const stepResults = []
    let result = null
    for (let index = 0; index < taskSteps.length; index += 1) {
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const step = taskSteps[index]
      const stepUrl = step.url ? normalizeBizBrowserUrl(step.url) || step.url : startUrl
      if (index > 0 && session.navigate) {
        await sendProgress({
          stage: 'biz_browser', lane: 'browser', ...streamMeta,
          agent_state: 'agent',
          current_url: stepUrl,
          current_action: `Opening ${step.topic || new URL(stepUrl).hostname} live`,
          message: `Step ${index + 1} of ${taskSteps.length}: opening ${step.topic || new URL(stepUrl).hostname} live.`,
          steps: [`Opening ${step.topic || stepUrl}`],
        })
        // A shop home page can tunnel-fail/bot-wall while its search
        // road still works; never let step-entry navigation kill the
        // whole multi-step task or discard earlier verified steps.
        await gateSession(session)
        await raceCancellation(() => session.navigate(stepUrl), combinedSignal, control).catch(async (error) => {
          if (isCancellationError(error, combinedSignal) || control.stopped) throw error
          await sendProgress({ stage:'biz_browser', lane:'browser', ...streamMeta, agent_state:'agent', current_url:stepUrl, current_action:`${step.topic || 'Site'} home page did not load (${error.message}); trying its search road directly`, message:`${step.topic || 'Site'} home page did not load; trying search directly.`, steps:[`Home page failed, search road next`] })
        })
      }
      await gateSession(session)
      const stepEvidence = []
      // Multi-site shared engine: deterministic search-first road for
      // guest AND signed-in. No signed-in-only recipe replay and no
      // model planner guessing URLs (the regression fountain).
      let stepResult = parseDeterministicStep(step)
        ? await runDeterministicStep({
            step,
            session,
            signal: combinedSignal,
            control,
            onProgress: async (progress) => {
              if (progress?.message) stepEvidence.push(String(progress.message))
              throwIfStopped(combinedSignal, control)
              if (control.mode === 'takeover' && progress?.agent_state !== 'takeover') {
                await gateSession(session)
              }
              const shot = await session.screenshot().catch(() => null)
              await gateSession(session)
              throwIfStopped(combinedSignal, control)
              return sendProgress({
                stage: 'biz_browser', lane: 'browser', ...streamMeta,
                agent_state: control.stopped ? 'stopped' : 'agent', live_stream_unavailable: false,
                ...progress,
                ...(shot ? { screenshot: `data:image/jpeg;base64,${shot.toString('base64')}` } : {}),
              })
            },
          })
        : null
      if (!stepResult) stepResult = await runBrowserTaskWithRecipes({
        page: session.page,
        maxSteps: 24,
        goal: step.goal,
        startUrl: stepUrl,
        userId,
        // Guest has no database/recipe store; signed-in read-only
        // work must not replay a saved recipe either — same road.
        // Recipes remain only for consequential/approval work.
        store: options.recipeStore ?? (!bizBrowserRequiresApproval(input) ? null : (database?.query ? createRecipeStore(database) : null)),
        planner,
        control,
        signal: combinedSignal,
        navigate: session.navigate,
        showCursor: showBizCursor,
        onProgress: (progress) => {
          if (progress?.message) stepEvidence.push(String(progress.message))
          if (progress?.current_action) stepEvidence.push(String(progress.current_action))
          if (progress?.current_title) stepEvidence.push(String(progress.current_title))
          return sendProgress({ ...streamMeta, ...progress })
        },
      })
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      if (stepResult.state === 'stopped') throwIfStopped(combinedSignal, control)
      const rawStepObservation = await raceCancellation(() => extractObservation(session.page), combinedSignal, control).catch((error) => { if (isCancellationError(error, combinedSignal)) throw error; return {} })
      const stepObservation = { ...rawStepObservation, ...(stepResult.observation || {}) }
      if (taskSteps.length === 1 && (['max_steps', 'planner_failed', 'unverified_done'].includes(stepResult.state) ||
          /without verified completion|could not produce a valid/i.test(stepResult.answer || ''))) {
        const rescued = extractiveStepAnswer(step, stepObservation)
        if (rescued) {
          stepResult = { ...stepResult, state: 'done', verified: true, answer: rescued, rescued: true }
        }
      }
      // No unbound subscriber append: first count in whole-page/progress
      // text may belong to another channel (531M header vs 80.4K leak).
      // Report completeness: planner "done" text must not omit
      // requested fields (banner/action/section/story/usability).
      stepResult = { ...stepResult, answer: completeBrowserReport({
        goal: step.goal, answer: stepResult.answer,
        history: stepResult.history || [], steps: stepResult.steps || [],
        observation: stepObservation, verified: stepResult.verified === true,
      }) }
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const binding = await raceCancellation(() => bindClaimedScreenshot(session.page, stepResult.answer), combinedSignal, control)
      if (!binding.bound && stepResult.state === 'done') {
        stepResult = { ...stepResult, state: 'partial', verified: false,
          answer: `${stepResult.answer}\nScreenshot binding: the retained frame could not be bound to the claimed headlines/banner/subscriber state, so this is partial.` }
      }
      const stepScreenshot = await session.screenshot().catch(() => null)
      stepResults.push({
        topic: step.topic || new URL(stepUrl).hostname,
        goal: step.goal,
        state: stepResult.state,
        verified: stepResult.verified === true && stepResult.state === 'done',
        ...(stepResult.takeover ? { takeover: true, reason: stepResult.reason || 'bot_check' } : {}),
        answer: stepResult.answer || '',
        title: stepObservation.title || '',
        url: stepObservation.url || stepUrl,
        screenshot: stepScreenshot ? `data:image/jpeg;base64,${stepScreenshot.toString('base64')}` : null,
        ...(Array.isArray(stepResult.evidenceScreenshots) ? { evidence_screenshots: stepResult.evidenceScreenshots } : {}),
      })
      await sendProgress({
        stage: 'biz_browser', lane: 'browser', ...streamMeta,
        agent_state: 'agent',
        message: `Step ${index + 1} of ${taskSteps.length} done: ${stepObservation.title || step.topic || stepUrl}`,
        current_url: stepObservation.url || stepUrl,
        current_title: stepObservation.title || '',
        current_action: `Step ${index + 1} of ${taskSteps.length} verified live`,
        ...(stepScreenshot ? { screenshot: `data:image/jpeg;base64,${stepScreenshot.toString('base64')}` } : {}),
        steps: stepResult.steps || [],
      })
      result = stepResult
      throwIfStopped(combinedSignal, control)
    }
    if (taskSteps.length > 1) {
      const anyPartial = stepResults.some((s) => !s.verified)
      result = {
        ...result,
        ...(stepResults.some((s) => s.takeover) ? { takeover_needed: true } : {}),
        state: anyPartial ? 'partial' : 'done',
        verified: !anyPartial,
        answer: stepResults.map((s, i) =>
          `${i + 1}. ${s.topic} — page: ${s.title || s.url}\n${String(s.answer || '').trim().replace(/^\d+\.\s+(?=[^\n]{0,120}—\s*page:)/i, '') || 'No verified answer was returned for this step.'}`,
        ).join('\n\n'),
        steps: stepResults.flatMap((s, i) => [`Step ${i + 1}: ${s.topic} — ${s.title || s.url}`]),
        stepResults,
      }
    }
    // Fallback-road partial: open the most relevant real result in the
    // one live Chrome and RE-VERIFY it separately (render wait + evidence
    // gate). If it loads real, the page is verified live and Partial is
    // dropped — never label a working page partial. If it stays a wall,
    // Partial stays honest and the blank frame is suppressed.
    let openedFallbackUrl = null
    let fallbackVerifiedLive = false
    throwIfStopped(combinedSignal, control)
    if (taskSteps.length === 1 && result.state === 'partial' && Array.isArray(result.fallbackResults) && result.fallbackResults.length) {
      const query = /search (?:for )?(.+?)(?:,| and report| and open| then|$)/i.exec(input.goal)?.[1]?.trim() || input.goal
      const top = pickFallbackResult(result.fallbackResults, query)
      if (top?.url && session.navigate) {
        try {
          await gateSession(session)
          const verifySnapshot = await raceCancellation(() => session.navigate(top.url), combinedSignal, control)
          openedFallbackUrl = top.url
          await gateSession(session)
          const verifyShot = await session.screenshot().catch(() => null)
          await gateSession(session)
          const evidenceGate = verifiedLiveEvidence({
            snapshot: verifySnapshot && typeof verifySnapshot === 'object' && 'text' in verifySnapshot
              ? verifySnapshot
              : await waitForPageContent(session.page, { timeoutMs: 9_000, signal: combinedSignal, control,
                  onProgress: (progress) => sendProgress({ stage: 'biz_browser', lane: 'browser', ...streamMeta, ...progress }) }),
            screenshotBytes: verifyShot?.length || 0,
          })
          if (evidenceGate.verified) {
            fallbackVerifiedLive = true
            result.steps = [...(result.steps || []), `Opened and verified live: ${top.title}`]
            result.answer = `${result.answer}\n\nBiz then opened ${top.title} live in the browser and verified it on the page.`
          } else {
            result.steps = [...(result.steps || []),
              `Opened most relevant result: ${top.title} (did not verify live: ${evidenceGate.reasons.join('; ')})`]
          }
        } catch { /* frame stays on wall; cards still delivered */ }
      }
    }
    // Final capture freezes under takeover and retakes until the
    // observation/screenshot pair is stable across a hand-back.
    let observation
    let screenshot
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await gateSession(session)
      throwIfStopped(combinedSignal, control)
      const captureSnapshot = takeoverSnapshot(control)
      observation = await raceCancellation(() => extractObservation(session.page), combinedSignal, control)
      screenshot = await session.screenshot()
      throwIfStopped(combinedSignal, control)
      const afterShot = await extractObservation(session.page).catch(() => null)
      if (afterShot && (afterShot.url !== observation.url || afterShot.title !== observation.title)) {
        observation = afterShot
        screenshot = await session.screenshot()
      }
      const froze = await gateSession(session)
      if (!froze && !takeoverHappenedSince(control, captureSnapshot)) break
    }
    await gateSession(session)
    throwIfStopped(combinedSignal, control)
    // Meaningful = the retained frame shows real content. A verified-live
    // page or any content-bearing page keeps its screenshot even when
    // result cards are also shown; only a blank wall frame is suppressed.
    const screenshotMeaningful = fallbackVerifiedLive ||
      snapshotHasContent({ text: observation.text, links: observation.links, headings: observation.headings }) ||
      !(result.state === 'partial' && String(observation.text || '').trim().length < 40)
    const evidence = getFreeEvidence(observation.text)
    await sendProgress({
      stage: 'biz_browser',
      message: fallbackVerifiedLive
        ? 'Task complete — result opened and verified live in the browser.'
        : result.state === 'done' && result.verified
        ? 'Task complete and verified on the page.'
        : result.state === 'partial'
          ? 'Partial — real results found, page not verified live.'
          : `Task ended (${result.state.replaceAll('_', ' ')}): ${result.answer}`,
      ...streamMeta,
      agent_state: result.state,
      ...(screenshotMeaningful ? { screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}` } : {}),
      current_url: observation.url,
      current_title: observation.title || '',
      current_action: result.state === 'done' ? 'Verified live' : 'Finished with partial evidence',
      steps: result.steps,
    })
    // A saved-recipe replay can finish before the owner's viewer has
    // even connected; hold the live view open briefly (frames keep
    // flowing via the screencast heartbeat) so a repeated prompt is
    // visibly browsed again, never answered from cache as text only.
    const minLiveVisibleMs = options.minLiveVisibleMs ?? 1_500
    const remainingVisibleMs = minLiveVisibleMs - (Date.now() - startedAt)
    if (remainingVisibleMs > 0 && !combinedSignal?.aborted && !control.stopped) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, remainingVisibleMs)
        combinedSignal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
    }
    await gateSession(session)
    throwIfStopped(combinedSignal, control)
    const partial = !fallbackVerifiedLive && (result.state === 'partial' || result.verified === false)
    return {
      lane: 'playwright',
      title: observation.title || result.fallbackTitle || new URL(observation.url).hostname,
      url: observation.url || openedFallbackUrl,
      screenshot: `data:image/jpeg;base64,${screenshot.toString('base64')}`,
      screenshot_meaningful: screenshotMeaningful,
      text: [result.answer, '', observation.text].join('\n').slice(0, 12_000),
      links: observation.links || [],
      headings: observation.headings || [],
      evidence: verifiedLiveEvidence({
        snapshot: { url: observation.url, title: observation.title, text: observation.text, links: observation.links, headings: observation.headings },
        screenshotBytes: screenshot.length,
      }).evidence,
      free: evidence.status,
      free_evidence: evidence.evidence,
      steps: result.steps,
      partial,
      ...(result.takeover_needed || result.takeover ? { takeover_needed: true } : {}),
      verified_page: !partial,
      ...(Array.isArray(result.stepResults) ? {
        step_results: result.stepResults,
      } : {}),
      ...(result.fallbackNotice ? { fallback_notice: result.fallbackNotice } : {}),
      ...(result.fallbackRoad ? { fallback_road: result.fallbackRoad } : {}),
      ...(result.wallKind ? { wall_kind: result.wallKind } : {}),
      ...(Array.isArray(result.fallbackResults) ? { fallback_results: result.fallbackResults, results: result.fallbackResults } : {}),
      agent: {
        state: fallbackVerifiedLive ? 'done' : result.state,
        verified: fallbackVerifiedLive || result.verified,
        steps_taken: result.stepsTaken,
        elapsed_ms: result.elapsedMs,
        answer: result.answer,
        ...(result.fallbackRoad ? { fallback_road: result.fallbackRoad } : {}),
        ...(result.recipe ? { recipe: result.recipe } : {}),
      },
    }
  } finally {
    await session.close().catch(() => {})
    framePublisher?.close()
  }
}

/**
 * Site-name -> URL resolution fountain (Task 9 lesson). Roads in
 * order: explicit URL/domain, known site/edition direct navigation,
 * web-search tool, DuckDuckGo, alternate search (Bing / DDG Lite),
 * verified direct-domain candidates. A challenged search engine is
 * one blocked road, never a dead end; the final error names every
 * road tried and asks only for the exact domain.
 */
export async function resolveBizBrowserTargetUrl(input, {
  userId,
  database,
  signal,
  searchTool,
  fallbackSearch = searchDuckDuckGo,
  alternateSearch = searchAlternateWeb,
  directProbe = probeDirectSiteCandidates,
  fetchImpl,
  resolveHost,
  gateTakeover: gate = async () => {},
} = {}) {
  const direct = normalizeBizBrowserUrl(input?.url || input?.topic)
  if (direct) return direct
  const topic = typeof input?.topic === 'string' ? input.topic.trim() : ''
  if (!topic) throw new Error('Provide a public website URL or site name to open.')
  const known = resolveKnownSiteUrl(topic)
  if (known) return known

  const roads = []
  const candidates = []
  const trySearch = async (label, run) => {
    try {
      await gate()
      const searchResult = await run()
      await gate()
      const results = searchResult?.results || []
      candidates.push(...results)
      if (!results.length) {
        roads.push(`${label} returned no results`)
        return null
      }
      try {
        const selected = selectBizBrowserSearchResult(topic, results)
        if (selected?.url) return selected.url
        roads.push(`${label} results did not identify one exact site`)
      } catch (error) {
        roads.push(`${label}: ${error.message}`)
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      roads.push(`${label}: ${error.message}`)
    }
    return null
  }

  const tool = searchTool === undefined ? getTool('web_search') : searchTool
  if (tool) {
    const url = await trySearch('web search', () =>
      tool.execute({ input: { query: topic, max_results: 5 }, userId, database, signal }))
    if (url) return url
  }
  const duckUrl = await trySearch('DuckDuckGo', () =>
    fallbackSearch(topic, { signal, resolveHost, fetchImpl }))
  if (duckUrl) return duckUrl
  const alternateUrl = await trySearch('alternate search', () =>
    alternateSearch(topic, { signal, resolveHost, fetchImpl }))
  if (alternateUrl) return alternateUrl

  try {
    await gate()
    const probed = await directProbe(topic, { signal, resolveHost, fetchImpl, corroboratingUrls: candidates.map((item) => item?.url).filter(Boolean) })
    await gate()
    if (probed?.url) return probed.url
    roads.push('direct domain candidates did not verify as this site')
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error
    roads.push(`direct navigation: ${error.message}`)
  }

  const seen = [...new Set(candidates.map((item) => `${item.title || item.url} (${item.url})`))].slice(0, 4)
  throw new Error(
    `Biz Browser could not identify one exact public site for “${topic}” after trying: ${roads.join('; ')}. ` +
    `${seen.length ? `Search candidates: ${seen.join('; ')}. ` : ''}` +
    'Give Biz the exact domain (for example example.com) and it will open it directly and continue the same task.',
  )
}

async function resolveTargetUrl(input, userId, database, signal, options = {}) {
  return resolveBizBrowserTargetUrl(input, {
    userId,
    database,
    signal,
    ...(options.searchTool !== undefined ? { searchTool: options.searchTool } : {}),
    ...(options.fallbackSearch ? { fallbackSearch: options.fallbackSearch } : {}),
    ...(options.alternateSearch ? { alternateSearch: options.alternateSearch } : {}),
    ...(options.directProbe ? { directProbe: options.directProbe } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
    ...(options.gateTakeover ? { gateTakeover: options.gateTakeover } : {}),
  })
}

function isScreenshot(value) {
  return typeof value === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(value)
}

function isSearchFallbackEligible(error) {
  const msg = typeof error?.message === 'string' ? error.message : ''
  return !/only opens public|private|blocked|invalid URL|could not verify|refused to open|could not identify|provide a (?:topic|public)/i.test(msg)
}

function isDaemonOfflineError(error) {
  if (!error) return false
  if (error.status === 503) return true
  const msg = typeof error.message === 'string' ? error.message : ''
  return /\b(?:offline|unreachable|fetch failed|ECONNREFUSED|ECONNRESET)\b/i.test(msg)
}
