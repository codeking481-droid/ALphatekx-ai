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
  const tool = { id: 'mcp:calendar:list', name: 'Calendar: list events', mcpToolName: 'google_calendar_list_events', mcpServerName: 'Pipedream', requiresApproval: false, connector: 'mcp' }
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

test('Calendar connect state is per action: list-only never enables delete', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) return { rows: [] }
      if (sql.includes('FROM integration_accounts')) return { rows: [{ provider_id: 'mcp:calendar' }] }
      if (sql.includes('FROM linkedin_connections')) return { rows: [] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const tools = [
    { id: 'calendar_list', name: 'List Calendar Events', connector: 'google-calendar' },
    { id: 'calendar_delete', name: 'Delete Calendar Event', connector: 'google-calendar' },
    {
      id: 'mcp:pd:list', name: 'Google Calendar list events',
      mcpToolName: 'google_calendar_list_events', mcpServerName: 'Pipedream',
      requiresApproval: false, connector: 'mcp',
    },
  ]
  const result = await getConnectedToolContext({ userId: 'user-1', database, tools })
  assert.deepEqual(result.calendarActions, { list: true, create: false, delete: false })
  assert.equal(result.calendarStatus, 'connected')
  assert.ok(result.tools.some((tool) => tool.id === 'calendar_list'))
  assert.ok(!result.tools.some((tool) => tool.id === 'calendar_delete'))
  assert.match(
    getUnavailableConnectorReply('calendar', { action: 'delete', status: result.calendarStatus }),
    /cannot delete events from your Calendar.*no approval was created/i,
  )
})

test('Calendar reconnect-needed is reported exactly, not as not connected', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) {
        return { rows: [{ service: 'calendar', status: 'reconnect_needed' }] }
      }
      if (sql.includes('FROM integration_accounts')) return { rows: [] }
      if (sql.includes('FROM linkedin_connections')) return { rows: [] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const result = await getConnectedToolContext({ userId: 'user-1', database, tools: [] })
  assert.equal(result.connected.calendar, false)
  assert.equal(result.calendarStatus, 'reconnect_needed')
  assert.deepEqual(result.calendarActions, { list: false, create: false, delete: false })
  assert.match(
    getUnavailableConnectorReply('calendar', { action: 'delete', status: result.calendarStatus }),
    /needs reconnecting.*no approval was created/i,
  )
})
