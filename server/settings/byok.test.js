import test from 'node:test'
import assert from 'node:assert/strict'
import { listSupportedApiKeyProviders, listUserApiKeys, removeUserApiKey, saveUserApiKey, withUserProviderRegistry } from './byok.js'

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
    'qwen/qwen3.8-27b',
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
    assert.equal(registry.get('groq').model, 'qwen/qwen3.8-27b')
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
    assert.equal(userRegistry.get('gemini').model, 'gemma-4-31b-it')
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


test('Requesty key is tested against free Gemma before encrypted save and only masked data returns', async () => {
  const plaintext = 'requesty-owner-secret-2468'
  let stored
  let request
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
  const saved = await saveUserApiKey({
    userId: 'owner-1',
    providerId: 'requesty',
    apiKey: plaintext,
    database,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'connected' } }] }), { status: 200 })
    },
  })
  assert.equal(request.url, 'https://router.requesty.ai/v1/chat/completions')
  assert.equal(request.body.model, 'google/gemma-4-31b-it')
  assert.equal(request.options.headers.Authorization, `Bearer ${plaintext}`)
  assert.deepEqual(saved, {
    provider: 'requesty',
    configured: true,
    keySuffix: '2468',
    test: {
      status: 'connected',
      model: 'google/gemma-4-31b-it',
      message: 'Requesty Gemma test passed. Your key is saved securely.',
    },
  })
  assert.equal(stored.provider_id, 'byok:requesty')
  assert.ok(!stored.encrypted_credentials.includes(Buffer.from(plaintext)))
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(plaintext))
  assert.equal(
    listSupportedApiKeyProviders()[0].id,
    'requesty',
  )
})

test('rejected Requesty key is not saved and does not overwrite an existing key', async () => {
  let inserts = 0
  const database = {
    async query(sql) {
      if (sql.includes('INSERT INTO integration_accounts')) inserts += 1
      return { rowCount: 1, rows: [] }
    },
  }
  await assert.rejects(
    saveUserApiKey({
      userId: 'owner-1',
      providerId: 'requesty',
      apiKey: 'requesty-invalid-secret-1357',
      database,
      fetchImpl: async () => new Response('{"error":"bad key"}', { status: 401 }),
    }),
    /rejected this key or Gemma access.*nothing was saved/,
  )
  assert.equal(inserts, 0)
})

test('rate-limited Requesty Gemma test still saves the encrypted key with honest status', async () => {
  let stored
  const database = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO integration_accounts')) {
        stored = { provider_id: params[1], encrypted_credentials: params[2], credential_key_version: params[3] }
      }
      return { rowCount: 1, rows: stored ? [stored] : [] }
    },
  }
  const saved = await saveUserApiKey({
    userId: 'owner-1',
    providerId: 'requesty',
    apiKey: 'requesty-rate-limited-8642',
    database,
    fetchImpl: async () => new Response('rate limited', { status: 429 }),
  })
  assert.equal(saved.test.status, 'rate_limited')
  assert.equal(saved.keySuffix, '8642')
  assert.ok(stored)
})

test('saved Requesty key overrides env lane for that user and can be removed', async () => {
  const { encryptCredential } = await import('../integrations/credential-vault.js')
  const sealed = encryptCredential(JSON.stringify({ apiKey: 'requesty-user-owned-9753' }))
  let removedParams
  const database = {
    async query(sql, params) {
      if (sql.startsWith('DELETE')) {
        removedParams = params
        return { rowCount: 1 }
      }
      return {
        rows: [{
          provider_id: 'byok:requesty',
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const envProvider = { id: 'requesty', name: 'Env Requesty', model: 'env-model', available: true }
  const baseRegistry = {
    list: () => [{ ...envProvider, configured: true, keysCount: 1 }],
    get: (id) => id === 'requesty' ? envProvider : null,
  }
  await withUserProviderRegistry({ userId: 'owner-1', database, registry: baseRegistry }, async (registry) => {
    assert.notEqual(registry.get('requesty'), envProvider)
    assert.equal(registry.get('requesty').model, 'google/gemma-4-31b-it')
    const listed = registry.list().find(({ id }) => id === 'requesty')
    assert.equal(listed.secretSource, 'Saved in your account')
    assert.equal(listed.lane.role, 'primary-free')
    assert.doesNotMatch(JSON.stringify(listed), /requesty-user-owned-9753/)
  })
  assert.equal(await removeUserApiKey({ userId: 'owner-1', providerId: 'requesty', database }), true)
  assert.deepEqual(removedParams, ['owner-1', 'byok:requesty'])
})
