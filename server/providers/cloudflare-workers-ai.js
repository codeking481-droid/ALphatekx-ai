import { fetchProvider, ProviderError, providerRequestSignal } from './errors.js'
import { log } from '../observability/logger.js'

// Owner decision (2026-12-24): Biz already has Gemma, so Cloudflare
// is not another everyday Gemma lane. Its only job is extra credit
// from Cloudflare's strongest free model, Qwen3.8-27B, reserved for
// heavy coding/agent work. Qwen output is expensive inside the
// 10,000 free Neurons/day (290,909 Neurons per 1M output tokens),
// so normal chat must never spend this lane.
export const WORKERS_AI_HEAVY_MODEL = '@cf/qwen/qwen3.8-27b'
export const WORKERS_AI_MODELS = [WORKERS_AI_HEAVY_MODEL]

export function createCloudflareWorkersAiProvider({
  accountId,
  apiToken,
  timeoutMs,
  models = WORKERS_AI_MODELS,
}) {
  // Deliberately ignore any other configured model: this lane is
  // Qwen-only extra help, not a general Cloudflare model pool.
  const configuredModels = (Array.isArray(models) ? models : [])
    .filter((model) => model === WORKERS_AI_HEAVY_MODEL)
  const configured = Boolean(accountId?.trim() && apiToken?.trim() && configuredModels.length)
  return {
    id: 'workers_ai',
    name: 'Cloudflare Workers AI (Qwen heavy)',
    model: WORKERS_AI_HEAVY_MODEL,
    models: configuredModels,
    modelRoles: { heavy: WORKERS_AI_HEAVY_MODEL },
    isConfigured: configured,
    isAvailable: configured,
    capabilities: {
      textGeneration: configured,
      streaming: false,
      structuredOutput: false,
      toolCalling: configured,
      // Qwen can see images, but this lane is policy-fenced to heavy
      // coding/agent work; do not let vision selection spend it.
      imageUnderstanding: false,
      fileProcessing: false,
      embeddings: false,
    },
    async generate(request = {}) {
      const {
        messages = [],
        signal,
        tools = null,
        images = [],
        maxTokens = null,
        requestParams = {},
        providerTest = false,
      } = request
      if (!accountId?.trim() || !apiToken?.trim() || !configuredModels.length) {
        throw new ProviderError('Cloudflare Workers AI requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.', {
          provider: 'workers_ai',
          status: 503,
          retryable: false,
          code: 'not_configured',
        })
      }
      const routeClass = normalizeRoute(request)
      if (!providerTest && routeClass !== 'heavy') {
        throw new ProviderError('Cloudflare Qwen is reserved for heavy coding/agent work.', {
          provider: 'workers_ai',
          status: 503,
          retryable: false,
          code: 'heavy_only',
        })
      }

      const model = WORKERS_AI_HEAVY_MODEL
      try {
        const response = await fetchProvider('workers_ai', endpoint(accountId), {
          method: 'POST',
          signal: providerRequestSignal(signal, timeoutMs),
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(buildRequestBody({
            model,
            messages: attachImages(messages, images),
            tools,
            maxTokens,
            requestParams,
            providerTest,
          })),
        })
        if (!response.ok) {
          const detail = await readCloudflareError(response, apiToken)
          throw new ProviderError(`Cloudflare Workers AI model ${model} returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`, {
            provider: 'workers_ai',
            status: response.status >= 500 ? 503 : 502,
            upstreamStatus: response.status,
            retryable: true,
            code: 'cloudflare_workers_ai_failed',
          })
        }
        const data = await response.json()
        const { text, toolCalls, usage } = normalizeResponse(data)
        if (!text.trim() && !toolCalls.length) {
          throw new ProviderError(`Cloudflare Workers AI model ${model} returned no text.`, {
            provider: 'workers_ai',
            status: 502,
            retryable: true,
            code: 'cloudflare_workers_ai_empty_response',
          })
        }
        return {
          text,
          toolCalls,
          usage,
          model: data.model || data.result?.model || model,
        }
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
        log('warn', 'ai.provider.model_failed', {
          provider: 'workers_ai',
          providerName: 'Cloudflare Workers AI (Qwen heavy)',
          model,
          routeClass,
          upstreamStatus: error.upstreamStatus || null,
          code: error.code || null,
          message: redactSecrets(error.message || 'Workers AI model request failed.', [apiToken]),
        })
        throw error
      }
    },
    async discoverModels() {
      return [...configuredModels]
    },
  }
}

function normalizeRoute(request = {}) {
  const value = String(request.routeClass || request.taskKind || request.route || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  if (['heavy', 'coding', 'code', 'agent', 'agentic', 'complex', 'debug', 'debugging', 'long_document', 'long_context', 'document'].includes(value)) return 'heavy'
  return value || 'main'
}

function buildRequestBody({ model, messages, tools, maxTokens, requestParams, providerTest }) {
  const params = requestParams && typeof requestParams === 'object' ? requestParams : {}
  const explicitMaxTokens = Number(maxTokens || params.max_tokens || params.maxTokens)
  return {
    model,
    messages,
    temperature: Number.isFinite(Number(params.temperature)) ? Number(params.temperature) : 0.3,
    // Heavy work gets room to finish, but not an unbounded Neuron bill.
    max_tokens: Number.isFinite(explicitMaxTokens) && explicitMaxTokens > 0
      ? Math.floor(explicitMaxTokens)
      : 1800,
    // Medium reasoning instead of Qwen's expensive xhigh default.
    reasoning_effort: providerTest ? 'low' : 'medium',
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
  }
}

function normalizeResponse(data = {}) {
  const choice = data.choices?.[0] || data.result?.choices?.[0]
  const message = choice?.message || data.result?.message || data.message || {}
  const content = message.content
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => typeof part === 'string' ? part : part?.text || '').join('')
      : typeof data.result?.response === 'string'
        ? data.result.response
        : typeof data.result?.text === 'string'
          ? data.result.text
          : typeof data.response === 'string'
            ? data.response
            : ''
  const rawToolCalls = message.tool_calls || data.result?.tool_calls || data.tool_calls || []
  const toolCalls = (Array.isArray(rawToolCalls) ? rawToolCalls : [])
    .map((call, index) => {
      const name = call?.function?.name || call?.name
      if (!name) return null
      return {
        id: call.id || `${name}-${index + 1}`,
        name,
        arguments: parseToolArguments(call.function?.arguments ?? call.arguments),
      }
    })
    .filter(Boolean)
  return {
    text,
    toolCalls,
    usage: data.usage || data.result?.usage || null,
  }
}

function parseToolArguments(value) {
  if (!value) return {}
  if (typeof value === 'object') return value
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function attachImages(messages = [], images = []) {
  if (!images?.length) return messages
  const userIndex = messages.map((message) => message.role).lastIndexOf('user')
  if (userIndex < 0) {
    throw new ProviderError('Image analysis requires a user message.', {
      provider: 'workers_ai',
      status: 400,
      retryable: false,
    })
  }
  return messages.map((message, index) => index === userIndex ? {
    ...message,
    content: [
      { type: 'text', text: typeof message.content === 'string' ? message.content : '' },
      ...images.map(({ mimeType, data }) => ({
        type: 'image_url',
        image_url: { url: `data:${mimeType};base64,${data}` },
      })),
    ],
  } : message)
}

function endpoint(accountId) {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`
}

async function readCloudflareError(response, apiToken) {
  try {
    const body = await response.json()
    const message = Array.isArray(body.errors)
      ? body.errors.map((item) => item.message).filter(Boolean).join('; ')
      : body.error?.message || body.message || ''
    return message ? redactSecrets(message, [apiToken]).slice(0, 500) : ''
  } catch {
    return ''
  }
}

function redactSecrets(value, secrets = []) {
  return secrets.reduce((message, secret) => (
    secret ? message.split(secret).join('[REDACTED_CLOUDFLARE_API_TOKEN]') : message
  ), String(value))
    .replace(/gsk_[A-Za-z0-9_-]+/gi, '[REDACTED_GROQ_KEY]')
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/gi, '[REDACTED_OPENROUTER_KEY]')
    .replace(/AIzaSy[A-Za-z0-9_-]+/gi, '[REDACTED_GEMINI_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
}
