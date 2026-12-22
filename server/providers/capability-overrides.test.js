import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCapabilityOverrides, buildChatCompletionBody, normalizeCapabilityOverrides,
} from './openai-compatible.js'
import { createProviderRegistry } from './registry.js'

test('capability overrides strip unsupported params per lane', () => {
  const groq = buildChatCompletionBody({
    id: 'groq', model: 'm', messages: [{ role: 'user', content: 'hi' }],
    requestParams: { prompt_cache_key: 'k', reasoning_effort: 'high', seed: 7 },
    capabilityOverrides: { supports_prompt_cache_key: false, supports_seed: false },
  })
  assert.equal('prompt_cache_key' in groq, false)
  assert.equal('seed' in groq, false)
  assert.equal(groq.reasoning_effort, 'high')
  assert.equal(groq.temperature, 0.3)

  // Requesty-style lane: no prompt cache key, no temperature, ever.
  const requesty = buildChatCompletionBody({
    id: 'requesty', model: 'google/gemma-4-31b-it',
    messages: [{ role: 'user', content: 'hi' }],
    requestParams: { prompt_cache_key: 'k', temperature: 0.9, extra_body: { prompt_cache_key: 'k', keep: 1 } },
  })
  assert.equal('prompt_cache_key' in requesty, false)
  assert.equal('temperature' in requesty, false)
  assert.deepEqual(requesty.extra_body, { keep: 1 })
  assert.equal(requesty.reasoning_effort, 'low')

  // OpenAI keeps its supported params; defaults for unknown lanes are safe.
  const openai = buildChatCompletionBody({
    id: 'openai', model: 'm', messages: [],
    requestParams: { prompt_cache_key: 'k', reasoning_effort: 'low' },
  })
  assert.equal(openai.prompt_cache_key, 'k')
  assert.equal(normalizeCapabilityOverrides('unknown-lane').supports_prompt_cache_key, false)
  assert.deepEqual(
    applyCapabilityOverrides({ a: 1, prompt_cache_key: 'k' }, { supports_prompt_cache_key: false }),
    { a: 1 },
  )
  // Existing default bodies are unchanged when no extra params are sent.
  assert.deepEqual(buildChatCompletionBody({ id: 'deepseek', model: 'm', messages: [] }),
    { model: 'm', messages: [] })
})

test('registry lanes declare capability overrides and live calls strip them', async () => {
  const registry = createProviderRegistry({ GROQ_API_KEY: 'gsk_test', REQUESTY_API_KEY: 'rq_test' })
  const listed = Object.fromEntries(registry.list().map((item) => [item.id, item]))
  assert.equal(listed.groq.capabilityOverrides.supports_prompt_cache_key, false)
  assert.equal(listed.requesty.capabilityOverrides.supports_temperature, false)
  assert.equal(listed.openai.capabilityOverrides.supports_prompt_cache_key, true)

  const originalFetch = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response(JSON.stringify({
      model: 'm', choices: [{ message: { content: 'ok' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    await registry.get('groq').generate({
      messages: [{ role: 'user', content: 'hi' }],
      requestParams: { prompt_cache_key: 'k' },
    })
    await registry.get('requesty').generate({
      messages: [{ role: 'user', content: 'hi' }],
      requestParams: { prompt_cache_key: 'k', temperature: 1 },
    })
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(bodies.length, 2)
  assert.ok(bodies.every((body) => !('prompt_cache_key' in body)))
  assert.equal('temperature' in bodies[1], false)
})
