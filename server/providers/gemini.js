import { fetchProvider, ProviderError, providerError, providerRequestSignal } from './errors.js'

export const GEMMA_PRIMARY_MODEL = 'gemma-4-31b-it'

// Google AI Studio lane. The provider id stays `gemini` for stored
// settings/usage compatibility, but the brain is Gemma 4 31B.
export function createGeminiProvider({ apiKey, model = GEMMA_PRIMARY_MODEL, timeoutMs }) {
  const endpoint = (suffix = '') =>
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}${suffix}`
  const headers = () => ({ 'x-goog-api-key': apiKey, 'content-type': 'application/json' })

  async function generate(request) {
    if (!apiKey || !model) {
      throw new ProviderError('Google AI Studio (Gemma 4) is not configured.', {
        provider: 'gemini', status: 503, code: 'not_configured',
      })
    }
    const { messages = [], tools, jsonSchema, signal, images = [], maxTokens = null } = request || {}
    const response = await fetchProvider('gemini', endpoint(':generateContent'), {
      method: 'POST',
      signal: providerRequestSignal(signal, timeoutMs),
      headers: headers(),
      body: JSON.stringify(buildGenerateBody({ messages, tools, jsonSchema, images, maxTokens })),
    })
    if (!response.ok) throw await googleProviderError(response, apiKey)
    const data = await response.json()
    const parts = data.candidates?.[0]?.content?.parts || []
    return {
      text: parts.filter((part) => typeof part.text === 'string' && !part.thought)
        .map((part) => part.text).join(''),
      toolCalls: parts.filter((part) => part.functionCall).map((part, index) => ({
        id: `${data.responseId || 'call'}-${index}`,
        name: part.functionCall.name,
        arguments: part.functionCall.args || {},
      })),
      usage: data.usageMetadata || null,
      model: data.modelVersion || model,
    }
  }

  return {
    id: 'gemini',
    name: 'Google AI Studio (Gemma 4)',
    model,
    models: [model],
    lane: {
      role: 'primary',
      label: 'Primary brain',
      contextWindowTokens: 262_144,
      dailyRequestBudget: 14_400,
      privacyTier: 'free-cloud',
    },
    capabilities: {
      textGeneration: Boolean(model),
      streaming: Boolean(model),
      structuredOutput: Boolean(model),
      toolCalling: Boolean(model),
      imageUnderstanding: Boolean(model),
      fileProcessing: false,
      embeddings: false,
    },
    isAvailable: Boolean(apiKey && model),
    generate,
    async generateVision(request) {
      return generate(request)
    },
    async *stream({ messages = [], images = [], signal, maxTokens = null }) {
      if (!apiKey || !model) {
        throw new ProviderError('Google AI Studio (Gemma 4) is not configured.', {
          provider: 'gemini', status: 503, code: 'not_configured',
        })
      }
      const response = await fetchProvider('gemini', endpoint(':streamGenerateContent?alt=sse'), {
        method: 'POST',
        signal: providerRequestSignal(signal, timeoutMs),
        headers: headers(),
        body: JSON.stringify(buildGenerateBody({ messages, images, maxTokens })),
      })
      if (!response.ok) throw await googleProviderError(response, apiKey)
      if (!response.body) {
        throw new ProviderError('Google AI Studio (Gemma 4) did not return a response stream.', { provider: 'gemini' })
      }
      for await (const line of readSseData(response.body)) {
        if (!line) continue
        try {
          const event = JSON.parse(line)
          for (const part of event.candidates?.[0]?.content?.parts || []) {
            if (part.text && !part.thought) yield part.text
          }
        } catch {
          continue
        }
      }
    },
    async discoverModels() {
      if (!apiKey) return []
      const response = await fetchProvider('gemini', 'https://generativelanguage.googleapis.com/v1beta/models', {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'x-goog-api-key': apiKey },
      })
      if (!response.ok) throw await googleProviderError(response, apiKey)
      const data = await response.json()
      return Array.isArray(data.models)
        ? data.models
          .filter((item) => item.supportedGenerationMethods?.includes('generateContent'))
          .map((item) => item.name.replace(/^models\//, ''))
        : []
    },
  }
}

function buildGenerateBody({ messages, tools, jsonSchema, images, maxTokens = null }) {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => typeof message.content === 'string' ? message.content : '')
    .filter(Boolean)
    .join('\n\n')
  const contents = []
  const conversational = messages.filter((message) => message.role !== 'system')
  conversational.forEach((message, index) => {
    const isLastUser = message.role === 'user' &&
      !conversational.slice(index + 1).some((item) => item.role === 'user')
    contents.push({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: messageParts(message, isLastUser ? images : []),
    })
  })
  if (!contents.length) contents.push({ role: 'user', parts: [{ text: '' }] })
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
    ...(tools?.length ? {
      tools: [{
        functionDeclarations: tools.map((tool) => ({
          name: tool.function?.name || tool.name,
          description: tool.function?.description || tool.description || '',
          parameters: sanitizeGoogleSchema(tool.function?.parameters || tool.parameters || { type: 'object', properties: {} }),
        })).filter((tool) => tool.name),
      }],
    } : {}),
    ...((jsonSchema || maxTokens) ? {
      generationConfig: {
        ...(jsonSchema ? { responseMimeType: 'application/json', responseSchema: sanitizeGoogleSchema(jsonSchema) } : {}),
        ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
      },
    } : {}),
  }
}

function messageParts(message, images) {
  if (message.role === 'tool') {
    return [{
      functionResponse: {
        name: message.name || message.tool_call_id || 'tool',
        response: { result: typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '') },
      },
    }]
  }
  const parts = []
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      let args = call.function?.arguments ?? call.arguments ?? {}
      if (typeof args === 'string') {
        try { args = JSON.parse(args || '{}') } catch { args = {} }
      }
      parts.push({ functionCall: { name: call.function?.name || call.name, args } })
    }
  }
  const text = typeof message.content === 'string'
    ? message.content
    : Array.isArray(message.content)
      ? message.content.filter((part) => part?.type === 'text').map((part) => part.text || '').join('\n')
      : ''
  if (text || !parts.length) parts.push({ text })
  for (const image of images || []) {
    if (image?.data && image?.mimeType) {
      parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } })
    }
  }
  return parts
}

// Google's schema dialect rejects several JSON-Schema keywords that
// Biz tool definitions carry (additionalProperties, $schema, etc.).
export function sanitizeGoogleSchema(schema) {
  if (Array.isArray(schema)) return schema.map(sanitizeGoogleSchema)
  if (!schema || typeof schema !== 'object') return schema
  const allowed = new Set([
    'type', 'format', 'title', 'description', 'nullable', 'default',
    'items', 'enum', 'properties', 'required', 'minimum', 'maximum',
    'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties',
    'maxProperties', 'pattern', 'example', 'anyOf',
  ])
  const result = {}
  for (const [key, value] of Object.entries(schema)) {
    if (!allowed.has(key)) continue
    if (key === 'type' && typeof value === 'string') result.type = value.toUpperCase()
    else if (key === 'properties' && value && typeof value === 'object') {
      result.properties = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, sanitizeGoogleSchema(child)]),
      )
    } else if (key === 'items' || key === 'anyOf') result[key] = sanitizeGoogleSchema(value)
    else result[key] = value
  }
  if (!result.type && result.properties) result.type = 'OBJECT'
  return result
}

async function googleProviderError(response, apiKey) {
  let detail = ''
  try {
    const body = await response.clone().text()
    try {
      const data = JSON.parse(body)
      detail = data.error?.message || data.message || ''
    } catch {
      detail = body
    }
  } catch {
    detail = ''
  }
  detail = String(detail)
    .split(apiKey || '\0').join('[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]+/gi, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
  const error = providerError('gemini', response, detail)
  if (/free tier is not available for this project/i.test(detail)) {
    error.code = 'free_tier_unavailable'
    error.message = 'Google AI Studio free tier is not available for this project (HTTP 403). ' +
      'The key is valid, but Google has not made this project eligible for free generation; ' +
      'Biz will use the next lane until an eligible AI Studio key/project is connected.'
  }
  error.detail = detail || null
  return error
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
      for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim()
      if (done) break
    }
  } finally {
    reader.releaseLock()
  }
}
