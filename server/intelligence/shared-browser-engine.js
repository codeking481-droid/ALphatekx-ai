// Shared guest-proven browser engine (owner decision 2026-12-17:
// "guest engine become real Biz engine, real become guest, don't
// spoil guest"). ONE road for guest and signed-in browser tasks:
// deterministic decomposition -> biz_browser_browse steps in one live
// Chrome -> per-page screenshots -> deterministic reply. No skill,
// MCP, motion, objective, planner, or synthesis model can hijack or
// override it. Signed-in callers keep account memory/tools/approvals
// around this engine; consequential goals never enter it.
import { randomUUID } from 'node:crypto'
import { parseNaturalBrowserRequest } from './browser-intent.js'
import { registerBizBrowserTool, bizBrowserRequiresApproval } from '../tools/biz-browser.js'
import { getTool } from '../tools/registry.js'
import { failureEnvelope } from '../observability/never-dead-end.js'

export function sharedBrowserIntent(message, options = {}) {
  const intent = parseNaturalBrowserRequest(message, options)
  if (!intent?.topic) return null
  const input = {
    action: intent.action || 'open',
    topic: intent.topic,
    ...(intent.url ? { url: intent.url } : {}),
    ...(intent.goal ? { goal: intent.goal } : {}),
    ...(intent.steps ? { steps: intent.steps } : {}),
    ...(intent.target ? { target: intent.target } : {}),
    ...(intent.direction ? { direction: intent.direction } : {}),
  }
  // Consequential browser work stays on the approval road.
  if (bizBrowserRequiresApproval(input)) return null
  return { intent, input }
}

// Live-view progress must survive the guest/signed-in wrappers intact:
// stream id, frame URL, current page/action, agent state and controls
// are what mount the one Chrome view. Stripping them to a text message
// was why Biz browsed invisibly after the guest-engine swap.
export function forwardSharedBrowserProgress(item, onProgress) {
  if (!item || typeof item !== 'object') {
    return onProgress({ stage: 'biz_browser', message: 'Biz is browsing live…' })
  }
  return onProgress({
    ...item,
    stage: 'biz_browser',
    message: item.message || 'Biz is browsing live…',
  })
}

export function normalizeStepAnswer(step) {
  let answer = String(step?.answer || '').trim()
  // A step answer may carry its own list number (the GitHub step
  // arrived as "1. github — page: …"), which then collided with the
  // outer 1/2/3 numbering. The outer number is authoritative.
  answer = answer.replace(/^\d+\.\s+(?=[^\n]{0,120}—\s*page:)/i, '')
  return answer || 'No verified answer was returned for this step.'
}

export function renderSharedBrowserReply(page) {
  if (Array.isArray(page?.step_results) && page.step_results.length > 1) {
    const lines = page.step_results.map((step, index) =>
      `${index + 1}. ${step.topic} — page: ${step.title || step.url}\n${normalizeStepAnswer(step)}`)
    const allVerified = page.step_results.every((step) => step.verified)
    return `${allVerified ? '' : 'Partial — some steps could not be fully verified live.\n\n'}${lines.join('\n\n')}`
  }
  return page?.agent?.answer || page?.text?.slice(0, 2000) ||
    `Opened ${page?.title || page?.url || 'the page'} live in Biz Browser.`
}

export function sharedBrowserPresentation(page) {
  if (!page) return null
  return {
    status: page.partial ? 'partial' : 'done',
    verifiedPage: page.verified_page !== false && !page.partial,
    screenshotMeaningful: page.screenshot_meaningful === true,
    notice: page.fallback_notice || null,
    road: page.fallback_road || null,
    pageUrl: page.url || null,
    pageTitle: page.title || null,
    steps: (Array.isArray(page.step_results) ? page.step_results : []).map((step) => ({
      topic: String(step.topic || '').slice(0, 80),
      title: String(step.title || '').slice(0, 200),
      url: String(step.url || ''),
      verified: step.verified === true,
      screenshot: typeof step.screenshot === 'string' && step.screenshot.startsWith('data:image/')
        ? step.screenshot : null,
    })),
    results: [],
  }
}

/**
 * Run the guest-proven road. `execute` is injectable for tests;
 * production executes the registered biz_browser_browse tool with
 * the caller's userId/database/jobId (signed-in) or an ephemeral
 * guest id with no database (guest).
 */
export async function runSharedBrowserEngine({
  message, intent = null, userId = null, database = null,
  jobId = null, signal = null, onProgress = async () => {},
  execute = null,
} = {}) {
  const shared = intent ? { intent, input: {
    action: intent.action || 'open', topic: intent.topic,
    ...(intent.url ? { url: intent.url } : {}),
    ...(intent.goal ? { goal: intent.goal } : {}),
    ...(intent.steps ? { steps: intent.steps } : {}),
  } } : sharedBrowserIntent(message)
  if (!shared) return null
  const run = execute || (async (input) => {
    try { registerBizBrowserTool() } catch { /* already registered */ }
    return getTool('biz_browser_browse').execute({
      input,
      userId: userId || `guest-${randomUUID()}`,
      database,
      jobId,
      signal,
      onProgress,
    })
  })
  try {
    const page = await run(shared.input)
    if (!page || typeof page.title !== 'string' || typeof page.url !== 'string') {
      throw new Error('Biz Browser returned an incomplete page result.')
    }
    return {
      page,
      reply: renderSharedBrowserReply(page),
      presentation: sharedBrowserPresentation(page),
      screenshot: typeof page.screenshot === 'string' && page.screenshot.startsWith('data:image/')
        ? page.screenshot : null,
      partial: page.partial === true,
      stepResults: page.step_results || null,
    }
  } catch (error) {
    if (signal?.aborted) throw error
    const envelope = failureEnvelope(error, { tried: ['live Biz Browser', 'deterministic browser planner'] })
    return { page: null, reply: envelope.message, presentation: null, screenshot: null, partial: true, error: envelope }
  }
}
