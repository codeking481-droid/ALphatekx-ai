import { selectToolSubset } from '../mcp/tool-search.js'

const CONNECTOR_TOOL_MAP = Object.freeze({
  gmail: 'gmail',
  'google-calendar': 'calendar',
  'google-sheets': 'sheets',
  linkedin: 'linkedin',
})

const CONNECTOR_LABELS = Object.freeze({
  gmail: 'Gmail',
  calendar: 'Calendar',
  sheets: 'Sheets',
  drive: 'Drive',
  linkedin: 'LinkedIn',
  mcp: 'MCP',
  slack: 'Slack',
  discord: 'Discord',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  notion: 'Notion',
  trello: 'Trello',
})

const BUILTIN_LABELS = Object.freeze({
  biz_browser_browse: 'Browser',
  web_search: 'Search',
  motion_graphics_create: 'Motion Graphics',
  file_read: 'Files',
  file_list: 'Files',
  file_write: 'Files',
  skill_list: 'Skills',
  skill_read: 'Skills',
  skill_use: 'Skills',
})

export async function getConnectedToolContext({ userId, database, tools = [], query = '' }) {
  const [oauthResult, integrationResult, linkedinResult] = await Promise.all([
    database.query(
      'SELECT service, status FROM oauth_tokens WHERE user_id = $1',
      [userId],
    ),
    database.query(
      'SELECT provider_id FROM integration_accounts WHERE user_id = $1',
      [userId],
    ),
    database.query(
      'SELECT 1 FROM linkedin_connections WHERE user_id = $1',
      [userId],
    ),
  ])
  const oauth = new Map((oauthResult.rows || []).map(({ service, status }) => [service, status]))
  const integrationIds = new Set((integrationResult.rows || []).map(({ provider_id }) => provider_id))
  const mcpTools = tools.filter((tool) => tool.connector === 'mcp')
  const mcpConnected = tools.some((tool) => tool.connector === 'mcp') &&
    [...integrationIds].some((id) => id.startsWith('mcp:'))
  const mcpMatches = (pattern) => mcpTools.some((tool) =>
    pattern.test(`${tool.id} ${tool.name} ${tool.description}`))

  // App-password Gmail is send-only (SMTP): it makes gmail_send real
  // but gmail_read/search impossible. Keep the two capabilities apart
  // so a business-message search never routes into a dead read path
  // or claims Gmail is simply "not connected".
  const gmailRead = oauth.get('gmail') === 'connected' ||
    (mcpConnected && mcpMatches(/\b(?:gmail|email|inbox)\b/i))
  // Calendar connect state is per action, never one vague boolean:
  // the built-in calendar tools run on Google OAuth or an enabled
  // Pipedream Calendar tool of the SAME action. A list-only tool,
  // a failed MCP server, or a reconnect-needed OAuth grant must
  // never read as "Calendar connected" for a delete approval.
  const calendarOauthStatus = oauth.get('calendar') || 'not_connected'
  const pipedreamCalendarTool = (action) => {
    const verb = action === 'list'
      ? /\b(?:list|search|find|get|read|view|fetch)\b/i
      : action === 'create'
        ? /\b(?:create|add|insert|book|schedule)\b/i
        : /\b(?:delete|remove|cancel)\b/i
    return mcpConnected && mcpTools.some((tool) =>
      /^pipedream$/i.test(String(tool.mcpServerName || tool.serverName || '').trim()) &&
      tool.connectionStatus !== 'failed' && tool.health !== 'failed' &&
      /\b(?:google[\s_.-]*calendar|calendar)\b/i.test(
        `${tool.mcpToolName || ''} ${tool.name} ${tool.description || ''}`) &&
      verb.test(`${tool.mcpToolName || ''} ${tool.name} ${tool.description || ''}`) &&
      (action === 'list' ? tool.requiresApproval === false : tool.requiresApproval === true))
  }
  const calendarActions = {
    list: calendarOauthStatus === 'connected' || pipedreamCalendarTool('list'),
    create: calendarOauthStatus === 'connected' || pipedreamCalendarTool('create'),
    delete: calendarOauthStatus === 'connected' || pipedreamCalendarTool('delete'),
  }
  const calendarStatus = calendarOauthStatus === 'connected'
    ? 'connected'
    : calendarOauthStatus === 'reconnect_needed'
      ? 'reconnect_needed'
      : Object.values(calendarActions).some(Boolean)
        ? 'connected'
        : 'not_connected'
  const connected = {
    gmail: gmailRead || integrationIds.has('gmail_direct'),
    gmailRead,
    calendar: Object.values(calendarActions).some(Boolean),
    sheets: oauth.get('sheets') === 'connected' ||
      (mcpConnected && mcpMatches(/\b(?:sheets?|spreadsheet)\b/i)),
    drive: mcpConnected && mcpMatches(/\b(?:google\s*)?drive\b/i),
    linkedin: Boolean(linkedinResult.rows?.length),
    mcp: mcpConnected,
    slack: mcpConnected && mcpMatches(/\bslack\b/i),
    discord: mcpConnected && mcpMatches(/\bdiscord\b/i),
    whatsapp: mcpConnected && mcpMatches(/\bwhats\s?app\b/i),
    telegram: mcpConnected && mcpMatches(/\btelegram\b/i),
    notion: mcpConnected && mcpMatches(/\bnotion\b/i),
    trello: mcpConnected && mcpMatches(/\btrello\b/i),
  }
  const filteredTools = tools.filter((tool) => {
    if (tool.id === 'gmail_read') return connected.gmailRead
    // Built-in Calendar tools are offered only for actions whose
    // exact road (OAuth or matching Pipedream tool) is connected.
    if (tool.id === 'calendar_list') return calendarActions.list
    if (tool.id === 'calendar_create') return calendarActions.create
    if (tool.id === 'calendar_delete') return calendarActions.delete
    const connector = CONNECTOR_TOOL_MAP[tool.connector]
    return connector ? connected[connector] : tool.connector !== 'mcp' || mcpConnected
  })
  const connectedLabels = new Set()
  for (const [connector, label] of Object.entries(CONNECTOR_LABELS)) {
    if (connected[connector]) connectedLabels.add(label)
  }
  for (const tool of filteredTools) {
    const label = BUILTIN_LABELS[tool.id]
    if (label) connectedLabels.add(label)
  }
  if (mcpConnected) {
    connectedLabels.add('MCP')
    // Name only the tool-search subset for this request; listing every
    // MCP tool name would re-bloat the prompt the subset just trimmed.
    const visibleMcp = filteredTools.filter((tool) => tool.connector === 'mcp')
    const { loaded, deferred } = selectToolSubset(query, visibleMcp, { limit: 12 })
    for (const tool of loaded) connectedLabels.add(tool.name)
    if (deferred.length) {
      connectedLabels.add(`+${deferred.length} more MCP tools (deferred for this request)`)
    }
  }
  const notConnected = Object.entries(CONNECTOR_LABELS)
    .filter(([connector]) => !connected[connector])
    .map(([, label]) => label)
  return {
    connected,
    calendarActions,
    calendarStatus,
    tools: filteredTools,
    context: [
      `Connected: ${[...connectedLabels].join(', ') || 'none'}.`,
      `Not connected: ${notConnected.join(', ') || 'none'}.`,
      'Only use tools listed as connected or registered built-in capabilities. If a requested connector is not connected, say which connector is missing and direct the user to Connections; do not claim the action was done.',
    ].join(' '),
  }
}

export function getUnavailableConnectorReply(connector, { action = null, status = null } = {}) {
  const label = CONNECTOR_LABELS[connector]
  if (!label) return null
  if (connector === 'calendar' && status === 'reconnect_needed') {
    return 'Google Calendar needs reconnecting. Reconnect Calendar in Connections, then I can use it. No Calendar data has been accessed or changed, and no approval was created.'
  }
  if (connector === 'calendar' && action) {
    const verb = action === 'delete' ? 'delete events from'
      : action === 'create' ? 'create events in' : 'read'
    return `Calendar is not connected for that action yet: Biz cannot ${verb} your Calendar until Google Calendar is connected, or the matching Pipedream Calendar ${action} tool is enabled, in Connections. No Calendar data has been accessed or changed, and no approval was created.`
  }
  return `${label} is not connected yet. Connect it in Connections, then I can use it. I can help draft or prepare the details in the meantime. No ${label} data has been accessed or changed.`
}
