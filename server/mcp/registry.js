import { createHash, randomUUID } from 'node:crypto'
import Jimp from 'jimp'
import { getOwnedFile, saveUpload } from '../files/service.js'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import { validateJsonSchema } from '../tools/schema-validation.js'
import { withScopedTools } from '../tools/registry.js'
import { callMcpTool, discoverMcpServer, mcpToolRequiresApproval, normalizeMcpTool, validateMcpHeaders, validateMcpUrl } from './client.js'
import { fetchPollinationsImage } from './pollinations-image.js'
import { callMcpRunner, getMcpRunnerStatus } from './runner-gateway.js'
import { validateStdioServerConfig } from './stdio-config.js'
import { blockRecentGmailDuplicate, recordGmailSend } from '../tools/gmail-duplicate.js'
import { blockRecentSheetsDuplicate, recordSheetsWrite } from '../tools/sheets-duplicate.js'
import { extractSpreadsheetId } from '../tools/sheets.js'
import { log } from '../observability/logger.js'
import { syncToolDefinition } from '../tools/sync.js'
import { persistMcpMediaArtifact } from './media-artifacts.js'
import { verifyStoredArtifact } from '../files/artifact-verification.js'
import { rememberMcpToolOutcome } from './tool-learning.js'
import { canonicalMcpToolName, deduplicateMcpTools, friendlyMcpToolName, mcpQualifiedName } from './tool-name.js'
import { extractHealthProbe } from './mastery.js'

const MAX_VERIFIED_IMAGE_BYTES = 8 * 1024 * 1024

// EX-43 fountain: a tool that returns nothing usable has NOT succeeded.
// Empty content, whitespace-only text, and empty structuredContent are
// garbage results — Biz must say so plainly and try another road, never
// dress them up as Done. Real payloads (text, image/audio/resource data,
// non-empty structuredContent, saved artifacts) pass.
export function hasMeaningfulMcpContent(response) {
  if (!response || typeof response !== 'object') return false
  if (response.imageArtifact || response.mediaArtifact) return true
  const structured = response.structuredContent
  if (structured && typeof structured === 'object' &&
    Object.keys(structured).length > 0) return true
  if (!Array.isArray(response.content)) return false
  return response.content.some((item) => {
    if (!item || typeof item !== 'object') return false
    if (typeof item.text === 'string' && item.text.trim()) return true
    if (typeof item.data === 'string' && item.data.trim()) return true
    if (item.resource && (item.resource.text?.trim?.() || item.resource.blob)) return true
    return false
  })
}

export async function withUserMcpTools({ userId, database }, operation) {
  const tools = await loadUserMcpTools({ userId, database })
  return withScopedTools(tools, operation)
}

export async function loadUserMcpTools({
  userId,
  database,
  callTool = callMcpTool,
  callStdioTool = callMcpRunner,
  fetchImageImpl = fetchPollinationsImage,
  saveImageImpl = saveUpload,
  getSavedFileImpl = getOwnedFile,
}) {
  const callBudget = { calls: 0, maximum: 10 }
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id = $1 AND provider_id LIKE 'mcp:%'`,
    [userId],
  )
  const servers = []
  for (const row of rows) {
    try {
      const server = JSON.parse(decryptCredential({
        value: row.encrypted_credentials,
        version: row.credential_key_version,
      }))
      if (Array.isArray(server.tools)) servers.push(server)
    } catch (error) {
      log('error', 'mcp.server.load_failed', {
        providerId: row.provider_id,
        message: error.message || 'The saved MCP configuration could not be loaded.',
      })
    }
  }
  const loaded = servers.flatMap((server) => {
    return deduplicateMcpTools(server.tools)
      .filter((tool) => tool.enabled !== false)
      .map((tool) => createMcpTool(
        server, tool, callTool, callBudget, callStdioTool, fetchImageImpl, saveImageImpl,
        getSavedFileImpl,
      ))
  })
  // Duplicate servers (e.g. two Image MCPs) stay connected. Annotate
  // equivalents so routing picks one primary and repair can execute an
  // alternate; owner connection is never deleted by dedupe.
  const groups = new Map()
  for (const tool of loaded) {
    const key = `${canonicalMcpToolName(tool.mcpToolName)}|${(tool.inputSchema?.required||[]).slice().sort().join(',')}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(tool)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    for (const tool of group) {
      tool.duplicateAlternates = group.filter(t=>t.id!==tool.id)
        .map(t=>({id:t.id,server:t.mcpServerName,health:t.health,credit:t.credit??null}))
    }
  }
  return loaded
}

export async function connectMcpServer({
  userId,
  name,
  url,
  apiKey = '',
  headers = {},
  database,
  listToolsImpl = null,
  discoverServerImpl = discoverMcpServer,
  validateUrlImpl = validateMcpUrl,
}) {
  const serverName = validateName(name)
  const secret = validateApiKey(apiKey)
  const safeHeaders = validateMcpHeaders(headers)
  const validatedUrl = await validateUrlImpl(url)
  const existing = (await readMcpServers({ userId, database }))
    .find((server) => server.transport !== 'stdio' && normalizeMcpUrl(server.url) === normalizeMcpUrl(validatedUrl.url.toString()))
  const credentials = {
    serverId: existing?.serverId || randomUUID(),
    name: serverName,
    url: validatedUrl.url.toString(),
    apiKey: secret,
    headers: safeHeaders,
    tools: [],
    resources: [],
    prompts: [],
    connectionStatus: 'failed',
    lastError: null,
    lastTestedAt: new Date().toISOString(),
  }
  log('info', 'mcp.server.connect.started', { name: serverName, hostname: validatedUrl.url.hostname })
  try {
    const discovery = listToolsImpl
      ? { tools: await listToolsImpl({ url: validatedUrl.url.toString(), apiKey: secret, headers: safeHeaders }) }
      : await discoverServerImpl({
          url: validatedUrl.url.toString(),
          apiKey: secret,
          headers: safeHeaders,
        })
    const enabledByName = new Map((existing?.tools || []).map((tool) => [tool.name, tool.enabled]))
    credentials.tools = deduplicateMcpTools(discovery.tools || [])
      .map((tool) => enabledByName.has(tool.name) ? { ...tool, enabled: enabledByName.get(tool.name) } : tool)
    credentials.resources = discovery.resources || []
    credentials.prompts = discovery.prompts || []
    credentials.protocolVersion = discovery.protocolVersion || null
    credentials.serverInfo = discovery.serverInfo || null
    credentials.connectionStatus = 'connected'
    await enrichHealth({ userId, credentials, discovery })
    credentials.lastTestedAt = new Date().toISOString()
    await (existing ? storeMcpServer({ userId, serverId: credentials.serverId, credentials, database }) : storeNewMcpServer({ userId, credentials, database }))
    await syncDiscoveredToolDefinitions(credentials, database)
    log('info', 'mcp.server.connected', {
      name: serverName,
      toolsCount: credentials.tools.length,
      resourcesCount: credentials.resources.length,
      promptsCount: credentials.prompts.length,
      protocolVersion: credentials.protocolVersion,
    })
  } catch (error) {
    credentials.lastError = safeMcpErrorMessage(error, secret, safeHeaders)
    credentials.lastTestedAt = new Date().toISOString()
    await (existing ? storeMcpServer({ userId, serverId: credentials.serverId, credentials, database }) : storeNewMcpServer({ userId, credentials, database }))
    log('error', 'mcp.server.connect.failed', {
      name: serverName,
      code: error.code || null,
      status: error.status || null,
      message: credentials.lastError,
    })
  }
  return publicServer(credentials)
}

export async function connectMcpConfig({
  userId,
  config,
  database,
  connectImpl = connectMcpServer,
  connectStdioImpl = connectMcpStdioServer,
}) {
  if (!isPlainObject(config) || !isPlainObject(config.mcpServers)) {
    throw Object.assign(new Error('MCP config must contain an object named "mcpServers".'), { status: 400 })
  }
  const entries = Object.entries(config.mcpServers)
  if (entries.length < 1 || entries.length > 10) {
    throw Object.assign(new Error('MCP config must contain between 1 and 10 servers.'), { status: 400 })
  }
  const servers = entries.map(([name, definition]) => {
    if (!isPlainObject(definition)) {
      throw Object.assign(new Error(`MCP server "${name}" must have an object configuration.`), { status: 400 })
    }
    if (typeof definition.command === 'string') {
      let localConfig
      try {
        localConfig = validateStdioServerConfig({
          serverName: name,
          command: definition.command,
          args: definition.args || [],
          env: definition.env || {},
        })
      } catch (error) {
        throw Object.assign(error, { status: 400 })
      }
      return {
        transport: 'stdio',
        name,
        ...localConfig,
      }
    }
    if (typeof definition.url !== 'string' ||
      (definition.type !== undefined && !['http', 'streamable-http'].includes(definition.type))) {
      throw Object.assign(new Error(
        `MCP server "${name}" must use a supported remote HTTP URL and type "http".`,
      ), { status: 400 })
    }
    return {
      name,
      url: definition.url,
      apiKey: definition.apiKey || '',
      headers: definition.headers || {},
    }
  })
  const items = []
  for (const server of servers) {
    if (server.transport === 'stdio') {
      items.push(await connectStdioImpl({ userId, database, ...server }))
    } else {
      items.push(await connectImpl({ userId, database, ...server }))
    }
  }
  return { items }
}

export async function listMcpServers({ userId, database }) {
  const servers = await readMcpServers({ userId, database })
  const runnerStatus = getMcpRunnerStatus(userId)
  return servers.map((server) => publicServer(server, runnerStatus))
}


/**
 * Deterministic MCP test result (OpenHands/AgentZero transplant):
 * every test/refresh answer carries the same shape whether discovery
 * succeeded or failed, alongside the existing public-server fields.
 *   test: { ok, tools: [names], toolCount, latencyMs, error }
 */
export function buildMcpTestResult({ ok, tools = [], latencyMs = null, error = null, serverName = null } = {}) {
  const names = (Array.isArray(tools) ? tools : [])
    .map((tool) => (typeof tool === 'string' ? tool : tool?.name))
    .filter((name) => typeof name === 'string' && name)
  return {
    ok: ok === true,
    tools: ok === true ? names : [],
    qualifiedTools: ok === true && serverName
      ? names.map((name) => mcpQualifiedName(serverName, name)) : [],
    toolCount: ok === true ? names.length : 0,
    latencyMs: Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : null,
    error: ok === true ? null : (typeof error === 'string' && error ? error : 'MCP server test failed.'),
  }
}

export async function refreshMcpServer({ userId, serverId, database, discoverImpl = null }) {
  const server = await getMcpServer({ userId, serverId, database })
  const startedAt = Date.now()
  let discovery
  try {
    discovery = discoverImpl
      ? await discoverImpl({ userId, server })
      : await discoverServerTools({ userId, server })
  } catch (error) {
    const reason = safeMcpErrorMessage(error, server.apiKey, server.headers, Object.values(server.env || {}))
    const updated = {
      ...server,
      connectionStatus: 'failed',
      lastError: reason,
      lastTestedAt: new Date().toISOString(),
    }
    await storeMcpServer({ userId, serverId, credentials: updated, database })
    log('error', 'mcp.server.test.failed', {
      name: server.name,
      transport: server.transport || 'http',
      status: error.status || null,
      message: reason,
    })
    return {
      ...publicServer(updated, getMcpRunnerStatus(userId)),
      test: buildMcpTestResult({ ok: false, latencyMs: Date.now() - startedAt, error: reason }),
    }
  }
  const previousTools = new Map((server.tools || []).map((tool) => [tool.name, tool.enabled !== false]))
  const tools = deduplicateMcpTools(discovery.tools).map((tool) => ({ ...tool, enabled: previousTools.get(tool.name) ?? true }))
  const updated = {
    ...server,
    tools,
    resources: discovery.resources,
    prompts: discovery.prompts,
    protocolVersion: discovery.protocolVersion,
    serverInfo: discovery.serverInfo,
    connectionStatus: 'connected',
    lastError: null,
    lastTestedAt: new Date().toISOString(),
  }
  await enrichHealth({ userId, credentials: updated, discovery })
  await storeMcpServer({ userId, serverId, credentials: updated, database })
  await syncDiscoveredToolDefinitions(updated, database)
  log('info', 'mcp.server.test.succeeded', {
    name: server.name,
    toolsCount: tools.length,
    resourcesCount: updated.resources.length,
    promptsCount: updated.prompts.length,
    protocolVersion: updated.protocolVersion,
  })
  return {
    ...publicServer(updated, getMcpRunnerStatus(userId)),
    test: buildMcpTestResult({ ok: true, tools, latencyMs: Date.now() - startedAt, serverName: server.name }),
  }
}

export async function getMcpServerTools({ userId, serverId, database }) {
  const server = await getMcpServer({ userId, serverId, database })
  let discovery
  try {
    discovery = await discoverServerTools({ userId, server })
  } catch (error) {
    const reason = safeMcpErrorMessage(error, server.apiKey, server.headers, Object.values(server.env || {}))
    await storeMcpServer({
      userId,
      serverId,
      credentials: { ...server, connectionStatus: 'failed', lastError: reason, lastTestedAt: new Date().toISOString() },
      database,
    })
    throw Object.assign(new Error(reason), { status: 502, cause: error })
  }
  const enabledByName = new Map((server.tools || []).map((tool) => [tool.name, tool.enabled !== false]))
  const tools = deduplicateMcpTools(discovery.tools).map((tool) => ({ ...tool, enabled: enabledByName.get(tool.name) ?? true }))
  await storeMcpServer({
    userId,
    serverId,
    credentials: {
      ...server,
      tools,
      resources: discovery.resources,
      prompts: discovery.prompts,
      protocolVersion: discovery.protocolVersion,
      serverInfo: discovery.serverInfo,
      connectionStatus: 'connected',
      lastError: null,
      lastTestedAt: new Date().toISOString(),
    },
    database,
  })
  await syncDiscoveredToolDefinitions({ ...server, tools }, database)
  return {
    items: tools.map(({ name, description, requiresApproval, enabled }) => ({
      name, displayName: friendlyMcpToolName(name), description, requiresApproval, enabled,
    })),
    resources: discovery.resources,
    prompts: discovery.prompts,
  }
}

async function connectMcpStdioServer({ userId, name, command, args = [], env = {}, database }) {
  const serverName = validateName(name)
  const localConfig = validateStdioServerConfig({ serverName, command, args, env })
  const credentials = {
    serverId: randomUUID(),
    name: serverName,
    transport: 'stdio',
    ...localConfig,
    tools: [],
    resources: [],
    prompts: [],
    connectionStatus: 'failed',
    lastError: null,
    lastTestedAt: new Date().toISOString(),
  }
  log('info', 'mcp.server.connect.started', { name: serverName, transport: 'stdio' })
  try {
    const discovery = await discoverServerTools({ userId, server: credentials })
    credentials.tools = deduplicateMcpTools(discovery.tools)
    credentials.resources = discovery.resources
    credentials.prompts = discovery.prompts
    credentials.connectionStatus = 'connected'
  } catch (error) {
    credentials.lastError = safeMcpErrorMessage(error, '', {}, Object.values(credentials.env))
    log('error', 'mcp.server.connect.failed', {
      name: serverName,
      transport: 'stdio',
      code: error.code || null,
      message: credentials.lastError,
    })
  }
  credentials.lastTestedAt = new Date().toISOString()
  await storeNewMcpServer({ userId, credentials, database })
  await syncDiscoveredToolDefinitions(credentials, database)
  return publicServer(credentials, getMcpRunnerStatus(userId))
}

async function discoverServerTools({ userId, server }) {
  if (server.transport !== 'stdio') {
    return discoverMcpServer({ url: server.url, apiKey: server.apiKey, headers: server.headers })
  }
  const result = await callMcpRunner({
    userId,
    serverName: server.name,
    command: server.command,
    args: server.args,
    env: server.env,
    method: 'tools/list',
    toolArguments: {},
  })
  if (!Array.isArray(result.tools) || result.tools.length > 5000) {
    throw new Error('Local MCP server returned an invalid or oversized tools list.')
  }
  const tools = result.tools.map(normalizeMcpTool)
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
    throw new Error('Local MCP server returned duplicate tool names.')
  }
  return {
    tools,
    resources: [],
    prompts: [],
    protocolVersion: null,
    serverInfo: null,
  }
}

export async function setMcpToolEnabled({ userId, serverId, toolName, enabled, database }) {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be a boolean.'), { status: 400 })
  const server = await getMcpServer({ userId, serverId, database })
  const tool = server.tools?.find((item) => item.name === toolName)
  if (!tool) throw Object.assign(new Error('MCP tool was not found. Refresh the server tools and try again.'), { status: 404 })
  tool.enabled = enabled
  await storeMcpServer({ userId, serverId, credentials: server, database })
  if (enabled) await syncDiscoveredToolDefinitions({ ...server, tools: [tool] }, database)
  return { name: tool.name, enabled: tool.enabled }
}

export async function refreshAllMcpToolBooks({ userId, database, refreshImpl = refreshMcpServer }) {
  const servers = await readMcpServers({ userId, database })
  const refreshed = await Promise.all(servers.map(async (server) => {
    try {
      return await refreshImpl({ userId, serverId: server.serverId, database })
    } catch (error) {
      log('error', 'mcp.server.tool_book_refresh_failed', {
        name: server.name,
        message: error.message || 'Connected MCP tools could not be refreshed.',
      })
      return publicServer({ ...server, connectionStatus: 'failed', lastError: error.message || 'MCP refresh failed.' }, getMcpRunnerStatus(userId))
    }
  }))
  return refreshed
}

export async function syncAllUsersMcpToolBooks(database) {
  const { rows } = await database.query(
    `SELECT user_id FROM integration_accounts WHERE provider_id LIKE 'mcp:%' GROUP BY user_id`,
  )
  for (const { user_id: userId } of rows) {
    try {
      const tools = await loadUserMcpTools({ userId, database })
      for (const tool of tools) await syncToolDefinition(tool, database)
    } catch (error) {
      log('warn', 'mcp.server.startup_tool_book_sync_failed', {
        userId,
        message: error.message || 'Saved MCP tool definitions could not be synchronized.',
      })
    }
  }
}

async function syncDiscoveredToolDefinitions(server, database) {
  for (const tool of deduplicateMcpTools(server.tools || [])) {
    const id = mcpToolId(server.serverId, tool.name)
    const requiresApproval = effectiveMcpRequiresApproval(tool)
    try {
      await syncToolDefinition({
        id,
        name: friendlyMcpToolName(tool.name),
        connector: 'mcp',
        mcpServerName: server.name,
        description: `${tool.description} (MCP server: ${server.name})`.slice(0, 2000),
        inputSchema: tool.inputSchema,
        permissions: [requiresApproval ? 'tool:approved' : 'tool:read'],
        requiresApproval,
      }, database)
    } catch {
      // Execution performs a mandatory, in-transaction upsert before its FK insert.
    }
  }
}

export async function removeMcpServer({ userId, serverId, database }) {
  const result = await database.query(
    `DELETE FROM integration_accounts
     WHERE user_id = $1 AND provider_id = $2
     RETURNING provider_id`,
    [userId, `mcp:${validateServerId(serverId)}`],
  )
  return result.rowCount > 0
}

async function getMcpServer({ userId, serverId, database }) {
  const id = validateServerId(serverId)
  const { rows } = await database.query(
    `SELECT encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id = $1 AND provider_id = $2`,
    [userId, `mcp:${id}`],
  )
  if (!rows[0]) throw Object.assign(new Error('MCP server was not found in Connections.'), { status: 404 })
  return JSON.parse(decryptCredential({
    value: rows[0].encrypted_credentials,
    version: rows[0].credential_key_version,
  }))
}

async function readMcpServers({ userId, database }) {
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts WHERE user_id = $1 AND provider_id LIKE 'mcp:%'
     ORDER BY created_at`,
    [userId],
  )
  const servers = []
  for (const row of rows) {
    try {
      servers.push(JSON.parse(decryptCredential({
        value: row.encrypted_credentials,
        version: row.credential_key_version,
      })))
    } catch (error) {
      log('error', 'mcp.server.load_failed', {
        providerId: row.provider_id,
        message: error.message || 'The saved MCP configuration could not be loaded.',
      })
    }
  }
  return servers
}

async function storeMcpServer({ userId, serverId, credentials, database }) {
  const sealed = encryptCredential(JSON.stringify(credentials))
  await database.query(
    `UPDATE integration_accounts SET encrypted_credentials = $3, credential_key_version = $4, updated_at = now()
     WHERE user_id = $1 AND provider_id = $2`,
    [userId, `mcp:${serverId}`, sealed.value, sealed.version],
  )
}

async function storeNewMcpServer({ userId, credentials, database }) {
  const sealed = encryptCredential(JSON.stringify(credentials))
  await database.query(
    `INSERT INTO integration_accounts (user_id, provider_id, encrypted_credentials, credential_key_version)
     VALUES ($1, $2, $3, $4)`,
    [userId, `mcp:${credentials.serverId}`, sealed.value, sealed.version],
  )
}

// Stored discovery results may predate the current classification rules, so
// re-classify on every load: a stale requiresApproval:false can never make a
// consequential MCP tool approval-free.
function effectiveMcpRequiresApproval(tool) {
  const heuristic = mcpToolRequiresApproval(tool.name, tool.description, tool.annotations)
  // Stale stored flags marked media generation consequential; generating an
  // image/audio/video for the user needs no approval (heuristic already
  // excludes send/post/pay/delete variants).
  if (!heuristic && isImageGenerationTool(tool)) return false
  if (!heuristic && getGeneratedMediaKind({ name: '' }, tool)) return false
  return tool.requiresApproval !== false || heuristic
}

function createMcpTool(
  server,
  tool,
  callTool,
  callBudget,
  callStdioTool,
  fetchImageImpl,
  saveImageImpl,
  getSavedFileImpl,
) {
  const toolId = mcpToolId(server.serverId, tool.name)
  const requiresApproval = effectiveMcpRequiresApproval(tool)
  const requiredPermission = requiresApproval ? 'tool:approved' : 'tool:read'
  const imageGeneration = isImageGenerationTool(tool)
  const generatedMediaKind = getGeneratedMediaKind(server, tool)
  const toolTimeoutMs = generatedMediaKind || imageGeneration ? 120_000 : 45_000
  return {
    id: toolId,
    name: friendlyMcpToolName(tool.name),
    connector: 'mcp',
    mcpServerName: server.name,
    mcpToolName: tool.name,
    qualifiedName: mcpQualifiedName(server.name, tool.name),
    description: `${tool.description} (MCP server: ${server.name})`.slice(0, 2000),
    inputSchema: tool.inputSchema,
    permissions: [requiredPermission],
    readOnly: !requiresApproval,
    requiresApproval,
    connectionStatus: server.connectionStatus || 'connected',
    health: server.connectionStatus || 'connected',
    lastError: server.lastError || null,
    lastTestedAt: server.lastTestedAt || null,
    credit: server.credit ?? server.creditsRemaining ?? extractHealthProbe({tools:[tool]}).credit,
    limits: server.limits || server.rateLimit || extractHealthProbe({tools:[tool]}).limits,
    annotations: tool.annotations || null,
    retrySafe: !requiresApproval,
    timeoutMs: toolTimeoutMs,
    validate: (input) => {
      try {
        return validateJsonSchema(tool.inputSchema, input).length === 0 &&
          Buffer.byteLength(JSON.stringify(input), 'utf8') <= 64_000
      } catch {
        return false
      }
    },
    describeAction: (input) => {
      const prompt = typeof input?.prompt === 'string' ? input.prompt
        : typeof input?.description === 'string' ? input.description : ''
      return prompt
        ? `${friendlyMcpToolName(tool.name)}: ${prompt}`
        : `${friendlyMcpToolName(tool.name)} via ${server.name}`
    },
    execute: async ({ input, userId, database, signal }) => {
      const isGmailSend = /gmail|email/i.test(`${tool.name} ${tool.description || ''}`) &&
        /\b(send|draft|compose|create)\b/i.test(`${tool.name} ${tool.description || ''}`)
      const isSheetsWrite = /\b(?:google[\s_.-]*sheets?|spreadsheets?)\b/i.test(`${tool.name} ${tool.description || ''}`) &&
        /\b(?:append|add|insert|update|edit|write)\b/i.test(`${tool.name} ${tool.description || ''}`)
      let duplicate
      let sheetsDuplicate
      if (isGmailSend) {
        const to = typeof input.to === 'string' ? input.to : input.recipient
        const subject = typeof input.subject === 'string' ? input.subject : ''
        const body = typeof input.body === 'string' ? input.body : (typeof input.message === 'string' ? input.message : '')
        if (!to || !subject || !body) {
          throw new Error('Gmail send requires a recipient, subject, and body. Next step: provide the missing email details.')
        }
        duplicate = await blockRecentGmailDuplicate({ userId, to, subject, body, database })
        if (duplicate.duplicate) throw new Error('Already sent, not sending duplicate')
      }
      if (isSheetsWrite) {
        const spreadsheetId = extractSpreadsheetId(input.spreadsheet_id || input.spreadsheet_url || '')
        const range = typeof input.range === 'string' ? input.range : ''
        if (!spreadsheetId || !range || !Array.isArray(input.values)) {
          throw new Error('Google Sheets write requires a spreadsheet ID or link, range, and values. Next step: provide the missing sheet details.')
        }
        sheetsDuplicate = await blockRecentSheetsDuplicate({
          userId,
          spreadsheetId,
          range,
          values: input.values,
          database,
        })
        if (sheetsDuplicate.duplicate) throw new Error('Already added, not sending duplicate')
      }
      if (callBudget.calls >= callBudget.maximum) {
        throw new Error(`The MCP tool-call limit of ${callBudget.maximum} per request was reached.`)
      }
      callBudget.calls += 1
      try {
        log('info', 'mcp.tool.call.requested', {
          server: server.name,
          tool: tool.name,
          argumentBytes: Buffer.byteLength(JSON.stringify(input), 'utf8'),
        })
        const response = server.transport === 'stdio'
          ? await callStdioTool({
              userId,
              serverName: server.name,
              command: server.command,
              args: server.args,
              env: server.env,
              method: 'tools/call',
              toolName: tool.name,
              toolArguments: input,
              signal,
            })
          : await callTool({
              url: server.url,
              apiKey: server.apiKey,
              headers: server.headers,
              toolName: tool.name,
              input,
              signal,
              timeoutMs: toolTimeoutMs,
              retries: tool.retrySafe ? 1 : 0,
            })
        if (response?.isError === true) {
          const detail = Array.isArray(response.content)
            ? response.content.filter((item) => typeof item?.text === 'string').map((item) => item.text).join('\n').slice(0, 500)
            : ''
          throw Object.assign(new Error(
            `MCP tool ${tool.name} reported an execution error${detail ? `: ${detail}` : '.'}`,
          ), { code: 'MCP_TOOL_ERROR' })
        }
        if (!imageGeneration && !generatedMediaKind &&
          !hasMeaningfulMcpContent(response)) {
          throw Object.assign(new Error(
            `MCP tool ${tool.name} returned an empty result — nothing usable came back, so this did not succeed.`,
          ), { code: 'MCP_EMPTY_RESULT' })
        }
        let verifiedResponse = response
        if (imageGeneration && !hasVerifiedImage(verifiedResponse)) {
          const image = await fetchImageImpl(response, { signal })
          if (image) {
            verifiedResponse = {
              ...response,
              content: [...(Array.isArray(response?.content) ? response.content : []), {
                type: 'image',
                mimeType: image.mimeType,
                data: image.data,
              }],
            }
          }
        }
        if (imageGeneration && (!hasVerifiedImage(verifiedResponse) || !await hasDecodableImage(verifiedResponse))) {
          throw Object.assign(new Error(
            'Image MCP tool did not return verifiable image data. No image was generated.',
          ), { code: 'MCP_IMAGE_RESULT_MISSING' })
        }
        if (imageGeneration) {
          if (!userId || !database) {
            throw new Error('The verified image cannot be saved without an authenticated user and file store.')
          }
          const image = verifiedResponse.content.find((item) =>
            item?.type === 'image' && hasVerifiedImage({ content: [item] }))
          const buffer = Buffer.from(image.data, 'base64')
          const extension = image.mimeType === 'image/png' ? 'png' : 'jpg'
          const prompt = Object.entries(tool.inputSchema.properties || {})
            .filter(([name, schema]) => schema?.type === 'string' &&
              /\b(?:prompt|description|text)\b/i.test(`${name} ${schema.description || ''}`))
            .map(([name]) => input[name])
            .find((value) => typeof value === 'string' && value.trim()) || 'image'
          const slug = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
          const file = await saveImageImpl({
            userId,
            database,
            file: {
              originalname: `generated-${slug || 'image'}.${extension}`,
              mimetype: image.mimeType,
              buffer,
              size: buffer.length,
            },
          })
          if (!file || typeof file.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(file.id) ||
            typeof file.name !== 'string' || !file.name ||
            file.url !== `/api/files/${file.id}` || file.size !== buffer.length) {
            throw new Error('File storage did not return a verifiable image file ID, URL and size. No image was generated.')
          }
          // Never fake: reopen the saved image and prove the bytes on
          // disk are the real image before reporting success.
          const verifiedImage = await verifyStoredArtifact({
            userId, fileId: file.id, database, getSavedFile: getSavedFileImpl,
            expectedMimeType: image.mimeType, expectedBytes: buffer, label: 'image file',
          })
          const filePath = `/api/files/${file.id}`
          verifiedResponse = {
            content: [{ type: 'text', text: 'Image created.' }],
            imageArtifact: {
              fileId: file.id,
              name: file.name,
              mimeType: image.mimeType,
              previewUrl: `${filePath}/preview`,
              downloadUrl: filePath,
              size: verifiedImage.size,
            },
          }
        }
        const mediaKind = getGeneratedMediaKind(server, tool)
        if (mediaKind) {
          const artifact = await persistMcpMediaArtifact(response, {
            mediaKind,
            userId,
            database,
            saveUpload: saveImageImpl,
            getSavedFile: getSavedFileImpl,
            signal,
          })
          if (!artifact) {
            throw new Error(`MCP ${mediaKind} generation tool returned no verifiable ${mediaKind === 'video' ? 'MP4 video' : 'MP3/WAV audio'} file.`)
          }
          verifiedResponse = {
            content: [{ type: 'text', text: `${mediaKind === 'video' ? 'Video' : 'Audio'} file generated and verified.` }],
            mediaArtifact: artifact,
          }
        }
        if (isGmailSend && duplicate) {
          await recordGmailSend({ userId, fingerprint: duplicate.fingerprint, database })
        }
        if (isSheetsWrite && sheetsDuplicate) {
          await recordSheetsWrite({ userId, fingerprint: sheetsDuplicate.fingerprint, database })
        }
        if (database && userId) {
          try {
            await storeMcpServer({
              userId,
              serverId: server.serverId,
              credentials: {
                ...server,
                connectionStatus: 'connected',
                lastError: null,
                lastTestedAt: new Date().toISOString(),
              },
              database,
            })
          } catch (error) {
            log('error', 'mcp.server.status_persist_failed', {
              name: server.name,
              message: error.message || 'MCP status update failed.',
            })
          }
        }
        log('info', 'mcp.tool.call.succeeded', {
          server: server.name,
          tool: tool.name,
          resultBytes: Buffer.byteLength(JSON.stringify(response), 'utf8'),
        })
        await rememberMcpToolOutcome({ userId, tool: { ...tool, mcpServerName: server.name }, success: true, database })
        return verifiedResponse
      } catch (cause) {
        const detail = safeMcpErrorMessage(cause, server.apiKey, server.headers, Object.values(server.env || {}))
        const offline = detail.startsWith('Local MCP server needs Paired Runner.') ||
          cause.status === 429 || (Number.isInteger(cause.status) && cause.status >= 500) ||
          ['ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ETIMEDOUT', 'MCP_DNS_FAILURE'].includes(cause.code)
        if (offline && database && userId) {
          try {
            await storeMcpServer({
              userId,
              serverId: server.serverId,
              credentials: {
                ...server,
                connectionStatus: 'failed',
                lastError: detail,
                lastTestedAt: new Date().toISOString(),
              },
              database,
            })
          } catch (error) {
            log('error', 'mcp.server.status_persist_failed', {
              name: server.name,
              message: error.message || 'MCP status update failed.',
            })
          }
        }
        const message = server.transport === 'stdio' && detail ===
          'Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.'
          ? detail
          : offline
          ? `MCP server ${server.name} is offline; tool ${tool.name} failed: ${detail}. Check its status in Connections.`
          : `MCP server ${server.name} tool ${tool.name} failed: ${detail}.`
        log('error', 'mcp.tool.call.failed', {
          server: server.name,
          tool: tool.name,
          status: cause.status || null,
          code: cause.code || null,
          message: detail,
        })
        await rememberMcpToolOutcome({ userId, tool: { ...tool, mcpServerName: server.name }, success: false, database })
        throw Object.assign(new Error(message, { cause }), {
          ...(Number.isInteger(cause.status) ? { status: cause.status } : {}),
          ...(typeof cause.code === 'string' ? { code: cause.code } : {}),
        })
      }
    },
    verifyResult: (result) => Boolean(result && result.isError !== true &&
      (imageGeneration || generatedMediaKind || hasMeaningfulMcpContent(result)) &&
      (!imageGeneration || isSavedImageArtifact(result)) &&
      (!generatedMediaKind || isSavedMediaArtifact(result, generatedMediaKind))),
  }
}

function getGeneratedMediaKind(server, tool) {
  const source = `${server.name} ${tool.name} ${tool.description || ''}`
  if (!/\b(?:generate|create|produce|compose|make)\b/i.test(source)) return null
  if (/\b(?:video|mp4|film|movie)\b/i.test(source)) return 'video'
  if (/\b(?:music|song|audio|soundtrack)\b/i.test(source)) return 'audio'
  return null
}

function isSavedImageArtifact(result) {
  const file = result?.imageArtifact
  if (!file || typeof file.fileId !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(file.fileId)) return false
  const path = `/api/files/${file.fileId}`
  return file.downloadUrl === path && file.previewUrl === `${path}/preview` &&
    typeof file.name === 'string' && file.name.length > 0 &&
    ['image/png', 'image/jpeg'].includes(file.mimeType) &&
    Number.isSafeInteger(file.size) && file.size > 0 &&
    result.content?.length === 1 && result.content[0]?.type === 'text' &&
    result.content[0].text === 'Image created.'
}

function isSavedMediaArtifact(result, kind) {
  const file = result?.mediaArtifact
  return file?.kind === kind && typeof file.id === 'string' &&
    /^[a-f0-9-]{36}$/i.test(file.id) && file.url === `/api/files/${file.id}` &&
    typeof file.name === 'string' && file.name.length > 0 &&
    Number.isSafeInteger(file.size) && file.size > 0 &&
    (kind === 'video'
      ? file.mimeType === 'video/mp4'
      : ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav'].includes(file.mimeType))
}

function isImageGenerationTool(tool) {
  const description = `${tool.name} ${tool.description || ''}`
  return /\b(?:generate|create|make|draw|render|produce)\b/i.test(description) &&
    /\b(?:image|picture|photo|illustration|artwork)\b/i.test(description)
}

function hasVerifiedImage(result) {
  if (!Array.isArray(result?.content)) return false
  return result.content.some((item) => {
    if (item?.type !== 'image' || typeof item.data !== 'string' ||
      !/^image\/(?:png|jpeg)$/.test(item.mimeType || '') ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.data)) return false
    const bytes = Buffer.from(item.data, 'base64')
    if (!bytes.length || bytes.length > MAX_VERIFIED_IMAGE_BYTES) return false
    const dimensions = item.mimeType === 'image/png'
      ? getPngDimensions(bytes)
      : getJpegDimensions(bytes)
    return dimensions !== null
  })
}

async function hasDecodableImage(result) {
  for (const item of result.content) {
    if (item?.type !== 'image' || !hasVerifiedImage({ content: [item] })) continue
    try {
      const image = await Jimp.read(Buffer.from(item.data, 'base64'))
      if (image.getWidth() > 0 && image.getHeight() > 0) return true
    } catch {
      continue
    }
  }
  return false
}

function getPngDimensions(bytes) {
  if (bytes.length < 24 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return null
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  return isSafeImageSize(width, height) ? { width, height } : null
}

function getJpegDimensions(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null
  const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
  let offset = 2
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    while (bytes[offset] === 0xff) offset += 1
    const marker = bytes[offset]
    offset += 1
    if (marker === 0xd9 || marker === 0xda) return null
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return null
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) return null
    if (startOfFrameMarkers.has(marker)) {
      if (length < 7) return null
      const height = bytes.readUInt16BE(offset + 3)
      const width = bytes.readUInt16BE(offset + 5)
      return isSafeImageSize(width, height) ? { width, height } : null
    }
    offset += length
  }
  return null
}

function isSafeImageSize(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) &&
    width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 16_000_000
}


function applyHealthProbe(credentials, discovery) {
  const probe = extractHealthProbe(discovery || {})
  credentials.credit = probe.credit
  credentials.limits = probe.limits
  credentials.healthProbe = { source: probe.source, checkedAt: new Date().toISOString() }
  return credentials
}
async function probeExposedHealth({ userId, server, tools }) {
  // Live probe only where server exposes it: a clearly read-only
  // health/status/usage/credit tool with no required arguments.
  const tool=(tools||[]).find(t=>/\b(?:health|status|usage|credit|quota|balance)\b/i.test(`${t.name} ${t.description||''}`)
    && !mcpToolRequiresApproval(t.name,t.description,t.annotations)
    && !(t.inputSchema?.required||[]).length)
  if (!tool) return null
  try {
    const response = server.transport==='stdio'
      ? await callMcpRunner({userId,serverName:server.name,command:server.command,args:server.args,env:server.env,method:'tools/call',toolName:tool.name,toolArguments:{}})
      : await callMcpTool({url:server.url,apiKey:server.apiKey,headers:server.headers,toolName:tool.name,input:{},timeoutMs:10000,retries:0})
    return extractHealthProbe(response)
  } catch { return null }
}
async function enrichHealth({userId, credentials, discovery}) {
  applyHealthProbe(credentials, discovery)
  const live=await probeExposedHealth({userId,server:credentials,tools:credentials.tools})
  if (live && (live.credit!==null || live.limits)) {
    credentials.credit=live.credit ?? credentials.credit
    credentials.limits=live.limits || credentials.limits
    credentials.healthProbe={source:'live-status-tool',checkedAt:new Date().toISOString()}
  }
}

function normalizeMcpUrl(value) {
  try { const url = new URL(value); url.hash=''; return url.toString().replace(/\/$/, '') } catch { return String(value || '') }
}

function publicServer(server, runnerStatus = { connected: false }) {
  const runnerOffline = server.transport === 'stdio' && !runnerStatus.connected
  return {
    id: server.serverId,
    name: server.name,
    ...(server.transport === 'stdio' ? { transport: 'stdio' } : { url: server.url, transport: 'http' }),
    toolsCount: Array.isArray(server.tools) ? server.tools.length : 0,
    resourcesCount: Array.isArray(server.resources) ? server.resources.length : 0,
    promptsCount: Array.isArray(server.prompts) ? server.prompts.length : 0,
    resources: Array.isArray(server.resources) ? server.resources : [],
    prompts: Array.isArray(server.prompts) ? server.prompts : [],
    toolNames: Array.isArray(server.tools)
      ? server.tools.filter((tool) => tool.enabled !== false).map((tool) => tool.name)
      : [],
    qualifiedToolNames: Array.isArray(server.tools)
      ? server.tools.filter((tool) => tool.enabled !== false)
        .map((tool) => mcpQualifiedName(server.name, tool.name))
      : [],
    status: runnerOffline ? 'failed' : server.connectionStatus || 'connected',
    ...((runnerOffline
      ? 'Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.'
      : server.lastError) ? {
        lastError: runnerOffline
          ? 'Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.'
          : server.lastError,
      } : {}),
    ...(server.transport === 'stdio' ? { runnerConnected: Boolean(runnerStatus.connected) } : {}),
    health: runnerOffline ? 'failed' : server.connectionStatus || 'connected',
    credit: server.credit ?? extractHealthProbe(server).credit,
    limits: server.limits || extractHealthProbe(server).limits,
    healthProbe: server.healthProbe || { source: (server.credit!=null||server.limits)?'server-exposed':'unknown' },
    hasApiKey: Boolean(server.apiKey),
    customHeaderNames: Object.keys(server.headers || {}),
    ...(server.lastTestedAt ? { lastTestedAt: server.lastTestedAt } : {}),
  }
}

function mcpToolId(serverId, toolName) {
  const slug = toolName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 52) || 'tool'
  const hash = createHash('sha256').update(toolName).digest('hex').slice(0, 8)
  return `mcp:${serverId}:${slug}:${hash}`
}

function safeMcpErrorMessage(error, apiKey = '', headers = {}, extraSecrets = []) {
  let message = typeof error?.message === 'string' ? error.message : 'The MCP server request failed.'
  for (const secret of [apiKey, ...Object.values(headers || {}), ...extraSecrets]) {
    if (typeof secret === 'string' && secret) message = message.split(secret).join('[REDACTED]')
  }
  return message
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{30,})\b/g, '[REDACTED]')
    .slice(0, 1000)
}

function validateName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 100) throw Object.assign(new Error('Server name must be between 1 and 100 characters.'), { status: 400 })
  return name
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function validateApiKey(value) {
  if (typeof value !== 'string' || value.length > 2000 || /[\r\n]/.test(value)) {
    throw Object.assign(new Error('MCP API key must be at most 2000 characters and cannot contain line breaks.'), { status: 400 })
  }
  return value.trim()
}

function validateServerId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) {
    throw Object.assign(new Error('MCP server ID is invalid.'), { status: 400 })
  }
  return value
}
