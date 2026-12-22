import test from 'node:test'
import assert from 'node:assert/strict'
import { modelPresetSlots } from './presets.js'
import { providerOrderForRoute } from './provider-routing.js'
import { createProviderRegistry } from './registry.js'

test('preset slots mirror route orders, embedding stays local', () => {
  const slots = modelPresetSlots([
    { id: 'groq', model: 'qwen', configured: true, available: true, keysCount: 3, healthyKeysCount: 2 },
  ])
  assert.deepEqual(slots.chat.providers.map((p) => p.id), providerOrderForRoute('main'))
  assert.deepEqual(slots.utility.providers.map((p) => p.id), providerOrderForRoute('speed'))
  assert.equal(slots.utility.providers[0].keysCount, 3)
  assert.equal(slots.embedding.provider, 'local-hashing')
  assert.equal(slots.embedding.dimensions, 256)
})

test('widened env key pools rotate for compatible providers', () => {
  const registry = createProviderRegistry({ OPENAI_API_KEYS: 'key-a,key-b' })
  const openai = registry.list().find((p) => p.id === 'openai')
  assert.equal(openai.keysCount, 2)
  assert.equal(registry.preset().chat.route, 'main')
})
