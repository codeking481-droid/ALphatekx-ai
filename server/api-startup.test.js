import test from 'node:test'
import assert from 'node:assert/strict'
import { runApiStartup } from './api-startup.js'

test('API runs migrations before catalog sync and starts when tool_definitions lacks name', async () => {
  const events = []
  let toolDefinitionsHasName = false
  const database = {
    async query(sql) {
      if (sql === 'SELECT 1') return { rowCount: 1 }
      if (/INSERT INTO tool_definitions/.test(sql)) {
        if (!toolDefinitionsHasName) throw new Error('column "name" of relation "tool_definitions" does not exist')
      }
      return { rowCount: 1 }
    },
  }
  const result = await runApiStartup({
    database,
    migrate: async (db) => {
      assert.equal(db, database)
      events.push('migration')
    },
    initializeSkills: async () => events.push('skills'),
    syncProviderCatalog: async () => events.push('providers'),
    providerRegistry: {},
    syncAgentDefinitions: async () => events.push('agents'),
    syncToolDefinitions: async () => {
      events.push('tools')
      await database.query('INSERT INTO tool_definitions')
    },
    syncMcpToolBooks: async () => events.push('mcp'),
    startServer: () => {
      events.push('listen')
      return 'listening'
    },
    log: (level, event, fields) => events.push({ level, event, fields }),
  })
  assert.equal(result, 'listening')
  assert.deepEqual(events, [
    'migration', 'skills', 'providers', 'agents', 'tools',
    { level: 'warn', event: 'tool.catalog.startup_sync_failed', fields: { message: 'column "name" of relation "tool_definitions" does not exist' } },
    'mcp', 'listen',
  ])
})

test('API continues to listen and warns if tool catalog sync fails after migrations', async () => {
  const logs = []
  const events = []
  const result = await runApiStartup({
    database: { query: async () => ({ rowCount: 1 }) },
    migrate: async () => events.push('migration'),
    initializeSkills: async () => {},
    syncProviderCatalog: async () => {},
    providerRegistry: {},
    syncAgentDefinitions: async () => {},
    syncToolDefinitions: async () => { throw new Error('catalog unavailable') },
    syncMcpToolBooks: async () => {},
    startServer: () => { events.push('listen'); return 'listening' },
    log: (...args) => logs.push(args),
  })
  assert.equal(result, 'listening')
  assert.deepEqual(events, ['migration', 'listen'])
  assert.equal(logs[0][0], 'warn')
  assert.equal(logs[0][1], 'tool.catalog.startup_sync_failed')
})
