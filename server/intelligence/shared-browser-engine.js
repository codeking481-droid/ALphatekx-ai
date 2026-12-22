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
import { isInstructionOnlyQuery } from './browser-decomposition.js'
import { parseDeterministicStep } from '../computer/deterministic-browser-steps.js'

export function browserIntentEntityProblem(intent) {
  // Host gate: no lane may search an instruction fragment. Every
  // deterministic step's extracted term and every semantic query must
  // be a real entity/topic; "only", "first listed", "The" fail here
  // whatever phrasing produced them.
  const steps = Array.isArray(intent?.steps) && intent.steps.length
    ? intent.steps : [intent]
  for (const step of steps) {
    if (!step) continue
    // Exact user-supplied URL: the address itself is the entity, so
    // a query carried by its path/query can never be an instruction
    // fragment blocking the destination.
    if (step.exactUrl && step.url) continue
    if (step.query && isInstructionOnlyQuery(step.query)) return step.query
    const plan = parseDeterministicStep(step)
    if (plan?.term && isInstructionOnlyQuery(plan.term)) return plan.term
    // Term == topic is garbage only for named-site searches ("search
    // github for github"); a bare domain/URL open legitimately has
    // the domain as both topic and term.
    if (plan?.term && plan.topic && plan.term.toLowerCase() === String(plan.topic).toLowerCase() &&
        !['web'].includes(plan.topic) && !step.url && !String(plan.topic).includes('.')) return plan.term
  }
  return null
}

export function sharedBrowserIntent(message, options = {}) {
  const intent = options.intent || parseNaturalBrowserRequest(message, options)
  if (!intent?.topic) return null
  if (browserIntentEntityProblem(intent)) return null
  const input = {
    action: intent.action || 'open',
    topic: intent.topic,
    ...(intent.url ? { url: intent.url } : {}),
    ...(intent.exactUrl ? { exactUrl: true } : {}),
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

export function priceVerdict(stepResults) {
  const priced = (stepResults || []).map((step) => {
    const m = /(₦|NGN|US\$|\$|£|€)\s?([\d,]+(?:\.\d{2})?)/.exec(step.answer || '')
    return m ? { topic: step.topic, currency: m[1] === 'NGN' ? '₦' : m[1], amount: Number(m[2].replace(/,/g, '')), raw: m[0] } : null
  })
  if (priced.length < 2 || priced.some((x) => !x)) {
    const missing = (stepResults || []).filter((_, i) => !priced[i]).map((s) => s.topic)
    return missing.length && priced.some(Boolean)
      ? `Verdict: no cheaper-site verdict — ${missing.join(', ')} price was not verified, so Biz will not guess which is cheaper.`
      : ''
  }
  if (new Set(priced.map((x) => x.currency)).size > 1) return 'Verdict: prices are in different currencies, so no cheaper-site verdict is claimed without conversion.'
  const sorted = [...priced].sort((a, b) => a.amount - b.amount)
  if (sorted[0].amount === sorted[1].amount) return `Verdict: both verified prices are equal (${sorted[0].raw}).`
  const diff = sorted[1].amount - sorted[0].amount
  return `Verdict: ${sorted[0].topic} is cheaper — ${sorted[0].raw} vs ${sorted[1].raw} on ${sorted[1].topic} (difference ${sorted[0].currency}${diff.toLocaleString('en-NG')}).`
}
export function renderSharedBrowserReply(page) {
  if (Array.isArray(page?.step_results) && page.step_results.length > 1) {
    // Completeness gate: a combined prompt must report EVERY
    // requested step. A richer agent answer may replace trivial
    // step answers only when it demonstrably covers every step
    // topic and every step verified; otherwise the per-step ledger
    // renders, so a requested part (e.g. MrBeast latest titles)
    // can never silently disappear behind a Guardian-only answer.
    const stepText = page.step_results.map((s) => String(s.answer || '').trim()).join(' ')
    const agentAnswer = String(page.agent?.answer || '').trim()
    const coversEveryStep = page.step_results.every((s) =>
      agentAnswer.toLowerCase().includes(String(s.topic || '').toLowerCase().split(' ')[0]))
    if (agentAnswer.length > stepText.length + 40 && coversEveryStep &&
        page.step_results.every((s) => s.verified)) {
      return agentAnswer
    }
    const lines = page.step_results.map((step, index) =>
      `${index + 1}. ${step.topic} — page: ${step.title || step.url}\n${normalizeStepAnswer(step)}`)
    const allVerified = page.step_results.every((step) => step.verified)
    // A bot check handled by honest takeover + no guessed result is
    // the exam-correct outcome, not a failure: label it as takeover
    // needed (still incomplete until the owner clears it), never as
    // a generic Partial failure. Other unverified steps stay Partial.
    const unverified = page.step_results.filter((step) => !step.verified)
    const takeoverOnly = unverified.length > 0 && unverified.every((step) => step.takeover)
    const header = allVerified ? ''
      : takeoverOnly
        ? `Bot check on ${unverified.map((step) => step.topic).join(', ')} — takeover needed in the live view to clear it; nothing was guessed.${page.step_results.some((step) => step.verified) ? ` ${page.step_results.filter((step) => step.verified).map((step) => step.topic).join(', ')} verified live below.` : ''}\n\n`
        : 'Partial — some steps could not be fully verified live.\n\n'
    const verdict = priceVerdict(page.step_results)
    return `${header}${lines.join('\n\n')}${verdict ? `\n\n${verdict}` : ''}`
  }
  return page?.agent?.answer || page?.text?.slice(0, 2000) ||
    `Opened ${page?.title || page?.url || 'the page'} live in Biz Browser.`
}

export function sharedBrowserPresentation(page) {
  if (!page) return null
  const unverifiedSteps = (Array.isArray(page.step_results) ? page.step_results : []).filter((step) => !step.verified)
  const takeoverOnly = page.takeover_needed === true && unverifiedSteps.length > 0 &&
    unverifiedSteps.every((step) => step.takeover)
  return {
    status: takeoverOnly ? 'takeover' : (page.partial || unverifiedSteps.length) ? 'partial' : 'done',
    ...(page.takeover_needed ? { takeoverNeeded: true } : {}),
    verifiedPage: page.verified_page !== false && !page.partial && unverifiedSteps.length === 0,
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
      ...(step.takeover ? { takeover: true } : {}),
      screenshot: typeof step.screenshot === 'string' && step.screenshot.startsWith('data:image/')
        ? step.screenshot : null,
      ...(Array.isArray(step.evidence_screenshots) ? {
        evidenceScreenshots: step.evidence_screenshots
          .filter((item) => typeof item?.screenshot === 'string' && item.screenshot.startsWith('data:image/'))
          .map((item) => ({ label: String(item.label || '').slice(0, 120), url: String(item.url || ''), screenshot: item.screenshot })),
      } : {}),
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
  const shared = intent
    ? (browserIntentEntityProblem(intent) ? null : { intent, input: {
      action: intent.action || 'open', topic: intent.topic,
      ...(intent.url ? { url: intent.url } : {}),
      ...(intent.exactUrl ? { exactUrl: true } : {}),
      ...(intent.goal ? { goal: intent.goal } : {}),
      ...(intent.steps ? { steps: intent.steps } : {}),
      ...(intent.target ? { target: intent.target } : {}),
      ...(intent.direction ? { direction: intent.direction } : {}),
    } })
    : sharedBrowserIntent(message)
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
      partial: page.partial === true || (Array.isArray(page.step_results) && page.step_results.some((step) => !step.verified)),
      stepResults: page.step_results || null,
      goalLedger: shared.intent.goalLedger || null,
      decomposition: shared.intent.decomposition || 'deterministic',
    }
  } catch (error) {
    if (signal?.aborted) throw error
    const envelope = failureEnvelope(error, { tried: ['live Biz Browser', 'deterministic browser planner'] })
    return { page: null, reply: envelope.message, presentation: null, screenshot: null, partial: true, error: envelope }
  }
}
