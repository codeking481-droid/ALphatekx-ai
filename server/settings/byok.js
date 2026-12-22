import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import { config } from '../config.js'
import { createAnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from '../providers/anthropic.js'
import { createGeminiProvider, GEMMA_PRIMARY_MODEL } from '../providers/gemini.js'
import { createOpenAICompatibleProvider } from '../providers/openai-compatible.js'
import { PROVIDER_LANES } from '../providers/provider-routing.js'
import { modelPresetSlots } from '../providers/presets.js'

const GROQ_FREE_MODEL = 'qwen/qwen3.8-27b'
export const REQUESTY_GEMMA_MODEL = 'google/gemma-4-31b-it'
const REQUESTY_BASE_URL = 'https://router.requesty.ai/v1'

const PROVIDERS = {
  requesty: {
    name: 'Requesty (Gemma 4 free)',
    defaultModel: REQUESTY_GEMMA_MODEL,
    description: 'Paste your Requesty key. Biz tests google/gemma-4-31b-it before saving, encrypts the key, and never shows it again.',
    create: (key) => createOpenAICompatibleProvider({
      id: 'requesty',
      name: 'Requesty (Gemma 4 free)',
      baseUrl: REQUESTY_BASE_URL,
      apiKey: key,
      model: REQUESTY_GEMMA_MODEL,
      timeoutMs: config.aiRequestTimeoutMs,
      supports: { textGeneration: true, streaming: true, toolCalling: true, structuredOutput: true, imageUnderstanding: true },
      visionModel: REQUESTY_GEMMA_MODEL,
      lane: PROVIDER_LANES.requesty,
    }),
  },
  openai: {
    name: 'OpenAI',
    defaultModel: 'gpt-4.1-mini',
    create: (key, env) => createOpenAICompatibleProvider({
      id: 'openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: key,
      model: env.AI_MODEL_OPENAI || 'gpt-4.1-mini',
      timeoutMs: config.aiRequestTimeoutMs,
    }),
  },
  anthropic: {
    name: 'Claude',
    defaultModel: DEFAULT_ANTHROPIC_MODEL,
    create: (key, env) => createAnthropicProvider({
      apiKey: key,
      model: env.AI_MODEL_ANTHROPIC || DEFAULT_ANTHROPIC_MODEL,
      timeoutMs: config.aiRequestTimeoutMs,
    }),
  },
  gemini: {
    name: 'Google AI Studio (Gemma 4)',
    defaultModel: GEMMA_PRIMARY_MODEL,
    create: (key) => createGeminiProvider({
      apiKey: key,
      model: GEMMA_PRIMARY_MODEL,
      timeoutMs: config.aiRequestTimeoutMs,
    }),
  },
  groq: {
    name: 'Groq',
    defaultModel: GROQ_FREE_MODEL,
    create: (key) => createOpenAICompatibleProvider({
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: key,
      model: GROQ_FREE_MODEL,
      timeoutMs: config.aiRequestTimeoutMs,
    }),
  },
}

export async function saveUserApiKey({ userId, providerId, apiKey, database, fetchImpl = fetch }) {
  const provider = PROVIDERS[providerId]
  if (!provider) throw Object.assign(new Error('Choose Requesty (Gemma 4 free), OpenAI, Claude, Google AI Studio (Gemma 4), or Groq.'), { status: 400 })
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8 || apiKey.length > 2000 ||
    /[\r\n]/.test(apiKey)) {
    throw Object.assign(new Error('API key must be between 8 and 2000 characters.'), { status: 400 })
  }
  const secret = apiKey.trim()
  const test = providerId === 'requesty'
    ? await testRequestyGemmaKey({ apiKey: secret, fetchImpl })
    : null
  const sealed = encryptCredential(JSON.stringify({ apiKey: secret }))
  await database.query(
    `INSERT INTO integration_accounts (user_id, provider_id, encrypted_credentials, credential_key_version)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, provider_id) DO UPDATE SET encrypted_credentials = EXCLUDED.encrypted_credentials,
       credential_key_version = EXCLUDED.credential_key_version, updated_at = now()`,
    [userId, `byok:${providerId}`, sealed.value, sealed.version],
  )
  return {
    provider: providerId,
    configured: true,
    keySuffix: secret.slice(-4),
    ...(test ? { test } : {}),
  }
}

async function testRequestyGemmaKey({ apiKey, fetchImpl }) {
  let response
  try {
    response = await fetchImpl(`${REQUESTY_BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: REQUESTY_GEMMA_MODEL,
        messages: [{ role: 'user', content: 'Reply with exactly: connected' }],
        max_tokens: 8,
        temperature: 0,
      }),
    })
  } catch {
    throw Object.assign(
      new Error('Requesty could not be reached to test this key, so nothing was saved. Check your connection and try again.'),
      { status: 503 },
    )
  }

  if (response.ok) {
    // Consume/ignore the body: never return or log upstream content here.
    await response.text().catch(() => '')
    return {
      status: 'connected',
      model: REQUESTY_GEMMA_MODEL,
      message: 'Requesty Gemma test passed. Your key is saved securely.',
    }
  }

  // Do not surface the upstream body; it is unnecessary and could echo
  // request details. Status alone is enough for a safe, honest result.
  await response.text().catch(() => '')
  if (response.status === 429) {
    return {
      status: 'rate_limited',
      model: REQUESTY_GEMMA_MODEL,
      message: 'Requesty Gemma is rate-limited right now. Your key is saved securely and Biz will retry it in routing.',
    }
  }
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(
      new Error('Requesty rejected this key or Gemma access, so nothing was saved. Copy the full Biz Gemma key from Requesty and try again.'),
      { status: 400 },
    )
  }
  if (response.status === 404) {
    throw Object.assign(
      new Error('Requesty could not find the free Gemma model for this key, so nothing was saved.'),
      { status: 400 },
    )
  }
  throw Object.assign(
    new Error(`Requesty Gemma test failed with HTTP ${response.status}, so nothing was saved. Try again in a moment.`),
    { status: 503 },
  )
}

export async function listUserApiKeys({ userId, database }) {
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id = $1 AND provider_id LIKE 'byok:%'`,
    [userId],
  )
  const keys = rows.map((row) => {
    const providerId = row.provider_id.slice('byok:'.length)
    if (!PROVIDERS[providerId]) return null
    const credentials = JSON.parse(decryptCredential({
      value: row.encrypted_credentials,
      version: row.credential_key_version,
    }))
    return { provider: providerId, configured: true, keySuffix: credentials.apiKey.slice(-4) }
  }).filter(Boolean)
  return { keys, hasOwnKey: keys.length > 0 }
}

export async function removeUserApiKey({ userId, providerId, database }) {
  if (!PROVIDERS[providerId]) throw Object.assign(new Error('Choose Requesty (Gemma 4 free), OpenAI, Claude, Google AI Studio (Gemma 4), or Groq.'), { status: 400 })
  const result = await database.query(
    'DELETE FROM integration_accounts WHERE user_id = $1 AND provider_id = $2',
    [userId, `byok:${providerId}`],
  )
  return result.rowCount > 0
}

export async function withUserProviderRegistry({ userId, database, registry, env = process.env }, operation) {
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id = $1 AND provider_id LIKE 'byok:%'`,
    [userId],
  )
  const userProviders = new Map()
  for (const row of rows) {
    const providerId = row.provider_id.slice('byok:'.length)
    const definition = PROVIDERS[providerId]
    if (!definition) continue
    const credentials = JSON.parse(decryptCredential({
      value: row.encrypted_credentials,
      version: row.credential_key_version,
    }))
    userProviders.set(providerId, definition.create(credentials.apiKey, env))
  }
  if (!userProviders.size) return operation(registry)
  const mergedProviders = new Map(userProviders)
  const userRegistry = {
    preset() { return modelPresetSlots(this.list()) },
    list: () => [
      ...registry.list().filter(({ id }) => !mergedProviders.has(id)),
      ...[...mergedProviders.values()].map(({ id, name, model, models, lane, capabilities, isAvailable }) => ({
        provider: id, id, name, model, models: models || (model ? [model] : []), lane: lane || PROVIDER_LANES[id] || null,
        capabilities, available: isAvailable, secretSource: 'Saved in your account',
        configured: isAvailable,
        keysCount: isAvailable ? 1 : 0,
        lastError: null,
        qualityScore: 3, latencyScore: 3, costScore: 3,
      })),
    ],
    get: (id) => mergedProviders.get(id) || registry.get(id),
    discoverModels: (id) => mergedProviders.get(id)?.discoverModels() || registry.discoverModels(id),
  }
  return operation(userRegistry)
}

export function listSupportedApiKeyProviders() {
  return Object.entries(PROVIDERS).map(([id, provider]) => ({
    id,
    name: provider.name,
    defaultModel: provider.defaultModel,
    description: provider.description || null,
  }))
}
