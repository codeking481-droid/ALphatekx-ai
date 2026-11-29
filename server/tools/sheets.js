import { google } from 'googleapis'
import { decryptCredential } from '../integrations/credential-vault.js'
import { createGoogleApiClient } from '../google/oauth.js'
import { callMcpTool } from '../mcp/client.js'
import { blockRecentSheetsDuplicate, recordSheetsWrite } from './sheets-duplicate.js'
import { registerTool } from './registry.js'

const SHEET_ID_PATTERN = /^[A-Za-z0-9_-]{20,200}$/
const SENSITIVE_HEADER = /password|secret|token|api[\s_-]?key|credential|private[\s_-]?key|authorization/i
const SENSITIVE_VALUE = /(password|secret|access[\s_-]?token|refresh[\s_-]?token|token|api[\s_-]?key|private[\s_-]?key|authorization)\s*[:=]\s*["']?[^,;\s"']+/ig

export function parseSheetsRequest(message, context = {}) {
  if (typeof message !== 'string' || !/\b(?:google\s*sheets?|spreadsheets?|sheets?)\b/i.test(message)) return null
  if (/^\s*(?:how to|what is|what are|explain|can you explain)\b/i.test(message)) return null

  const content = `${message}\n${trustedSheetContext(context)}`
  const spreadsheetId = extractSpreadsheetId(content)
  let action
  if (/\b(?:read|show|view|get|open|list|check|review|fetch)\b/i.test(message)) action = 'read'
  else if (/\b(?:append|add|insert)\b/i.test(message)) action = 'append'
  else if (/\b(?:update|edit|change|replace|overwrite)\b/i.test(message)) action = 'update'
  if (!action) return null

  return {
    action,
    spreadsheetId,
    range: extractRange(message),
  }
}

function trustedSheetContext(context) {
  const previousUserMessages = Array.isArray(context.messages)
    ? context.messages.filter((item) => item?.role === 'user').map((item) => item.content)
    : []
  const projectDescription = context.project?.description || ''
  const projectMemories = Array.isArray(context.projectMemories)
    ? context.projectMemories.map((item) => item?.content || '')
    : []
  return [...previousUserMessages, projectDescription, ...projectMemories].join('\n')
}

export function extractSpreadsheetId(value) {
  if (typeof value !== 'string') return null
  const urlMatches = value.match(/https?:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,200}(?:[^\s<>"']*)?/gi) || []
  for (const candidate of urlMatches) {
    try {
      const url = new URL(candidate.replace(/[),.;!?]+$/, ''))
      const match = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,200})(?:\/|$)/.exec(url.pathname)
      if (url.protocol === 'https:' && url.hostname === 'docs.google.com' && match) return match[1]
    } catch {
      continue
    }
  }
  const rawId = /\b[A-Za-z0-9_-]{20,200}\b/.exec(value)
  return rawId?.[0] || null
}

function extractRange(message) {
  const match = /\b(?:range|cells?)\s*(?:is|=|:)?\s*['"]?([A-Za-z0-9_ ]+![A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?|[A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)/i.exec(message)
  return match?.[1]?.trim() || null
}

export function registerSheetsTools() {
  return [
    registerTool({
      id: 'sheets_read',
      name: 'Read Google Sheets',
      connector: 'google-sheets',
      description: 'Read a Google Sheets range through the connected Pipedream MCP server. Returns rows only and redacts recognizable secrets.',
      inputSchema: {
        type: 'object',
        properties: {
          spreadsheet_id: { type: 'string', minLength: 20, maxLength: 200 },
          spreadsheet_url: { type: 'string', minLength: 1, maxLength: 2048 },
          range: { type: 'string', minLength: 1, maxLength: 500 },
        },
        additionalProperties: false,
      },
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 30_000,
      validate: validateSheetReadInput,
      normalizeInput: normalizeReadInput,
      execute: async ({ userId, input, database, signal }) =>
        readSheets({ userId, input, database, signal }),
      verifyResult: (result) => Boolean(result && Array.isArray(result.rows)),
    }),
    registerSheetsWriteTool('sheets_append', 'Append Google Sheets rows', 'append'),
    registerSheetsWriteTool('sheets_update', 'Update Google Sheets cells', 'update'),
  ]
}

function registerSheetsWriteTool(id, name, action) {
  return registerTool({
    id,
    name,
    connector: 'google-sheets',
    description: action === 'append'
      ? 'Append the provided rows to Google Sheets only after explicit approval in Approvals.'
      : 'Update the specified Google Sheets range only after explicit approval in Approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        spreadsheet_id: { type: 'string', minLength: 20, maxLength: 200 },
        spreadsheet_url: { type: 'string', minLength: 1, maxLength: 2048 },
        range: { type: 'string', minLength: 1, maxLength: 500 },
        values: { type: 'array', items: { type: 'array' } },
      },
      required: ['range', 'values'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    readOnly: false,
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 30_000,
    validate: validateSheetWriteInput,
    normalizeInput: (input, context) => normalizeWriteInput(input, context, action),
    describeAction: (input) =>
      `${action === 'append' ? 'Append rows to' : 'Update'} Google Sheet ${input.spreadsheet_id}, range ${input.range}:\n${JSON.stringify(input.values, null, 2)}`,
    auditDetails: (input) => ({
      spreadsheet_id: input.spreadsheet_id,
      range: input.range,
      rows: input.values.length,
      cells: input.values.reduce((total, row) => total + row.length, 0),
    }),
    execute: async ({ userId, input, database, signal }) =>
      writeSheets({ userId, input, database, signal, action }),
    verifyResult: (result) => result?.confirmed === true &&
      (result.action === 'append' || result.action === 'update'),
  })
}

function validateSheetReadInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const hasId = typeof input.spreadsheet_id === 'string' && SHEET_ID_PATTERN.test(input.spreadsheet_id)
  const hasUrl = typeof input.spreadsheet_url === 'string' && Boolean(extractSpreadsheetId(input.spreadsheet_url))
  return hasId !== hasUrl &&
    (input.range === undefined || (typeof input.range === 'string' && input.range.trim().length > 0 && input.range.length <= 500))
}

function validateSheetWriteInput(input) {
  if (!validateSheetReadInput(input) || typeof input.range !== 'string' || !input.range.trim() ||
    !Array.isArray(input.values) || input.values.length < 1 || input.values.length > 500) return false
  return input.values.every((row) => Array.isArray(row) && row.length > 0 && row.length <= 100 &&
    row.every((cell) => cell === null || ['string', 'number', 'boolean'].includes(typeof cell))) &&
    Buffer.byteLength(JSON.stringify(input.values), 'utf8') <= 64_000
}

function normalizeReadInput(input, context = {}) {
  return normalizeSheetReference(input, context)
}

function normalizeWriteInput(input, context = {}, action) {
  const normalized = normalizeSheetReference(input, context)
  if (action === 'append' && !normalized.range) normalized.range = 'A:Z'
  return normalized
}

function normalizeSheetReference(input, context = {}) {
  const normalized = { ...input }
  const trustedId = context.spreadsheetId
  const inputId = extractSpreadsheetId(normalized.spreadsheet_id || normalized.spreadsheet_url || '')
  const spreadsheetId = typeof trustedId === 'string' && SHEET_ID_PATTERN.test(trustedId)
    ? trustedId
    : inputId
  delete normalized.spreadsheet_url
  if (spreadsheetId) normalized.spreadsheet_id = spreadsheetId
  return normalized
}

export async function readSheets({
  userId,
  input,
  database,
  signal,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  const normalized = normalizeSheetReference(input)
  if (!SHEET_ID_PATTERN.test(normalized.spreadsheet_id || '')) {
    throw new Error('What is the spreadsheet ID or link? Biz will not guess it.')
  }
  const sheets = await createGoogleApiClient({
    userId, service: 'sheets', database, env, googleClient, now,
  })
  if (sheets) {
    try {
      const response = await sheets.spreadsheets.values.get({
        spreadsheetId: normalized.spreadsheet_id,
        range: input.range || 'A:Z',
      })
      const rows = normalizeSheetRows({ structuredContent: response?.data || {} })
      if (!rows) throw new Error('Google returned no cell values.')
      return { rows }
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Google Sheets read failed via Google OAuth. Next step: check the Sheets connection and spreadsheet access.')
    }
  }
  const { server, tool } = await findPipedreamSheets({ userId, database, action: 'read' })
  const response = await callSheetsTool({ server, tool, input: {
    spreadsheet_id: normalized.spreadsheet_id,
    ...(input.range ? { range: input.range } : {}),
  }, callImpl, signal, action: 'read' })
  const rows = normalizeSheetRows(response)
  if (!rows) throw new Error('Google Sheets read failed: Pipedream returned no row data. Next step: check the enabled Sheets read tool and requested range.')
  return { rows }
}

export async function writeSheets({
  userId,
  input,
  database,
  signal,
  action,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  const normalized = normalizeSheetReference(input)
  if (!SHEET_ID_PATTERN.test(normalized.spreadsheet_id || '')) {
    throw new Error('What is the spreadsheet ID or link? Biz will not guess it.')
  }
  const range = typeof normalized.range === 'string' && normalized.range.trim()
    ? normalized.range.trim()
    : action === 'append' ? 'A:Z' : ''
  if (!range) throw new Error('What range should Biz update? No cells were changed.')
  if (!Array.isArray(normalized.values) || !validateSheetWriteInput({
    ...normalized,
    range,
  })) {
    throw new Error('Google Sheets write requires valid row values. Next step: provide the rows or cell values to write.')
  }

  const sheets = await createGoogleApiClient({
    userId, service: 'sheets', database, env, googleClient, now,
  })
  const pipedream = sheets
    ? null
    : await findPipedreamSheets({ userId, database, action })
  const duplicate = await blockRecentSheetsDuplicate({
    userId,
    spreadsheetId: normalized.spreadsheet_id,
    range,
    values: normalized.values,
    database,
  })
  if (duplicate.duplicate) {
    const message = duplicate.status === 'pending'
      ? 'A matching Google Sheets write is still processing or its result is uncertain. Check the sheet before retrying.'
      : 'Already added, not sending duplicate'
    throw Object.assign(new Error(message), { code: 'SHEETS_DUPLICATE', uncertain: duplicate.status === 'pending' })
  }

  if (sheets) {
    try {
      const response = action === 'append'
        ? await sheets.spreadsheets.values.append({
          spreadsheetId: normalized.spreadsheet_id,
          range,
          valueInputOption: 'USER_ENTERED',
          insertDataOption: 'INSERT_ROWS',
          requestBody: { values: normalized.values },
        }, { retry: false })
        : await sheets.spreadsheets.values.update({
          spreadsheetId: normalized.spreadsheet_id,
          range,
          valueInputOption: 'USER_ENTERED',
          requestBody: { values: normalized.values },
        }, { retry: false })
      if (!response?.data?.updates) throw new Error('Google did not confirm the sheet write.')
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error(`Google Sheets ${action} failed via Google OAuth. Next step: check the Sheets connection, range, and spreadsheet access.`)
    }
  } else {
    await callSheetsTool({
      server: pipedream.server,
      tool: pipedream.tool,
      input: {
        spreadsheet_id: normalized.spreadsheet_id,
        range,
        values: normalized.values,
      },
      callImpl,
      signal,
      action,
    })
  }
  await recordSheetsWrite({ userId, fingerprint: duplicate.fingerprint, database })
  return {
    confirmed: true,
    action,
    spreadsheet_id: normalized.spreadsheet_id,
    range,
    provider: sheets ? 'google-oauth' : 'Pipedream',
  }
}

async function findPipedreamSheets({ userId, database, action }) {
  if (!database?.query) {
    throw new Error('Connect Sheets in Connections > Pipedream and enable the Google Sheets tool. No sheet was changed.')
  }
  const { rows } = await database.query(
    `SELECT provider_id, encrypted_credentials, credential_key_version
     FROM integration_accounts
     WHERE user_id = $1 AND provider_id LIKE 'mcp:%'`,
    [userId],
  )
  for (const row of rows) {
    let server
    try {
      server = JSON.parse(decryptCredential({
        value: row.encrypted_credentials,
        version: row.credential_key_version,
      }))
    } catch {
      continue
    }
    if (!/^pipedream$/i.test(String(server.name || '').trim()) || !Array.isArray(server.tools)) continue
    const tool = server.tools.find((item) => item.enabled !== false &&
      /\b(?:google[\s_.-]*sheets?|spreadsheets?)\b/i.test(`${item.name} ${item.description || ''}`) &&
      (action !== 'read' || item.requiresApproval === false) &&
      (action === 'read'
        ? /\b(?:read|get|list|search|fetch|lookup|retrieve)\b/i.test(`${item.name} ${item.description || ''}`)
        : action === 'append'
          ? /\b(?:append|add|insert|write)\b/i.test(`${item.name} ${item.description || ''}`)
          : /\b(?:update|edit|modify|write)\b/i.test(`${item.name} ${item.description || ''}`)))
    if (tool) return { server, tool }
  }
  throw new Error('Connect Sheets in Connections > Pipedream and enable the matching Google Sheets tool. No sheet was changed.')
}

async function callSheetsTool({ server, tool, input, callImpl, signal, action }) {
  try {
    const response = await callImpl({
      url: server.url,
      apiKey: server.apiKey,
      headers: server.headers,
      toolName: tool.name,
      input,
      signal,
    })
    if (response?.isError === true) {
      throw new Error('Pipedream reported that the Google Sheets tool failed.')
    }
    if (!response || typeof response !== 'object') {
      throw new Error('Pipedream returned an invalid Google Sheets response.')
    }
    return response
  } catch (error) {
    throw new Error(`Google Sheets ${action} failed via Pipedream. Next step: check the Pipedream connection, enable the matching Sheets tool, and confirm spreadsheet access.`, { cause: error })
  }
}

function normalizeSheetRows(response) {
  const payload = findSheetPayload(response)
  const rows = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.rows)
      ? payload.rows
      : payload && Array.isArray(payload.values)
        ? payload.values
        : null
  if (!rows) return null
  const limitedRows = rows.slice(0, 200)
  if (limitedRows.every((row) => Array.isArray(row))) {
    const headers = limitedRows[0] || []
    return limitedRows.map((row, rowIndex) => row.slice(0, 100).map((cell, columnIndex) =>
      rowIndex === 0
        ? sanitizeSheetCell(cell, '')
        : sanitizeSheetCell(cell, String(headers[columnIndex] || ''))))
  }
  return limitedRows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [sanitizeSheetCell(row, '')]
    return Object.fromEntries(Object.entries(row).slice(0, 100).map(([key, value]) => [
      key.slice(0, 100),
      sanitizeSheetCell(value, key),
    ]))
  })
}

function findSheetPayload(value, depth = 0) {
  if (!value || depth > 5) return null
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item?.type === 'text' && typeof item.text === 'string') {
        try {
          const parsed = JSON.parse(item.text)
          const result = findSheetPayload(parsed, depth + 1)
          if (result) return result
        } catch {
          continue
        }
      }
    }
    return null
  }
  if (typeof value !== 'object') return null
  if (Array.isArray(value.rows) || Array.isArray(value.values)) return value
  if (Array.isArray(value.content)) {
    const result = findSheetPayload(value.content, depth + 1)
    if (result) return result
  }
  for (const key of ['structuredContent', 'data', 'result']) {
    const result = findSheetPayload(value[key], depth + 1)
    if (result) return result
  }
  return null
}

function sanitizeSheetCell(value, header) {
  if (SENSITIVE_HEADER.test(header)) return '[redacted]'
  if (typeof value === 'string') {
    if (/\bBearer\s+\S+/i.test(value) || /AIza[0-9A-Za-z_-]{30,}/.test(value) || /\bAKIA[0-9A-Z]{16}\b/.test(value)) {
      return '[redacted]'
    }
    const scrubbed = value.replace(SENSITIVE_VALUE, '$1=[redacted]')
    return scrubbed.slice(0, 2000)
  }
  if (value === null || ['number', 'boolean'].includes(typeof value)) return value
  return '[unsupported value]'
}
