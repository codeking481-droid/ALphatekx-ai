import { fetchProvider, ProviderError, providerError, providerRequestSignal } from './errors.js'


/**
 * Per-lane capability overrides (OpenHands transplant, e.g.
 * supports_prompt_cache_key: false): OpenAI-compatible lanes differ
 * in which request params they accept, and an unsupported param is a
 * hard 400 on Groq/Requesty-style routers. Each lane declares what
 * it supports; the request builder strips everything else, so that
 * whole 400 class dies at the fountain instead of per-call patches.
 */
const PARAM_CAPABILITIES = {
  prompt_cache_key: 'supports_prompt_cache_key',
  promptCacheKey: 'supports_prompt_cache_key',
  reasoning_effort: 'supports_reasoning_effort',
  reasoning: 'supports_reasoning_effort',
  temperature: 'supports_temperature',
  top_p: 'supports_temperature',
  response_format: 'supports_response_format',
  max_completion_tokens: 'supports_max_completion_tokens',
  service_tier: 'supports_service_tier',
  store: 'supports_store',
  metadata: 'supports_metadata',
  parallel_tool_calls: 'supports_parallel_tool_calls',
  logit_bias: 'supports_logit_bias',
  logprobs: 'supports_logprobs',
  seed: 'supports_seed',
}

const DEFAULT_CAPABILITY_OVERRIDES = {
  openai: { supports_prompt_cache_key: true, supports_reasoning_effort: true, supports_temperature: true },
  groq: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: true },
  requesty: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: false },
  openrouter: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: true },
  deepseek: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true },
  mistral: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true },
  xai: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true },
  pollinations: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: false },
  ollama: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true },
}

export function normalizeCapabilityOverrides(id, overrides = {}) {
  const declared = overrides && typeof overrides === 'object' ? overrides : {}
  const unsupported = new Set(Array.isArray(declared.unsupportedParams) ? declared.unsupportedParams : [])
  const normalized = { ...(DEFAULT_CAPABILITY_OVERRIDES[id] || { supports_prompt_cache_key: false }), ...declared }
  delete normalized.unsupportedParams
  for (const param of unsupported) {
    const capability = PARAM_CAPABILITIES[param]
    if (capability) normalized[capability] = false
    normalized[`supports_${param}`] = false
  }
  return normalized
}

/** Return a copy of body with every param the lane does not support removed. */
export function applyCapabilityOverrides(body, capabilityOverrides = {}) {
  const result = { ...body }
  for (const [param, capability] of Object.entries(PARAM_CAPABILITIES)) {
    if (capabilityOverrides[capability] === false) delete result[param]
  }
  for (const key of Object.keys(result)) {
    if (capabilityOverrides[`supports_${key}`] === false) delete result[key]
  }
  if (result.extra_body && typeof result.extra_body === 'object') {
    result.extra_body = applyCapabilityOverrides(result.extra_body, capabilityOverrides)
    if (!Object.keys(result.extra_body).length) delete result.extra_body
  }
  return result
}

export function buildChatCompletionBody({
  id, model, messages, tools = null, jsonSchema = null, maxTokens = null,
  stream = false, requestParams = {}, capabilityOverrides = null,
} = {}) {
  const overrides = normalizeCapabilityOverrides(id, capabilityOverrides || {})
  const body = {
    model,
    messages,
    ...(stream ? { stream: true } : {}),
    // Existing lane defaults, unchanged: temperature only where it
    // was already sent, low reasoning only on reasoning lanes.
    ...(['groq', 'openrouter'].includes(id) ? { temperature: 0.3 } : {}),
    ...(['groq', 'requesty', 'openrouter'].includes(id) ? { reasoning_effort: 'low' } : {}),
    ...(jsonSchema ? {
      response_format: id === 'openrouter'
        ? { type: 'json_schema', json_schema: { name: 'biz_response', strict: false, schema: jsonSchema } }
        : { type: 'json_object' },
    } : {}),
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
    ...(requestParams && typeof requestParams === 'object' ? requestParams : {}),
  }
  return applyCapabilityOverrides(body, overrides)
}

export function createOpenAICompatibleProvider({
  id,
  name,
  baseUrl,
  apiKey,
  model,
  fallbackModels = [],
  timeoutMs,
  extraHeaders = {},
  supports = { textGeneration: true, streaming: true, toolCalling: true },
  visionModel = null,
  lane = null,
  capabilityOverrides = {},
}) {
  const normalizedOverrides = normalizeCapabilityOverrides(id, capabilityOverrides)
  const models = [...new Set([model, ...fallbackModels].filter((value) => typeof value === 'string' && value.trim()))]
  return {
    id,
    name,
    model,
    models,
    lane,
    capabilityOverrides: normalizedOverrides,
    capabilities: {
      textGeneration: Boolean(model),
      streaming: Boolean(model) && Boolean(supports.streaming),
      structuredOutput: Boolean(model) && Boolean(supports.structuredOutput),
      toolCalling: Boolean(model) && Boolean(supports.toolCalling),
      imageUnderstanding: Boolean(supports.imageUnderstanding),
      fileProcessing: false,
      embeddings: false,
    },
    isAvailable: Boolean(baseUrl && apiKey && model),
    async generate({ messages, tools, jsonSchema, signal, images = [], modelOverride = null, maxTokens = null, requestParams = {} }) {
      if (!baseUrl || !apiKey || !model) throw new ProviderError(`${name} is not configured.`, { provider: id, status: 503 })
      let lastError
      const activeModels = modelOverride ? [modelOverride] : models
      for (let index = 0; index < activeModels.length; index += 1) {
        const activeModel = activeModels[index]
        try {
          if (id === 'ollama') {
            // Native Ollama API with think:false. The OpenAI-compatible
            // door ignores think controls, so qwen3 burned its whole
            // token/time budget reasoning and timed out at 20s as the
            // last lane (2026-12-15). Native answers in ~2s.
            const nativeBase = baseUrl.replace(/\/v1\/?$/, '')
            const response = await fetchProvider(id, `${nativeBase}/api/chat`, {
              method: 'POST',
              signal: providerRequestSignal(signal, timeoutMs),
              headers: { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), 'Content-Type': 'application/json' },
              body: JSON.stringify({
                model: activeModel,
                messages: attachImages(messages, images),
                stream: false,
                think: false,
                keep_alive: '30m',
                ...(jsonSchema ? { format: 'json' } : {}),
                ...(tools?.length ? { tools } : {}),
                options: { num_predict: 1400, num_ctx: 8192, temperature: 0.3 },
              }),
            })
            if (!response.ok) throw providerError(id, response, await responseErrorDetail(response, apiKey))
            const data = await response.json()
            return {
              text: data.message?.content || '',
              toolCalls: (data.message?.tool_calls || []).map((call) => ({
                id: call.id || call.function?.name,
                name: call.function?.name,
                arguments: typeof call.function?.arguments === 'string'
                  ? JSON.parse(call.function.arguments || '{}')
                  : (call.function?.arguments || {}),
              })),
              usage: data.prompt_eval_count ? { prompt_tokens: data.prompt_eval_count, completion_tokens: data.eval_count || 0 } : null,
              model: data.model || activeModel,
            }
          }
          const response = await fetchProvider(id, `${baseUrl}/chat/completions`, {
            method: 'POST',
            signal: providerRequestSignal(signal, timeoutMs),
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...extraHeaders },
            body: JSON.stringify(buildChatCompletionBody({
              id, model: activeModel, messages: attachImages(messages, images),
              tools, jsonSchema, maxTokens, requestParams,
              capabilityOverrides: normalizedOverrides,
            })),
          })
          if (!response.ok) throw providerError(id, response, await responseErrorDetail(response, apiKey))
          const data = await response.json()
          const choice = data.choices?.[0]
          const text = normalizeMessageContent(choice?.message?.content)
          if (!text.trim() && !choice?.message?.tool_calls?.length) {
            // Reasoning lanes can burn the whole token budget and
            // return empty content with HTTP 200 (live LinkedIn
            // 0/7, 2026-12-16). Empty is a provider failure so the
            // fallback chain moves to the next lane instead of
            // counting it as a successful empty draft.
            throw new ProviderError(`${name} returned an empty response.`, {
              provider: id, status: 503, retryable: true, code: 'empty_response',
            })
          }
          return {
            text,
            toolCalls: (choice?.message?.tool_calls || []).map((call) => ({
              id: call.id,
              name: call.function.name,
              arguments: parseToolArguments(call.function.arguments),
            })),
            usage: data.usage || null,
            model: data.model || activeModel,
          }
        } catch (error) {
          if (signal?.aborted) throw signal.reason || error
          lastError = error
          if (index === activeModels.length - 1 || !canTryAlternateModel(error)) throw error
        }
      }
      throw lastError || new ProviderError(`${name} has no configured models.`, { provider: id, status: 503 })
    },
    async generateVision({ messages, images = [], signal }) {
      if (!visionModel) throw new ProviderError(`${name} vision is not configured.`, { provider: id, status: 503 })
      return this.generate({ messages, images, signal, modelOverride: visionModel })
    },
    async *stream({ messages, signal, maxTokens = null, modelOverride = null, requestParams = {} }) {
      if (!baseUrl || !apiKey || !model) throw new ProviderError(`${name} is not configured.`, { provider: id, status: 503 })
      const response = await fetchProvider(id, `${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: providerRequestSignal(signal, timeoutMs),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify(buildChatCompletionBody({ id, model: modelOverride || model, messages, stream: true, maxTokens, requestParams, capabilityOverrides: normalizedOverrides })),
      })
      if (!response.ok) throw providerError(id, response, await responseErrorDetail(response, apiKey))
      if (!response.body) throw new ProviderError(`${name} did not return a response stream.`, { provider: id })
      for await (const line of readSseData(response.body)) {
        if (line === '[DONE]') break
        let event
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }
        const content = event.choices?.[0]?.delta?.content
        if (content) yield content
      }
    },
    async discoverModels() {
      if (!baseUrl || !apiKey) return []
      const response = await fetchProvider(id, `${baseUrl}/models`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${apiKey}`, ...extraHeaders },
      })
      if (!response.ok) throw providerError(id, response, await responseErrorDetail(response, apiKey))
      const data = await response.json()
      return Array.isArray(data.data) ? data.data.map((item) => item.id).filter(Boolean) : []
    },
  }
}

function normalizeMessageContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => typeof part === 'string' ? part : part?.text || '').join('')
  }
  return ''
}

function attachImages(messages, images) {
  if (!images.length) return messages
  const userIndex = messages.map((message) => message.role).lastIndexOf('user')
  if (userIndex < 0) throw new ProviderError('Image analysis requires a user message.', { status: 400 })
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

async function* readSseData(body) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (line.startsWith('data:')) yield line.slice(5).trim()
      }
      if (done) break
    }
  } finally {
    reader.releaseLock()
  }
}

async function responseErrorDetail(response, apiKey) {
  try {
    const body = await response.clone().text()
    let message = body
    try {
      const data = JSON.parse(body)
      message = data.error?.message || data.message || body
    } catch {
      message = body
    }

    return (apiKey ? String(message).split(apiKey).join('[REDACTED_PROVIDER_KEY]') : String(message))
      .replace(/gsk_[A-Za-z0-9_-]+/gi, '[REDACTED_GROQ_KEY]')
      .replace(/sk-or-v1-[A-Za-z0-9_-]+/gi, '[REDACTED_OPENROUTER_KEY]')
      .replace(/AIzaSy[A-Za-z0-9_-]+/gi, '[REDACTED_GEMINI_KEY]')
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
      .replace(/\s+/g, ' ')
      .slice(0, 500)
  } catch {
    return ''
  }
}

function canTryAlternateModel(error) {
  // Only a missing/unavailable model justifies burning a second model
  // on the same key; generic 400/5xx must rotate keys/lanes instead.
  return error.upstreamStatus === 404 ||
    /model[^.]{0,60}(?:not found|unavailable|does not exist|not supported)/i.test(error.message || '')
}

function parseToolArguments(value) {
  if (value && typeof value === 'object') return value
  try { return JSON.parse(value || '{}') } catch { return {} }
}
