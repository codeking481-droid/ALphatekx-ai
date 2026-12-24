import { pool } from '../db/pool.js'
import { createAutomation, listAutomations } from '../automations/service.js'
import { sendUserPushNotification } from '../notifications/web-push.js'
import { dispatchNotification } from '../notifications/dispatch.js'
import { scanProactivity } from '../proactivity/service.js'
import { registerTool } from '../tools/registry.js'

// Morning brief (Phase 6).
//
// A deterministic summary of what Biz did overnight for ONE user:
// completed/failed jobs, scheduled LinkedIn posts published/failed/due,
// pending approvals, automation runs, and notifications waiting. The
// composer only reports rows its fetchers return — it never invents
// activity, and a quiet night produces an honest "nothing happened"
// brief. Depth (Slice 4): when a database is supplied, the brief also
// runs the deterministic Gmail/Calendar proactivity scan (zero model
// calls) and lists deadlines, replies waiting, and soon/conflicting
// events, with routine mail filtered by rule and not-useful feedback
// suppressed. Unconnected Gmail/Calendar is reported honestly, never
// silently treated as an empty inbox. Fetchers are injectable for tests; the defaults are SQL queries
// scoped by user_id, and the composer additionally drops any row that
// carries a different user's id, so a brief can never leak another
// user's activity.
//
// Scheduling rides the existing automations mechanism: a daily automation
// whose single step is the read-only `morning_brief` tool (see
// scheduleMorningBrief). Delivery is the existing web-push channel to the
// owner's own devices — an internal notification, never an external
// publish, so no approval gate applies; consequential actions the brief
// merely mentions (e.g. pending approvals) stay approval-gated as before.

export const MORNING_BRIEF_AUTOMATION_NAME = 'Morning brief'
const DEFAULT_WINDOW_MS = 12 * 60 * 60 * 1000
const MAX_LISTED = 5

export function defaultBriefingFetchers(database = pool) {
  return {
    jobs: async ({ userId, since, until }) => {
      const { rows } = await database.query(
        `SELECT id, user_id, status,
                COALESCE(result->>'reply', error->>'message', progress->>'message') AS summary,
                COALESCE(completed_at, updated_at) AS finished_at
         FROM jobs
         WHERE user_id = $1
           AND status IN ('completed', 'failed', 'cancelled')
           AND COALESCE(completed_at, updated_at) >= $2
           AND COALESCE(completed_at, updated_at) < $3
         ORDER BY COALESCE(completed_at, updated_at) ASC
         LIMIT 100`,
        [userId, since, until],
      )
      return rows
    },
    scheduledPosts: async ({ userId, since, until }) => {
      const { rows } = await database.query(
        `SELECT id, user_id, status, post_text, scheduled_for, error_message, updated_at
         FROM scheduled_linkedin_posts
         WHERE user_id = $1
           AND (
             (status IN ('published', 'failed') AND updated_at >= $2 AND updated_at < $3)
             OR (status = 'pending' AND scheduled_for >= $3
                 AND scheduled_for < $3 + interval '24 hours')
           )
         ORDER BY scheduled_for ASC
         LIMIT 100`,
        [userId, since, until],
      )
      return rows
    },
    pendingApprovals: async ({ userId }) => {
      // Same decidable-pending definition as Approvals/badge/Automations:
      // live, undecided, execution still waiting, agent still alive.
      // A stale pending row must not inflate the brief count.
      const { rows } = await database.query(
        `SELECT a.id, a.user_id, a.description, a.created_at, a.expires_at
         FROM approval_requests a
         JOIN tool_executions e ON e.id = a.tool_execution_id
         JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
         WHERE a.user_id = $1 AND a.status = 'pending'
           AND (a.expires_at IS NULL OR a.expires_at > now())
           AND e.status = 'pending_approval'
           AND r.status IN ('running', 'waiting_approval', 'blocked')
         ORDER BY a.created_at ASC
         LIMIT 100`,
        [userId],
      )
      return rows
    },
    automationRuns: async ({ userId, since, until }) => {
      const { rows } = await database.query(
        `SELECT r.id, r.user_id, r.status, r.error, r.completed_at, a.name AS automation_name
         FROM automation_runs r
         JOIN automations a ON a.id = r.automation_id
         WHERE r.user_id = $1
           AND COALESCE(r.completed_at, r.started_at) >= $2
           AND COALESCE(r.completed_at, r.started_at) < $3
         ORDER BY COALESCE(r.completed_at, r.started_at) ASC
         LIMIT 100`,
        [userId, since, until],
      )
      return rows
    },
    notifications: async ({ userId, since, until }) => {
      // Notification count = notification_events in the window, the
      // same rows GET /api/notifications lists — not a second count
      // of the jobs already reported above (that double-counted).
      try {
        const { rows } = await database.query(
          `SELECT id, user_id, klass, action, title, body, created_at
           FROM notification_events
           WHERE user_id = $1 AND created_at >= $2 AND created_at < $3
           ORDER BY created_at ASC
           LIMIT 500`,
          [userId, since, until],
        )
        return rows
      } catch (error) {
        if (error?.code === '42P01' || /notification_events.*does not exist/i.test(error?.message || '')) return []
        throw error
      }
    },
  }
}

export async function composeMorningBrief({
  userId,
  since = null,
  until = new Date(),
  fetchers = null,
  database = null,
  timezone = 'UTC',
  scan = scanProactivity,
} = {}) {
  if (!userId) throw new Error('A morning brief requires a user.')
  const untilDate = toDate(until, 'until')
  const sinceDate = since ? toDate(since, 'since') : new Date(untilDate.getTime() - DEFAULT_WINDOW_MS)
  if (sinceDate >= untilDate) throw new Error('The brief window must start before it ends.')
  const source = { ...defaultBriefingFetchers(database || pool), ...(fetchers || {}) }
  const window = { userId, since: sinceDate, until: untilDate, database }
  const [jobs, posts, approvals, runs, notifications] = await Promise.all([
    source.jobs(window),
    source.scheduledPosts(window),
    source.pendingApprovals(window),
    source.automationRuns(window),
    source.notifications(window),
  ].map(async (rows) => ownRows(await rows, userId)))
  // Proactivity depth: explicit fetcher wins; otherwise scan live only
  // when the caller supplied a database (API/automation), so fixture
  // compositions never touch real connectors.
  const proactivity = fetchers?.proactivity
    ? await fetchers.proactivity(window)
    : database
      ? await scan({ userId, database, now: untilDate, timezone, notify: false })
        .catch((error) => ({
          signals: [], importantCount: 0, suppressedCount: 0, filtered: {},
          sources: {
            gmail: { status: 'unavailable', reason: 'Inbox check failed.' },
            calendar: { status: 'unavailable', reason: 'Calendar check failed.' },
          },
          error: error.message,
        }))
      : null
  const proSignals = Array.isArray(proactivity?.signals) ? proactivity.signals : []
  const deadlines = proSignals.filter((signal) => signal.kind === 'deadline')
  const repliesWaiting = proSignals.filter((signal) => signal.kind === 'reply_waiting')
  const eventsSoon = proSignals.filter((signal) =>
    ['event_soon', 'event_prep', 'calendar_conflict'].includes(signal.kind))
  const flagged = proSignals.filter((signal) => signal.kind === 'untrusted_instruction')

  const completedJobs = jobs.filter((row) => row.status === 'completed')
  const failedJobs = jobs.filter((row) => row.status === 'failed')
  const cancelledJobs = jobs.filter((row) => row.status === 'cancelled')
  const publishedPosts = posts.filter((row) => row.status === 'published')
  const failedPosts = posts.filter((row) => row.status === 'failed')
  const duePosts = posts.filter((row) => row.status === 'pending')
  const successfulRuns = runs.filter((row) => row.status === 'success')
  const failedRuns = runs.filter((row) => row.status === 'failed')

  const counts = {
    jobsCompleted: completedJobs.length,
    jobsFailed: failedJobs.length,
    jobsCancelled: cancelledJobs.length,
    postsPublished: publishedPosts.length,
    postsFailed: failedPosts.length,
    postsDue: duePosts.length,
    approvalsPending: approvals.length,
    automationsRun: runs.length,
    automationsSucceeded: successfulRuns.length,
    automationsFailed: failedRuns.length,
    notifications: notifications.length,
    deadlines: deadlines.length,
    repliesWaiting: repliesWaiting.length,
    eventsSoon: eventsSoon.length,
    proactivityImportant: proactivity?.importantCount || 0,
    proactivitySuppressed: proactivity?.suppressedCount || 0,
    routineFiltered: proactivity
      ? Object.values(proactivity.filtered || {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
      : 0,
  }
  const quiet = counts.jobsCompleted + counts.jobsFailed + counts.jobsCancelled +
    counts.postsPublished + counts.postsFailed + counts.postsDue +
    counts.approvalsPending + counts.automationsRun + counts.notifications +
    counts.proactivityImportant === 0

  const lines = [`Good morning. Here is your Biz brief for the last ${windowLabel(sinceDate, untilDate)}.`]
  if (quiet) {
    lines.push('Nothing happened overnight: no jobs ran, no posts were published or due, no automations ran, and nothing is waiting for your approval.')
    lines.push(...proactivityLines(proactivity, { deadlines, repliesWaiting, eventsSoon, flagged }))
  } else {
    lines.push(
      '',
      '**Your work**',
      `- Jobs: ${counts.jobsCompleted} completed, ${counts.jobsFailed} failed, ${counts.jobsCancelled} cancelled.`,
      ...listed(failedJobs, (row) => `  - Failed: ${snippet(row.summary) || 'a task failed without a recorded reason.'}`),
      `- Scheduled posts: ${counts.postsPublished} published, ${counts.postsFailed} failed, ${counts.postsDue} due in the next 24 hours.`,
      ...listed(failedPosts, (row) => `  - Post failed: ${snippet(row.error_message) || 'no reason recorded.'}`),
      ...listed(duePosts, (row) => `  - Due ${formatWhen(row.scheduled_for, timezone)}: ${snippet(row.post_text)}`),
      '',
      '**Needs you**',
      `- Approvals waiting: ${counts.approvalsPending}.`,
      ...listed(approvals, (row) => `  - ${snippet(row.description) || 'An action is waiting for your approval.'}`),
      '',
      '**Automations & updates**',
      `- Automations: ${counts.automationsRun} ran (${counts.automationsSucceeded} succeeded, ${counts.automationsFailed} failed).`,
      ...listed(failedRuns, (row) => `  - ${snippet(row.automation_name) || 'An automation'} failed: ${snippet(row.error) || 'no reason recorded.'}`),
      `- Notifications: ${counts.notifications} update${counts.notifications === 1 ? '' : 's'} recorded overnight.`,
      ...proactivityLines(proactivity, { deadlines, repliesWaiting, eventsSoon, flagged }),
    )
  }

  // Importance filter: failures, pending approvals and due posts are
  // worth a ping; routine completions alone are not.
  const important = counts.jobsFailed + counts.postsFailed +
    counts.approvalsPending + counts.postsDue + counts.automationsFailed +
    counts.proactivityImportant > 0
  return {
    userId,
    since: sinceDate.toISOString(),
    until: untilDate.toISOString(),
    quiet,
    important,
    counts,
    headline: quiet
      ? 'Nothing happened overnight.'
      : `${counts.jobsCompleted} job${counts.jobsCompleted === 1 ? '' : 's'} completed, ` +
        `${counts.postsPublished} post${counts.postsPublished === 1 ? '' : 's'} published, ` +
        `${counts.approvalsPending} approval${counts.approvalsPending === 1 ? '' : 's'} waiting` +
        (counts.proactivityImportant
          ? `, ${counts.proactivityImportant} inbox/calendar item${counts.proactivityImportant === 1 ? '' : 's'} need attention.`
          : '.'),
    text: lines.join('\n'),
    proactivity: proactivity
      ? {
          sources: proactivity.sources,
          signals: proSignals,
          filtered: proactivity.filtered,
          suppressedCount: proactivity.suppressedCount || 0,
          modelCalls: proactivity.modelCalls ?? 0,
        }
      : null,
  }
}

function proactivityLines(proactivity, { deadlines, repliesWaiting, eventsSoon, flagged }) {
  if (!proactivity) return []
  const lines = []
  const gmail = proactivity.sources?.gmail
  const calendar = proactivity.sources?.calendar
  if (gmail?.status === 'unavailable') {
    lines.push(`Gmail: not checked (${gmail.reason || 'unavailable'}).`)
  } else if (gmail) {
    lines.push(
      `Inbox: ${deadlines.length} deadline${deadlines.length === 1 ? '' : 's'}, ` +
      `${repliesWaiting.length} repl${repliesWaiting.length === 1 ? 'y' : 'ies'} waiting, ` +
      `${flagged.length} flagged untrusted instruction${flagged.length === 1 ? '' : 's'}.`,
    )
    lines.push(...listed(deadlines, (signal) => `  - ${snippet(signal.detail)}`))
    lines.push(...listed(repliesWaiting.filter((signal) => signal.important),
      (signal) => `  - ${snippet(signal.detail)}`))
    lines.push(...listed(flagged, (signal) => `  - ${snippet(signal.detail)}`))
  }
  if (calendar?.status === 'unavailable') {
    lines.push(`Calendar: not checked (${calendar.reason || 'unavailable'}).`)
  } else if (calendar) {
    lines.push(`Calendar: ${eventsSoon.length} event${eventsSoon.length === 1 ? '' : 's'} in the next 48 hours.`)
    lines.push(...listed(eventsSoon, (signal) => `  - ${snippet(signal.detail)}`))
  }
  const filteredTotal = Object.values(proactivity.filtered || {})
    .reduce((sum, n) => sum + (Number(n) || 0), 0)
  if (filteredTotal) {
    lines.push(`Filtered as routine/suppressed: ${filteredTotal}.`)
  }
  return lines
}

// Compose and deliver via web-push to the owner's own devices. When push
// is not configured the brief is still returned and the delivery result
// says so honestly — delivery is never faked.
export async function deliverMorningBrief({
  userId,
  since = null,
  until = new Date(),
  fetchers = null,
  database = null,
  timezone = 'UTC',
  sendPush = sendUserPushNotification,
  dispatch = dispatchNotification,
} = {}) {
  const brief = await composeMorningBrief({
    userId, since, until, fetchers, database, timezone,
  })
  if (brief.quiet) {
    // Important-only pings: a quiet night does not wake the owner.
    return { brief, delivery: { sent: false, skipped: 'quiet', reason: 'Nothing important happened overnight.' } }
  }
  // The brief is the day's digest push, through the notification budget:
  // batched routine updates ride along in its counts instead of pinging
  // separately, and a second brief the same day does not push again.
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: validTimezone(timezone) || 'UTC',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(until))
  const delivery = await dispatch({
    userId,
    klass: 'digest',
    dedupeKey: `morning-brief:${day}`,
    dedupeWindowMs: 36 * 60 * 60 * 1000,
    title: 'Your morning brief',
    body: brief.headline,
    url: '/',
    jobId: 'morning-brief',
    payload: { counts: brief.counts },
    timezone: validTimezone(timezone) || 'UTC',
    now: new Date(until),
    database: database || pool,
    sendPush,
  })
  if (database && delivery.action === 'push') {
    // Routine digest events up to now were summarised in this brief.
    await database.query(
      `UPDATE notification_events SET delivered_at = now()
       WHERE user_id = $1 AND action = 'digest' AND delivered_at IS NULL
         AND created_at <= $2`,
      [userId, new Date(until)],
    ).catch(() => {})
  }
  return { brief, delivery }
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

// Idempotently schedule the daily brief through the existing automations
// mechanism. The automation step runs the read-only morning_brief tool,
// which composes from real data and pushes to the owner; it cannot take
// any consequential action itself.
export async function scheduleMorningBrief({
  userId,
  timezone = 'UTC',
  hour = 7,
  minute = 0,
  database = pool,
  listExisting = listAutomations,
  create = createAutomation,
} = {}) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 ||
    !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw Object.assign(new Error('The morning brief time is invalid.'), { status: 400 })
  }
  const existing = (await listExisting({ userId, database })).find((automation) =>
    automation.status === 'active' &&
    automation.name === MORNING_BRIEF_AUTOMATION_NAME &&
    Array.isArray(automation.steps) &&
    automation.steps.some((step) => step.toolId === 'morning_brief'))
  if (existing) return { created: false, automation: existing }
  const automation = await create({
    userId,
    name: MORNING_BRIEF_AUTOMATION_NAME,
    triggerType: 'schedule',
    schedule: { kind: 'daily', hour, minute },
    timezone,
    steps: [{
      toolId: 'morning_brief',
      input: { deliver: true, timezone },
      description: 'Compose the overnight morning brief from real Biz activity and notify the owner.',
    }],
    status: 'active',
    database,
  })
  return { created: true, automation }
}

export function registerMorningBriefTool({
  compose = composeMorningBrief,
  deliver = deliverMorningBrief,
} = {}) {
  return registerTool({
    id: 'morning_brief',
    name: 'Morning brief',
    connector: 'builtin',
    description: 'Summarize the signed-in user\'s overnight Biz activity (jobs, scheduled posts, pending approvals, automation runs, notifications) from real records. With deliver=true it also sends the brief to the user\'s own devices by web-push. It never invents activity and cannot approve or publish anything.',
    inputSchema: {
      type: 'object',
      properties: {
        deliver: { type: 'boolean' },
        timezone: { type: 'string', maxLength: 100 },
      },
      additionalProperties: false,
    },
    permissions: ['tool:read'],
    requiresApproval: false,
    readOnly: true,
    retrySafe: true,
    timeoutMs: 30_000,
    validate: (input) => input === undefined || input === null ||
      (typeof input === 'object' && !Array.isArray(input) &&
        (input.deliver === undefined || typeof input.deliver === 'boolean') &&
        (input.timezone === undefined ||
          (typeof input.timezone === 'string' && input.timezone.length <= 100))),
    execute: async ({ input = {}, userId, database }) => {
      const timezone = validTimezone(input.timezone) || 'UTC'
      if (input.deliver) {
        const { brief, delivery } = await deliver({ userId, database, timezone })
        return { ...brief, delivery }
      }
      return compose({ userId, database, timezone })
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.text === 'string' && result.text.length > 0 &&
      result.counts && typeof result.counts === 'object'),
  })
}

function ownRows(rows, userId) {
  if (!Array.isArray(rows)) return []
  return rows.filter((row) => {
    const owner = row?.user_id ?? row?.userId
    return owner === undefined || owner === null || String(owner) === String(userId)
  })
}

function listed(rows, format) {
  const shown = rows.slice(0, MAX_LISTED).map(format)
  if (rows.length > MAX_LISTED) shown.push(`  …and ${rows.length - MAX_LISTED} more.`)
  return shown
}

// Human-readable snippet: stored summaries/descriptions/errors are
// sometimes JSON strings or markdown. The brief must never show raw
// JSON, raw ids, or code fences to the owner — extract the human
// field, strip markup, and fall back to plain words.
export function humanSnippet(value) {
  let text = value
  if (text && typeof text === 'object') {
    text = text.reply || text.message || text.description || text.title || text.text || text.error || ''
    if (text && typeof text === 'object') text = text.message || ''
  }
  if (typeof text !== 'string') return ''
  let clean = text.trim()
  if (/^[{[]/.test(clean)) {
    try {
      const parsed = JSON.parse(clean)
      const extracted = Array.isArray(parsed)
        ? parsed.map((item) => humanSnippet(item)).filter(Boolean).join('; ')
        : humanSnippet(parsed)
      clean = extracted || ''
    } catch {
      // Truncated JSON: pull the first human field value if present.
      const field = /"(?:reply|message|description|title|text|error)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(clean)
      clean = field ? field[1].replace(/\\n/g, ' ').replace(/\\"/g, '"') : ''
    }
  }
  clean = clean
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > 140 ? `${clean.slice(0, 137)}…` : clean
}

function snippet(value) {
  return humanSnippet(value)
}

function formatWhen(value, timezone = 'UTC') {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return 'soon'
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: validTimezone(timezone) || 'UTC',
      weekday: 'short', day: 'numeric', month: 'short',
      hour: 'numeric', minute: '2-digit', hour12: true,
    }).format(date)
  } catch {
    return date.toISOString()
  }
}

function windowLabel(since, until) {
  const hours = Math.round((until.getTime() - since.getTime()) / 3_600_000)
  return hours >= 1 ? `${hours} hour${hours === 1 ? '' : 's'}` : 'short window'
}

function toDate(value, label) {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) throw new Error(`The brief ${label} time is invalid.`)
  return date
}
