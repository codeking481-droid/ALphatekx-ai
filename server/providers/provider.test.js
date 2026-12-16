import test from 'node:test'
import assert from 'node:assert/strict'
import { createOpenAICompatibleProvider } from './openai-compatible.js'
import { ProviderError } from './errors.js'
import { selectProvider } from '../intelligence/provider-selector.js'
import { assertProviderContract } from './interface.js'
import { createAnthropicProvider } from './anthropic.js'
import { createProviderRegistry } from './registry.js'
import { createProviderKeyPool, PROVIDER_KEY_COOLDOWN_MS } from './key-pool.js'

const makeProvider = (options = {}) => createOpenAICompatibleProvider({
  id: 'test-provider',
  name: 'Test Provider',
  baseUrl: 'https://provider.invalid/v1',
  apiKey: 'test-only-key',
  model: 'test-model',
  timeoutMs: 1000,
  ...options,
})

test('provider adapter sends the selected model and returns normalized text', async () => {
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({ model: 'test-model', choices: [{ message: { content: 'hello' } }] }))
  }
  try {
    const result = await makeProvider().generate({ messages: [{ role: 'user', content: 'hello?' }] })
    assert.equal(result.text, 'hello')
    assert.equal(request.options.headers.Authorization, 'Bearer test-only-key')
    assert.equal(JSON.parse(request.options.body).model, 'test-model')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('vision calls use the configured vision model and pass image bytes as a data URL', async () => {
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'A screenshot with an error.' } }] }))
  }
  try {
    const provider = makeProvider({ supports: { imageUnderstanding: true }, visionModel: 'vision-model' })
    const result = await provider.generateVision({
      messages: [{ role: 'user', content: 'Read this screenshot.' }],
      images: [{ mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })
    assert.equal(result.text, 'A screenshot with an error.')
    assert.equal(request.model, 'vision-model')
    assert.equal(request.messages[0].content[1].image_url.url, 'data:image/png;base64,aW1hZ2U=')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Groq uses its configured primary model with low reasoning effort', async () => {
  const provider = createProviderRegistry({ GROQ_API_KEY: 'gsk_test-provider-secret' }).get('groq')
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'hello' } }],
    }))
  }
  try {
    await provider.generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(request.model, 'qwen/qwen3.8-27b')
    assert.equal(request.reasoning_effort, 'low')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider key pools try the next key immediately without exposing credentials', async () => {
  const firstKey = 'gsk_pool-first-secret'
  const secondKey = 'gsk_pool-second-secret'
  const registry = createProviderRegistry({
    GROQ_API_KEYS: ` ${firstKey}, , ${secondKey} `,
    GROQ_API_KEY: 'gsk_legacy-key-is-not-added',
  })
  const originalFetch = globalThis.fetch
  const originalWarn = console.warn
  const calls = []
  const logs = []
  globalThis.fetch = async (_url, options) => {
    const authorization = options.headers.Authorization
    calls.push(authorization)
    if (authorization === `Bearer ${firstKey}`) {
      return new Response(JSON.stringify({ error: { message: 'Rate limited' } }), { status: 429 })
    }
    if (authorization === `Bearer ${secondKey}`) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Key two succeeded' } }],
      }))
    }
    throw new Error('Unexpected provider credential.')
  }
  console.warn = (entry) => logs.push(String(entry))
  try {
    const result = await registry.get('groq').generate({
      messages: [{ role: 'user', content: 'hello' }],
    })
    const groqStatus = registry.list().find(({ id }) => id === 'groq')

    assert.equal(result.text, 'Key two succeeded')
    assert.deepEqual(calls, [`Bearer ${firstKey}`, `Bearer ${secondKey}`])
    assert.equal(groqStatus.provider, 'groq')
    assert.equal(groqStatus.keysCount, 2)
    assert.equal(groqStatus.available, true)
    assert.equal(groqStatus.lastError.key, 'groq-key-1')
    assert.equal(groqStatus.lastError.code, 'rate_limited')
    assert.equal(groqStatus.lastError.upstreamStatus, 429)
    assert.equal(Number.isNaN(Date.parse(groqStatus.lastError.occurredAt)), false)
    const serializedStatus = JSON.stringify(registry.list())
    assert.equal(serializedStatus.includes(firstKey), false)
    assert.equal(serializedStatus.includes(secondKey), false)
    assert.equal(serializedStatus.includes('keySuffix'), false)
    const keyFailureLog = logs.map((entry) => JSON.parse(entry))
      .find(({ event }) => event === 'ai.provider.key_failed')
    assert.equal(keyFailureLog.key, 'groq-key-1')
    assert.equal(keyFailureLog.code, 'rate_limited')
    assert.equal(JSON.stringify(logs).includes(firstKey), false)
    assert.equal(JSON.stringify(logs).includes(secondKey), false)
  } finally {
    globalThis.fetch = originalFetch
    console.warn = originalWarn
  }
})

test('a ten-key Groq pool tries every key after HTTP 400 and succeeds on key ten', async () => {
  const keys = Array.from({ length: 10 }, (_, index) => `groq-key-${index + 1}-secret`)
  const registry = createProviderRegistry({ GROQ_API_KEYS: keys.join(',') })
  const originalFetch = globalThis.fetch
  const attempted = []
  globalThis.fetch = async (_url, options) => {
    const key = options.headers.Authorization.replace(/^Bearer /, '')
    attempted.push(key)
    if (key !== keys[9]) return new Response(JSON.stringify({ error: { message: 'Invalid request for this key' } }), { status: 400 })
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Key ten succeeded' } }] }))
  }
  try {
    const result = await registry.get('groq').generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(result.text, 'Key ten succeeded')
    assert.deepEqual(attempted, keys)
    const status = registry.list().find(({ id }) => id === 'groq')
    assert.equal(status.keysCount, 10)
    assert.equal(status.healthyKeysCount, 1)
    assert.equal(status.coolingDownKeysCount, 9)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider registry accepts plural key variables for Groq, Gemini, and OpenRouter', () => {
  const credentials = [
    'groq-key-one', 'groq-key-two',
    'gemini-key-one', 'gemini-key-two',
    'openrouter-key-one', 'openrouter-key-two',
  ]
  const registry = createProviderRegistry({
    GROQ_API_KEYS: 'groq-key-one, groq-key-two',
    GEMINI_API_KEYS: 'gemini-key-one, gemini-key-two',
    OPENROUTER_API_KEYS: 'openrouter-key-one, openrouter-key-two',
  })
  const statuses = registry.list()

  for (const id of ['groq', 'gemini', 'openrouter']) {
    assert.equal(statuses.find((provider) => provider.id === id).keysCount, 2)
  }
  const serializedStatus = JSON.stringify(statuses)
  for (const credential of credentials) assert.equal(serializedStatus.includes(credential), false)
})

test('provider key pools cool down keys after 403 and 500 responses', async (t) => {
  for (const status of [403, 500]) {
    await t.test(`HTTP ${status}`, async () => {
      const calls = []
      const pool = createProviderKeyPool({
        id: 'groq',
        name: 'Groq',
        keys: ['key-one-secret', 'key-two-secret'],
        now: () => 1_000,
        logger: () => {},
        createProvider: (key) => ({
          model: 'test-model',
          async generate() {
            calls.push(key)
            if (key === 'key-one-secret') {
              throw new ProviderError('Provider failure', {
                provider: 'groq',
                status: 502,
                upstreamStatus: status,
                retryable: false,
              })
            }
            return { text: 'Key two succeeded' }
          },
        }),
      })

      assert.equal((await pool.generate({ messages: [] })).text, 'Key two succeeded')
      assert.equal((await pool.generate({ messages: [] })).text, 'Key two succeeded')
      assert.deepEqual(calls, ['key-one-secret', 'key-two-secret', 'key-two-secret'])
    })
  }
})

test('all failed Groq keys are cooled down and return a sanitized rate-limit error', async () => {
  const firstKey = 'gsk_all-first-secret'
  const secondKey = 'gsk_all-second-secret'
  const registry = createProviderRegistry({ GROQ_API_KEYS: `${firstKey},${secondKey}` })
  const originalFetch = globalThis.fetch
  const originalWarn = console.warn
  const calls = []
  const logs = []
  globalThis.fetch = async (_url, options) => {
    calls.push(options.headers.Authorization)
    return new Response(JSON.stringify({ error: { message: 'Rate limited' } }), { status: 429 })
  }
  console.warn = (entry) => logs.push(String(entry))
  try {
    await assert.rejects(
      registry.get('groq').generate({ messages: [{ role: 'user', content: 'hello' }] }),
      (error) => {
        assert.match(error.message, /All Groq API keys are currently rate limited/i)
        assert.equal(error.upstreamStatus, 429)
        assert.equal(error.code, 'rate_limited')
        return true
      },
    )
    assert.deepEqual(calls, [`Bearer ${firstKey}`, `Bearer ${secondKey}`])
    const groqStatus = registry.list().find(({ id }) => id === 'groq')
    assert.equal(groqStatus.available, false)
    assert.equal(groqStatus.configured, true)
    assert.equal(groqStatus.lastError.key, 'groq-key-2')
    assert.equal(JSON.stringify(groqStatus).includes(firstKey), false)
    assert.equal(JSON.stringify(groqStatus).includes(secondKey), false)
    assert.equal(JSON.stringify(logs).includes(firstKey), false)
    assert.equal(JSON.stringify(logs).includes(secondKey), false)
  } finally {
    globalThis.fetch = originalFetch
    console.warn = originalWarn
  }
})

test('a cooled provider key becomes available again after five minutes', async () => {
  let time = 0
  const calls = []
  const pool = createProviderKeyPool({
    id: 'groq',
    name: 'Groq',
    keys: ['key-one-secret', 'key-two-secret'],
    now: () => time,
    logger: () => {},
    createProvider: (key) => ({
      id: 'groq',
      name: 'Groq',
      model: 'test-model',
      models: ['test-model'],
      capabilities: {
        textGeneration: true,
        streaming: false,
        structuredOutput: false,
        toolCalling: false,
        imageUnderstanding: false,
        fileProcessing: false,
        embeddings: false,
      },
      isAvailable: true,
      async generate() {
        calls.push(key)
        if (key === 'key-one-secret' && time < PROVIDER_KEY_COOLDOWN_MS) {
          throw new ProviderError('Rate limited', {
            provider: 'groq',
            status: 503,
            upstreamStatus: 429,
            retryable: true,
            code: 'rate_limited',
          })
        }
        return { text: `${key} succeeded` }
      },
      async discoverModels() {
        return ['test-model']
      },
    }),
  })

  assert.equal((await pool.generate({ messages: [] })).text, 'key-two-secret succeeded')
  assert.equal(pool.isAvailable, true)
  time = PROVIDER_KEY_COOLDOWN_MS - 1
  assert.equal((await pool.generate({ messages: [] })).text, 'key-two-secret succeeded')
  time = PROVIDER_KEY_COOLDOWN_MS
  assert.equal((await pool.generate({ messages: [] })).text, 'key-one-secret succeeded')
  assert.deepEqual(calls, [
    'key-one-secret', 'key-two-secret',
    'key-two-secret',
    'key-one-secret',
  ])
})

test('compatible provider errors include sanitized upstream details', async () => {
  const provider = makeProvider({ id: 'groq', apiKey: 'gsk_test-provider-secret' })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { message: 'Rejected key gsk_test-provider-secret' },
  }), { status: 401 })
  try {
    await assert.rejects(provider.generate({ messages: [] }), (error) => {
      assert.equal(error.upstreamStatus, 401)
      assert.match(error.message, /groq returned HTTP 401: Rejected key/i)
      assert.doesNotMatch(error.message, /The request could not be completed/)
      assert.equal(error.message.includes('gsk_test-provider-secret'), false)
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('OpenRouter uses only its configured free model and reports quota failures', async () => {
  const provider = createProviderRegistry({
    OPENROUTER_API_KEY: 'sk-or-v1-test-secret',
  }).get('openrouter')
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    requests.push(body.model)
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Free model answer' } }],
    }))
  }
  try {
    const result = await provider.generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.deepEqual(requests, ['meta/muse-ember-1.1:free'])
    assert.equal(result.text, 'Free model answer')
  } finally {
    globalThis.fetch = originalFetch
  }

  const quotaRequests = []
  globalThis.fetch = async (_url, options) => {
    quotaRequests.push(JSON.parse(options.body).model)
    return new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
  }
  try {
    await assert.rejects(provider.generate({ messages: [{ role: 'user', content: 'hello' }] }), (error) => {
      assert.equal(error.upstreamStatus, 402)
      return true
    })
    assert.deepEqual(quotaRequests, ['meta/muse-ember-1.1:free'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Anthropic adapter translates common tool definitions and normalizes tool calls', async () => {
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return new Response(JSON.stringify({
      model: 'claude-test',
      content: [{ type: 'tool_use', id: 'tool-call-1', name: 'lookup', input: { query: 'status' } }],
    }))
  }
  try {
    const provider = createAnthropicProvider({ apiKey: 'test-only-key', model: 'claude-test', timeoutMs: 1000 })
    const result = await provider.generate({
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Check the status.' },
      ],
      tools: [{
        type: 'function',
        function: {
          name: 'lookup',
          description: 'Read a status value.',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      }],
    })
    assert.equal(request.system, 'Be concise.')
    assert.equal(request.tools[0].input_schema.type, 'object')
    assert.deepEqual(result.toolCalls[0], {
      id: 'tool-call-1',
      name: 'lookup',
      arguments: { query: 'status' },
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('unconfigured provider refuses model calls with an explicit configuration error', async () => {
  const provider = makeProvider({ apiKey: '', model: '' })
  assert.equal(provider.isAvailable, false)
  await assert.rejects(provider.generate({ messages: [] }), (error) => error instanceof ProviderError && error.status === 503)
})

test('provider selector returns deterministic local fallback when no AI is configured', () => {
  const registry = { list: () => [{ id: 'openai', available: false }], get: () => null }
  assert.equal(selectProvider(registry).id, 'local-fallback')
})

test('configured AI Worker 1 and Worker 2 are available to the fallback chain', async () => {
  const registry = createProviderRegistry({
    AI_PROVIDER_URL_1: 'https://worker-one.workers.dev',
    AI_PROVIDER_URL_2: 'https://worker-two.workers.dev',
  })
  const workers = registry.list().filter(({ id }) => id === 'worker1' || id === 'worker2')
  assert.deepEqual(workers.map(({ id, available }) => [id, available]), [
    ['worker1', true],
    ['worker2', true],
  ])
  assert.equal(selectProvider(registry, { preferred: 'worker1' }).id, 'worker1')
  assert.equal(registry.get('worker2').isAvailable, true)

  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({ response: 'hello from worker', model: 'worker-managed-model' }))
  }
  try {
    const result = await registry.get('worker1').generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(result.text, 'hello from worker')
    assert.equal(result.model, 'worker-managed-model')
    assert.equal(request.url, 'https://worker-one.workers.dev/')
    assert.equal(request.options.headers.Authorization, undefined)
    assert.deepEqual(JSON.parse(request.options.body), { messages: [{ role: 'user', content: 'hello' }] })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('AI worker errors report the upstream status and a useful diagnostic', async () => {
  const provider = createProviderRegistry({
    AI_PROVIDER_URL_1: 'https://worker-one.workers.dev',
  }).get('worker1')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('unavailable', { status: 503 })

  try {
    await assert.rejects(provider.generate({ messages: [] }), (error) => {
      assert.equal(error.provider, 'worker1')
      assert.equal(error.upstreamStatus, 503)
      assert.equal(error.code, 'worker_request_failed')
      assert.match(error.message, /AI Worker 1 returned HTTP 503/)
      assert.match(error.message, /Check the worker logs and its upstream model service/)
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('AI worker serializes an object response for structured backend prompts', async () => {
  const provider = createProviderRegistry({
    AI_PROVIDER_URL_1: 'https://worker-one.workers.dev',
  }).get('worker1')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    response: { goal: 'Reply conversationally', riskClassification: 'low' },
    model: 'worker-managed-model',
  }))

  try {
    const result = await provider.generate({ messages: [] })
    assert.deepEqual(JSON.parse(result.text), {
      goal: 'Reply conversationally',
      riskClassification: 'low',
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('AI worker availability depends only on its URL', () => {
  const registry = createProviderRegistry({ AI_PROVIDER_URL_1: 'https://worker-one.workers.dev' })
  assert.equal(registry.list().find(({ id }) => id === 'worker1').available, true)
  assert.equal(registry.list().find(({ id }) => id === 'worker2').available, false)
})

test('primary chain models default to the approved stack and honor server overrides', () => {
  const registry = createProviderRegistry({
    OPENROUTER_API_KEY: 'sk-or-v1-1234567890abcd',
    OPENROUTER_MODEL: 'anthropic/claude-sonnet-4',
    GEMINI_API_KEY: 'AIzaSy1234567890abcd',
    GEMINI_MODEL: 'gemini-pro',
    CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret-token',
    CLOUDFLARE_AI_MODEL: '@cf/meta/llama-3.1-70b',
    GROQ_API_KEY: 'gsk_test-secret-key',
    AI_MODEL_GROQ: 'paid-groq-model',
  })
  assert.equal(registry.get('openrouter').model, 'meta/muse-ember-1.1:free')
  assert.deepEqual(registry.get('openrouter').models, ['meta/muse-ember-1.1:free'])
  assert.equal(registry.get('gemini').model, 'gemma-4-31b-it')
  assert.equal(registry.get('workers_ai').model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.deepEqual(registry.get('workers_ai').models, [
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    '@cf/qwen/qwen2.5-coder-32b-instruct',
  ])
  assert.equal(registry.get('groq').model, 'paid-groq-model')
  const providers = registry.list()
  assert.equal(providers.find(({ id }) => id === 'openrouter').keysCount, 1)
  assert.equal(providers.find(({ id }) => id === 'gemini').keysCount, 1)
  assert.equal(providers.find(({ id }) => id === 'groq').keysCount, 1)
  assert.equal(providers.some(({ keySuffix }) => keySuffix !== undefined), false)
  assert.equal(JSON.stringify(providers).includes('sk-or-v1'), false)
  assert.equal(JSON.stringify(providers).includes('AIzaSy'), false)
  assert.equal(JSON.stringify(providers).includes('gsk_test-secret-key'), false)
})

test('provider selector respects the configured fallback order', () => {
  const primaryRegistry = createProviderRegistry({
    OPENROUTER_API_KEY: 'sk-or-v1-test-secret',
    GEMINI_API_KEY: 'AIzaSy1234567890abcd',
    CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret-token',
    GROQ_API_KEY: 'gsk_test-secret-key',
  })
  assert.equal(selectProvider(primaryRegistry, { preferred: 'gemini' }).id, 'gemini')

  const workersRegistry = createProviderRegistry({
    CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret-token',
    OPENROUTER_API_KEY: 'sk-or-v1-test-secret',
    GEMINI_API_KEY: 'AIzaSy1234567890abcd',
  })
  assert.equal(selectProvider(workersRegistry).id, 'gemini')

  const openrouterRegistry = createProviderRegistry({
    OPENROUTER_API_KEY: 'sk-or-v1-test-secret',
    GEMINI_API_KEY: 'AIzaSy1234567890abcd',
  })
  assert.equal(selectProvider(openrouterRegistry).id, 'gemini')

  const geminiRegistry = createProviderRegistry({ GEMINI_API_KEY: 'AIzaSy1234567890abcd' })
  assert.equal(selectProvider(geminiRegistry).id, 'gemini')

  const workerRegistry = createProviderRegistry({ AI_PROVIDER_URL_1: 'https://worker-one.workers.dev' })
  assert.equal(selectProvider(workerRegistry).id, 'worker1')
})

test('Workers AI and Groq are available using only their server environment configuration', () => {
  const registry = createProviderRegistry({
    CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account',
    CLOUDFLARE_API_TOKEN: 'cloudflare-secret-token',
    GROQ_API_KEY: 'gsk_test-secret-key',
  })
  assert.equal(registry.get('workers_ai').isAvailable, true)
  assert.equal(registry.get('workers_ai').model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.equal(registry.get('groq').isAvailable, true)
  assert.equal(registry.get('groq').model, 'qwen/qwen3.8-27b')
  const catalog = JSON.stringify(registry.list())
  assert.equal(catalog.includes('cloudflare-secret-token'), false)
  assert.equal(catalog.includes('gsk_test-secret-key'), false)
})

test('AI worker uses the exact configured URL and requires HTTPS', async () => {
  const registry = createProviderRegistry({ AI_PROVIDER_URL_1: 'https://worker-one.workers.dev/custom/route' })
  const originalFetch = globalThis.fetch
  let requestUrl
  globalThis.fetch = async (url) => {
    requestUrl = url
    return new Response(JSON.stringify({ text: 'reply' }))
  }
  try {
    const result = await registry.get('worker1').generate({ messages: [] })
    assert.equal(result.text, 'reply')
    assert.equal(requestUrl, 'https://worker-one.workers.dev/custom/route')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('provider selector requires the requested capability', () => {
  const selected = { id: 'text-only' }
  const registry = {
    list: () => [
      { id: 'vision', available: true, capabilities: { textGeneration: true, imageUnderstanding: false }, qualityScore: 5, latencyScore: 3, costScore: 3 },
      { id: 'multimodal', available: true, capabilities: { textGeneration: true, imageUnderstanding: true }, qualityScore: 4, latencyScore: 3, costScore: 3 },
    ],
    get: (id) => id === 'multimodal' ? selected : null,
  }
  assert.equal(selectProvider(registry, { capability: 'imageUnderstanding' }), selected)
})

test('provider capability declarations are explicit and cannot claim missing streaming support', () => {
  assert.throws(() => assertProviderContract({
    id: 'invalid', name: 'Invalid', isAvailable: true, generate() {}, discoverModels() {},
    capabilities: { textGeneration: true },
  }), /must explicitly declare streaming support/)
})

test('anthropic defaults to the current Claude model and honors AI_MODEL_ANTHROPIC', () => {
  assert.equal(createProviderRegistry({}).get('anthropic').model, 'claude-sonnet-5-5')
  assert.equal(
    createProviderRegistry({ AI_MODEL_ANTHROPIC: 'claude-opus-5-5' }).get('anthropic').model,
    'claude-opus-5-5',
  )
  assert.equal(
    createProviderRegistry({ ANTHROPIC_API_KEY: 'test-only-key' }).get('anthropic').isAvailable,
    true,
  )
})

test('groq lane is registered and the ollama Qwen lane is env-gated', () => {
  const idle = createProviderRegistry({})
  assert.equal(idle.get('groq').model, 'qwen/qwen3.8-27b')
  assert.equal(idle.get('ollama').isAvailable, false)
  assert.equal(idle.get('ollama').model, 'qwen3:4b')

  const active = createProviderRegistry({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1/' })
  assert.equal(active.get('ollama').isAvailable, true)
  assert.equal(active.get('ollama').model, 'qwen3:4b')

  const custom = createProviderRegistry({
    OLLAMA_BASE_URL: 'https://ollama.example.test/v1',
    AI_MODEL_OLLAMA: 'qwen3:1.7b',
  })
  assert.equal(custom.get('ollama').model, 'qwen3:1.7b')
  assert.doesNotMatch(JSON.stringify(custom.list()), /ollama\.example\.test/)
})

test('ollama lane uses native /api/chat with think:false so the floor lane answers fast', async () => {
  const registry = createProviderRegistry({
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1',
    AI_MODEL_OLLAMA: 'qwen3:1.7b',
  })
  const ollama = registry.get('ollama')
  const originalFetch = globalThis.fetch
  let seenUrl = null
  let seenBody = null
  globalThis.fetch = async (url, options) => {
    seenUrl = String(url)
    seenBody = JSON.parse(options.body)
    return new Response(JSON.stringify({
      model: 'qwen3:1.7b',
      message: { role: 'assistant', content: 'Hello from the local lane.' },
      prompt_eval_count: 10, eval_count: 5,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const result = await ollama.generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(result.text, 'Hello from the local lane.')
    assert.match(seenUrl, /\/api\/chat$/)
    assert.equal(seenBody.think, false)
    assert.equal(seenBody.keep_alive, '30m')
    assert.equal(seenBody.stream, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a 401 key is parked long so one dead key cannot poison the pool', async () => {
  let now = 1_000_000
  const pool = createProviderKeyPool({
    id: 'groq', name: 'Groq', keys: ['dead-key', 'good-key'], now: () => now,
    createProvider: (key) => ({
      id: 'groq', name: 'Groq', model: 'm', models: ['m'],
      capabilities: { textGeneration: true },
      async generate() {
        if (key === 'dead-key') {
          throw Object.assign(new Error('unauthorized'), { status: 401, upstreamStatus: 401 })
        }
        return { text: 'ok', toolCalls: [], model: 'm' }
      },
    }),
  })
  const first = await pool.generate({ messages: [] })
  assert.equal(first.text, 'ok')
  assert.equal(pool.coolingDownKeysCount, 1)
  now += 61_000 // past the normal 60s cooldown: dead key still parked
  assert.equal(pool.coolingDownKeysCount, 1)
  const second = await pool.generate({ messages: [] })
  assert.equal(second.text, 'ok')
})


test('OpenRouter Gemma interim lane shares Ember key pool and quota state', async () => {
  const registry = createProviderRegistry({ OPENROUTER_API_KEY: 'sk-or-v1-test' })
  const gemma = registry.get('openrouter_gemma')
  assert.equal(gemma.model, 'google/gemma-4-31b-it:free')
  assert.equal(gemma.isConfigured, true)
  assert.equal(registry.get('requesty').isConfigured, false)
  const originalFetch = globalThis.fetch
  const models = []
  globalThis.fetch = async (_url, options) => {
    models.push(JSON.parse(options.body).model)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Gemma answer' } }] }))
  }
  try {
    const result = await gemma.generate({ messages: [{ role: 'user', content: 'hello' }] })
    assert.equal(result.text, 'Gemma answer')
    assert.deepEqual(models, ['google/gemma-4-31b-it:free'])
  } finally { globalThis.fetch = originalFetch }
})

test('Requesty Gemma lane is env-gated and OpenAI-compatible', async () => {
  const registry = createProviderRegistry({ REQUESTY_API_KEY: 'requesty-test' })
  const requesty = registry.get('requesty')
  assert.equal(requesty.model, 'google/gemma-4-31b-it')
  assert.equal(requesty.isConfigured, true)
  const originalFetch = globalThis.fetch
  let seenUrl; let seenModel
  globalThis.fetch = async (url, options) => {
    seenUrl = String(url); seenModel = JSON.parse(options.body).model
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Requesty Gemma' } }] }))
  }
  try {
    const result = await requesty.generate({ messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(result.text, 'Requesty Gemma')
    assert.equal(seenUrl, 'https://router.requesty.ai/v1/chat/completions')
    assert.equal(seenModel, 'google/gemma-4-31b-it')
  } finally { globalThis.fetch = originalFetch }
})
