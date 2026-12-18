import dns from 'node:dns/promises'
import https from 'node:https'
import { validateHeaderName, validateHeaderValue } from 'node:http'
import net from 'node:net'

const PROTOCOL_VERSION = '2025-11-25'
const SUPPORTED_PROTOCOL_VERSIONS = new Set([PROTOCOL_VERSION, '2025-06-18', '2025-03-26'])
const MAX_RESPONSE_BYTES = 1024 * 1024
const MAX_TOOL_PAGES = 100
const MAX_TOOLS_PER_SERVER = 5000
export const MCP_OPERATION_TIMEOUT_MS = 30_000
export const MCP_MAX_TIMEOUT_MS = 180_000
const REQUEST_TIMEOUT_MS = MCP_MAX_TIMEOUT_MS
const DEFAULT_RETRY_COUNT = 1

export async function validateMcpUrl(value, { lookup = dns.lookup } = {}) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter a valid MCP server URL.')
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Enter a valid MCP server URL.')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    !hostname || hostname === 'localhost' || /\.(?:localhost|local|internal|test)$/.test(hostname) ||
    net.isIP(hostname)) {
    throw new Error('MCP servers must use a public HTTPS hostname without embedded credentials, query, or fragment.')
  }
  let addresses
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true })
  } catch (cause) {
    throw Object.assign(new Error('The MCP server hostname could not be resolved.', { cause }), {
      code: cause.code || 'MCP_DNS_FAILURE',
    })
  }
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('The MCP server must resolve only to public IP addresses.')
  }
  return { url, addresses }
}

export async function listMcpTools({
  ...options
} = {}) {
  return (await discoverMcpServer(options)).tools
}

export async function discoverMcpServer({
  url,
  apiKey = '',
  headers = {},
  requestImpl = requestPinned,
  lookup = dns.lookup,
  signal = null,
  timeoutMs = MCP_OPERATION_TIMEOUT_MS,
  retries = DEFAULT_RETRY_COUNT,
} = {}) {
  const safeHeaders = validateMcpHeaders(headers)
  assertCredentialHeaders(apiKey, safeHeaders)
  return withMcpRetries({ retries, timeoutMs, signal }, async (requestSignal) => {
    const session = await initializeSession({
      url,
      apiKey,
      headers: safeHeaders,
      requestImpl,
      lookup,
      signal: requestSignal,
    })
    try {
      const tools = []
      const resources = []
      const prompts = []
      tools.push(...await listPagedItems({
        session,
        method: 'tools/list',
        field: 'tools',
        requestImpl,
        lookup,
        signal: requestSignal,
        normalize: normalizeMcpTool,
      }))
      if (session.capabilities.resources) {
        resources.push(...await listPagedItems({
          session,
          method: 'resources/list',
          field: 'resources',
          requestImpl,
          lookup,
          signal: requestSignal,
          normalize: normalizeRemoteDescriptor,
        }))
      }
      if (session.capabilities.prompts) {
        prompts.push(...await listPagedItems({
          session,
          method: 'prompts/list',
          field: 'prompts',
          requestImpl,
          lookup,
          signal: requestSignal,
          normalize: normalizeRemoteDescriptor,
        }))
      }
      return {
        tools,
        resources,
        prompts,
        protocolVersion: session.protocolVersion,
        serverInfo: session.serverInfo,
      }
    } finally {
      await closeSession(session, requestImpl, lookup, requestSignal)
    }
  })
}

async function listPagedItems({ session, method, field, requestImpl, lookup, signal, normalize }) {
  const items = []
  const names = new Set()
  const cursors = new Set()
  let cursor
  for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
    const response = await sendRpc({
      session,
      method,
      params: cursor === undefined ? {} : { cursor },
      requestImpl,
      lookup,
      signal,
    })
    if (!Array.isArray(response[field])) throw new Error(`MCP server returned an invalid ${field} list.`)
    for (const entry of response[field]) {
      const item = normalize(entry)
      const key = item.name || item.uri
      if (names.has(key)) throw new Error(`MCP server returned duplicate ${field} entries.`)
      names.add(key)
      items.push(item)
      if (items.length > MAX_TOOLS_PER_SERVER) {
        throw new Error(`MCP server exceeded the ${MAX_TOOLS_PER_SERVER}-item limit for ${field}.`)
      }
    }
    if (response.nextCursor === undefined) return items
    if (typeof response.nextCursor !== 'string' || !response.nextCursor || response.nextCursor.length > 1000 ||
      cursors.has(response.nextCursor)) {
      throw new Error(`MCP server returned an invalid ${field} cursor.`)
    }
    cursors.add(response.nextCursor)
    cursor = response.nextCursor
  }
  throw new Error(`MCP server exceeded the ${MAX_TOOL_PAGES}-page ${field} limit.`)
}

function normalizeRemoteDescriptor(value) {
  if (!isJsonObject(value) ||
    (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 200)) ||
    (value.uri !== undefined && (typeof value.uri !== 'string' || value.uri.length > 2048)) ||
    (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 2000)) ||
    (!value.name && !value.uri) ||
    Buffer.byteLength(JSON.stringify(value), 'utf8') > 32_000) {
    throw new Error('MCP server returned an invalid resource or prompt definition.')
  }
  return value
}

export async function callMcpTool({
  url,
  apiKey = '',
  headers = {},
  toolName,
  input,
  requestImpl = requestPinned,
  lookup = dns.lookup,
  signal = null,
  timeoutMs = MCP_OPERATION_TIMEOUT_MS,
  retries = 0,
} = {}) {
  if (typeof toolName !== 'string' || !toolName) throw new TypeError('An MCP tool name is required.')
  const safeHeaders = validateMcpHeaders(headers)
  assertCredentialHeaders(apiKey, safeHeaders)
  return withMcpRetries({ retries, timeoutMs, signal }, async (requestSignal) => {
    const session = await initializeSession({
      url,
      apiKey,
      headers: safeHeaders,
      requestImpl,
      lookup,
      signal: requestSignal,
    })
    try {
      const response = await sendRpc({
        session,
        method: 'tools/call',
        params: { name: toolName, arguments: input },
        requestImpl,
        lookup,
        signal: requestSignal,
      })
      if (response.isError === true) {
        const detail = Array.isArray(response.content)
          ? response.content.filter((item) => typeof item?.text === 'string').map((item) => item.text).join('\n').slice(0, 500)
          : ''
        throw Object.assign(new Error(
          `MCP tool ${toolName} reported an execution error${detail ? `: ${detail}` : '.'}`,
        ), { code: 'MCP_TOOL_ERROR' })
      }
      return response
    } finally {
      await closeSession(session, requestImpl, lookup, requestSignal)
    }
  })
}

async function initializeSession({ url, apiKey, headers, requestImpl, lookup, signal }) {
  const target = await validateMcpUrl(url, { lookup })
  const response = await requestImpl({
    url: target.url,
    addresses: target.addresses,
    method: 'POST',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'Biz', version: '1.0.0' },
      },
    }),
    headers: makeHeaders(apiKey, null, headers, PROTOCOL_VERSION),
    signal,
  })
  const initialized = parseRpcResponse(response.body, 1)
  if (!SUPPORTED_PROTOCOL_VERSIONS.has(initialized?.protocolVersion) || !isJsonObject(initialized.capabilities)) {
    throw new Error('MCP server returned an invalid initialization response.')
  }
  const session = {
    url: target.url,
    addresses: target.addresses,
    apiKey,
    headers,
    protocolVersion: initialized.protocolVersion,
    capabilities: initialized.capabilities,
    serverInfo: initialized.serverInfo,
    sessionId: response.headers['mcp-session-id'] || response.headers['Mcp-Session-Id'] || null,
    requestImpl,
    lookup,
  }
  await sendNotification(session, 'notifications/initialized', signal)
  return session
}

async function sendRpc({ session, method, params, requestImpl, lookup, signal }) {
  const target = await validateMcpUrl(session.url.toString(), { lookup })
  const response = await requestImpl({
    url: target.url,
    addresses: target.addresses,
    method: 'POST',
    headers: makeHeaders(session.apiKey, session.sessionId, session.headers, session.protocolVersion),
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }),
    signal,
  })
  return parseRpcResponse(response.body, 2)
}

async function sendNotification(session, method, signal) {
  const response = await session.requestImpl({
    url: session.url,
    addresses: session.addresses,
    method: 'POST',
    headers: makeHeaders(session.apiKey, session.sessionId, session.headers, session.protocolVersion),
    body: JSON.stringify({ jsonrpc: '2.0', method }),
    signal,
  })
  if ((response.status < 200 || response.status >= 300) && response.status !== 405) {
    throw new Error('MCP server rejected session initialization.')
  }
}

async function closeSession(session, requestImpl, lookup, signal) {
  if (!session.sessionId) return
  try {
    const target = await validateMcpUrl(session.url.toString(), { lookup })
    await requestImpl({
      url: target.url,
      addresses: target.addresses,
      method: 'DELETE',
      headers: makeHeaders(session.apiKey, session.sessionId, session.headers, session.protocolVersion),
      body: '',
      signal,
    })
  } catch {
    // Session cleanup is best-effort; the server-side session expires independently.
  }
}

async function withMcpRetries({ retries, timeoutMs, signal }, operation) {
  // Clamp, never throw: callers (media tools) legitimately ask for longer
  // than the old 30s cap, and a config mismatch must not kill the tool call.
  retries = Number.isFinite(retries) ? Math.min(1, Math.max(0, Math.trunc(retries))) : 0
  timeoutMs = Number.isFinite(timeoutMs)
    ? Math.min(MCP_MAX_TIMEOUT_MS, Math.max(1_000, Math.trunc(timeoutMs)))
    : MCP_OPERATION_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation(requestSignal)
    } catch (error) {
      if (attempt >= retries || requestSignal.aborted || !isRetryableMcpError(error)) throw error
    }
  }
}

function isRetryableMcpError(error) {
  if (error?.status === 429 || (Number.isInteger(error?.status) && error.status >= 500)) return true
  return ['ECONNABORTED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error?.code)
}

export function createPinnedLookup(addresses) {
  const address = addresses?.[0]
  if (!address || typeof address.address !== 'string' || !Number.isInteger(address.family)) {
    throw new Error('The MCP server has no valid public IP address.')
  }
  return (_hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options
      options = {}
    }
    if (options?.all) callback(null, [address])
    else callback(null, address.address, address.family)
  }
}

function makeHeaders(apiKey, sessionId = null, customHeaders = {}, protocolVersion = PROTOCOL_VERSION) {
  const headers = {
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    'MCP-Protocol-Version': protocolVersion,
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (sessionId) headers['Mcp-Session-Id'] = sessionId
  return { ...headers, ...customHeaders }
}

export function validateMcpHeaders(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 16) {
    throw new Error('Additional MCP headers must be a JSON object with at most 16 entries.')
  }
  const result = {}
  const names = new Set()
  const blocked = new Set([
    'accept', 'connection', 'content-length', 'content-type', 'cookie', 'host',
    'mcp-protocol-version', 'mcp-session-id', 'proxy-authorization', 'set-cookie',
    'transfer-encoding', 'upgrade',
  ])
  for (const [name, headerValue] of Object.entries(value)) {
    try {
      validateHeaderName(name)
      validateHeaderValue(name, headerValue)
    } catch {
      throw new Error('An additional MCP header name or value is invalid.')
    }
    const lowerName = name.toLowerCase()
    if (blocked.has(lowerName) || names.has(lowerName) || typeof headerValue !== 'string' ||
      ['__proto__', 'constructor', 'prototype'].includes(lowerName) ||
      headerValue.length > 2000 || /[\r\n]/.test(headerValue)) {
      throw new Error('An additional MCP header is blocked or invalid.')
    }
    names.add(lowerName)
    result[name] = headerValue
  }
  return result
}

function assertCredentialHeaders(apiKey, headers) {
  if (apiKey && Object.keys(headers).some((name) => name.toLowerCase() === 'authorization')) {
    throw new Error('Use either the API key field or an Authorization header, not both.')
  }
}

function parseRpcResponse(body, id) {
  let data
  try {
    const trimmed = body.trim()
    if (trimmed.startsWith('{')) {
      data = JSON.parse(trimmed)
    } else {
      data = parseSseEvents(trimmed).find((event) => event.id === id)
    }
  } catch (cause) {
    throw new Error('MCP server returned invalid JSON.', { cause })
  }
  if (!data || data.id !== id || data.jsonrpc !== '2.0') throw new Error('MCP server returned an invalid protocol response.')
  if (data.error) throw new Error(`MCP request failed: ${String(data.error.message || 'server error').slice(0, 200)}`)
  if (!data.result || typeof data.result !== 'object' || Array.isArray(data.result)) {
    throw new Error('MCP server returned an invalid protocol result.')
  }
  return data.result
}

function parseSseEvents(body) {
  const events = []
  for (const frame of body.split(/\r?\n\r?\n/)) {
    const dataLines = frame.split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
    if (!dataLines.length || dataLines.every((line) => !line)) continue
    try {
      events.push(JSON.parse(dataLines.join('\n')))
    } catch (cause) {
      throw new Error('MCP server returned invalid SSE JSON.', { cause })
    }
  }
  return events
}

export function normalizeMcpTool(tool) {
  if (!tool || typeof tool.name !== 'string' || !/^[a-zA-Z0-9._:-]{1,100}$/.test(tool.name) ||
    (tool.description !== undefined && (typeof tool.description !== 'string' || tool.description.length > 2000)) ||
    !isJsonObject(tool.inputSchema) || tool.inputSchema.type !== 'object' ||
    Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8') > 32_000) {
    throw new Error('MCP server returned an invalid tool definition.')
  }
  return {
    name: tool.name,
    description: tool.description || `MCP tool ${tool.name}`,
    inputSchema: tool.inputSchema,
    requiresApproval: mcpToolRequiresApproval(tool.name, tool.description, tool.annotations),
    ...(tool.annotations && typeof tool.annotations==='object' && !Array.isArray(tool.annotations) ? {annotations: tool.annotations}:{}),
    ...(tool._meta && typeof tool._meta==='object' && !Array.isArray(tool._meta) ? {_meta: tool._meta}:{}),
  }
}

// Fail-closed approval classification for dynamic MCP tools. A tool is only
// approval-free when it clearly reads AND carries no consequential verb.
// Server annotations can raise the requirement (destructiveHint, or
// readOnlyHint explicitly false) but never lower it below this heuristic.
const CONSEQUENTIAL_MCP_VERBS = /\b(create|write|update|edit|delete|remove|send|post|publish|invite|pay|transfer|execute|charge|refund|cancel|deploy|upload|share|message|email|sms|call|book|order|purchase|buy|checkout|approve|grant|revoke|move|rename|archive|trash|drop|truncate|insert|append|set|add|modify|change|schedule|trigger|run|start|stop|restart|kill|install|reply|comment|like|follow|subscribe|unsubscribe|block|ban|kick|mint|withdraw|deposit|merge|close|open|toggle|enable|disable|connect|disconnect|sync|import|export|generate|convert|sign|submit|confirm|accept|reject|assign|pin|star|fork|clone|push|commit|release|launch|terminate|suspend|activate|deactivate|reset|restore|backup|migrate|seed|provision|scale|rotate|lock|unlock)\b/i
const READ_ONLY_MCP_VERBS = /\b(read|list|search|find|get|fetch|query|view|resolve|ask|check|show|describe|inspect|count|lookup|retrieve|load|preview|status|health|ping|echo|calculate|translate|summarize|analyse|analyze)\b/i

export function mcpToolRequiresApproval(name, description = '', annotations = null) {
  if (annotations && typeof annotations === 'object' && !Array.isArray(annotations) &&
    (annotations.destructiveHint === true || annotations.readOnlyHint === false)) {
    return true
  }
  const text = `${String(name || '').toLowerCase().replace(/[_.:-]+/g, ' ')} ${String(description || '').toLowerCase().replace(/[_.:-]+/g, ' ')}`
  // Generating media for the user is not consequential: no send/post/pay/
  // delete. Only require approval if it also does an external action.
  if (/\b(generate|create|make|draw|render|produce)\b/.test(text) &&
    /\b(image|picture|photo|illustration|artwork|audio|music|song|video|speech)\b/.test(text) &&
    !/\b(send|post|publish|share|upload|email|message|delete|pay|charge)\b/.test(text)) return false
  if (CONSEQUENTIAL_MCP_VERBS.test(text)) return true
  if (/\b(?:time|clock|timezone)\b/i.test(text)) return false
  return !READ_ONLY_MCP_VERBS.test(text)
}

async function requestPinned({ url, addresses, method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method,
      headers,
      signal,
      lookup: createPinnedLookup(addresses),
    }, (response) => {
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('MCP response exceeded the size limit.'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(Object.assign(
            new Error(`MCP server returned HTTP ${response.statusCode}${response.statusMessage ? ` ${response.statusMessage}` : ''}.`),
            { status: response.statusCode },
          ))
          return
        }
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
      response.on('error', reject)
    })
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error('MCP server request timed out.')))
    request.on('error', reject)
    request.end(body)
  })
}

function isPublicAddress(value) {
  const family = net.isIP(value)
  if (family === 4) {
    const [a, b, c] = value.split('.').map(Number)
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 && c <= 2)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) ||
      (a === 203 && b === 0 && c === 113)
    )
  }
  if (family !== 6) return false
  const address = value.toLowerCase()
  const firstWord = Number.parseInt(address.split(':')[0] || '0', 16)
  const secondWord = Number.parseInt(address.split(':')[1] || '0', 16)
  return firstWord >= 0x2000 && firstWord <= 0x3fff &&
    !(firstWord === 0x2001 && [0, 2, 0x10, 0x20, 0xdb8].includes(secondWord)) &&
    firstWord !== 0x2002 && firstWord !== 0x3fff
}

function isJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
