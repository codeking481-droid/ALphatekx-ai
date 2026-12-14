import { log } from '../observability/logger.js'
import { ProviderError } from './errors.js'
import { invokeModel } from '../intelligence/model-invocation.js'
import { isMotionGraphicsRequest } from '../intelligence/motion-graphics-intent.js'
import { BIZ_IDENTITY_REPLY, isBizIdentityQuestion } from '../intelligence/identity.js'
import { extractLinkedInTopic } from '../intelligence/linkedin-post-intent.js'
import { budgetMessages, createProviderHealth, providerHealth } from './provider-health.js'

const MAX_RATE_LIMIT_RETRY_WAIT_MS = 15_000

// Lane order: fast free lanes, worker lanes, then the self-hosted Qwen
// (Ollama) unlimited lane before local fallback. A configured preferred
// provider (e.g. Anthropic premium) is tried first when supplied.
export const FALLBACK_PROVIDER_IDS = ['groq', 'gemini', 'openrouter', 'worker1', 'worker2', 'workers_ai', 'ollama']
export const PRIMARY_PROVIDER_IDS = FALLBACK_PROVIDER_IDS.filter((id) => !['worker1', 'worker2'].includes(id))

export const localFallbackProvider = {
  id: 'local-fallback',
  name: 'Local fallback',
  model: null,
  isAvailable: true,
  capabilities: { textGeneration: true, structuredOutput: false, toolCalling: false },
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
    const name = typeof preferredName === 'string' ? preferredName.trim().split(/\s+/)[0] : ''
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
  return (provider === 'openrouter' && upstreamStatus === 402) ||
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
      fallbackTrace: [{ name: 'Local fallback', provider: 'local-fallback', status: 'local', upstreamStatus: null }],
    }
  }

  const trace = []
  const ordered = []
  const health = options.providerHealth || healthForRegistry(registry)
  const budgetedMessages = budgetMessages(messages || [], { maxChars: options.maxContextChars || 48_000 })
  const hasPrimaryChain = PRIMARY_PROVIDER_IDS.some((id) => registry.get(id))
  const candidateIds = hasPrimaryChain
    ? [preferredProvider?.id, ...FALLBACK_PROVIDER_IDS].filter(Boolean)
    : [preferredProvider?.id, ...registry.list().filter((item) => item.available !== false).map((item) => item.id)].filter(Boolean)
  for (const id of candidateIds) {
    const provider = registry.get(id) || (preferredProvider?.id === id ? preferredProvider : null)
    if (provider && !options.exclude?.includes(provider.id) &&
      !ordered.some((item) => item.id === provider.id)) {
      ordered.push(provider)
    }
  }

  const anyClosedCircuit = ordered.some((provider) => !health.isOpen(provider.id))
  for (const provider of ordered) {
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
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const startedAt = Date.now()
      try {
        const signal = shorterRequestSignal(options.signal, 30_000)
        const requiresJson = options.jsonSchema || (hasPrimaryChain && expectsJson(messages))
        const result = await invokeModel(provider, attempt === 1 ? budgetedMessages : shortenMessages(budgetedMessages, requiresJson), {
          ...options,
          signal,
          capability: options.capability || 'textGeneration',
        })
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
        trace.push({ name: provider.name, provider: provider.id, status: 'used', latencyMs: Date.now() - startedAt })
        return {
          provider,
          result,
          fallbackUsed: trace.some((item) => item.status === 'skipped') ||
            trace.some((item) => item.status === 'failed' && item.provider !== provider.id),
          fallbackTrace: trace,
        }
      } catch (error) {
        if (options.signal?.aborted) throw options.signal.reason || error
        const upstreamStatus = error.upstreamStatus || (error.status >= 400 ? error.status : null)
        const freeQuotaFailure = isFreeQuotaFailure(provider.id, upstreamStatus)
        if (error.code === 'invalid_json' && attempt === 1) {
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
          message: freeQuotaFailure
            ? 'Free-tier quota exhausted.'
            : redactSecrets(error.message || 'Provider request failed.'),
        })
        if (!freeQuotaFailure && error.retryable !== false && attempt === 1) {
          if (/^worker[12]$/.test(provider.id) && upstreamStatus >= 500) {
            health.recordFailure(provider.id, { code: error.code, upstreamStatus })
            break
          }
          if (upstreamStatus === 429) {
            const retryDelayMs = parseRetryAfter(error.retryAfter)
            if (retryDelayMs === null) {
              health.recordFailure(provider.id, { code: error.code, upstreamStatus })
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
  }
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

function shortenMessages(messages, requiresJson) {
  const shortened = messages.map((message) => ({
    ...message,
    content: typeof message.content === 'string'
      ? message.content.slice(0, 12_000)
      : message.content,
  }))
  const retryHint = {
    role: 'system',
    content: requiresJson
      ? 'Retry with a shorter prompt. Return ONLY valid JSON, no markdown, no explanation.'
      : 'Retry with a shorter prompt and answer the user request directly.',
  }
  return [retryHint, ...shortened]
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
