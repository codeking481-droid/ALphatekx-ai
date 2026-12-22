import { log } from '../observability/logger.js'
import { ProviderError } from './errors.js'
import { invokeModel } from '../intelligence/model-invocation.js'
import { isMotionGraphicsRequest } from '../intelligence/motion-graphics-intent.js'
import { BIZ_IDENTITY_REPLY, isBizIdentityQuestion } from '../intelligence/identity.js'
import { extractLinkedInTopic } from '../intelligence/linkedin-post-intent.js'
import { budgetMessages, createProviderHealth, estimateChars, providerHealth } from './provider-health.js'
import {
  classifyProviderRoute,
  FALLBACK_PROVIDER_IDS,
  PRIMARY_PROVIDER_IDS,
  providerOrderForRoute,
} from './provider-routing.js'

export { FALLBACK_PROVIDER_IDS, PRIMARY_PROVIDER_IDS }

const MAX_RATE_LIMIT_RETRY_WAIT_MS = 120_000
// Global provider budget: cap total in-flight provider attempts across
// ALL chains/users so parallel jobs cannot burst every free lane into
// 429 at once (per-lane gates alone still allowed 3 jobs x 7 lanes).
export const GLOBAL_PROVIDER_BUDGET = 4
let globalInFlight = 0
const globalWaiters = []
export function globalProviderBudgetSnapshot() {
  return { limit: GLOBAL_PROVIDER_BUDGET, inFlight: globalInFlight, waiting: globalWaiters.length }
}
function acquireGlobalBudget(timeoutMs, signal) {
  return new Promise((resolve) => {
    let settled = false
    const grant = () => {
      if (settled) return
      settled = true
      globalInFlight += 1
      resolve(() => {
        globalInFlight -= 1
        const next = globalWaiters.shift()
        if (next) next()
      })
    }
    if (globalInFlight < GLOBAL_PROVIDER_BUDGET && globalWaiters.length === 0) return grant()
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const index = globalWaiters.indexOf(queuedGrant)
      if (index >= 0) globalWaiters.splice(index, 1)
      resolve(null)
    }, Math.max(0, timeoutMs))
    const queuedGrant = () => { clearTimeout(timer); grant() }
    globalWaiters.push(queuedGrant)
    signal?.addEventListener?.('abort', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const index = globalWaiters.indexOf(queuedGrant)
      if (index >= 0) globalWaiters.splice(index, 1)
      resolve(null)
    }, { once: true })
  })
}
const DEFAULT_DEADLINE_MS = 60_000
const MAX_ATTEMPT_TIMEOUT_MS = 20_000
// Gemma reasoning lanes need a longer slice than speed lanes; a flat 20s
// cap killed healthy Requesty draft calls under load (2026-12-15).
const LANE_ATTEMPT_TIMEOUT_MS = {
  gemini: 35_000, requesty: 40_000, openrouter_gemma: 30_000,
  openrouter: 20_000, groq: 20_000, worker1: 8_000, worker2: 8_000,
  workers_ai: 8_000, ollama: 45_000, // cold model load alone measured 15.6s (2026-12-16)
}
// Conversation must feel alive: cap each lane so one hung free lane
// cannot eat 35-45s before the next road is tried (WhatsApp question
// measured 90.3s live, 2026-12-19).
const CONVERSATION_ATTEMPT_TIMEOUT_MS = {
  groq: 12_000, requesty: 15_000, gemini: 12_000, openrouter_gemma: 8_000,
  workers_ai: 8_000, openrouter: 8_000, worker1: 4_000, worker2: 4_000, ollama: 12_000,
}
// Free lanes rate-limit on concurrency, not just volume: four parallel
// draft chains all hitting Requesty at once produced timeouts + 429s and
// poisoned the circuit. Serialize each free lane; other lanes still run.
const LANE_CONCURRENCY = {
  gemini: 1, requesty: 1, openrouter_gemma: 1, openrouter: 1,
  groq: 2, worker1: 1, worker2: 1, workers_ai: 1, ollama: 1,
}
const laneGates = new Map()
function acquireLane(id, timeoutMs, signal) {
  const limit = LANE_CONCURRENCY[id] ?? 2
  if (!laneGates.has(id)) laneGates.set(id, { active: 0, queue: [] })
  const gate = laneGates.get(id)
  return new Promise((resolve) => {
    let settled = false
    const grant = () => {
      if (settled) return
      settled = true
      gate.active += 1
      resolve(() => {
        gate.active -= 1
        const next = gate.queue.shift()
        if (next) next()
      })
    }
    if (gate.active < limit && gate.queue.length === 0) return grant()
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      gate.queue = gate.queue.filter((item) => item !== queuedGrant)
      resolve(null)
    }, Math.max(0, timeoutMs))
    const queuedGrant = () => { clearTimeout(timer); grant() }
    gate.queue.push(queuedGrant)
    signal?.addEventListener?.('abort', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      gate.queue = gate.queue.filter((item) => item !== queuedGrant)
      resolve(null)
    }, { once: true })
  })
}
// A lane needs at least this much of the chain deadline left to be worth
// starting; the self-hosted Ollama lane is slower to first token, so it
// needs a larger slice or it just burns the remaining budget.
const MIN_LANE_REMAINING_MS = 4_000
const MIN_OLLAMA_REMAINING_MS = 8_000

// Per-provider total-context caps (chars, all messages summed). Free-tier
// TPM limits (Groq especially) reject the old one-size 48k budget with
// 413s, so each lane gets a budget it can actually accept.
export const PROVIDER_CONTEXT_CAPS = {
  // Gemma 4: 262K-token window; cap chars well inside it while still
  // carrying long agent context. Groq free TPM is the choke (8K/min),
  // so its slice stays tiny. Muse Ember: 1M window for heavy docs.
  gemini: 240_000,
  groq: 12_000,
  openrouter: 240_000,
  openrouter_gemma: 240_000,
  requesty: 240_000,
  worker1: 16_000,
  worker2: 16_000,
  workers_ai: 16_000,
  ollama: 16_000,
}
const DEFAULT_CONTEXT_CAP = 32_000

function contextCapFor(provider, options) {
  const cap = PROVIDER_CONTEXT_CAPS[provider.id] ?? DEFAULT_CONTEXT_CAP
  return options.maxContextChars ? Math.min(cap, options.maxContextChars) : cap
}

// Lane order lives in provider-routing.js: Gemma 4 primary, Groq
// speed, Muse Ember heavy, workers, then Ollama floor. Route class
// (main/speed/heavy/vision/private) reorders or fences the stack.

export const localFallbackProvider = {
  id: 'local-fallback',
  name: 'Local fallback',
  model: null,
  isAvailable: true,
  capabilities: { textGeneration: true, structuredOutput: false, toolCalling: false },
  // Callers that select this provider directly (provider-selector) invoke
  // it through invokeModel like any other lane, so it must implement
  // generate() — returning the same honest local text the chain's final
  // fallback produces, never a fabricated AI answer.
  async generate({ messages = [] } = {}) {
    return { text: createLocalFallback(messages, []), toolCalls: [], usage: null, model: null }
  },
}

export function createLocalConversationalResponse(message, { languageStyle = 'professional', preferredName = null } = {}) {
  const normalized = String(message || '').trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').toLowerCase()
  if (!normalized) return null
  if (languageStyle === 'pidgin') {
    if (/^(?:hi|hello|hey|good morning|good afternoon|good evening)(?: there)?$/i.test(normalized)) {
      return 'Hi, I dey here, ready to help. Wetin you want make I do?'
    }
    if (/^(?:are you mad|are you angry|you mad)$/i.test(normalized)) return 'No, I no mad. I dey here, ready to help. Wetin we go work on?'
    if (/^(?:are you smart|you smart)$/i.test(normalized)) return 'Yes, I try my best. I fit use all your connected tools. Wetin you want make I do?'
    if (/^(?:are you okay|are you ok|are you fine|are you well|how are you|how are you doing|how do you do|how(?:\'s| is) it going)$/i.test(normalized)) {
      return 'I dey okay, ready to help. Wetin you want make I do?'
    }
    if (/^(?:help|help me|can you help me)$/i.test(normalized)) {
      return 'I dey here to help with writing, research, files, coding, and your connected tools. Wetin you need?'
    }
  }
  if (/^(?:hi|hello|hey|good morning|good afternoon|good evening)(?: there)?$/i.test(normalized)) {
    const rawName = typeof preferredName === 'string' ? preferredName.trim().split(/\s+/)[0].replace(/^[^\p{L}]+|[^\p{L}'-]+$/gu, '') : ''
    const name = ['good','great','hello','hi','hey','user','guest','admin','test','biz','google','unknown'].includes(rawName.toLowerCase()) ? '' : rawName
    return `Hello${name ? ` ${name}` : ''}, how can I help you today?`
  }
  if (/^(?:are you mad|are you angry|you mad)$/i.test(normalized)) {
    return 'No, I am not angry. I am here and ready to help. What should we work on?'
  }
  if (/^(?:are you smart|you smart)$/i.test(normalized)) {
    return 'I will do my best and use the tools connected to your account. What would you like me to do?'
  }
  if (/^(?:are you okay|are you ok|are you fine|are you well|how are you|how are you doing|how do you do|how(?:'s| is) it going)$/i.test(normalized)) {
    return 'I am doing well and ready to help. What would you like me to do?'
  }
  if (/^(?:help|help me|can you help me)$/i.test(normalized)) {
    return 'I can help with writing, research, files, coding, and your connected tools. What do you need?'
  }
  // Praise/feedback is conversation, never a cancel/stop command
  // (owner: "You tried" -> "Task cancelled"). Only an explicit
  // stop/cancel control stops work.
  if (/^(?:you tried|nice(?: one| work| job)?|good (?:job|work)|well done|great(?: job| work)?|perfect|excellent|amazing|thank you|thanks|thank you so much|i love it|love it|that'?s (?:good|great|perfect|nice)|e make sense|na so|correct|exactly|wow)(?: bro| man| my guy)?$/i.test(normalized)) {
    return languageStyle === 'pidgin'
      ? 'Thank you! I dey here — wetin you want make I do next?'
      : 'Thank you! What would you like me to do next?'
  }
  return null
}

export function formatFallbackTrace(trace) {
  if (!trace?.length) return ''
  const issues = trace.filter((item) => item.status === 'failed' || item.status === 'skipped')
  if (!issues.length) {
    return trace.at(-1)?.status === 'local'
      ? 'No usable AI response was available; used a local fallback response.'
      : ''
  }
  const uniqueIssues = [...new Map(issues.map((item) => [item.provider, item])).values()]
  const providerNames = uniqueIssues.map((item) => {
    if (item.status === 'skipped' && item.reason === 'deadline') return `${item.name} skipped (deadline)`
    if (item.status === 'skipped' && item.reason === 'circuit_open') return `${item.name} cooling down`
    if (item.status === 'skipped') return `${item.name} not configured`
    if (isFreeQuotaFailure(item.provider, item.upstreamStatus)) return `${item.name} free quota used`
    if (item.upstreamStatus === 429) return `${item.name} rate-limited (429)`
    if (item.upstreamStatus === 403) return `${item.name} access denied (403)`
    const status = item.upstreamStatus ? ` ${item.upstreamStatus}` : ''
    return `${item.name} failed${status}`
  })
  const used = trace.at(-1)
  const lead = providerNames.join(', ')
  if (used.status === 'local') return `${lead}; used a local fallback response.`
  if (used.status === 'used' && uniqueIssues.some((item) => item.status === 'failed' && item.provider === used.provider)) {
    return `${lead}; ${used.name} recovered after retry.`
  }
  return `${lead}; ${used.name} fallback succeeded.`
}

function isFreeQuotaFailure(provider, upstreamStatus) {
  return ((provider === 'openrouter' || provider === 'openrouter_gemma') && (upstreamStatus === 402 || upstreamStatus === 429)) ||
    (provider === 'gemini' && upstreamStatus === 429)
}

export function freeQuotaFailureMessage(provider, upstreamStatus) {
  return isFreeQuotaFailure(provider, upstreamStatus)
    ? 'Free quota used, tried next fallback.'
    : null
}

const healthByRegistry = new WeakMap()
export function healthForRegistry(registry) {
  if (!registry || (typeof registry !== 'object' && typeof registry !== 'function')) return providerHealth
  if (!healthByRegistry.has(registry)) healthByRegistry.set(registry, createProviderHealth())
  return healthByRegistry.get(registry)
}

export async function invokeFallbackChain(registry, preferredProvider, messages, options = {}) {
  if (options.signal?.aborted) {
    throw options.signal.reason || new Error('Model request was cancelled.')
  }

  const userMessage = [...(messages || [])].reverse().find((item) => item.role === 'user')?.content
  const allSystemContent = (messages || []).filter((item) => item.role === 'system').map((item) => item.content || '').join('\n')
  const localConversation = !expectsJson(messages || [])
    ? createLocalConversationalResponse(userMessage, {
        languageStyle: /Language style: Pidgin/i.test(allSystemContent) ? 'pidgin' : 'professional',
        preferredName: /Signed-in profile name:\s*"([^"]+)"/i.exec(allSystemContent)?.[1],
      })
    : null
  if (localConversation) {
    return {
      provider: localFallbackProvider,
      result: { text: localConversation, toolCalls: [], usage: null, model: null },
      fallbackUsed: true,
      deterministic: true,
      fallbackTrace: [{ name: 'Local fallback', provider: 'local-fallback', status: 'local', upstreamStatus: null }],
    }
  }

  const trace = []
  const ordered = []
  const health = options.providerHealth || healthForRegistry(registry)
  // Overall chain deadline: no lane may push the whole request past this,
  // however many lanes fail slowly in sequence.
  const deadlineMs = Number.isFinite(options.deadlineMs) && options.deadlineMs > 0
    ? options.deadlineMs
    : DEFAULT_DEADLINE_MS
  const chainStartedAt = Date.now()
  const remainingMs = () => deadlineMs - (Date.now() - chainStartedAt)
  const {
    deadlineMs: _deadlineMs,
    maxContextChars: _maxContextChars,
    providerHealth: _providerHealth,
    exclude: _exclude,
    routeClass: _routeClass,
    onPartial: _onPartial,
    taskKind: _taskKind,
    route: _route,
    sensitivity: _sensitivity,
    privacy: _privacy,
    private: _private,
    providerHedgeMs: _providerHedgeMs,
    ...providerOptions
  } = options
  const routeClass = classifyProviderRoute(messages || [], options)
  const hasPrimaryChain = PRIMARY_PROVIDER_IDS.some((id) => registry.get(id))
  const candidateIds = hasPrimaryChain || routeClass === 'private'
    ? providerOrderForRoute(routeClass, preferredProvider?.id)
    : [preferredProvider?.id, ...registry.list().filter((item) => item.available !== false).map((item) => item.id)].filter(Boolean)
  for (const id of candidateIds) {
    const provider = registry.get(id) || (preferredProvider?.id === id ? preferredProvider : null)
    if (provider && !options.exclude?.includes(provider.id) &&
      !ordered.some((item) => item.id === provider.id)) {
      ordered.push(provider)
    }
  }

  const anyClosedCircuit = ordered.some((provider) => !health.isOpen(provider.id))

  // Hedged conversation lanes: normal chat must feel alive, and the
  // sequential chain's worst case is lane-1 burning its whole slice
  // before lane-2 starts. When lane-1 has not answered within the
  // hedge delay, lane-2 starts alongside it; first valid answer
  // wins and the loser is aborted. Safe fences: conversation route
  // only (never private/heavy/vision/JSON/tool calls), both lanes
  // configured with closed circuits, global+lane gates still apply,
  // the loser records no circuit failure and no usage failure, and
  // streamed partials have a single owner lane so text never
  // interleaves. providerHedgeMs: 0 disables.
  const hedgeDelayMs = Number.isFinite(options.providerHedgeMs)
    ? options.providerHedgeMs : 2_500
  const hedgeEligible = routeClass === 'conversation' && hedgeDelayMs > 0 &&
    !options.jsonSchema && !expectsJson(messages || []) &&
    !(options.tools?.length) &&
    (!options.capability || ['textGeneration', 'text_generation'].includes(options.capability))
  const hedgedAttempted = new Set()
  if (hedgeEligible) {
    const lanes = ordered.filter((provider) =>
      !(provider.isAvailable === false && provider.isConfigured !== true) &&
      !health.isOpen(provider.id)).slice(0, 2)
    if (lanes.length === 2 && remainingMs() > hedgeDelayMs + 2_500) {
      const hedged = await runHedgedLanes({
        lanes, messages, options, providerOptions, health, trace,
        hedgeDelayMs, remainingMs, routeClass,
      })
      if (hedged?.winner) return hedged.winner
      for (const id of hedged?.attempted || []) hedgedAttempted.add(id)
      if (options.signal?.aborted) throw options.signal.reason || new Error('Model request was cancelled.')
    }
  }

  providerLoop: for (let providerIndex = 0; providerIndex < ordered.length; providerIndex += 1) {
    const provider = ordered[providerIndex]
    if (hedgedAttempted.has(provider.id)) continue
    if (anyClosedCircuit && health.isOpen(provider.id)) {
      trace.push({ name: provider.name, provider: provider.id, status: 'skipped', reason: 'circuit_open' })
      log('warn', 'ai.provider.circuit_open', { provider: provider.id, providerName: provider.name })
      continue
    }
    if (provider.isAvailable === false && provider.isConfigured !== true) {
      trace.push({
        name: provider.name,
        provider: provider.id,
        status: 'skipped',
        reason: 'not_configured',
      })
      continue
    }
    const cap = contextCapFor(provider, options)
    // Attempt 2 budget: halved after a 413 / invalid-JSON failure (the
    // payload itself was the problem), full cap after transient failures.
    let attemptCap = cap
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const remaining = remainingMs()
      const minRemaining = routeClass === 'conversation' ? 2_500 : provider.id === 'ollama' ? MIN_OLLAMA_REMAINING_MS : MIN_LANE_REMAINING_MS
      const laneStarved = provider.id === 'ollama' ? remaining <= minRemaining : remaining < minRemaining
      if (laneStarved) {
        trace.push({ name: provider.name, provider: provider.id, status: 'skipped', reason: 'deadline' })
        log('warn', 'ai.provider.deadline_skip', {
          provider: provider.id,
          providerName: provider.name,
          remainingMs: Math.max(0, Math.round(remaining)),
        })
        if (remaining < MIN_LANE_REMAINING_MS) {
          // No later lane can run either; record them as skipped too.
          for (const later of ordered.slice(providerIndex + 1)) {
            trace.push({ name: later.name, provider: later.id, status: 'skipped', reason: 'deadline' })
          }
          break providerLoop
        }
        break
      }
      const releaseGlobal = await acquireGlobalBudget(Math.max(0, remaining - minRemaining), options.signal)
      if (!releaseGlobal) {
        trace.push({ name: provider.name, provider: provider.id, status: 'skipped', reason: 'global_budget_deadline' })
        log('warn', 'ai.provider.global_budget_skip', { provider: provider.id, ...globalProviderBudgetSnapshot() })
        break
      }
      const laneRelease = await acquireLane(provider.id, Math.max(0, remainingMs() - minRemaining), options.signal)
      const releaseLane = laneRelease ? () => { laneRelease(); releaseGlobal() } : null
      if (!releaseLane) {
        releaseGlobal()
        trace.push({ name: provider.name, provider: provider.id, status: 'skipped', reason: 'lane_queue_deadline' })
        log('warn', 'ai.provider.lane_queue_skip', { provider: provider.id, remainingMs: Math.max(0, Math.round(remainingMs())) })
        break
      }
      const startedAt = Date.now()
      try {
        const laneCap = routeClass === 'conversation' ? (CONVERSATION_ATTEMPT_TIMEOUT_MS[provider.id] ?? 8_000) : (LANE_ATTEMPT_TIMEOUT_MS[provider.id] ?? MAX_ATTEMPT_TIMEOUT_MS)
        const attemptTimeoutMs = Math.min(laneCap, Math.max(1, remainingMs()))
        const signal = shorterRequestSignal(options.signal, attemptTimeoutMs)
        const requiresJson = options.jsonSchema || (hasPrimaryChain && expectsJson(messages))
        const attemptMessages = attempt === 1
          ? budgetToCap(messages || [], attemptCap)
          : budgetToCap([retryHintMessage(requiresJson), ...(messages || [])], attemptCap)
        const result = await invokeWithTimeout(provider, attemptMessages, {
          ...providerOptions,
          signal,
          capability: options.capability || 'textGeneration',
          ...(options.onPartial ? { onPartial: options.onPartial } : {}),
        }, attemptTimeoutMs)
        const resultText = typeof result?.text === 'string' ? result.text : ''
        const hasToolCalls = Array.isArray(result?.toolCalls) && result.toolCalls.length > 0
        if (!resultText.trim() && !hasToolCalls) {
          throw new ProviderError(`${provider.name || provider.id} returned an empty response.`, {
            provider: provider.id, status: 503, retryable: true,
            code: 'empty_response', upstreamStatus: 503,
          })
        }
        if (requiresJson) {
          try {
            JSON.parse(result.text)
          } catch (cause) {
            if (attempt === 1) {
              throw new ProviderError('The model returned invalid JSON.', {
                provider: provider.id,
                status: 502,
                retryable: true,
                code: 'invalid_json',
                upstreamStatus: null,
                cause,
              })
            }
            throw new ProviderError('The model returned invalid JSON twice.', {
              provider: provider.id,
              status: 502,
              retryable: true,
              code: 'invalid_json',
              upstreamStatus: null,
            })
          }
        }
        health.recordSuccess(provider.id)
        trace.push({ name: provider.name, provider: provider.id, model: result?.model || provider.model || null, routeClass, status: 'used', latencyMs: Date.now() - startedAt })
        log('info', 'ai.provider.used', { provider: provider.id, attempt, latencyMs: Date.now() - startedAt })
        releaseLane()
        return {
          provider,
          result,
          fallbackUsed: trace.some((item) => item.status === 'skipped') ||
            trace.some((item) => item.status === 'failed' && item.provider !== provider.id),
          fallbackTrace: trace,
          routeClass,
        }
      } catch (error) {
        releaseLane()
        if (options.signal?.aborted) throw options.signal.reason || error
        const upstreamStatus = error.upstreamStatus || (error.status >= 400 ? error.status : null)
        const freeQuotaFailure = isFreeQuotaFailure(provider.id, upstreamStatus)
        if (error.code === 'invalid_json' && attempt === 1) {
          attemptCap = Math.floor(cap / 2)
          log('warn', 'ai.provider.invalid_json', {
            provider: provider.id,
            providerName: provider.name,
            model: provider.model || null,
            upstreamStatus,
            code: error.code,
            message: 'Invalid JSON returned; retrying with a shorter prompt.',
          })
          continue
        }
        trace.push({
          name: provider.name,
          provider: provider.id,
          status: 'failed',
          upstreamStatus,
          code: error.code || null,
          attempt,
          latencyMs: Date.now() - startedAt,
        })
        log('warn', 'ai.provider.failed', {
          provider: provider.id,
          providerName: provider.name,
          model: provider.model || null,
          upstreamStatus,
          code: error.code || null,
          attempt,
          latencyMs: Date.now() - startedAt,
          message: freeQuotaFailure
            ? 'Free-tier quota exhausted.'
            : redactSecrets(error.message || 'Provider request failed.'),
        })
        if (attempt < 3 && upstreamStatus === 413) {
          // Payload too large: retry at half, then quarter budget. Owner
          // context 413'd Groq twice at 16k/8k (2026-12-15); the third
          // slice is what keeps a healthy lane usable.
          attemptCap = Math.floor(cap / (attempt === 1 ? 2 : 4))
          continue
        }
        if (routeClass === 'conversation' && upstreamStatus === 429) {
          const retryDelayMs = parseRetryAfter(error.retryAfter) ?? parseRetryAfterMessage(error.message)
          if (retryDelayMs !== null && retryDelayMs <= 6_000 && retryDelayMs < remainingMs() - 2_500 && attempt === 1) {
            await waitForRetry(retryDelayMs, options.signal)
            continue
          }
          health.recordFailure(provider.id, { code: error.code, upstreamStatus, retryAfterMs: retryDelayMs })
          break
        }
        if (routeClass === 'conversation') {
          // No same-lane retry in conversation: a 503/timeout retry
          // burned 35s live. Next lane is the recovery road.
          health.recordFailure(provider.id, { code: error.code, upstreamStatus })
          break
        }
        if (!freeQuotaFailure && error.retryable !== false && attempt === 1) {
          if (error.code === 'timeout' || error.code === 'provider_timeout') {
            // A lane that just burned its whole attempt slice will not get
            // faster on retry; advance to the next lane instead.
            health.recordFailure(provider.id, { code: error.code, upstreamStatus })
            break
          }
          if (/^worker[12]$/.test(provider.id) && upstreamStatus >= 500) {
            health.recordFailure(provider.id, { code: error.code, upstreamStatus })
            break
          }
          if (upstreamStatus === 429) {
            // Free-lane 429 is usually a burst limit, not a dead lane:
            // back off briefly and retry once instead of opening the
            // circuit for a minute and starving every later request.
            const retryDelayMs = parseRetryAfter(error.retryAfter) ?? (['requesty', 'gemini', 'openrouter_gemma'].includes(provider.id) ? 3_000 : null)
            if (retryDelayMs === null || retryDelayMs > remainingMs() - MIN_LANE_REMAINING_MS) {
              health.recordFailure(provider.id, {
                code: error.code,
                upstreamStatus,
                retryAfterMs: retryDelayMs,
              })
              break
            }
            await waitForRetry(retryDelayMs, options.signal)
          }
          continue
        }
        health.recordFailure(provider.id, {
          code: error.code,
          upstreamStatus,
          retryAfterMs: parseRetryAfter(error.retryAfter),
        })
        break
      }
    }
  }

  trace.push({ name: 'Local fallback', provider: 'local-fallback', status: 'local', upstreamStatus: null })
  log('warn', 'ai.local_fallback.used', {
    provider: 'local-fallback',
    providersAttempted: trace.filter((item) => item.status === 'failed').map((item) => item.provider),
    providersSkipped: trace.filter((item) => item.status === 'skipped').map((item) => item.provider),
  })
  return {
    provider: localFallbackProvider,
    result: {
      text: createLocalFallback(messages, trace),
      toolCalls: [],
      usage: null,
      model: null,
    },
    fallbackUsed: true,
    fallbackTrace: trace,
    routeClass,
  }
}

function combineSignals(signals) {
  const present = signals.filter(Boolean)
  if (!present.length) return null
  if (present.length === 1) return present[0]
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(present)
  const controller = new AbortController()
  for (const source of present) {
    if (source.aborted) { controller.abort(source.reason); break }
    source.addEventListener('abort', () => controller.abort(source.reason), { once: true })
  }
  return controller.signal
}

async function runHedgedLanes({ lanes, messages, options, providerOptions, health, trace, hedgeDelayMs, remainingMs, routeClass }) {
  const [first, second] = lanes
  let partialOwner = null
  const controllers = new Map(lanes.map((lane) => [lane.id, new AbortController()]))

  async function runLane(provider) {
    const startedAt = Date.now()
    const laneSignal = combineSignals([options.signal, controllers.get(provider.id).signal])
    const releaseGlobal = await acquireGlobalBudget(Math.max(0, remainingMs() - 2_500), laneSignal)
    if (!releaseGlobal) return { kind: 'skipped', provider, reason: 'global_budget_deadline' }
    const laneRelease = await acquireLane(provider.id, Math.max(0, remainingMs() - 2_500), laneSignal)
    if (!laneRelease) {
      releaseGlobal()
      return { kind: 'skipped', provider, reason: 'lane_queue_deadline' }
    }
    try {
      const laneCap = CONVERSATION_ATTEMPT_TIMEOUT_MS[provider.id] ?? 8_000
      const attemptTimeoutMs = Math.min(laneCap, Math.max(1, remainingMs()))
      const signal = shorterRequestSignal(laneSignal, attemptTimeoutMs)
      const result = await invokeWithTimeout(provider, budgetToCap(messages || [], contextCapFor(provider, options)), {
        ...providerOptions,
        signal,
        capability: options.capability || 'textGeneration',
        usageAbortSuppressed: true,
        ...(options.onPartial ? {
          onPartial: async (text) => {
            if (!partialOwner) partialOwner = provider.id
            if (partialOwner === provider.id) await options.onPartial(text)
          },
        } : {}),
      }, attemptTimeoutMs)
      const resultText = typeof result?.text === 'string' ? result.text : ''
      const hasToolCalls = Array.isArray(result?.toolCalls) && result.toolCalls.length > 0
      if (!resultText.trim() && !hasToolCalls) {
        throw new ProviderError(`${provider.name || provider.id} returned an empty response.`, {
          provider: provider.id, status: 503, retryable: true,
          code: 'empty_response', upstreamStatus: 503,
        })
      }
      return { kind: 'used', provider, result, latencyMs: Date.now() - startedAt }
    } catch (error) {
      return { kind: 'failed', provider, error, latencyMs: Date.now() - startedAt }
    } finally {
      laneRelease()
      releaseGlobal()
    }
  }

  const attempted = new Set()
  const recordFailure = (outcome) => {
    // A parent cancellation is not a provider failure; never let it
    // open a circuit or enter the trace as a lane fault.
    if (options.signal?.aborted) return
    attempted.add(outcome.provider.id)
    const error = outcome.error
    const upstreamStatus = error.upstreamStatus || (error.status >= 400 ? error.status : null)
    health.recordFailure(outcome.provider.id, {
      code: error.code,
      upstreamStatus,
      retryAfterMs: parseRetryAfter(error.retryAfter) ?? parseRetryAfterMessage(error.message),
    })
    trace.push({
      name: outcome.provider.name, provider: outcome.provider.id, status: 'failed',
      upstreamStatus, code: error.code || null, attempt: 1,
      latencyMs: outcome.latencyMs, hedged: true,
    })
    log('warn', 'ai.provider.hedged_lane_failed', {
      provider: outcome.provider.id, upstreamStatus, code: error.code || null,
      latencyMs: outcome.latencyMs,
    })
  }
  const finish = async (outcome, { loser = null, loserStarted = false, fallbackUsed = false } = {}) => {
    if (loserStarted && loser) {
      controllers.get(loser.id).abort(Object.assign(
        new Error('A hedged sibling lane answered first.'), { name: 'AbortError', code: 'HEDGE_LOSER' }))
      trace.push({ name: loser.name, provider: loser.id, status: 'hedged_loser', hedged: true })
    }
    health.recordSuccess(outcome.provider.id)
    trace.push({
      name: outcome.provider.name, provider: outcome.provider.id,
      model: outcome.result?.model || outcome.provider.model || null,
      routeClass, status: 'used', latencyMs: outcome.latencyMs, hedged: loserStarted,
    })
    log('info', 'ai.provider.used', {
      provider: outcome.provider.id, attempt: 1,
      latencyMs: outcome.latencyMs, hedged: loserStarted,
    })
    if (options.onPartial && partialOwner !== outcome.provider.id && outcome.result?.text) {
      try { await options.onPartial(outcome.result.text) } catch { /* partials are best-effort */ }
    }
    return {
      winner: {
        provider: outcome.provider,
        result: outcome.result,
        fallbackUsed,
        fallbackTrace: trace,
        routeClass,
      },
      attempted,
    }
  }

  let firstOutcome = null
  const firstPromise = runLane(first).then((outcome) => { firstOutcome = outcome; return outcome })
  await Promise.race([
    firstPromise,
    waitForRetry(hedgeDelayMs, options.signal).catch(() => {}),
  ])
  if (options.signal?.aborted) {
    controllers.get(first.id).abort(options.signal.reason)
    return { winner: null, attempted }
  }
  if (firstOutcome?.kind === 'used') return finish(firstOutcome)
  if (firstOutcome?.kind === 'skipped') {
    // Lane-1 never got a gate slot; the sequential loop owns ordering.
    trace.push({ name: first.name, provider: first.id, status: 'skipped', reason: firstOutcome.reason, hedged: true })
    return { winner: null, attempted }
  }

  let secondOutcome = null
  const secondPromise = runLane(second).then((outcome) => { secondOutcome = outcome; return outcome })
  if (firstOutcome?.kind === 'failed') {
    recordFailure(firstOutcome)
    const outcome = await secondPromise
    if (outcome.kind === 'used') return finish(outcome, { fallbackUsed: true })
    if (outcome.kind === 'failed') recordFailure(outcome)
    else trace.push({ name: second.name, provider: second.id, status: 'skipped', reason: outcome.reason, hedged: true })
    return { winner: null, attempted }
  }

  // Both lanes in flight: first valid answer wins.
  const outcomes = new Map()
  await Promise.race([
    firstPromise.then((outcome) => outcomes.set(first.id, outcome)),
    secondPromise.then((outcome) => outcomes.set(second.id, outcome)),
  ])
  const settled = [...outcomes.values()][0]
  if (settled.kind === 'used') {
    const loser = settled.provider.id === first.id ? second : first
    return finish(settled, {
      loser, loserStarted: true,
      fallbackUsed: settled.provider.id === second.id,
    })
  }
  if (settled.kind === 'failed') recordFailure(settled)
  else trace.push({ name: settled.provider.name, provider: settled.provider.id, status: 'skipped', reason: settled.reason, hedged: true })
  const other = settled.provider.id === first.id ? await secondPromise : await firstPromise
  if (other.kind === 'used') {
    return finish(other, { fallbackUsed: other.provider.id === second.id || settled.kind === 'failed' })
  }
  if (other.kind === 'failed') recordFailure(other)
  else trace.push({ name: other.provider.name, provider: other.provider.id, status: 'skipped', reason: other.reason, hedged: true })
  return { winner: null, attempted }
}

function localFailureResponse(messages, trace) {
  const userMessage = [...messages].reverse().find((message) => message.role === 'user')?.content || ''
  const failures = trace.filter((item) => item.status === 'failed')
  const reason = failures
    .map((item) => item.upstreamStatus ? `${item.name} HTTP ${item.upstreamStatus}` : `${item.name} ${item.code || 'request failed'}`)
    .join(', ')
  const cause = reason || 'no configured provider returned a usable response'
  if (/\b(?:generate|make|create)\b.{0,30}\b(?:image|picture|photo|illustration)\b/i.test(userMessage)) {
    return `Image generation is unavailable because ${cause}. Try again in 1 min, or I can draft a detailed image prompt now.`
  }
  if (/\b(?:motion graphics?|animation)\b/i.test(userMessage)) {
    return `Motion generation is unavailable because ${cause}. Try again in 1 min, or I can help refine the animation brief.`
  }
  return `AI service unavailable: ${cause}. No action was completed. Please retry in 1 minute.`
}

function shorterRequestSignal(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeoutSignal
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal])
  const controller = new AbortController()
  for (const source of [signal, timeoutSignal]) {
    source.addEventListener('abort', () => controller.abort(source.reason), { once: true })
  }
  return controller.signal
}

function parseRetryAfter(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const seconds = Number(value)
  const delayMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  if (!Number.isFinite(delayMs) || delayMs > MAX_RATE_LIMIT_RETRY_WAIT_MS) return null
  return Math.max(0, Math.ceil(delayMs))
}

function parseRetryAfterMessage(message) {
  const match = /try again in\s+([0-9]+(?:\.[0-9]+)?)\s*s/i.exec(String(message || ''))
  return match ? Math.ceil(Number(match[1]) * 1000) : null
}

function waitForRetry(delayMs, signal) {
  if (!delayMs) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(signal.reason || new Error('Model request was cancelled.'))
    }
    if (signal?.aborted) {
      abort()
      return
    }
    timer = setTimeout(() => {
      cleanup()
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function retryHintMessage(requiresJson) {
  return {
    role: 'system',
    content: requiresJson
      ? 'Retry with a shorter prompt. Return ONLY valid JSON, no markdown, no explanation.'
      : 'Retry with a shorter prompt and answer the user request directly.',
  }
}

// Total-budget guarantee: budgetMessages protects per-message floors, so
// with many messages (or a halved retry cap) its result can still exceed
// the cap. Hard-trim the largest messages until the summed chars fit —
// a per-message slice is what let 413s through before.
function budgetToCap(messages, cap) {
  const budgeted = budgetMessages(messages, { maxChars: cap }).map((message) => ({ ...message }))
  let guard = 0
  while (estimateChars(budgeted) > cap && guard < 1000) {
    guard += 1
    const excess = estimateChars(budgeted) - cap
    let largest = -1
    budgeted.forEach((message, index) => {
      if (typeof message.content !== 'string' || !message.content.length) return
      if (largest === -1 || message.content.length > budgeted[largest].content.length) largest = index
    })
    if (largest === -1) break
    const content = budgeted[largest].content
    budgeted[largest] = { ...budgeted[largest], content: content.slice(0, Math.max(0, content.length - excess)) }
  }
  return budgeted
}

// Enforce the per-attempt timeout even if a provider ignores its abort
// signal; the signal still lets well-behaved providers cancel upstream.
async function invokeWithTimeout(provider, messages, options, timeoutMs) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ProviderError(
      `The ${provider.name || provider.id} request timed out.`,
      { provider: provider.id, status: 504, retryable: false, code: 'provider_timeout' },
    )), timeoutMs)
  })
  try {
    return await Promise.race([invokeModel(provider, messages, options), timeout])
  } finally {
    clearTimeout(timer)
  }
}

function redactSecrets(value) {
  return String(value)
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/gi, '[REDACTED_OPENROUTER_KEY]')
    .replace(/AIzaSy[A-Za-z0-9_-]+/gi, '[REDACTED_GEMINI_KEY]')
    .replace(/gsk_[A-Za-z0-9_-]+/gi, '[REDACTED_GROQ_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
}

function expectsJson(messages) {
  const firstSystemPrompt = messages.find((message) => message.role === 'system')?.content || ''
  return /Extract an ObjectiveSpec as one JSON object|Create a PlanGraph as one JSON object|Return a valid PlanGraph/.test(firstSystemPrompt)
}

function createLocalFallback(messages, trace = []) {
  const prompt = messages.map((message) => typeof message.content === 'string' ? message.content : '').join('\n')
  const userMessage = [...messages].reverse().find((message) => message.role === 'user')?.content || ''
  const firstSystemPrompt = messages.find((message) => message.role === 'system')?.content || ''
  if (isBizIdentityQuestion(userMessage)) return BIZ_IDENTITY_REPLY
  if (/Extract an ObjectiveSpec as one JSON object/.test(firstSystemPrompt)) {
    const motionRequest = isMotionGraphicsRequest(userMessage, messages)
    return JSON.stringify({
      goal: userMessage.slice(0, 1000) || 'Respond helpfully to the request.',
      deliverables: motionRequest ? ['A downloadable HTML animation'] : ['A helpful response'],
      resources: motionRequest ? ['motion_graphics_create'] : [],
      scopeConstraints: [],
      timeConstraints: [],
      instructions: ['Use deterministic local fallback behavior because AI providers are unavailable.'],
      successCriteria: motionRequest ? ['Create and return the HTML animation file.'] : ['Address the user request honestly.'],
      missingInformation: [],
      ambiguities: [],
      assumptions: [],
      riskClassification: 'low',
      planningRequired: motionRequest,
      requiresExternalAction: false,
    })
  }
  if (/Create a PlanGraph as one JSON object|Return a valid PlanGraph/.test(firstSystemPrompt)) {
    const motionRequest = isMotionGraphicsRequest(userMessage, messages) ||
      /motion-graphics regeneration/i.test(prompt)
    const externalLinkedInPost = /\b(?:post|publish|share)\b[\s\S]*\blinkedin\b|\blinkedin\b[\s\S]*\b(?:post|publish|share)\b/i.test(userMessage)
    const linkedInDraftRequest = /\b(?:draft|write|create|compose)\b[\s\S]{0,100}\blinkedin\b/i.test(userMessage)
    const toolId = (externalLinkedInPost || linkedInDraftRequest) && prompt.includes('linkedin_post')
      ? 'linkedin_post'
      : null
    const task = toolId
      ? {
          id: 'local-tool-task',
          description: 'Create the exact LinkedIn post draft for approval.',
          type: 'tool',
          requiredInputs: [{ kind: 'tool_output', description: `Result from ${toolId}.`, toolId }],
          dependencies: [],
          expectedOutput: 'A completed tool result.',
          acceptanceCriteria: ['The result is available to the user.'],
          riskClassification: toolId === 'linkedin_post' ? 'medium' : 'low',
          requiredCapability: 'tool_execution',
          specialistRole: 'execution',
          maxAttempts: 1,
          completionConditions: ['Tool execution completed.'],
          toolInput: { text: buildLinkedInDraftText(userMessage) },
        }
      : {
          id: 'local-response-task',
          description: motionRequest
            ? 'Report that AI generation is unavailable without creating a template.'
            : 'Prepare a useful response from the user request and available context.',
          type: 'analysis',
          requiredInputs: [{ kind: 'user_request', description: 'The current user request.' }],
          dependencies: [],
          expectedOutput: 'A concise response.',
          acceptanceCriteria: ['The response addresses the user request.'],
          riskClassification: 'low',
          requiredCapability: 'reasoning',
          specialistRole: 'general',
          maxAttempts: 1,
          completionConditions: ['The response is present.'],
        }
    return JSON.stringify({ tasks: [task] })
  }
  if (/execution report|motion graphic html was created/i.test(prompt) && /\/api\/files\/[a-f0-9-]{36}/i.test(prompt)) {
    const fileUrl = /\/api\/files\/[a-f0-9-]{36}/i.exec(prompt)?.[0]
    return `The requested AI-generated motion graphic is ready.\n\n[Preview the animation](${fileUrl}/preview) · [Download the HTML](${fileUrl})`
  }
  if (isMotionGraphicsRequest(userMessage, messages)) return localFailureResponse(messages, trace)
  if (/\blinkedin\b/i.test(userMessage) && /\b(?:draft|write|create|compose)\b/i.test(userMessage)) {
    return createLinkedInDraft(userMessage)
  }
  if (trace.some((item) => item.provider === 'anthropic' || item.provider === 'ollama') &&
      /\b(?:password|api[_ -]?key|secret|private|confidential|bvn|nin|passport|bank account)\b/i.test(userMessage)) {
    return 'I kept this private request off the free cloud lanes, and the self-hosted/premium lane is unavailable right now. No action was completed. Please retry in 1 minute.'
  }
  const quotedRequest = String(userMessage).trim().replace(/\s+/g, ' ').slice(0, 1200)
  const localConversation = createLocalConversationalResponse(quotedRequest, {
    languageStyle: /Language style: Pidgin/i.test(prompt) ? 'pidgin' : 'professional',
    preferredName: /Signed-in profile name:\s*"([^"]+)"/i.exec(prompt)?.[1],
  })
  if (localConversation) return localConversation
  const conversationalResponse = createBasicConversationalResponse(quotedRequest)
  if (conversationalResponse) return conversationalResponse
  return localFailureResponse(messages, trace)
}

function createBasicConversationalResponse(message) {
  if (/^(?:what can you do|what can you help me with)[?.! ]*$/i.test(message)) {
    return 'I can help with writing, research, files, coding, and connected tools. Tell me what you want to do.'
  }

  const definitionMatch = /^(?:what is|what’s|define|meaning of)\s+(?:a|an|the\s+)?([a-z][a-z -]{0,30})[?.!]*$/i.exec(message)
  if (!definitionMatch) return null
  const term = definitionMatch[1].trim().toLowerCase().replace(/^(?:a|an|the)\s+/, '').replace(/s$/, '')
  const definitions = {
    noun: 'A noun names a person, place, thing, or idea. Examples: teacher, city, book, and freedom.',
    verb: 'A verb expresses an action or state of being. Examples: run, think, and is.',
    adjective: 'An adjective describes a noun or pronoun. In “a bright room,” bright is the adjective.',
    adverb: 'An adverb modifies a verb, adjective, or another adverb. In “She spoke softly,” softly modifies spoke.',
    pronoun: 'A pronoun takes the place of a noun. Examples: I, you, they, and it.',
    preposition: 'A preposition shows a relationship—often place, time, or direction. Examples: in, before, and across.',
    conjunction: 'A conjunction connects words, phrases, or clauses. Examples: and, but, and because.',
    interjection: 'An interjection is a short expression of feeling, such as “oh!”, “wow!”, or “ouch!”',
  }
  return definitions[term] || null
}

function createLinkedInDraft(message) {
  return [
    'Here is a LinkedIn draft based on your request (not posted):',
    '',
    buildLinkedInDraftText(message),
  ].join('\n')
}

function buildLinkedInDraftText(message) {
  const explicitText = /\blinkedin\b\s*:\s*([\s\S]+)$/i.exec(message)?.[1]?.trim()
  if (explicitText) return explicitText.slice(0, 3000)
  const topic = extractLinkedInTopic(message)
  if (!topic) {
    return 'I can draft that LinkedIn post for you. What topic should it be about? Tell me the topic, and whether you want one post or a 7-day series. Nothing has been posted.'
  }
  return `AI generation is unavailable right now, so I will not fake a LinkedIn draft about ${topic.slice(0, 120)}. Please retry in 1 minute — nothing has been posted.`
}
