import test from 'node:test'
import assert from 'node:assert/strict'
import { getTavilySettings, saveTavilyKey, testTavilyConnection } from './tavily.js'

function createDatabase() {
  let credentials = null
  return {
    async query(sql, values = []) {
      if (sql.startsWith('INSERT INTO integration_accounts')) {
        credentials = {
          encrypted_credentials: values[2],
          credential_key_version: values[3],
        }
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('FROM integration_accounts')) {
        return { rows: credentials ? [credentials] : [] }
      }
      assert.fail(`Unexpected query: ${sql}`)
    },
    getStoredCredentials: () => credentials,
  }
}

test('Tavily keys are encrypted at rest and status exposes no key material', async () => {
  const database = createDatabase()
  const apiKey = 'tavily-private-key-1234'
  const saved = await saveTavilyKey({ userId: 'user-1', apiKey, database })
  const stored = database.getStoredCredentials()
  const status = await getTavilySettings({ userId: 'user-1', database })

  assert.deepEqual(saved, { configured: true, keySuffix: '1234' })
  assert.equal(Buffer.isBuffer(stored.encrypted_credentials), true)
  assert.equal(stored.encrypted_credentials.includes(Buffer.from(apiKey)), false)
  assert.deepEqual(status, { configured: true, keySuffix: '1234' })
  assert.doesNotMatch(JSON.stringify(status), /tavily-private-key/)
})

test('Tavily test uses the saved secret without returning it', async () => {
  const database = createDatabase()
  await saveTavilyKey({ userId: 'user-1', apiKey: 'tavily-private-key-1234', database })
  let searchInput

  const result = await testTavilyConnection({
    userId: 'user-1',
    database,
    search: async (input) => {
      searchInput = input
      return { results: [{ title: 'Result', url: 'https://example.com' }] }
    },
  })

  assert.deepEqual(result, { connected: true, resultCount: 1 })
  assert.equal(searchInput.apiKey, 'tavily-private-key-1234')
  assert.doesNotMatch(JSON.stringify(result), /tavily-private-key/)
})

test('Tavily connection test refuses to run without a saved key', async () => {
  await assert.rejects(testTavilyConnection({
    userId: 'user-1',
    database: createDatabase(),
    search: async () => assert.fail('Search must not run without a key'),
  }), /Add a Tavily API key/)
})
