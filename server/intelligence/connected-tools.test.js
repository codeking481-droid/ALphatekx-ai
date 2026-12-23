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
    { id: 'gmail_send', name: 'Send Gmail', connector: 'gmail' },
    { id: 'calendar_list', name: 'List Calendar Events', connector: 'google-calendar' },
    { id: 'sheets_read', name: 'Read Google Sheets', connector: 'google-sheets' },
    { id: 'linkedin_post', name: 'Publish LinkedIn Post', connector: 'linkedin' },
    { id: 'mcp:server:search', name: 'Search', connector: 'mcp' },
    { id: 'motion_graphics_create', name: 'Create motion graphic', connector: 'builtin' },
    { id: 'web_search', name: 'Web Search', connector: 'builtin' },
    { id: 'file_read', name: 'File Read', connector: 'builtin' },
  ]

  const result = await getConnectedToolContext({ userId: 'user-1', database, tools })

  // gmail_direct (app password) is send-only: gmail true, gmailRead false.
  assert.deepEqual(result.connected, {
    gmail: true,
    gmailRead: false,
    calendar: false,
    sheets: true,
    drive: false,
    linkedin: true,
    mcp: false,
    slack: false,
    discord: false,
    whatsapp: false,
    telegram: false,
    notion: false,
    trello: false,
  })
  assert.deepEqual(result.tools.map(({ id }) => id), [
    'gmail_send',
    'sheets_read',
    'linkedin_post',
    'motion_graphics_create',
    'web_search',
    'file_read',
  ])
  assert.match(result.context, /Connected: Gmail, Sheets, LinkedIn, Motion Graphics, Search, Files/)
  assert.match(result.context, /Not connected: Calendar, Drive, MCP, Slack, Discord, WhatsApp, Telegram, Notion, Trello/)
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
  assert.equal(result.connected.drive, false)
  assert.deepEqual(result.tools, [tool])
  assert.match(getUnavailableConnectorReply('gmail'), /Gmail is not connected yet\. Connect it in Connections/)
  assert.match(getUnavailableConnectorReply('drive'), /Drive is not connected yet\. Connect it in Connections/)
  assert.match(getUnavailableConnectorReply('mcp'), /MCP is not connected yet\. Connect it in Connections/)
})

test('a Drive MCP tool marks Drive connected without conflating it with local Files', async () => {
  const tool = {
    id: 'mcp:drive:search',
    name: 'Google Drive: Search files',
    description: 'Find documents in Google Drive.',
    connector: 'mcp',
  }
  const result = await getConnectedToolContext({
    userId: 'user-1',
    database: {
      async query(sql) {
        if (sql.includes('FROM oauth_tokens')) return { rows: [] }
        if (sql.includes('FROM integration_accounts')) return { rows: [{ provider_id: 'mcp:drive' }] }
        if (sql.includes('FROM linkedin_connections')) return { rows: [] }
        throw new Error(`Unexpected query: ${sql}`)
      },
    },
    tools: [tool],
  })

  assert.equal(result.connected.drive, true)
  assert.deepEqual(result.tools, [tool])
  assert.match(result.context, /Connected: Drive, MCP, Google Drive: Search files/)
})
