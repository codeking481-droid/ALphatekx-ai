import test from 'node:test'
import assert from 'node:assert/strict'
import { getConnectedToolContext, getUnavailableConnectorReply } from './connected-tools.js'

test('connected tool context exposes only connected connector tools and built-in capabilities', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) {
        return { rows: [{ service: 'sheets', status: 'connected' }] }
      }
      if (sql.includes('FROM integration_accounts')) {
        return { rows: [{ provider_id: 'gmail_direct' }] }
      }
      if (sql.includes('FROM linkedin_connections')) return { rows: [{ '?column?': 1 }] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const tools = [
    { id: 'gmail_read', name: 'Read Gmail', connector: 'gmail' },
    { id: 'calendar_list', name: 'List Calendar Events', connector: 'google-calendar' },
    { id: 'sheets_read', name: 'Read Google Sheets', connector: 'google-sheets' },
    { id: 'linkedin_post', name: 'Publish LinkedIn Post', connector: 'linkedin' },
    { id: 'mcp:server:search', name: 'Search', connector: 'mcp' },
    { id: 'motion_graphics_create', name: 'Create motion graphic', connector: 'builtin' },
    { id: 'web_search', name: 'Web Search', connector: 'builtin' },
    { id: 'file_read', name: 'File Read', connector: 'builtin' },
  ]

  const result = await getConnectedToolContext({ userId: 'user-1', database, tools })

  assert.deepEqual(result.connected, {
    gmail: true,
    calendar: false,
    sheets: true,
    linkedin: true,
    mcp: false,
  })
  assert.deepEqual(result.tools.map(({ id }) => id), [
    'gmail_read',
    'sheets_read',
    'linkedin_post',
    'motion_graphics_create',
    'web_search',
    'file_read',
  ])
  assert.match(result.context, /Connected: Gmail, Sheets, LinkedIn, Motion Graphics, Search, Files/)
  assert.match(result.context, /Not connected: Calendar, MCP/)
})

test('connected MCP tools are retained and unavailable connectors have direct guidance', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) return { rows: [] }
      if (sql.includes('FROM integration_accounts')) return { rows: [{ provider_id: 'mcp:calendar' }] }
      if (sql.includes('FROM linkedin_connections')) return { rows: [] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const tool = { id: 'mcp:calendar:list', name: 'Calendar: list events', connector: 'mcp' }
  const result = await getConnectedToolContext({ userId: 'user-1', database, tools: [tool] })

  assert.equal(result.connected.mcp, true)
  assert.equal(result.connected.calendar, true)
  assert.deepEqual(result.tools, [tool])
  assert.match(getUnavailableConnectorReply('gmail'), /Gmail is not connected yet/)
})
