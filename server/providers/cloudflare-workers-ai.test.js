import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCloudflareWorkersAiProvider,
  WORKERS_AI_HEAVY_MODEL,
  WORKERS_AI_MODELS,
} from './cloudflare-workers-ai.js'
import { ProviderError } from './errors.js'

function provider() {
  return createCloudflareWorkersAiProvider({
    accountId: 'account-123',
    apiToken: 'secret-token-value',
    timeoutMs: 1000,
  })
}

test('Workers AI is Qwen-only extra help, with no Gemma or GPT-OSS lane', () => {
  assert.deepEqual(WORKERS_AI_MODELS, ['@cf/qwen/qwen3.8-27b'])
  assert.equal(provider().model, WORKERS_AI_HEAVY_MODEL)
  assert.deepEqual(provider().models, [WORKERS_AI_HEAVY_MODEL])
  assert.equal(provider().capabilities.toolCalling, true)
  assert.equal(provider().capabilities.imageUnderstanding, false)
})

test('Workers AI heavy work calls Qwen at medium reasoning with tools', async () => {
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) }
    return new Response(JSON.stringify({
      model: WORKERS_AI_HEAVY_MODEL,
      choices: [{ message: { content: 'Qwen heavy answer' } }],
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const result = await provider().generate({
      messages: [{ role: 'user', content: 'debug this codebase' }],
      routeClass: 'heavy',
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
    })
    assert.equal(result.text, 'Qwen heavy answer')
    assert.equal(result.model, WORKERS_AI_HEAVY_MODEL)
    assert.match(request.url, /\/ai\/v1\/chat\/completions$/)
    assert.equal(request.body.model, WORKERS_AI_HEAVY_MODEL)
    assert.equal(request.body.reasoning_effort, 'medium')
    assert.equal(request.body.max_tokens, 1800)
    assert.equal(request.body.tools[0].function.name, 'lookup')
    assert.equal(request.options.headers.Authorization, 'Bearer secret-token-value')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Workers AI refuses everyday work without spending Cloudflare credit', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response(JSON.stringify({ choices: [{ message: { content: 'should not happen' } }] }))
  }

  try {
    for (const routeClass of ['main', 'conversation', 'speed', 'vision', undefined]) {
      await assert.rejects(
        provider().generate({ messages: [{ role: 'user', content: 'hello' }], routeClass }),
        (error) => error instanceof ProviderError && error.code === 'heavy_only',
      )
    }
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Workers AI provider test is tiny and low-reasoning', async () => {
  const originalFetch = globalThis.fetch
  let body
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body)
    return new Response(JSON.stringify({
      model: WORKERS_AI_HEAVY_MODEL,
      choices: [{ message: { content: 'connected' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const result = await provider().generate({
      messages: [{ role: 'user', content: 'Reply with exactly: connected' }],
      providerTest: true,
      routeClass: 'heavy',
      maxTokens: 32,
    })
    assert.equal(result.text, 'connected')
    assert.equal(body.reasoning_effort, 'low')
    assert.equal(body.max_tokens, 32)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Workers AI normalizes tool calls with empty text', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    model: WORKERS_AI_HEAVY_MODEL,
    choices: [{
      message: {
        content: null,
        tool_calls: [{
          id: 'call-1',
          type: 'function',
          function: { name: 'lookup', arguments: '{"q":"Biz"}' },
        }],
      },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })

  try {
    const result = await provider().generate({
      messages: [{ role: 'user', content: 'complex lookup' }],
      routeClass: 'heavy',
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
    })
    assert.equal(result.text, '')
    assert.deepEqual(result.toolCalls, [{ id: 'call-1', name: 'lookup', arguments: { q: 'Biz' } }])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Workers AI sanitizes provider credentials echoed in upstream errors', async () => {
  const workersAi = createCloudflareWorkersAiProvider({
    accountId: 'account-123',
    apiToken: 'cloudflare-secret-token',
    timeoutMs: 1000,
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    errors: [{ message: 'Rejected token: cloudflare-secret-token' }],
  }), { status: 401 })

  try {
    await assert.rejects(
      workersAi.generate({ messages: [{ role: 'user', content: 'heavy task' }], routeClass: 'heavy' }),
      (error) => {
        assert.equal(error.upstreamStatus, 401)
        assert.equal(error.message.includes('cloudflare-secret-token'), false)
        assert.match(error.message, /\[REDACTED_CLOUDFLARE_API_TOKEN\]/)
        return true
      },
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Workers AI reports unconfigured state without exposing credential values', async () => {
  const workersAi = createCloudflareWorkersAiProvider({
    accountId: '',
    apiToken: '',
    timeoutMs: 1000,
  })
  assert.equal(workersAi.isAvailable, false)
  assert.equal(workersAi.capabilities.toolCalling, false)
  await assert.rejects(
    workersAi.generate({ messages: [], routeClass: 'heavy' }),
    (error) => error instanceof ProviderError &&
      /CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/.test(error.message) &&
      !error.message.includes('secret-token'),
  )
})
