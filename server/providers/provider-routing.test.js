import assert from 'node:assert/strict'
import test from 'node:test'
import { invokeFallbackChain } from './fallback-chain.js'
import { classifyProviderRoute, providerOrderForRoute } from './provider-routing.js'
import { createGeminiProvider, sanitizeGoogleSchema } from './gemini.js'
import { ProviderError } from './errors.js'

const noDb = { database: { query: async () => ({ rowCount: 1 }) } }

function mockRegistry(providers) {
  return {
    list: () => providers.map((provider) => ({
      id: provider.id, available: true, configured: true,
      capabilities: { textGeneration: true, imageUnderstanding: true },
      qualityScore: 3, latencyScore: 3, costScore: 3,
    })),
    get: (id) => providers.find((provider) => provider.id === id) || null,
  }
}
function mock(id, calls, text = `${id} answer`) {
  return {
    id, name: id, model: `${id}-model`, isAvailable: true,
    capabilities: { textGeneration: true, imageUnderstanding: true },
    async generate() { calls.push(id); return { text, toolCalls: [], usage: null, model: `${id}-model` } },
  }
}

test('route classification: main, speed, heavy, vision, private', () => {
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'Plan my work week' }]), 'main')
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'Classify this intent: book a flight' }]), 'speed')
  assert.equal(classifyProviderRoute([{ role: 'user', content: `Refactor this codebase ${'x'.repeat(13_000)}` }]), 'heavy')
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'x'.repeat(61_000) }]), 'heavy')
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'What is in this image?' }], { images: [{}] }), 'vision')
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'My password is hunter2, help me store it' }]), 'private')
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'hello' }], { sensitivity: 'private' }), 'private')
})

test('approved stack order per route', () => {
  assert.deepEqual(providerOrderForRoute('main').slice(0, 5), ['gemini', 'requesty', 'openrouter_gemma', 'groq', 'openrouter'])
  assert.equal(providerOrderForRoute('main').at(-1), 'ollama')
  assert.equal(providerOrderForRoute('speed')[0], 'groq')
  assert.equal(providerOrderForRoute('heavy')[0], 'openrouter')
  assert.equal(providerOrderForRoute('heavy').includes('workers_ai'), true)
  for (const route of ['main', 'speed', 'conversation', 'vision']) {
    assert.equal(providerOrderForRoute(route).includes('workers_ai'), false, `${route} must not spend Cloudflare Qwen credit`)
  }
  assert.equal(providerOrderForRoute('vision')[0], 'gemini')
  assert.deepEqual(providerOrderForRoute('private'), ['anthropic', 'ollama'])
})

test('main route tries Google Gemma, Requesty Gemma, OpenRouter Gemma, Groq, Ember, Ollama floor', async () => {
  const calls = []
  const fail = (id) => ({
    ...mock(id, calls),
    async generate() {
      calls.push(id)
      throw new ProviderError('down', { provider: id, retryable: false, upstreamStatus: 403, status: 502 })
    },
  })
  const providers = [fail('openrouter'), mock('ollama', calls), fail('groq'), fail('gemini'), fail('requesty'), fail('openrouter_gemma')]
  const result = await invokeFallbackChain(mockRegistry(providers), providers[3], [
    { role: 'user', content: 'Plan my work week end-to-end' },
  ], noDb)
  assert.deepEqual(calls, ['gemini', 'requesty', 'openrouter_gemma', 'groq', 'openrouter', 'ollama'])
  assert.equal(result.provider.id, 'ollama')
  assert.equal(result.routeClass, 'main')
})

test('private route never touches free cloud lanes', async () => {
  const calls = []
  const providers = [mock('gemini', calls), mock('groq', calls), mock('openrouter', calls), mock('ollama', calls)]
  const result = await invokeFallbackChain(mockRegistry(providers), providers[0], [
    { role: 'user', content: 'Help me organise my bank account number and password safely' },
  ], noDb)
  assert.deepEqual(calls, ['ollama'])
  assert.equal(result.routeClass, 'private')
})

test('Gemma provider sends vision, tools and structured schema Google-style, key in header only', async () => {
  const originalFetch = globalThis.fetch
  let seenUrl; let seenHeaders; let seenBody
  globalThis.fetch = async (url, options) => {
    seenUrl = String(url); seenHeaders = options.headers; seenBody = JSON.parse(options.body)
    return new Response(JSON.stringify({
      modelVersion: 'gemma-4-31b-it',
      candidates: [{ content: { parts: [{ functionCall: { name: 'lookup', args: { q: 'car' } } }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const provider = createGeminiProvider({ apiKey: 'test-key', model: 'gemma-4-31b-it', timeoutMs: 5000 })
    assert.equal(provider.capabilities.imageUnderstanding, true)
    const result = await provider.generate({
      messages: [
        { role: 'system', content: 'Be Biz.' },
        { role: 'user', content: 'What is this?' },
      ],
      images: [{ mimeType: 'image/jpeg', data: 'aGVsbG8=' }],
      tools: [{ function: { name: 'lookup', description: 'Look up', parameters: { type: 'object', additionalProperties: false, properties: { q: { type: 'string' } }, required: ['q'] } } }],
      jsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    })
    assert.equal(result.toolCalls[0].name, 'lookup')
    assert.equal(seenUrl.includes('key='), false)
    assert.equal(seenHeaders['x-goog-api-key'], 'test-key')
    assert.equal(seenBody.contents[0].parts[1].inlineData.mimeType, 'image/jpeg')
    assert.equal(seenBody.tools[0].functionDeclarations[0].parameters.type, 'OBJECT')
    assert.equal(seenBody.tools[0].functionDeclarations[0].parameters.additionalProperties, undefined)
    assert.equal(seenBody.generationConfig.responseSchema.type, 'OBJECT')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Gemma free-tier 403 is diagnosed truthfully, not as a bad key', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { code: 403, status: 'PERMISSION_DENIED', message: 'The Gemini API free tier is not available for this project.' },
  }), { status: 403, headers: { 'content-type': 'application/json' } })
  try {
    const provider = createGeminiProvider({ apiKey: 'test-key', model: 'gemma-4-31b-it', timeoutMs: 5000 })
    await assert.rejects(
      provider.generate({ messages: [{ role: 'user', content: 'hi' }] }),
      (error) => error.code === 'free_tier_unavailable' && /key is valid/i.test(error.message),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sanitizeGoogleSchema strips unsupported keywords recursively', () => {
  assert.deepEqual(sanitizeGoogleSchema({
    type: 'object', $schema: 'x', additionalProperties: false,
    properties: { n: { type: 'integer', minimum: 1, exclusiveMinimum: 0 } },
  }), { type: 'OBJECT', properties: { n: { type: 'INTEGER', minimum: 1 } } })
})

test('conversation route is fast-lane first with Gemma next', () => {
  assert.deepEqual(providerOrderForRoute('conversation').slice(0, 4), ['groq', 'requesty', 'gemini', 'worker1'])
  assert.equal(classifyProviderRoute([{ role: 'user', content: 'hi' }], { routeClass: 'lesson' }), 'conversation')
})
