import test from 'node:test'
import assert from 'node:assert/strict'
import { encryptCredential } from '../integrations/credential-vault.js'
import { getTool } from './registry.js'
import {
  extractSpreadsheetId,
  parseSheetsRequest,
  readSheets,
  registerSheetsTools,
  writeSheets,
} from './sheets.js'
import { blockRecentSheetsDuplicate, recordSheetsWrite } from './sheets-duplicate.js'

const SPREADSHEET_ID = '1abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
const SPREADSHEET_URL = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`
const SERVER_ID = 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e'

function createPipedreamDatabase({ tools = defaultTools(), oauthToken = null } = {}) {
  const credentials = encryptCredential(JSON.stringify({
    serverId: SERVER_ID,
    name: 'Pipedream',
    url: 'https://mcp.pipedream.com/mcp',
    apiKey: 'encrypted-api-key',
    headers: {},
    tools,
  }))
  const writes = []
  return {
    writes,
    async query(sql, values = []) {
      if (sql.includes('FROM oauth_tokens')) return { rows: oauthToken ? [oauthToken] : [] }
      if (sql.includes('SELECT provider_id, encrypted_credentials')) {
        return {
          rows: [{
            provider_id: `mcp:${SERVER_ID}`,
            encrypted_credentials: credentials.value,
            credential_key_version: credentials.version,
          }],
        }
      }
      if (sql.includes('DELETE FROM sheets_write_duplicates')) return { rowCount: 0, rows: [] }
      if (sql.includes('RETURNING status')) {
        const [userId, fingerprint, writtenAt, cutoff] = values
        const existing = writes.find((item) => item.userId === userId && item.fingerprint === fingerprint)
        if (existing && existing.writtenAt >= cutoff) return { rows: [] }
        if (existing) {
          existing.writtenAt = writtenAt
          existing.status = 'pending'
        } else {
          writes.push({ userId, fingerprint, writtenAt, status: 'pending' })
        }
        return { rows: [{ status: 'pending' }] }
      }
      if (sql.includes('INSERT INTO sheets_write_duplicates')) {
        const [userId, fingerprint, writtenAt] = values
        const existing = writes.find((item) => item.userId === userId && item.fingerprint === fingerprint)
        if (existing) {
          existing.writtenAt = writtenAt
          existing.status = 'completed'
        } else writes.push({ userId, fingerprint, writtenAt, status: 'completed' })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('SELECT status FROM sheets_write_duplicates')) {
        const existing = writes.find((item) => item.userId === values[0] && item.fingerprint === values[1])
        return { rows: existing ? [{ status: existing.status }] : [] }
      }
      throw new Error(`Unexpected Sheets test query: ${sql}`)
    },
  }
}

test('Sheets read uses the user Google OAuth token before Pipedream', async () => {
  const now = Date.parse('2026-11-29T16:00:00.000Z')
  const token = encryptCredential('sheets-access')
  const database = createPipedreamDatabase({
    oauthToken: {
      access_token_encrypted: token.value,
      refresh_token_encrypted: encryptCredential('sheets-refresh').value,
      expires_at: new Date(now + 3_600_000),
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      status: 'connected',
    },
  })
  let apiToken
  class OAuth2 {
    setCredentials(credentials) { this.credentials = credentials }
  }
  const googleClient = {
    auth: { OAuth2 },
    sheets: ({ auth }) => {
      apiToken = auth.credentials.access_token
      return { spreadsheets: { values: { get: async () => ({
        data: { values: [['Name', 'Password'], ['Ada', 'secret-value']] },
      }) } } }
    },
  }
  const result = await readSheets({
    userId: 'user-1',
    input: { spreadsheet_id: SPREADSHEET_ID, range: 'Sheet1!A1:B2' },
    database,
    googleClient,
    env: {},
    now: () => now,
    callImpl: async () => assert.fail('Google OAuth Sheets must not call Pipedream.'),
  })
  assert.equal(apiToken, 'sheets-access')
  assert.deepEqual(result.rows, [['Name', 'Password'], ['Ada', '[redacted]']])
})

test('Sheets append writes through Google OAuth and confirms the Google API response', async () => {
  const now = Date.parse('2026-11-29T16:00:00.000Z')
  const token = encryptCredential('sheets-access')
  const database = createPipedreamDatabase({
    oauthToken: {
      access_token_encrypted: token.value,
      refresh_token_encrypted: encryptCredential('sheets-refresh').value,
      expires_at: new Date(now + 3_600_000),
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      status: 'connected',
    },
  })
  let call
  let callOptions
  class OAuth2 {
    setCredentials(credentials) { this.credentials = credentials }
  }
  const googleClient = {
    auth: { OAuth2 },
    sheets: () => ({ spreadsheets: { values: {
      append: async (request, options) => {
        call = request
        callOptions = options
        return { data: { updates: { updatedCells: 2, updatedRange: 'Sheet1!A1:B1' } } }
      },
    } } }),
  }
  const result = await writeSheets({
    userId: 'user-1',
    input: { spreadsheet_id: SPREADSHEET_ID, range: 'Sheet1!A1:B1', values: [['SkinSnap', 100]] },
    database,
    action: 'append',
    googleClient,
    env: {},
    now: () => now,
    callImpl: async () => assert.fail('Google OAuth Sheets must not call Pipedream.'),
  })
  assert.equal(result.confirmed, true)
  assert.equal(result.provider, 'google-oauth')
  assert.equal(call.spreadsheetId, SPREADSHEET_ID)
  assert.equal(call.valueInputOption, 'USER_ENTERED')
  assert.deepEqual(call.requestBody.values, [['SkinSnap', 100]])
  assert.deepEqual(callOptions, { retry: false })
})

function defaultTools() {
  return [
    { name: 'google_sheets_get_values', description: 'Read values from Google Sheets.', inputSchema: { type: 'object' }, requiresApproval: false, enabled: true },
    { name: 'google_sheets_append_row', description: 'Append rows to Google Sheets.', inputSchema: { type: 'object' }, requiresApproval: true, enabled: true },
    { name: 'google_sheets_update_values', description: 'Update a Google Sheets range.', inputSchema: { type: 'object' }, requiresApproval: true, enabled: true },
  ]
}

test('Sheets contracts keep reads unapproved and writes approval-gated', () => {
  const unregister = registerSheetsTools()
  try {
    const read = getTool('sheets_read')
    const append = getTool('sheets_append')
    const update = getTool('sheets_update')
    assert.equal(read.requiresApproval, false)
    assert.equal(read.readOnly, true)
    assert.equal(read.timeoutMs, 30_000)
    assert.equal(append.requiresApproval, true)
    assert.equal(append.readOnly, false)
    assert.equal(append.timeoutMs, 30_000)
    assert.equal(update.requiresApproval, true)
    assert.equal(update.validate({
      spreadsheet_id: SPREADSHEET_ID,
      range: 'Sheet1!A1:B1',
      values: [['SkinSnap', 100]],
    }), true)
    assert.equal(append.validate({
      spreadsheet_id: 'invented',
      range: 'A:Z',
      values: [['SkinSnap']],
    }), false)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('Sheets read calls Pipedream and returns only redacted row data', async () => {
  const database = createPipedreamDatabase()
  let call
  const result = await readSheets({
    userId: 'user-1',
    input: { spreadsheet_url: SPREADSHEET_URL, range: 'Sheet1!A1:C2' },
    database,
    callImpl: async (request) => {
      call = request
      return {
        structuredContent: {
          values: [
            ['Name', 'Password', 'Notes'],
            ['Ada', 'dont-return-this', 'token=private-value'],
          ],
          unrelatedSecret: 'must not leak',
        },
      }
    },
  })

  assert.equal(call.toolName, 'google_sheets_get_values')
  assert.deepEqual(call.input, { spreadsheet_id: SPREADSHEET_ID, range: 'Sheet1!A1:C2' })
  assert.deepEqual(result.rows, [
    ['Name', 'Password', 'Notes'],
    ['Ada', '[redacted]', 'token=[redacted]'],
  ])
  assert.doesNotMatch(JSON.stringify(result), /dont-return-this|private-value|must not leak/)
})

test('Sheets append only reports success after Pipedream confirms, then blocks duplicates', async () => {
  const unregister = registerSheetsTools()
  const database = createPipedreamDatabase()
  let calls = 0
  try {
    const append = getTool('sheets_append')
    assert.equal(append.requiresApproval, true)
    const input = {
      spreadsheet_id: SPREADSHEET_ID,
      range: 'A:Z',
      values: [['SkinSnap', '$100']],
    }
    const result = await writeSheets({
      userId: 'user-1',
      input,
      action: 'append',
      database,
      callImpl: async () => {
        calls += 1
        return { content: [{ type: 'text', text: 'Row appended successfully.' }] }
      },
    })
    assert.equal(result.confirmed, true)
    assert.equal(result.action, 'append')
    await assert.rejects(writeSheets({
      userId: 'user-1',
      input,
      action: 'append',
      database,
      callImpl: async () => {
        calls += 1
        return { content: [{ type: 'text', text: 'This must not run twice.' }] }
      },
    }), /Already added, not sending duplicate/)
    assert.equal(calls, 1)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('Sheets write failure is surfaced without a success confirmation', async () => {
  const database = createPipedreamDatabase()
  await assert.rejects(writeSheets({
    userId: 'user-1',
    input: {
      spreadsheet_id: SPREADSHEET_ID,
      range: 'A:Z',
      values: [['SkinSnap', '$100']],
    },
    action: 'append',
    database,
    callImpl: async () => ({ isError: true }),
  }), /Google Sheets append failed via Pipedream/)
  assert.equal(database.writes.length, 1)
  assert.equal(database.writes[0].status, 'pending')
})

test('Sheets write refuses a missing or invalid ID without calling Pipedream', async () => {
  let calls = 0
  await assert.rejects(writeSheets({
    userId: 'user-1',
    input: { range: 'A:Z', values: [['SkinSnap', '$100']] },
    action: 'append',
    database: createPipedreamDatabase(),
    callImpl: async () => {
      calls += 1
      return { content: [{ type: 'text', text: 'not called' }] }
    },
  }), /What is the spreadsheet ID or link\? Biz will not guess it/)
  assert.equal(calls, 0)
  assert.equal(extractSpreadsheetId(SPREADSHEET_URL), SPREADSHEET_ID)
})

test('Sheets write without Pipedream does not claim or reserve a duplicate', async () => {
  const statements = []
  await assert.rejects(writeSheets({
    userId: 'user-1',
    input: {
      spreadsheet_id: SPREADSHEET_ID,
      range: 'A:Z',
      values: [['SkinSnap', '$100']],
    },
    action: 'append',
    database: {
      async query(sql) {
        statements.push(sql)
        return { rows: [] }
      },
    },
  }), /Connect Sheets in Connections > Pipedream/)
  assert.equal(statements.some((sql) => sql.includes('sheets_write_duplicates')), false)
})

test('Sheets chat intent uses explicit or same-project references and asks instead of guessing', () => {
  assert.deepEqual(parseSheetsRequest(`Read my budget sheet ${SPREADSHEET_URL}`), {
    action: 'read',
    spreadsheetId: SPREADSHEET_ID,
    range: null,
  })
  assert.equal(parseSheetsRequest('Add a row to my budget spreadsheet: SkinSnap, $100').spreadsheetId, null)
  assert.equal(parseSheetsRequest('Add a row to my budget spreadsheet', {
    projectMemories: [{ content: `Budget tracker: ${SPREADSHEET_URL}` }],
  }).spreadsheetId, SPREADSHEET_ID)
  assert.equal(parseSheetsRequest('How do spreadsheets calculate totals?'), null)
})

test('Sheets duplicate ledger compares same user, spreadsheet, range, and values within five minutes', async () => {
  const database = createPipedreamDatabase()
  const values = [['SkinSnap', '$100']]
  const initial = await blockRecentSheetsDuplicate({
    userId: 'user-1',
    spreadsheetId: SPREADSHEET_ID,
    range: 'A:Z',
    values,
    database,
    now: new Date('2026-11-29T12:00:00Z'),
  })
  assert.equal(initial.duplicate, false)
  await recordSheetsWrite({
    userId: 'user-1',
    fingerprint: initial.fingerprint,
    database,
    now: new Date('2026-11-29T12:00:00Z'),
  })
  const duplicate = await blockRecentSheetsDuplicate({
    userId: 'user-1',
    spreadsheetId: SPREADSHEET_ID,
    range: 'A:Z',
    values,
    database,
    now: new Date('2026-11-29T12:04:59Z'),
  })
  assert.equal(duplicate.duplicate, true)
  const expired = await blockRecentSheetsDuplicate({
    userId: 'user-1',
    spreadsheetId: SPREADSHEET_ID,
    range: 'A:Z',
    values,
    database,
    now: new Date('2026-11-29T12:05:01Z'),
  })
  assert.equal(expired.duplicate, false)
})
