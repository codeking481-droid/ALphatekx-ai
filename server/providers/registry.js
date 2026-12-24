import { config } from '../config.js'
import { createAnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from './anthropic.js'
import { createGeminiProvider, GEMMA_PRIMARY_MODEL } from './gemini.js'
import { PROVIDER_LANES } from './provider-routing.js'
import { assertProviderContract } from './interface.js'
import { createOpenAICompatibleProvider } from './openai-compatible.js'
import { createCloudflareWorkerProvider } from './cloudflare-worker.js'
import { createCloudflareWorkersAiProvider, WORKERS_AI_MODELS } from './cloudflare-workers-ai.js'
import { createProviderKeyPool, parseProviderApiKeys } from './key-pool.js'
import { modelPresetSlots } from './presets.js'

// Approved Biz brain stack (2026-12-15): Gemma 4 primary on Google
// AI Studio, Groq for tiny speed routing, Muse Ember free on
// OpenRouter for heavy coding/long documents, Ollama as the floor.
const OPENROUTER_FREE_MODELS = [
  'meta/muse-ember-1.1:free',
]
// Interim Gemma lane on the existing OpenRouter keys while the Google
// project returns free-tier 403. Shares the 50/day free-model quota
// with Muse Ember (same key pool), so routing is quota-aware.
export const OPENROUTER_GEMMA_MODEL = 'google/gemma-4-31b-it:free'
export const REQUESTY_GEMMA_MODEL = 'google/gemma-4-31b-it'
const GEMINI_FREE_MODEL = GEMMA_PRIMARY_MODEL
const GROQ_FREE_MODEL = 'qwen/qwen3.8-27b'
const GROQ_FALLBACK_MODEL = 'openai/gpt-oss-120b'
const GROQ_VISION_MODEL = 'qwen/qwen3.8-27b'
// Cloudflare is Qwen-only extra credit for heavy work. Biz already
// has Gemma, so no Cloudflare Gemma/GPT-OSS everyday lane.
const WORKERS_AI_FREE_MODELS = WORKERS_AI_MODELS

const compatibleProviders = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY', keys: 'OPENAI_API_KEYS', capabilityOverrides: { supports_prompt_cache_key: true, supports_reasoning_effort: true, supports_temperature: true } },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', key: 'DEEPSEEK_API_KEY', keys: 'DEEPSEEK_API_KEYS', capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true } },
  { id: 'mistral', name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', key: 'MISTRAL_API_KEY', keys: 'MISTRAL_API_KEYS', capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true } },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    key: 'GROQ_API_KEY',
    keys: 'GROQ_API_KEYS',
    defaultModel: GROQ_FREE_MODEL,
    fallbackModels: [GROQ_FALLBACK_MODEL],
    supports: { textGeneration: true, streaming: true, toolCalling: true, imageUnderstanding: true },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: true },
  },
  { id: 'xai', name: 'xAI', baseUrl: 'https://api.x.ai/v1', key: 'XAI_API_KEY', keys: 'XAI_API_KEYS', capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true } },
  {
    id: 'requesty',
    name: 'Requesty (Gemma 4 free)',
    baseUrl: 'https://router.requesty.ai/v1',
    key: 'REQUESTY_API_KEY',
    keys: 'REQUESTY_API_KEYS',
    defaultModel: REQUESTY_GEMMA_MODEL,
    supports: { textGeneration: true, streaming: true, toolCalling: true, structuredOutput: true, imageUnderstanding: true },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: false },
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    key: 'OPENROUTER_API_KEY',
    keys: 'OPENROUTER_API_KEYS',
    defaultModel: OPENROUTER_FREE_MODELS[0],
    fallbackModels: OPENROUTER_FREE_MODELS.slice(1),
    headers: { 'HTTP-Referer': process.env.WEB_ORIGIN || 'http://localhost:5173', 'X-Title': 'Biz' },
    supports: { textGeneration: true, streaming: true, toolCalling: true, structuredOutput: true, imageUnderstanding: true },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: true, supports_temperature: true },
  },
]

export function createProviderRegistry(env = process.env) {
  const providers = new Map()
  const metrics = new Map()
  const timeoutMs = config.aiRequestTimeoutMs

  const workersAi = createCloudflareWorkersAiProvider({
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    timeoutMs,
    models: WORKERS_AI_FREE_MODELS,
  })
  providers.set(workersAi.id, workersAi)
  metrics.set(workersAi.id, providerMetrics(workersAi.id, env))

  for (const definition of compatibleProviders) {
    metrics.set(definition.id, providerMetrics(definition.id, env))
    const model = env[`AI_MODEL_${definition.id.toUpperCase()}`] || definition.defaultModel
    const createProvider = (apiKey) => createOpenAICompatibleProvider({
      ...definition,
      apiKey,
      model,
      fallbackModels: definition.fallbackModels,
      timeoutMs,
      extraHeaders: definition.headers,
      supports: definition.supports,
      capabilityOverrides: definition.capabilityOverrides,
      visionModel: definition.id === 'groq' ? GROQ_VISION_MODEL : null,
      lane: PROVIDER_LANES[definition.id] || null,
    })
    const apiKeys = definition.keys
      ? parseProviderApiKeys(env, definition.keys, definition.key)
      : [typeof env[definition.key] === 'string' ? env[definition.key].trim() : ''].filter(Boolean)
    providers.set(definition.id, definition.keys
      ? createProviderKeyPool({
          id: definition.id,
          name: definition.name,
          keys: apiKeys,
          createProvider,
        })
      : createProvider(apiKeys[0] || ''))
  }
  // OpenRouter Gemma wrapper over the SAME key pool as Muse Ember:
  // one shared 50/day free quota, one cooldown state, model override
  // per call. Inert when no OpenRouter key is configured.
  const openrouterPool = providers.get('openrouter')
  const openrouterGemmaModel = env.AI_MODEL_OPENROUTER_GEMMA || OPENROUTER_GEMMA_MODEL
  providers.set('openrouter_gemma', {
    id: 'openrouter_gemma',
    name: 'OpenRouter (Gemma 4 free)',
    model: openrouterGemmaModel,
    models: [openrouterGemmaModel],
    lane: PROVIDER_LANES.openrouter_gemma,
    capabilities: {
      textGeneration: true, streaming: true, structuredOutput: true,
      toolCalling: true, imageUnderstanding: true,
      fileProcessing: false, embeddings: false,
    },
    get isConfigured() { return openrouterPool.isConfigured },
    get isAvailable() { return openrouterPool.isAvailable },
    get keysCount() { return openrouterPool.keysCount },
    get healthyKeysCount() { return openrouterPool.healthyKeysCount },
    get coolingDownKeysCount() { return openrouterPool.coolingDownKeysCount },
    get lastError() { return openrouterPool.lastError },
    async generate(request) {
      return openrouterPool.generate({ ...request, modelOverride: openrouterGemmaModel })
    },
    async generateVision(request) {
      return openrouterPool.generate({ ...request, modelOverride: openrouterGemmaModel })
    },
    async *stream(request) {
      const result = await this.generate(request)
      if (result.text) yield result.text
    },
    async discoverModels() { return [openrouterGemmaModel] },
  })
  metrics.set('openrouter_gemma', providerMetrics('openrouter_gemma', env))
  metrics.set('pollinations', providerMetrics('pollinations', env))
  providers.set('pollinations', createOpenAICompatibleProvider({
    id: 'pollinations',
    name: 'Pollinations',
    baseUrl: 'https://gen.pollinations.ai/v1',
    apiKey: env.POLLINATIONS_API_KEY || '',
    model: env.AI_MODEL_POLLINATIONS || 'openai/gpt-5.4-nano',
    timeoutMs,
    supports: { textGeneration: true, streaming: false, toolCalling: false, imageUnderstanding: true },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: false },
    visionModel: env.AI_MODEL_POLLINATIONS || 'openai/gpt-5.4-nano',
  }))
  for (const definition of [
    { id: 'worker1', name: 'AI Worker 1', urlEnv: 'AI_PROVIDER_URL_1' },
    { id: 'worker2', name: 'AI Worker 2', urlEnv: 'AI_PROVIDER_URL_2' },
  ]) {
    metrics.set(definition.id, providerMetrics(definition.id, env))
    providers.set(definition.id, createCloudflareWorkerProvider({
      ...definition,
      url: workerUrl(env[definition.urlEnv], definition.urlEnv),
      timeoutMs,
    }))
  }
  const anthropic = createAnthropicProvider({
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.AI_MODEL_ANTHROPIC || DEFAULT_ANTHROPIC_MODEL,
    timeoutMs,
  })
  anthropic.lane = PROVIDER_LANES.anthropic
  providers.set('anthropic', anthropic)
  metrics.set('anthropic', providerMetrics('anthropic', env))
  // Self-hosted Qwen lane (e.g. Ollama on the Oracle VM) over its
  // OpenAI-compatible /v1 API. Inert until OLLAMA_BASE_URL is set;
  // OLLAMA_API_KEY is optional (gatekeeper key when one fronts Ollama).
  const ollamaBaseUrl = typeof env.OLLAMA_BASE_URL === 'string' ? env.OLLAMA_BASE_URL.trim().replace(/\/+$/, '') : ''
  providers.set('ollama', createOpenAICompatibleProvider({
    id: 'ollama',
    name: 'Ollama (Qwen)',
    baseUrl: ollamaBaseUrl,
    apiKey: env.OLLAMA_API_KEY || (ollamaBaseUrl ? 'ollama' : ''),
    model: env.AI_MODEL_OLLAMA || 'qwen3:4b',
    timeoutMs,
    supports: { textGeneration: true, streaming: true, toolCalling: true },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_reasoning_effort: false, supports_temperature: true },
    lane: PROVIDER_LANES.ollama,
  }))
  metrics.set('ollama', providerMetrics('ollama', env))
  const geminiKeys = [...new Set([
    ...parseProviderApiKeys(env, 'GEMINI_API_KEYS', 'GEMINI_API_KEY'),
    ...parseProviderApiKeys(env, 'GOOGLE_AI_API_KEYS', 'GOOGLE_AI_API_KEY'),
    ...parseProviderApiKeys(env, 'GOOGLE_API_KEYS', 'GOOGLE_API_KEY'),
  ])]
  providers.set('gemini', createProviderKeyPool({
    id: 'gemini',
    name: 'Google AI Studio (Gemma 4)',
    keys: geminiKeys,
    createProvider: (apiKey) => createGeminiProvider({
      apiKey,
      model: env.AI_MODEL_GEMINI || GEMINI_FREE_MODEL,
      timeoutMs,
    }),
  }))
  metrics.set('gemini', providerMetrics('gemini', env))

  return {
    register(provider) {
      assertProviderContract(provider)
      if (providers.has(provider.id)) throw new Error(`Provider "${provider.id}" is already registered.`)
      providers.set(provider.id, provider)
      metrics.set(provider.id, providerMetrics(provider.id, env))
      return () => {
        providers.delete(provider.id)
        metrics.delete(provider.id)
      }
    },
    list() {
      return [...providers.values()].map((provider) => {
        const configured = provider.isConfigured ?? provider.isAvailable
        const isPooled = Number.isInteger(provider.keysCount)
        return {
          provider: provider.id,
          id: provider.id,
          name: provider.name,
          model: provider.model || null,
          models: provider.models || (provider.model ? [provider.model] : []),
          lane: provider.lane || PROVIDER_LANES[provider.id] || null,
          capabilities: provider.capabilities,
          capabilityOverrides: provider.capabilityOverrides || null,
          configured,
          available: provider.isAvailable,
          keysCount: isPooled ? provider.keysCount : (configured ? 1 : 0),
          healthyKeysCount: isPooled ? provider.healthyKeysCount : (configured && provider.isAvailable !== false ? 1 : 0),
          coolingDownKeysCount: isPooled ? provider.coolingDownKeysCount : 0,
          lastError: provider.lastError || null,
          secretSource: ['groq', 'openrouter', 'openrouter_gemma', 'requesty', 'gemini'].includes(provider.id) && configured
            ? 'Set in server environment'
            : null,
          ...metrics.get(provider.id),
        }
      })
    },
    preset() {
      return modelPresetSlots(this.list())
    },
    get(id) {
      return providers.get(id)
    },
    async discoverModels(id) {
      const provider = providers.get(id)
      if (!provider) throw new Error(`Unknown AI provider "${id}".`)
      return provider.discoverModels()
    },
  }
}

function workerUrl(value, envName) {
  if (!value?.trim()) return ''

  let url
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error(`${envName} must be an absolute HTTPS URL.`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${envName} must be an HTTPS URL without credentials, query, or fragment.`)
  }
  return url.toString()
}

export const providerRegistry = createProviderRegistry()

function providerMetrics(id, env) {
  const key = id.toUpperCase()
  return {
    qualityScore: score(env[`AI_PROVIDER_QUALITY_SCORE_${key}`]),
    latencyScore: score(env[`AI_PROVIDER_LATENCY_SCORE_${key}`]),
    costScore: score(env[`AI_PROVIDER_COST_SCORE_${key}`]),
  }
}

function score(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(5, Math.max(1, parsed)) : 3
}
