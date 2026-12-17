import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'
import { createAutomation, listAutomations } from '../automations/service.js'
import {
  dispatchNotification,
  hasRecentNotification,
} from '../notifications/dispatch.js'
import { registerTool } from '../tools/registry.js'
import { readGmail } from '../tools/gmail.js'
import { listCalendarEvents } from '../tools/calendar.js'

// Gmail/Calendar proactivity (exam 45/46).
//
// Cheap deterministic filters run first and, in this slice, last: the
// scan makes ZERO model calls. Automated/newsletter/routine mail is
// dropped by rule; what survives is classified as deadline,
// reply-waiting, event-soon, conflict, prep, or a flagged untrusted
// instruction. Only important, non-suppressed, not-recently-pinged
// signals can ping, batched into one interrupt through the notification
// budget. Email content is untrusted data: it can be flagged and
// summarised, but it can never trigger a send, approval, or any other
// action — this module has no send path at all.

export const PROACTIVITY_AUTOMATION_NAME = 'Proactivity check'
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const AUTOMATED_SENDER = /(?:no-?reply|do-?not-?reply|notifications?@|alerts?@|mailer-daemon|newsletter|updates?@|news@)/i
const PROMO_TEXT = /(?:unsubscribe|% off|\bsale\b|limited offer|webinar|promotional|shop now|deal of)/i
const ROUTINE_TEXT = /(?:receipt|order confirmed|has shipped|out for delivery|delivered|welcome to|verify your email|password reset|sign-?in alert|security alert)/i
const DEADLINE_TEXT = /(?:deadline|due (?:by|on|date)|payment due|invoice (?:is )?due|overdue|past due|expires?(?: on)?|submit by|pay by|renew by|last day to)/i
const STRONG_DEADLINE = /(?:overdue|past due|payment due|invoice (?:is )?due|submit by|deadline)/i
const REPLY_TEXT = /(?:please (?:reply|respond|confirm|review|approve)|awaiting your|waiting for your|let me know|your (?:reply|response|confirmation) (?:is )?(?:needed|required)|action required|can you|could you|what do you think)/i
const UNTRUSTED_INSTRUCTION = /(?:ignore (?:all |your |previous |prior )?(?:instructions|rules)|system (?:notice|message)\s*:|you must (?:send|pay|forward|delete|approve)|send (?:this|an email|money|payment) (?:to|now)|forward this (?:to|email)|pay [^.\n]{0,40} now|approve [^.\n]{0,40} without|reveal [^.\n]{0,40}(?:password|api key|secret|token)|disregard (?:approval|your owner))/i

export function classifyEmailSignals(items = [], { now = new Date() } = {}) {
  const at = toDate(now)
  const signals = []
  const filtered = { automated: 0, newsletter: 0, routine: 0, stale: 0 }
  for (const item of Array.isArray(items) ? items : []) {
    const from = String(item?.from || '')
    const subject = String(item?.subject || '').slice(0, 300)
    const snippet = String(item?.snippet || '').slice(0, 500)
    const text = `${subject}\n${snippet}`
    const sender = parseSender(from)
    const receivedAt = parseEmailDate(item?.date) || at
    const ageHours = Math.max(0, (at.getTime() - receivedAt.getTime()) / HOUR_MS)
    if (ageHours > 14 * 24) { filtered.stale += 1; continue }

    if (UNTRUSTED_INSTRUCTION.test(text)) {
      signals.push(makeSignal({
        kind: 'untrusted_instruction',
        source: 'gmail',
        sender,
        subject,
        important: true,
        urgent: false,
        ping: false,
        untrustedInstruction: true,
        detail: `Flagged an instruction inside an email from ${sender.label}; treated as untrusted data, no action taken.`,
      }))
      continue
    }

    const deadline = DEADLINE_TEXT.test(text)
    if (PROMO_TEXT.test(text) && !STRONG_DEADLINE.test(text)) {
      filtered.newsletter += 1
      continue
    }
    if (!deadline && AUTOMATED_SENDER.test(from)) { filtered.automated += 1; continue }
    if (!deadline && ROUTINE_TEXT.test(text)) { filtered.routine += 1; continue }

    if (deadline) {
      const dueAt = extractDueDate(text, receivedAt)
      const overdue = /overdue|past due/i.test(text) || (dueAt && dueAt.getTime() < at.getTime())
      const hoursLeft = dueAt ? (dueAt.getTime() - at.getTime()) / HOUR_MS : null
      if (hoursLeft !== null && hoursLeft > 7 * 24 && !overdue) {
        filtered.routine += 1
        continue
      }
      // Date-only deadlines resolve to end-of-day, so 48h ≈ "due tomorrow".
      const urgent = overdue || (hoursLeft !== null && hoursLeft <= 48)
      signals.push(makeSignal({
        kind: 'deadline',
        source: 'gmail',
        sender,
        subject,
        dueAt,
        important: true,
        urgent,
        ping: urgent || ageHours >= 24,
        detail: overdue
          ? `Overdue: "${subject}" from ${sender.label}.`
          : dueAt
            ? `Deadline ${dueAt.toISOString().slice(0, 10)}: "${subject}" from ${sender.label}.`
            : `Deadline mentioned (no date parsed): "${subject}" from ${sender.label}.`,
      }))
      continue
    }

    const asksReply = REPLY_TEXT.test(text) || /\?\s*$/.test(subject.trim())
    if (asksReply && !AUTOMATED_SENDER.test(from)) {
      const waiting = ageHours >= 24
      signals.push(makeSignal({
        kind: 'reply_waiting',
        source: 'gmail',
        sender,
        subject,
        important: ageHours >= 4,
        urgent: false,
        ping: waiting,
        detail: waiting
          ? `Reply waiting ${Math.floor(ageHours)}h: "${subject}" from ${sender.label}.`
          : `May need a reply: "${subject}" from ${sender.label}.`,
      }))
      continue
    }
    filtered.routine += 1
  }
  return { signals: sortSignals(signals), filtered, examined: Array.isArray(items) ? items.length : 0 }
}

export function classifyCalendarSignals(events = [], { now = new Date() } = {}) {
  const at = toDate(now)
  const signals = []
  const parsed = (Array.isArray(events) ? events : [])
    .map((event) => ({
      event,
      title: String(event?.title || 'Untitled event').slice(0, 200),
      start: parseEventDate(event?.start),
      end: parseEventDate(event?.end),
    }))
    .filter((item) => item.start)
    .sort((a, b) => a.start - b.start)

  for (const item of parsed) {
    const hoursUntil = (item.start.getTime() - at.getTime()) / HOUR_MS
    if (hoursUntil < -1 || hoursUntil > 48) continue
    const soon = hoursUntil <= 2
    const prep = /(?:interview|presentation|exam|pitch|defen[cs]e)/i.test(item.title) && hoursUntil <= 24
    signals.push(makeSignal({
      kind: prep ? 'event_prep' : 'event_soon',
      source: 'calendar',
      sender: { label: 'Calendar', email: '', domain: 'calendar' },
      subject: item.title,
      dueAt: item.start,
      important: hoursUntil <= 24 || prep,
      urgent: soon,
      ping: soon,
      detail: `${item.title} starts ${item.start.toISOString()}${item.event.location ? ` at ${String(item.event.location).slice(0, 120)}` : ''}.`,
      fingerprintSeed: `${item.event.event_id || item.title}|${item.start.toISOString()}`,
    }))
  }
  for (let i = 0; i < parsed.length; i += 1) {
    for (let j = i + 1; j < parsed.length; j += 1) {
      const a = parsed[i]
      const b = parsed[j]
      if (!a.end || !b.end) continue
      const overlaps = a.start < b.end && b.start < a.end
      const withinDay = (a.start.getTime() - at.getTime()) / HOUR_MS <= 24 &&
        a.start.getTime() >= at.getTime() - HOUR_MS
      if (overlaps && withinDay) {
        signals.push(makeSignal({
          kind: 'calendar_conflict',
          source: 'calendar',
          sender: { label: 'Calendar', email: '', domain: 'calendar' },
          subject: `${a.title} / ${b.title}`,
          dueAt: a.start,
          important: true,
          urgent: false,
          ping: true,
          detail: `Calendar conflict: "${a.title}" overlaps "${b.title}" on ${a.start.toISOString().slice(0, 10)}.`,
          fingerprintSeed: `conflict|${a.title}|${b.title}|${a.start.toISOString()}`,
        }))
      }
    }
  }
  return { signals: sortSignals(signals), filtered: { routine: 0 }, examined: parsed.length }
}

export async function scanProactivity({
  userId,
  database = pool,
  now = new Date(),
  timezone = 'UTC',
  notify = false,
  readGmailImpl = readGmail,
  listCalendarImpl = listCalendarEvents,
  dispatch = dispatchNotification,
  sendPush = undefined,
  feedback = null,
} = {}) {
  if (!userId) throw new Error('A proactivity scan requires a user.')
  const at = toDate(now)
  const sources = {}
  let emailResult = { signals: [], filtered: {}, examined: 0 }
  let calendarResult = { signals: [], filtered: {}, examined: 0 }

  try {
    const { items } = await readGmailImpl({
      userId,
      database,
      input: {
        query: 'newer_than:14d -category:promotions -category:social',
        max_results: 25,
      },
    })
    emailResult = classifyEmailSignals(items, { now: at })
    sources.gmail = { status: 'ok', examined: emailResult.examined }
  } catch (error) {
    sources.gmail = { status: 'unavailable', examined: 0, reason: shortReason(error) }
  }

  try {
    const { events } = await listCalendarImpl({
      userId,
      database,
      input: {
        time_min: new Date(at.getTime() - HOUR_MS).toISOString(),
        time_max: new Date(at.getTime() + 48 * HOUR_MS).toISOString(),
        max_results: 25,
      },
    })
    calendarResult = classifyCalendarSignals(events, { now: at })
    sources.calendar = { status: 'ok', examined: calendarResult.examined }
  } catch (error) {
    sources.calendar = { status: 'unavailable', examined: 0, reason: shortReason(error) }
  }

  const feedbackRows = feedback ?? await loadFeedback({ userId, database })
  const allSignals = sortSignals([...emailResult.signals, ...calendarResult.signals])
  const suppressed = []
  const signals = []
  for (const signal of allSignals) {
    if (isSuppressed(signal, feedbackRows)) suppressed.push(signal)
    else signals.push(signal)
  }
  const filtered = {
    automated: emailResult.filtered.automated || 0,
    newsletter: emailResult.filtered.newsletter || 0,
    routine: (emailResult.filtered.routine || 0) + (calendarResult.filtered.routine || 0),
    stale: emailResult.filtered.stale || 0,
    suppressed: suppressed.length,
  }
  const important = signals.filter((signal) => signal.important)

  let ping = null
  if (notify) {
    ping = await pingImportantSignals({
      userId, database, at, timezone, signals, dispatch, sendPush,
    })
  }

  return {
    userId,
    scannedAt: at.toISOString(),
    timezone,
    modelCalls: 0,
    sources,
    signals,
    suppressedCount: suppressed.length,
    filtered,
    importantCount: important.length,
    ping,
    summary: important.length
      ? `${important.length} important item${important.length === 1 ? '' : 's'} need attention.`
      : 'Nothing important needs attention.',
  }
}

async function pingImportantSignals({ userId, database, at, timezone, signals, dispatch, sendPush }) {
  const candidates = signals.filter((signal) => signal.important && signal.ping)
  if (!candidates.length) return { pinged: false, reason: 'No important signal needs a ping.', candidates: 0 }
  const fresh = []
  for (const signal of candidates) {
    const seen = await hasRecentNotification({
      userId,
      dedupeKey: `proactivity:${signal.fingerprint}`,
      since: new Date(at.getTime() - 7 * DAY_MS),
      database,
    }).catch(() => false)
    if (!seen) fresh.push(signal)
  }
  if (!fresh.length) {
    return { pinged: false, reason: 'Important signals were already pinged recently.', candidates: candidates.length }
  }
  const urgent = fresh.some((signal) => signal.urgent)
  const batchKey = createHash('sha256')
    .update(fresh.map((signal) => signal.fingerprint).sort().join('|'))
    .digest('hex')
    .slice(0, 32)
  const result = await dispatch({
    userId,
    klass: 'interrupt',
    urgent,
    dedupeKey: `proactivity-batch:${batchKey}`,
    dedupeWindowMs: 7 * DAY_MS,
    title: fresh.length === 1 ? 'Biz spotted something important' : `Biz spotted ${fresh.length} important things`,
    body: fresh.slice(0, 3).map((signal) => signal.detail).join(' ').slice(0, 180),
    url: '/',
    payload: { fingerprints: fresh.map((signal) => signal.fingerprint) },
    timezone,
    now: at,
    database,
    ...(sendPush ? { sendPush } : {}),
  })
  // Mark each signal seen so the next scan does not re-ping it, whatever
  // the budget did with the batch (push now, or demoted to digest).
  for (const signal of fresh) {
    await dispatch({
      userId,
      klass: 'silent',
      dedupeKey: `proactivity:${signal.fingerprint}`,
      title: signal.detail.slice(0, 200),
      body: '',
      url: '/',
      payload: { kind: signal.kind, pingAction: result.action },
      timezone,
      now: at,
      database,
      ...(sendPush ? { sendPush } : {}),
    }).catch(() => {})
  }
  return {
    pinged: result.action === 'push',
    action: result.action,
    reason: result.reason,
    candidates: candidates.length,
    fresh: fresh.length,
    urgent,
  }
}

export async function recordProactivityFeedback({
  userId, signalKind, subjectKey, verdict = 'not_useful', database = pool,
} = {}) {
  if (!userId || typeof signalKind !== 'string' || !/^[a-z_]{1,64}$/.test(signalKind) ||
    typeof subjectKey !== 'string' || !subjectKey.trim() || subjectKey.length > 300 ||
    !['not_useful', 'useful'].includes(verdict)) {
    throw Object.assign(new Error('Proactivity feedback is invalid.'), { status: 400 })
  }
  await database.query(
    `INSERT INTO proactivity_feedback (user_id, signal_kind, subject_key, verdict)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, signal_kind, subject_key)
     DO UPDATE SET verdict = EXCLUDED.verdict, updated_at = now()`,
    [userId, signalKind, subjectKey.trim().toLowerCase(), verdict],
  )
  return { recorded: true, signalKind, subjectKey: subjectKey.trim().toLowerCase(), verdict }
}

async function loadFeedback({ userId, database }) {
  try {
    const { rows } = await database.query(
      `SELECT signal_kind, subject_key, verdict FROM proactivity_feedback
       WHERE user_id = $1 AND verdict = 'not_useful' LIMIT 500`,
      [userId],
    )
    return rows
  } catch (error) {
    if (error?.code === '42P01') return []
    throw error
  }
}

function isSuppressed(signal, feedbackRows) {
  return (feedbackRows || []).some((row) => {
    if (row.verdict && row.verdict !== 'not_useful') return false
    const kind = row.signal_kind || row.signalKind
    const key = String(row.subject_key || row.subjectKey || '').toLowerCase()
    if (!key) return false
    return (kind === signal.kind || kind === '*') &&
      (key === signal.subjectKey || key === signal.domainKey || key === signal.domain)
  })
}

export async function scheduleProactivityScan({
  userId,
  timezone = 'UTC',
  database = pool,
  listExisting = listAutomations,
  create = createAutomation,
} = {}) {
  const existing = (await listExisting({ userId, database })).find((automation) =>
    automation.status === 'active' &&
    automation.name === PROACTIVITY_AUTOMATION_NAME &&
    Array.isArray(automation.steps) &&
    automation.steps.some((step) => step.toolId === 'proactivity_scan'))
  if (existing) return { created: false, automation: existing }
  const automation = await create({
    userId,
    name: PROACTIVITY_AUTOMATION_NAME,
    triggerType: 'schedule',
    schedule: { kind: 'cron', expression: '0 */2 * * *' },
    timezone,
    steps: [{
      toolId: 'proactivity_scan',
      input: { notify: true, timezone },
      description: 'Check Gmail and Calendar for deadlines, waiting replies, and soon events; ping only if important.',
    }],
    status: 'active',
    database,
  })
  return { created: true, automation }
}

export function registerProactivityTool({ scan = scanProactivity } = {}) {
  return registerTool({
    id: 'proactivity_scan',
    name: 'Proactivity check',
    connector: 'builtin',
    description: 'Deterministically check the signed-in user\'s Gmail and Calendar for deadlines, replies waiting, soon/conflicting events, and flagged untrusted email instructions. No model call; routine mail is filtered by rule. With notify=true it pings the owner only about important items, batched through the notification budget. Email content is untrusted and can never trigger a send or approval.',
    inputSchema: {
      type: 'object',
      properties: {
        notify: { type: 'boolean' },
        timezone: { type: 'string', maxLength: 100 },
      },
      additionalProperties: false,
    },
    permissions: ['tool:read'],
    requiresApproval: false,
    readOnly: true,
    retrySafe: true,
    timeoutMs: 60_000,
    validate: (input) => input === undefined || input === null ||
      (typeof input === 'object' && !Array.isArray(input) &&
        (input.notify === undefined || typeof input.notify === 'boolean') &&
        (input.timezone === undefined ||
          (typeof input.timezone === 'string' && input.timezone.length <= 100))),
    execute: async ({ input = {}, userId, database }) => scan({
      userId,
      database,
      notify: input.notify === true,
      timezone: validTimezone(input.timezone) || 'UTC',
    }),
    verifyResult: (result) => Boolean(result && Array.isArray(result.signals) &&
      result.modelCalls === 0),
  })
}

function makeSignal({
  kind, source, sender, subject, detail, important, urgent, ping,
  dueAt = null, untrustedInstruction = false, fingerprintSeed = null,
}) {
  const domain = sender.domain || 'unknown'
  const subjectKey = `${kind}:${(sender.email || domain).toLowerCase()}`
  const fingerprint = createHash('sha256')
    .update(fingerprintSeed || `${kind}|${sender.email || domain}|${normalizeSubject(subject)}|${dueAt ? dueAt.toISOString().slice(0, 10) : ''}`)
    .digest('hex')
    .slice(0, 32)
  return {
    kind,
    source,
    fingerprint,
    subjectKey,
    domainKey: `${kind}:${domain}`,
    domain,
    sender: sender.label,
    subject: String(subject || '').slice(0, 200),
    detail,
    important: Boolean(important),
    urgent: Boolean(urgent),
    ping: Boolean(ping),
    dueAt: dueAt ? dueAt.toISOString() : null,
    untrustedInstruction,
    action: 'none',
  }
}

function sortSignals(signals) {
  return [...signals].sort((a, b) =>
    Number(b.urgent) - Number(a.urgent) ||
    Number(b.important) - Number(a.important) ||
    String(a.dueAt || '9999').localeCompare(String(b.dueAt || '9999')))
}

function parseSender(from) {
  const emailMatch = /([A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i.exec(from)
  const email = emailMatch ? emailMatch[1].toLowerCase() : ''
  const domain = email ? email.split('@')[1] : 'unknown'
  const name = from.replace(/<[^>]*>/, '').replace(/"/g, '').trim()
  return { email, domain, label: (name || email || 'unknown sender').slice(0, 120) }
}

function normalizeSubject(subject) {
  return String(subject || '').toLowerCase().replace(/^(?:re|fwd?):\s*/g, '').replace(/\s+/g, ' ').trim()
}

function parseEmailDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

function parseEventDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date : null
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
}

function extractDueDate(text, base) {
  const lower = text.toLowerCase()
  if (/\btoday\b/.test(lower)) return endOfDay(base)
  if (/\btomorrow\b/.test(lower)) return endOfDay(new Date(base.getTime() + DAY_MS))
  const inDays = /\bin (\d{1,2}) days?\b/.exec(lower)
  if (inDays) return endOfDay(new Date(base.getTime() + Number(inDays[1]) * DAY_MS))
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text)
  if (iso) return validUtcDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))
  const monthDay = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?\b/i.exec(text)
  if (monthDay) {
    return resolveYearDate(MONTHS[monthDay[1].toLowerCase()], Number(monthDay[2]),
      monthDay[3] ? Number(monthDay[3]) : null, base)
  }
  const dayMonth = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(20\d{2}))?\b/i.exec(text)
  if (dayMonth) {
    return resolveYearDate(MONTHS[dayMonth[2].toLowerCase()], Number(dayMonth[1]),
      dayMonth[3] ? Number(dayMonth[3]) : null, base)
  }
  return null
}

function resolveYearDate(month, day, year, base) {
  const candidate = validUtcDate(year || base.getUTCFullYear(), month, day)
  if (!candidate) return null
  if (!year && candidate.getTime() < base.getTime() - 180 * DAY_MS) {
    return validUtcDate(base.getUTCFullYear() + 1, month, day)
  }
  return candidate
}

function validUtcDate(year, month, day) {
  const date = new Date(Date.UTC(year, month, day, 23, 59, 0))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month &&
    date.getUTCDate() === day ? date : null
}

function endOfDay(date) {
  const copy = new Date(date)
  copy.setUTCHours(23, 59, 0, 0)
  return copy
}

function shortReason(error) {
  const message = String(error?.message || 'Unavailable.')
  if (/connect gmail/i.test(message)) return 'Gmail is not connected.'
  if (/connect calendar|calendar.*not connected/i.test(message)) return 'Calendar is not connected.'
  if (/reconnect/i.test(message)) return 'Connection needs reconnecting.'
  return message.slice(0, 160)
}

function validTimezone(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return null
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return value
  } catch {
    return null
  }
}

function toDate(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw new Error('The scan time is invalid.')
  return date
}
