import test from 'node:test'
import assert from 'node:assert/strict'
import { encryptCredential } from '../integrations/credential-vault.js'
import { getTool } from './registry.js'
import {
  createCalendarEvent,
  deleteCalendarEvent,
  listCalendarEvents,
  parseCalendarRequest,
  registerCalendarTools,
} from './calendar.js'

const USER_ID = 'calendar-test-user'
const SERVER_ID = '2b705e57-4ee7-4a2d-b769-20f9c84e58c0'
const EVENT_ID = 'event-123'

function calendarTools() {
  return [
    {
      name: 'google_calendar_list_events',
      description: 'List Google Calendar events.',
      inputSchema: { type: 'object', properties: { time_min: { type: 'string' }, time_max: { type: 'string' }, max_results: { type: 'integer' } } },
      requiresApproval: false,
      enabled: true,
    },
    {
      name: 'google_calendar_create_event',
      description: 'Create a Google Calendar event.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          start: { type: 'string' },
          end: { type: 'string' },
          timezone: { type: 'string' },
          attendees: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'start', 'end', 'timezone'],
      },
      requiresApproval: true,
      enabled: true,
    },
    {
      name: 'google_calendar_delete_event',
      description: 'Delete a Google Calendar event.',
      inputSchema: { type: 'object', properties: { event_id: { type: 'string' } }, required: ['event_id'] },
      requiresApproval: true,
      enabled: true,
    },
  ]
}

function createDatabase(tools = calendarTools(), oauthToken = null) {
  const credentials = encryptCredential(JSON.stringify({
    serverId: SERVER_ID,
    name: 'Pipedream',
    url: 'https://mcp.pipedream.com/mcp',
    apiKey: 'encrypted-api-key',
    headers: {},
    tools,
  }))
  const duplicates = new Map()
  return {
    duplicates,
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
      if (sql.includes('DELETE FROM calendar_create_duplicates')) return { rowCount: 0, rows: [] }
      if (sql.includes('RETURNING status')) {
        const [userId, fingerprint, createdAt, cutoff] = values
        const key = `${userId}:${fingerprint}`
        const existing = duplicates.get(key)
        if (existing && existing.createdAt >= cutoff) return { rows: [] }
        duplicates.set(key, { createdAt, status: 'pending' })
        return { rows: [{ status: 'pending' }] }
      }
      if (sql.includes('SELECT status FROM calendar_create_duplicates')) {
        const existing = duplicates.get(`${values[0]}:${values[1]}`)
        return { rows: existing ? [{ status: existing.status }] : [] }
      }
      if (sql.includes('INSERT INTO calendar_create_duplicates')) {
        const [userId, fingerprint, createdAt] = values
        duplicates.set(`${userId}:${fingerprint}`, { createdAt, status: 'completed' })
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected Calendar test query: ${sql}`)
    },
  }
}

test('Calendar uses Google OAuth directly for list, approved create, and approved delete', async () => {
  const now = Date.parse('2026-11-29T16:00:00.000Z')
  const accessToken = encryptCredential('calendar-access')
  const database = createDatabase(calendarTools(), {
    access_token_encrypted: accessToken.value,
    refresh_token_encrypted: encryptCredential('calendar-refresh').value,
    expires_at: new Date(now + 3_600_000),
    scope: 'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events',
    status: 'connected',
  })
  const calls = []
  class OAuth2 {
    setCredentials(credentials) { this.credentials = credentials }
  }
  const googleClient = {
    auth: { OAuth2 },
    calendar: ({ auth }) => {
      assert.equal(auth.credentials.access_token, 'calendar-access')
      return { events: {
        list: async (request) => {
          calls.push({ action: 'list', request })
          return { data: { items: [{
            id: 'event-123',
            summary: 'Review',
            start: { dateTime: '2026-11-30T10:00:00-06:00' },
            end: { dateTime: '2026-11-30T11:00:00-06:00' },
            attendees: [{ email: 'john@example.com' }],
            location: 'Remote',
          }] } }
        },
        insert: async (request, options) => {
          calls.push({ action: 'create', request, options })
          return { data: { id: 'event-created' } }
        },
        delete: async (request, options) => {
          calls.push({ action: 'delete', request, options })
          return { status: 204 }
        },
      } }
    },
  }
  const callImpl = async () => assert.fail('Google OAuth Calendar must not call Pipedream.')

  const listed = await listCalendarEvents({
    userId: 'user-1',
    input: { time_min: '2026-11-30T00:00:00Z', max_results: 5 },
    database,
    googleClient,
    env: {},
    now: () => now,
    callImpl,
  })
  assert.equal(listed.events[0].event_id, 'event-123')
  assert.equal(listed.events[0].attendees[0].email, 'john@example.com')

  const created = await createCalendarEvent({
    userId: 'user-1',
    input: {
      title: 'Review',
      start: '2026-11-30T10:00:00-06:00',
      end: '2026-11-30T11:00:00-06:00',
      timezone: 'America/Chicago',
      attendees: ['john@example.com'],
    },
    database,
    googleClient,
    env: {},
    now: () => now,
    callImpl,
  })
  assert.equal(created.confirmed, true)
  assert.equal(created.provider, 'google-oauth')
  assert.equal(calls.find((call) => call.action === 'create').request.requestBody.attendees[0].email, 'john@example.com')
  assert.deepEqual(calls.find((call) => call.action === 'create').options, { retry: false })

  const deleted = await deleteCalendarEvent({
    userId: 'user-1',
    input: { event_id: 'event-123' },
    database,
    googleClient,
    env: {},
    now: () => now,
    callImpl,
  })
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.provider, 'google-oauth')
  assert.deepEqual(calls.find((call) => call.action === 'delete').options, { retry: false })
  assert.deepEqual(calls.map((call) => call.action), ['list', 'create', 'delete'])
})

test('Calendar tools keep reads unapproved and event changes approval-gated', () => {
  const unregister = registerCalendarTools()
  try {
    const list = getTool('calendar_list')
    const create = getTool('calendar_create')
    const remove = getTool('calendar_delete')
    assert.equal(list.requiresApproval, false)
    assert.equal(list.readOnly, true)
    assert.equal(list.timeoutMs, 30_000)
    assert.equal(create.requiresApproval, true)
    assert.equal(create.readOnly, false)
    assert.equal(create.timeoutMs, 30_000)
    assert.equal(remove.requiresApproval, true)
    assert.equal(remove.validate({ event_id: EVENT_ID }), true)
    assert.equal(remove.validate({ event_id: '??' }), false)
  } finally {
    unregister.forEach((removeTool) => removeTool())
  }
})

test('Calendar creation asks for missing time and timezone instead of guessing', () => {
  const intent = parseCalendarRequest('Create meeting SkinSnap review tomorrow', {
    now: new Date('2026-11-01T10:00:00.000Z'),
    timezone: 'UTC',
  })
  assert.deepEqual(intent.clarificationQuestions, [
    'What time tomorrow?',
    'What timezone should I use?',
  ])
  assert.equal(intent.start, null)
})

test('Calendar creation asks for attendee email and converts the requested timezone', () => {
  const missingEmail = parseCalendarRequest('Create meeting SkinSnap review on Fri Nov 27 2026 10am Africa/Lagos, invite John', {
    now: new Date('2026-11-01T10:00:00.000Z'),
  })
  assert.deepEqual(missingEmail.clarificationQuestions, ["What is John's email?"])

  const valid = parseCalendarRequest('Create meeting SkinSnap review on Fri Nov 27 2026 10am Africa/Lagos, invite john@example.com', {
    now: new Date('2026-11-01T10:00:00.000Z'),
  })
  assert.deepEqual(valid.clarificationQuestions, [])
  assert.equal(valid.start, '2026-11-27T09:00:00.000Z')
  assert.deepEqual(valid.attendees, ['john@example.com'])
})

test('Calendar event listing returns only the approved safe fields', async () => {
  const database = createDatabase()
  let call
  const result = await listCalendarEvents({
    userId: USER_ID,
    input: { max_results: 10 },
    database,
    callImpl: async (request) => {
      call = request
      return {
        structuredContent: {
          events: [{
            id: EVENT_ID,
            summary: 'SkinSnap review',
            start: { dateTime: '2026-11-27T09:00:00Z' },
            end: { dateTime: '2026-11-27T10:00:00Z' },
            attendees: [{ email: 'john@example.com', responseStatus: 'accepted' }, { email: 'not-an-email' }],
            location: 'Lagos',
            description: 'private description must not be returned',
            accessToken: 'secret-value',
          }],
        },
      }
    },
  })

  assert.equal(call.toolName, 'google_calendar_list_events')
  assert.deepEqual(result.events, [{
    event_id: EVENT_ID,
    title: 'SkinSnap review',
    start: '2026-11-27T09:00:00Z',
    end: '2026-11-27T10:00:00Z',
    attendees: [{ email: 'john@example.com' }],
    location: 'Lagos',
  }])
  assert.doesNotMatch(JSON.stringify(result), /private description|secret-value|responseStatus/)
})

test('Calendar event creation requires Pipedream confirmation and blocks five-minute duplicates', async () => {
  const database = createDatabase()
  let calls = 0
  const input = {
    title: 'SkinSnap review',
    start: '2026-11-27T09:00:00.000Z',
    end: '2026-11-27T10:00:00.000Z',
    timezone: 'Africa/Lagos',
    attendees: ['john@example.com'],
  }
  const result = await createCalendarEvent({
    userId: USER_ID,
    input,
    database,
    callImpl: async ({ toolName }) => {
      calls += 1
      assert.equal(toolName, 'google_calendar_create_event')
      return { structuredContent: { event: { id: EVENT_ID } } }
    },
  })
  assert.equal(result.confirmed, true)
  assert.equal(result.event_id, EVENT_ID)

  await assert.rejects(createCalendarEvent({
    userId: USER_ID,
    input,
    database,
    callImpl: async () => {
      calls += 1
      return { structuredContent: { event: { id: 'duplicate-event' } } }
    },
  }), /Already created, not creating duplicate/)
  assert.equal(calls, 1)
})

test('Calendar create does not reserve a duplicate when the remote schema is incompatible', async () => {
  const tools = calendarTools().map((tool) => tool.name === 'google_calendar_create_event'
    ? { ...tool, inputSchema: { type: 'object', properties: { calendar_id: { type: 'string' } }, required: ['calendar_id'] } }
    : tool)
  const database = createDatabase(tools)
  await assert.rejects(createCalendarEvent({
    userId: USER_ID,
    input: {
      title: 'SkinSnap review',
      start: '2026-11-27T09:00:00.000Z',
      end: '2026-11-27T10:00:00.000Z',
      timezone: 'Africa/Lagos',
    },
    database,
    callImpl: async () => assert.fail('must not call an incompatible MCP tool'),
  }), /requires additional fields/)
  assert.equal(database.duplicates.size, 0)
})

test('Calendar delete requires a confirmed response before reporting success', async () => {
  const database = createDatabase()
  await assert.rejects(deleteCalendarEvent({
    userId: USER_ID,
    input: { event_id: EVENT_ID },
    database,
    callImpl: async () => ({ structuredContent: {} }),
  }), /did not confirm the Google Calendar deletion/)
  await assert.rejects(deleteCalendarEvent({
    userId: USER_ID,
    input: { event_id: EVENT_ID },
    database,
    callImpl: async () => ({
      structuredContent: { success: true, action: 'delete', message: 'No event was deleted.' },
    }),
  }), /did not confirm the Google Calendar deletion/)

  const result = await deleteCalendarEvent({
    userId: USER_ID,
    input: { event_id: EVENT_ID },
    database,
    callImpl: async () => ({ content: [{ type: 'text', text: 'Event deleted successfully.' }] }),
  })
  assert.deepEqual(result, { deleted: true, event_id: EVENT_ID, provider: 'Pipedream' })
})
