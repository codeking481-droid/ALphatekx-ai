import test from 'node:test'
import assert from 'node:assert/strict'
import { listSupportedApiKeyProviders, listUserApiKeys, saveUserApiKey, withUserProviderRegistry } from './byok.js'

test('BYOK credentials are encrypted and only the last four characters are returned', async () => {
  let stored
  const database = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO integration_accounts')) {
        stored = {
          provider_id: params[1],
          encrypted_credentials: params[2],
          credential_key_version: params[3],
        }
        return { rowCount: 1 }
      }
      assert.match(sql, /provider_id LIKE 'byok:%'/)
      return { rows: stored ? [stored] : [] }
    },
  }

  const saved = await saveUserApiKey({
    userId: 'user-1',
    providerId: 'openai',
    apiKey: 'sk-test-secret-1234',
    database,
  })
  const listed = await listUserApiKeys({ userId: 'user-1', database })

  assert.equal(saved.keySuffix, '1234')
  assert.deepEqual(listed, {
    keys: [{ provider: 'openai', configured: true, keySuffix: '1234' }],
    hasOwnKey: true,
  })
  assert.ok(Buffer.isBuffer(stored.encrypted_credentials))
  assert.doesNotMatch(stored.encrypted_credentials.toString('utf8'), /sk-test-secret-1234/)
})

test('a saved user provider overrides its default and preserves other providers without exposing keys', async () => {
  assert.equal(
    listSupportedApiKeyProviders().find(({ id }) => id === 'groq').defaultModel,
    'openai/gpt-oss-120b',
  )
  const { encryptCredential } = await import('../integrations/credential-vault.js')
  const sealed = encryptCredential(JSON.stringify({ apiKey: 'sk-user-owned-9876' }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: 'byok:groq',
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const fallback = { id: 'workers_ai', name: 'Workers AI', available: true }
  const baseRegistry = { list: () => [fallback], get: (id) => id === 'workers_ai' ? fallback : null }
  let selected
  await withUserProviderRegistry({
    userId: 'user-1',
    database,
    registry: baseRegistry,
    env: { AI_MODEL_OPENAI: 'test-model', AI_MODEL_GROQ: 'paid-groq-model' },
  }, async (registry) => {
    selected = registry.list()
    assert.equal(registry.get('groq').model, 'openai/gpt-oss-120b')
    assert.equal(registry.get('workers_ai'), fallback)
  })

  assert.deepEqual(selected.map(({ id }) => id), ['workers_ai', 'groq'])
  assert.doesNotMatch(JSON.stringify(selected), /sk-user-owned-9876/)
})

test('a saved Gemini key is restricted to the configured free-tier model', async () => {
  const { encryptCredential } = await import('../integrations/credential-vault.js')
  const sealed = encryptCredential(JSON.stringify({ apiKey: 'AIzaSy-user-owned-9876' }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: 'byok:gemini',
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const registry = {
    list: () => [],
    get: () => null,
  }
  await withUserProviderRegistry({
    userId: 'user-1',
    database,
    registry,
    env: { AI_MODEL_GEMINI: 'gemini-pro' },
  }, async (userRegistry) => {
    assert.equal(userRegistry.get('gemini').model, 'gemini-2.5-flash')
  })
})

test('claude BYOK defaults to the current model and honors the env override', async () => {
  assert.equal(
    listSupportedApiKeyProviders().find(({ id }) => id === 'anthropic').defaultModel,
    'claude-sonnet-5-5',
  )
  const { encryptCredential } = await import('../integrations/credential-vault.js')
  const sealed = encryptCredential(JSON.stringify({ apiKey: 'sk-ant-test-5678' }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: 'byok:anthropic',
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const registry = { list: () => [], get: () => null }
  await withUserProviderRegistry({ userId: 'user-1', database, registry, env: {} }, async (userRegistry) => {
    assert.equal(userRegistry.get('anthropic').model, 'claude-sonnet-5-5')
  })
  await withUserProviderRegistry(
    { userId: 'user-1', database, registry, env: { AI_MODEL_ANTHROPIC: 'claude-haiku-5-5' } },
    async (userRegistry) => {
      assert.equal(userRegistry.get('anthropic').model, 'claude-haiku-5-5')
    },
  )
})

test('saving and listing a BYOK key never logs or returns the plaintext', async () => {
  const plaintext = 'sk-ant-plaintext-must-not-leak-4321'
  let stored
  const database = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO integration_accounts')) {
        stored = {
          provider_id: params[1],
          encrypted_credentials: params[2],
          credential_key_version: params[3],
        }
        return { rowCount: 1 }
      }
      return { rows: stored ? [stored] : [] }
    },
  }
  const logged = []
  const originals = {}
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    originals[level] = console[level]
    console[level] = (...args) => logged.push(args.map(String).join(' '))
  }
  let saved
  let listed
  try {
    saved = await saveUserApiKey({ userId: 'user-1', providerId: 'anthropic', apiKey: plaintext, database })
    listed = await listUserApiKeys({ userId: 'user-1', database })
  } finally {
    for (const level of Object.keys(originals)) console[level] = originals[level]
  }
  assert.deepEqual(saved, { provider: 'anthropic', configured: true, keySuffix: '4321' })
  assert.deepEqual(listed.keys, [{ provider: 'anthropic', configured: true, keySuffix: '4321' }])
  assert.doesNotMatch(JSON.stringify({ saved, listed }), new RegExp(plaintext))
  assert.doesNotMatch(logged.join('\n'), new RegExp(plaintext))
  assert.ok(!stored.encrypted_credentials.includes(Buffer.from(plaintext)))
})
