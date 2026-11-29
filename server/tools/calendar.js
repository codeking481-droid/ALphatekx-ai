import { google } from 'googleapis'
import { decryptCredential } from '../integrations/credential-vault.js'
import { createGoogleApiClient } from '../google/oauth.js'
import { callMcpTool } from '../mcp/client.js'
import { validateJsonSchema } from './schema-validation.js'
import { blockRecentCalendarDuplicate, recordCalendarCreate } from './calendar-duplicate.js'
import { registerTool } from './registry.js'

const MAX_RESULTS = 50
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const EVENT_ID_PATTERN = /^[A-Za-z0-9._:@-]{3,256}$/

export function parseCalendarRequest(message, {
  context = {},
  timezone = 'UTC',
  now = new Date(),
} = {}) {
  if (typeof message !== 'string' || !message.trim()) return null
  const continuation = isCalendarClarification(context)
  const source = continuation
    ? `${context.pendingQuestion.previousUserMessage}\n${message}`
    : message
  const action = detectCalendarAction(source, continuation)
  if (!action) return null

  if (action === 'list') {
    const range = parseCalendarListRange(source, timezone, now)
    return { action, ...range, timezone }
  }
  if (action === 'delete') {
    const eventId = extractEventId(message) ||
      (continuation ? extractEventId(context.pendingQuestion.previousUserMessage) : null)
    return {
      action,
      eventId,
      clarificationQuestions: eventId ? [] : ['What is the event ID? I will not guess which event to delete.'],
    }
  }

  const requestedTimezone = extractTimezone(source)
  const zone = requestedTimezone && isValidTimezone(requestedTimezone)
    ? requestedTimezone
    : null
  const localTimezone = zone || (isValidTimezone(timezone) ? timezone : null)
  const date = parseCalendarDate(source, localTimezone, now)
  const times = parseClockTimes(source)
  const emails = extractEmails(source)
  const invitees = extractInviteeNames(source)
  const questions = []

  if (!date) questions.push('What date should I schedule the meeting for?')
  if (!times.length) {
    questions.push(/\btomorrow\b/i.test(source) ? 'What time tomorrow?' : 'What time should I schedule it for?')
  }
  if (!zone) questions.push('What timezone should I use?')
  const missingInvitees = invitees.filter((name) =>
    !emails.some((email) => email.toLowerCase().includes(name.toLowerCase())))
  if (missingInvitees.length) {
    questions.push(missingInvitees.length === 1
      ? `What is ${missingInvitees[0]}'s email?`
      : `What are ${missingInvitees.join(' and ')}'s email addresses?`)
  }

  if (requestedTimezone && !zone) {
    questions.push('Please provide a valid IANA timezone, such as Africa/Lagos.')
  }

  let start = null
  let end = null
  if (!questions.length) {
    try {
      start = localDateTimeToUtc(date, times[0], zone).toISOString()
      end = times[1]
        ? localDateTimeToUtc(date, times[1], zone).toISOString()
        : new Date(Date.parse(start) + parseDurationMinutes(source) * 60_000).toISOString()
      if (Date.parse(end) <= Date.parse(start)) {
        questions.push('The meeting end time must be after its start time. What end time should I use?')
      }
    } catch {
      questions.push('That local time is invalid for the requested timezone. What valid time should I use?')
    }
  }

  return {
    action,
    timezone: zone,
    start,
    end,
    attendees: emails,
    eventId: null,
    clarificationQuestions: questions,
  }
}

function isCalendarClarification(context) {
  const pending = context?.pendingQuestion
  return Boolean(pending &&
    /(?:time|timezone|email|date|event id)/i.test(pending.question || '') &&
    /\b(?:create|schedule|book|meeting|calendar|event)\b/i.test(pending.previousUserMessage || ''))
}

function detectCalendarAction(text, continuation) {
  const calendarTarget = /\b(?:calendar|meeting|meetings|event|events)\b/i.test(text)
  if (!calendarTarget) return null
  if (/\b(?:delete|remove|cancel)\b/i.test(text)) return 'delete'
  if (/\b(?:create|schedule|book|add)\b/i.test(text)) return 'create'
  if (/\b(?:list|show|read|view|check|find|search|what|do i have)\b/i.test(text)) return 'list'
  return continuation ? 'create' : null
}

function extractTimezone(text) {
  const candidates = text.match(/\b(?:[A-Za-z_+-]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?|UTC|GMT)\b/g) || []
  return candidates.find((candidate) => isValidTimezone(candidate)) || candidates.at(-1) || null
}

function isValidTimezone(value) {
  if (typeof value !== 'string' || value.length > 100) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function parseCalendarDate(text, timezone, now) {
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text)
  if (iso) return validDateParts(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  if (!timezone) return null
  const current = zonedParts(now, timezone)
  if (/\btoday\b/i.test(text)) return { year: current.year, month: current.month, day: current.day }
  if (/\btomorrow\b/i.test(text)) return addDays(current, 1)
  const inDays = /\bin\s+(\d+)\s+days?\b/i.exec(text)
  if (inDays) return addDays(current, Number(inDays[1]))

  const monthDate = /\b(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})(?:,?\s+(20\d{2}))?\b/i.exec(text)
  if (monthDate) {
    const month = MONTHS.findIndex((value) => value.slice(0, 3).toLowerCase() === monthDate[2].toLowerCase()) + 1
    const date = validDateParts(Number(monthDate[4] || current.year), month, Number(monthDate[3]))
    if (!date) return null
    if (monthDate[1]) {
      const expectedDay = WEEKDAYS.findIndex((day) => day.slice(0, 3).toLowerCase() === monthDate[1].toLowerCase())
      if (new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() !== expectedDay) return null
    }
    return date
  }

  const nextWeekday = /\b(?:next|this)\s+(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/i.exec(text)
  if (nextWeekday) {
    const weekday = WEEKDAYS.findIndex((day) => day.toLowerCase() === nextWeekday[1].toLowerCase())
    const currentDate = new Date(Date.UTC(current.year, current.month - 1, current.day))
    let offset = (weekday - currentDate.getUTCDay() + 7) % 7
    if (/^next$/i.test(nextWeekday[0].split(/\s+/)[0]) && offset === 0) offset = 7
    if (/^next$/i.test(nextWeekday[0].split(/\s+/)[0]) && offset > 0) offset += 7
    return addDays(current, offset)
  }
  return null
}

function validDateParts(year, month, day) {
  const value = new Date(Date.UTC(year, month - 1, day))
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null
  return { year, month, day }
}

function addDays(parts, count) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + count))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

function parseClockTimes(text) {
  const results = []
  const twelveHour = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi
  for (const match of text.matchAll(twelveHour)) {
    let hour = Number(match[1]) % 12
    if (match[3].toLowerCase() === 'pm') hour += 12
    const minute = Number(match[2] || 0)
    if (minute < 60) results.push({ hour, minute })
  }
  if (results.length) return results.slice(0, 2)
  const twentyFourHour = /\b(?:at|from|to)\s*(\d{1,2}):([0-5]\d)\b/gi
  for (const match of text.matchAll(twentyFourHour)) {
    const hour = Number(match[1])
    if (hour < 24) results.push({ hour, minute: Number(match[2]) })
  }
  return results.slice(0, 2)
}

function parseDurationMinutes(text) {
  const duration = /\bfor\s+(\d+)\s*(minutes?|hours?)\b/i.exec(text)
  if (!duration) return 60
  return Number(duration[1]) * (duration[2].toLowerCase().startsWith('hour') ? 60 : 1)
}

function extractEmails(text) {
  return [...new Set((text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])
    .filter((email) => EMAIL_PATTERN.test(email)))]
}

function extractInviteeNames(text) {
  const invite = /\binvite\s+(.+?)(?:\s+(?:at|for|on|to)\b|$)/i.exec(text)
  if (!invite) return []
  const names = invite[1].replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '')
    .match(/\b[A-Z][a-z'-]{1,30}\b/g) || []
  return [...new Set(names.filter((name) => !/^(?:me|the|team|attendees|guests)$/i.test(name)))].slice(0, 5)
}

function extractEventId(text) {
  const match = /\b(?:event[_\s-]?id|event)\s*[:#=]?\s*([A-Za-z0-9._:@-]{3,256})/i.exec(text)
  return match && EVENT_ID_PATTERN.test(match[1]) ? match[1] : null
}

function parseCalendarListRange(text, timezone, now) {
  if (!/\b(?:today|tomorrow|this week|next week)\b/i.test(text)) return {}
  if (!isValidTimezone(timezone)) return {}
  const parts = parseCalendarDate(text, timezone, now)
  if (!parts) return {}
  const start = localDateTimeToUtc(parts, { hour: 0, minute: 0 }, timezone)
  let endParts = addDays(parts, 1)
  if (/\bthis week\b/i.test(text)) {
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
    endParts = addDays(parts, 7 - weekday || 7)
  } else if (/\bnext week\b/i.test(text)) {
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
    const daysUntilMonday = (8 - weekday) % 7 || 7
    endParts = addDays(parts, daysUntilMonday + 7)
  }
  const end = localDateTimeToUtc(endParts, { hour: 0, minute: 0 }, timezone)
  return { time_min: start.toISOString(), time_max: end.toISOString() }
}

function zonedParts(date, timezone) {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(values
    .filter(({ type }) => type !== 'literal')
    .map(({ type, value }) => [type, Number(value)]))
}

function localDateTimeToUtc(date, time, timezone) {
  const target = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, 0)
  let estimate = target
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(estimate), timezone)
    const actualUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second)
    const correction = target - actualUtc
    if (!correction) break
    estimate += correction
  }
  const resolved = new Date(estimate)
  const actual = zonedParts(resolved, timezone)
  if (actual.year !== date.year || actual.month !== date.month || actual.day !== date.day ||
    actual.hour !== time.hour || actual.minute !== time.minute) {
    throw new Error('Local time does not exist in the requested timezone.')
  }
  return resolved
}

export function registerCalendarTools() {
  return [
    registerTool({
      id: 'calendar_list',
      name: 'List Google Calendar events',
      connector: 'google-calendar',
      description: 'List events from the enabled Pipedream Google Calendar tool. Returns event titles, times, attendees, location, and event IDs only.',
      inputSchema: {
        type: 'object',
        properties: {
          time_min: { type: 'string', maxLength: 100 },
          time_max: { type: 'string', maxLength: 100 },
          max_results: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, default: 10 },
        },
        additionalProperties: false,
      },
      permissions: ['tool:read'],
      readOnly: true,
      requiresApproval: false,
      retrySafe: true,
      timeoutMs: 30_000,
      validate: validateCalendarListInput,
      normalizeInput: normalizeCalendarListInput,
      execute: async ({ userId, input, database, signal }) =>
        listCalendarEvents({ userId, input, database, signal }),
      verifyResult: (result) => Boolean(result && Array.isArray(result.events)),
    }),
    registerTool({
      id: 'calendar_create',
      name: 'Create Google Calendar event',
      connector: 'google-calendar',
      description: 'Create a Google Calendar event only after explicit approval in Approvals.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          start: { type: 'string', minLength: 20, maxLength: 100 },
          end: { type: 'string', minLength: 20, maxLength: 100 },
          description: { type: 'string', maxLength: 5000 },
          attendees: { type: 'array', items: { type: 'string', minLength: 3, maxLength: 254 } },
          location: { type: 'string', maxLength: 500 },
          timezone: { type: 'string', minLength: 1, maxLength: 100 },
        },
        required: ['title', 'start', 'end', 'timezone'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      readOnly: false,
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 30_000,
      validate: validateCalendarCreateInput,
      normalizeInput: normalizeCalendarCreateInput,
      describeAction: (input) =>
        `Create Google Calendar event:\n\n${input.title}\n${input.start} – ${input.end}\nTimezone: ${input.timezone}${input.location ? `\nLocation: ${input.location}` : ''}${input.attendees?.length ? `\nAttendees: ${input.attendees.join(', ')}` : ''}${input.description ? `\n\n${input.description}` : ''}`,
      auditDetails: (input) => ({
        title: input.title,
        start: input.start,
        end: input.end,
        timezone: input.timezone,
        attendee_count: input.attendees?.length || 0,
      }),
      execute: async ({ userId, input, database, signal }) =>
        createCalendarEvent({ userId, input, database, signal }),
      verifyResult: (result) => result?.confirmed === true && typeof result.event_id === 'string',
    }),
    registerTool({
      id: 'calendar_delete',
      name: 'Delete Google Calendar event',
      connector: 'google-calendar',
      description: 'Delete a Google Calendar event only after explicit approval in Approvals.',
      inputSchema: {
        type: 'object',
        properties: {
          event_id: { type: 'string', minLength: 3, maxLength: 256 },
        },
        required: ['event_id'],
        additionalProperties: false,
      },
      permissions: ['tool:approved'],
      readOnly: false,
      requiresApproval: true,
      retrySafe: false,
      timeoutMs: 30_000,
      validate: (input) => Boolean(input && EVENT_ID_PATTERN.test(input.event_id || '')),
      normalizeInput: normalizeCalendarDeleteInput,
      describeAction: (input) => `Delete Google Calendar event ${input.event_id}`,
      auditDetails: (input) => ({ event_id: input.event_id }),
      execute: async ({ userId, input, database, signal }) =>
        deleteCalendarEvent({ userId, input, database, signal }),
      verifyResult: (result) => result?.deleted === true && result.event_id,
    }),
  ]
}

function validateCalendarListInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const validBound = (value) => value === undefined || isIsoDateTime(value)
  return validBound(input.time_min) && validBound(input.time_max) &&
    (input.time_min === undefined || input.time_max === undefined || Date.parse(input.time_min) < Date.parse(input.time_max)) &&
    (input.max_results === undefined || (Number.isInteger(input.max_results) && input.max_results >= 1 && input.max_results <= MAX_RESULTS))
}

function validateCalendarCreateInput(input) {
  return Boolean(input && typeof input === 'object' && !Array.isArray(input) &&
    typeof input.title === 'string' && input.title.trim().length > 0 && input.title.length <= 200 &&
    isIsoDateTime(input.start) && isIsoDateTime(input.end) && Date.parse(input.end) > Date.parse(input.start) &&
    isValidTimezone(input.timezone) &&
    (input.description === undefined || (typeof input.description === 'string' && input.description.length <= 5000)) &&
    (input.location === undefined || (typeof input.location === 'string' && input.location.length <= 500)) &&
    (input.attendees === undefined || (Array.isArray(input.attendees) && input.attendees.length <= 50 &&
      input.attendees.every((email) => typeof email === 'string' && email.length <= 254 && EMAIL_PATTERN.test(email)))))
}

function isIsoDateTime(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
}

function normalizeCalendarListInput(input = {}, context = {}) {
  const intent = context.calendarIntent
  return {
    ...(input.time_min ? { time_min: input.time_min } : {}),
    ...(input.time_max ? { time_max: input.time_max } : {}),
    ...(intent?.time_min ? { time_min: intent.time_min } : {}),
    ...(intent?.time_max ? { time_max: intent.time_max } : {}),
    max_results: input.max_results || 10,
  }
}

function normalizeCalendarCreateInput(input = {}, context = {}) {
  const intent = context.calendarIntent || {}
  const normalized = { ...input }
  delete normalized.spreadsheet_id
  if (intent.start) normalized.start = intent.start
  if (intent.end) normalized.end = intent.end
  if (intent.timezone) normalized.timezone = intent.timezone
  if (intent.attendees) normalized.attendees = intent.attendees
  else delete normalized.attendees
  return normalized
}

function normalizeCalendarDeleteInput(input = {}, context = {}) {
  const normalized = { ...input }
  if (context.calendarIntent?.eventId) normalized.event_id = context.calendarIntent.eventId
  return normalized
}

export async function listCalendarEvents({
  userId,
  input,
  database,
  signal,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  const normalized = { ...input, max_results: input?.max_results || 10 }
  const calendar = await createGoogleApiClient({
    userId, service: 'calendar', database, env, googleClient, now,
  })
  if (calendar) {
    try {
      const response = await calendar.events.list({
        calendarId: 'primary',
        ...(normalized.time_min ? { timeMin: normalized.time_min } : {}),
        ...(normalized.time_max ? { timeMax: normalized.time_max } : {}),
        maxResults: normalized.max_results,
        singleEvents: true,
        orderBy: 'startTime',
      })
      const events = normalizeCalendarEvents({ structuredContent: response?.data?.items || [] }, normalized.max_results)
      if (!events) throw new Error('Google returned no event data.')
      return { events }
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Google Calendar list failed via Google OAuth. Next step: check the Calendar connection and permissions in Connections.')
    }
  }
  const { server, tool } = await findPipedreamCalendar({ userId, database, action: 'list' })
  const response = await callCalendarTool({
    server, tool, input: mapCalendarInput(tool, normalized, 'list'), callImpl, signal, action: 'list',
  })
  const events = normalizeCalendarEvents(response, normalized.max_results)
  if (!events) {
    throw new Error('Google Calendar list failed: Pipedream returned no event data. Next step: check the enabled Calendar list tool.')
  }
  return { events }
}

export async function createCalendarEvent({
  userId,
  input,
  database,
  signal,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  if (!validateCalendarCreateInput(input)) {
    throw new Error('Calendar creation requires a title, exact start/end times, and a valid timezone. No event was created.')
  }
  const calendar = await createGoogleApiClient({
    userId, service: 'calendar', database, env, googleClient, now,
  })
  const pipedream = calendar
    ? null
    : await findPipedreamCalendar({ userId, database, action: 'create' })
  const toolInput = pipedream ? mapCalendarInput(pipedream.tool, input, 'create') : null
  const duplicate = await blockRecentCalendarDuplicate({
    userId,
    title: input.title,
    start: input.start,
    attendees: input.attendees || [],
    database,
  })
  if (duplicate.duplicate) {
    const message = duplicate.status === 'pending'
      ? 'A matching Calendar event is still processing or its result is uncertain. Check Calendar before retrying.'
      : 'Already created, not creating duplicate'
    throw Object.assign(new Error(message), { code: 'CALENDAR_DUPLICATE', uncertain: duplicate.status === 'pending' })
  }
  let eventId
  if (calendar) {
    try {
      const response = await calendar.events.insert({
        calendarId: 'primary',
        requestBody: {
          summary: input.title,
          start: { dateTime: input.start, timeZone: input.timezone },
          end: { dateTime: input.end, timeZone: input.timezone },
          ...(input.description ? { description: input.description } : {}),
          ...(input.location ? { location: input.location } : {}),
          ...(input.attendees?.length ? { attendees: input.attendees.map((email) => ({ email })) } : {}),
        },
      }, { retry: false })
      eventId = response?.data?.id
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Google Calendar create failed via Google OAuth. Next step: check the Calendar connection and event details.')
    }
  } else {
    const response = await callCalendarTool({
      server: pipedream.server,
      tool: pipedream.tool,
      input: toolInput,
      callImpl,
      signal,
      action: 'create',
    })
    eventId = findEventId(response)
  }
  if (!eventId) {
    throw Object.assign(new Error('Google Calendar did not return an event ID. Check Calendar before retrying.'), {
      code: 'CALENDAR_RESULT_UNCERTAIN',
      uncertain: true,
    })
  }
  await recordCalendarCreate({ userId, fingerprint: duplicate.fingerprint, database })
  return {
    confirmed: true,
    event_id: eventId,
    title: input.title,
    start: input.start,
    end: input.end,
    timezone: input.timezone,
    provider: calendar ? 'google-oauth' : 'Pipedream',
  }
}

export async function deleteCalendarEvent({
  userId,
  input,
  database,
  signal,
  callImpl = callMcpTool,
  googleClient = google,
  env = process.env,
  now = Date.now,
}) {
  if (!EVENT_ID_PATTERN.test(input?.event_id || '')) {
    throw new Error('A verified Calendar event ID is required. No event was deleted.')
  }
  const calendar = await createGoogleApiClient({
    userId, service: 'calendar', database, env, googleClient, now,
  })
  if (calendar) {
    try {
      const response = await calendar.events.delete(
        { calendarId: 'primary', eventId: input.event_id },
        { retry: false },
      )
      if (response?.status !== 204) throw new Error('Google did not confirm the event deletion.')
    } catch (error) {
      if (error?.code === 'GOOGLE_RECONNECT_REQUIRED') throw error
      throw new Error('Google Calendar delete failed via Google OAuth. Next step: check the Calendar connection and event ID.')
    }
    return { deleted: true, event_id: input.event_id, provider: 'google-oauth' }
  }
  const pipedream = await findPipedreamCalendar({ userId, database, action: 'delete' })
  const response = await callCalendarTool({
    server: pipedream.server,
    tool: pipedream.tool,
    input: mapCalendarInput(pipedream.tool, input, 'delete'),
    callImpl,
    signal,
    action: 'delete',
  })
  if (!confirmsCalendarDeletion(response, input.event_id)) {
    throw new Error('Pipedream did not confirm the Google Calendar deletion. Check Calendar before retrying.')
  }
  return { deleted: true, event_id: input.event_id, provider: 'Pipedream' }
}

async function findPipedreamCalendar({ userId, database, action }) {
  if (!database?.query) {
    throw new Error('Connect Calendar in Connections > Pipedream and enable its Calendar tools. No event was changed.')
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
      /\b(?:google[\s_.-]*calendar|calendar)\b/i.test(`${item.name} ${item.description || ''}`) &&
        (action === 'list' ? item.requiresApproval === false : item.requiresApproval === true) &&
      (action === 'list'
        ? /\b(?:list|search|find|get|read|view|fetch)\b/i.test(`${item.name} ${item.description || ''}`)
        : action === 'create'
          ? /\b(?:create|add|insert|book|schedule)\b/i.test(`${item.name} ${item.description || ''}`)
          : /\b(?:delete|remove|cancel)\b/i.test(`${item.name} ${item.description || ''}`)))
    if (tool) return { server, tool }
  }
  throw new Error('Connect Calendar in Connections > Pipedream and enable the matching Calendar tool. No event was changed.')
}

function mapCalendarInput(tool, input, action) {
  const properties = tool.inputSchema?.properties || {}
  const mapped = {}
  const fields = action === 'list'
    ? [
        ['time_min', ['time_min', 'timeMin', 'start_time', 'startTime']],
        ['time_max', ['time_max', 'timeMax', 'end_time', 'endTime']],
        ['max_results', ['max_results', 'maxResults', 'limit']],
      ]
    : action === 'create'
      ? [
          ['title', ['title', 'summary', 'name']],
          ['start', ['start', 'start_time', 'startTime', 'start_date_time', 'startDateTime']],
          ['end', ['end', 'end_time', 'endTime', 'end_date_time', 'endDateTime']],
          ['description', ['description', 'details']],
          ['attendees', ['attendees', 'guests']],
          ['location', ['location']],
          ['timezone', ['timezone', 'time_zone', 'timeZone']],
        ]
      : [['event_id', ['event_id', 'eventId', 'id']]]

  for (const [source, candidates] of fields) {
    if (input[source] === undefined) continue
    const key = candidates.find((candidate) => Object.hasOwn(properties, candidate)) ||
      (Object.keys(properties).length ? null : source)
    if (!key) continue
    const property = properties[key]
    if (action === 'create' && (source === 'start' || source === 'end') && property?.type === 'object') {
      mapped[key] = { dateTime: input[source], timeZone: input.timezone }
    } else if (source === 'attendees' && property?.items?.type === 'object') {
      mapped[key] = (input.attendees || []).map((email) => ({ email }))
    } else {
      mapped[key] = input[source]
    }
  }

  const missingRequired = (tool.inputSchema?.required || []).filter((key) => !Object.hasOwn(mapped, key))
  if (missingRequired.length) {
    throw new Error(`The connected Pipedream Calendar tool requires additional fields (${missingRequired.join(', ')}). Next step: configure that tool with supported defaults before using it.`)
  }
  if (Object.keys(properties).length && validateJsonSchema(tool.inputSchema, mapped).length) {
    throw new Error('The connected Pipedream Calendar tool has an incompatible input schema. Next step: refresh its tools in Connections.')
  }
  return mapped
}

async function callCalendarTool({ server, tool, input, callImpl, signal, action }) {
  try {
    const response = await callImpl({
      url: server.url,
      apiKey: server.apiKey,
      headers: server.headers,
      toolName: tool.name,
      input,
      signal,
    })
    if (!response || typeof response !== 'object' || response.isError === true) {
      throw new Error('Pipedream did not confirm the Google Calendar action.')
    }
    return response
  } catch (error) {
    throw new Error(`Google Calendar ${action} failed via Pipedream. Next step: check the Pipedream connection, enable the matching Calendar tool, and confirm calendar access.`, { cause: error })
  }
}

function normalizeCalendarEvents(response, maxResults) {
  const payload = findCalendarPayload(response)
  const source = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.events)
      ? payload.events
      : payload && Array.isArray(payload.items)
        ? payload.items
        : null
  if (!source) return null
  return source.slice(0, Math.min(maxResults, MAX_RESULTS)).map((event) => ({
    event_id: String(event.id || event.event_id || event.eventId || ''),
    title: String(event.title || event.summary || ''),
    start: event.start?.dateTime || event.start?.date || event.start || '',
    end: event.end?.dateTime || event.end?.date || event.end || '',
    attendees: (Array.isArray(event.attendees) ? event.attendees : [])
      .slice(0, 50)
      .map((attendee) => typeof attendee === 'string'
        ? (EMAIL_PATTERN.test(attendee) ? { email: attendee.slice(0, 254) } : null)
        : attendee.displayName || attendee.name || (typeof attendee.email === 'string' && EMAIL_PATTERN.test(attendee.email))
          ? {
              ...(attendee.displayName || attendee.name ? { name: String(attendee.displayName || attendee.name).slice(0, 200) } : {}),
              ...(typeof attendee.email === 'string' && EMAIL_PATTERN.test(attendee.email)
                ? { email: attendee.email.slice(0, 254) }
                : {}),
            }
          : null)
      .filter(Boolean),
    location: String(event.location || '').slice(0, 500),
  }))
}

function findCalendarPayload(value, depth = 0) {
  if (value === null || depth > 5) return null
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item?.type === 'text' && typeof item.text === 'string') {
        try {
          const parsed = JSON.parse(item.text)
          const result = findCalendarPayload(parsed, depth + 1)
          if (result !== null) return result
        } catch {
          continue
        }
      }
    }
    return value.some((item) => item?.type === 'text') ? null : value
  }
  if (typeof value !== 'object') return null
  if (Array.isArray(value.events) || Array.isArray(value.items)) return value
  if (value.event && typeof value.event === 'object') return value
  if (typeof (value.id || value.event_id || value.eventId) === 'string') return value
  if (Array.isArray(value.content)) {
    const result = findCalendarPayload(value.content, depth + 1)
    if (result !== null) return result
  }
  for (const key of ['structuredContent', 'data', 'result']) {
    const result = findCalendarPayload(value[key], depth + 1)
    if (result !== null) return result
  }
  return null
}

function findEventId(response) {
  const payload = findCalendarPayload(response)
  if (!payload || Array.isArray(payload)) return null
  const event = payload.event || payload
  const id = event.id || event.event_id || event.eventId
  return typeof id === 'string' && id ? id : null
}

function confirmsCalendarDeletion(value, eventId, depth = 0) {
  if (value === null || value === undefined || depth > 5) return false
  if (typeof value === 'string') {
    return /^(?:(?:success(?:fully)?)[\s:,-]*)?(?:(?:the\s+)?(?:calendar\s+)?event\s+(?:was\s+)?)?(?:deleted|removed|cancelled)(?:\s+successfully)?[.!]?\s*$/i.test(value)
  }
  if (Array.isArray(value)) {
    return value.some((item) => confirmsCalendarDeletion(item, eventId, depth + 1))
  }
  if (typeof value !== 'object' || value.isError === true) return false
  if (value.type === 'text' && typeof value.text === 'string') {
    try {
      if (confirmsCalendarDeletion(JSON.parse(value.text), eventId, depth + 1)) return true
    } catch {
      return confirmsCalendarDeletion(value.text, eventId, depth + 1)
    }
  }
  const returnedId = value.event_id || value.eventId || value.id
  const status = `${value.status || ''} ${value.action || ''} ${value.message || ''}`
  if (/\b(?:fail(?:ed|ure)?|error|unable|cannot|could not|not found|was not|no event)\b/i.test(status)) return false
  if (value.deleted === true || value.success === true && /\b(?:delete|remove|cancel)/i.test(status)) return true
  if (returnedId === eventId && /\b(?:deleted|removed|cancelled)\b/i.test(status)) return true
  return ['content', 'structuredContent', 'data', 'result'].some((key) =>
    confirmsCalendarDeletion(value[key], eventId, depth + 1))
}
