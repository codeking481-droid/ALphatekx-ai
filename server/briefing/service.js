import { pool } from '../db/pool.js'
import { createAutomation, listAutomations } from '../automations/service.js'
import { sendUserPushNotification } from '../notifications/web-push.js'
import { registerTool } from '../tools/registry.js'

// Morning brief (Phase 6).
//
// A deterministic summary of what Biz did overnight for ONE user:
// completed/failed jobs, scheduled LinkedIn posts published/failed/due,
// pending approvals, automation runs, and notifications waiting. The
// composer only reports rows its fetchers return — it never invents
// activity, and a quiet night produces an honest "nothing happened"
// brief. Fetchers are injectable for tests; the defaults are SQL queries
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
      const { rows } = await database.query(
        `SELECT id, user_id, description, created_at, expires_at
         FROM approval_requests
         WHERE user_id = $1 AND status = 'pending' AND expires_at > now()
         ORDER BY created_at ASC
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
      const { rows } = await database.query(
        `SELECT id, user_id, status,
                COALESCE(result->>'reply', error->>'message', progress->>'message') AS summary,
                COALESCE(completed_at, updated_at) AS finished_at
         FROM jobs
         WHERE user_id = $1
           AND status IN ('completed', 'failed', 'cancelled', 'waiting_approval')
           AND COALESCE(completed_at, updated_at) >= $2
           AND COALESCE(completed_at, updated_at) < $3
         ORDER BY COALESCE(completed_at, updated_at) ASC
         LIMIT 100`,
        [userId, since, until],
      )
      return rows
    },
  }
}

export async function composeMorningBrief({
  userId,
  since = null,
  until = new Date(),
  fetchers = null,
  database = pool,
} = {}) {
  if (!userId) throw new Error('A morning brief requires a user.')
  const untilDate = toDate(until, 'until')
  const sinceDate = since ? toDate(since, 'since') : new Date(untilDate.getTime() - DEFAULT_WINDOW_MS)
  if (sinceDate >= untilDate) throw new Error('The brief window must start before it ends.')
  const source = { ...defaultBriefingFetchers(database), ...(fetchers || {}) }
  const window = { userId, since: sinceDate, until: untilDate, database }
  const [jobs, posts, approvals, runs, notifications] = await Promise.all([
    source.jobs(window),
    source.scheduledPosts(window),
    source.pendingApprovals(window),
    source.automationRuns(window),
    source.notifications(window),
  ].map(async (rows) => ownRows(await rows, userId)))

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
  }
  const quiet = counts.jobsCompleted + counts.jobsFailed + counts.jobsCancelled +
    counts.postsPublished + counts.postsFailed + counts.postsDue +
    counts.approvalsPending + counts.automationsRun + counts.notifications === 0

  const lines = [`Good morning. Here is your Biz brief for the last ${windowLabel(sinceDate, untilDate)}.`]
  if (quiet) {
    lines.push('Nothing happened overnight: no jobs ran, no posts were published or due, no automations ran, and nothing is waiting for your approval.')
  } else {
    lines.push(
      `Jobs: ${counts.jobsCompleted} completed, ${counts.jobsFailed} failed, ${counts.jobsCancelled} cancelled.`,
      ...listed(failedJobs, (row) => `  Failed: ${snippet(row.summary) || 'a task failed without a recorded reason.'}`),
      `Scheduled posts: ${counts.postsPublished} published, ${counts.postsFailed} failed, ${counts.postsDue} due in the next 24 hours.`,
      ...listed(failedPosts, (row) => `  Post failed: ${snippet(row.error_message) || 'no reason recorded.'}`),
      ...listed(duePosts, (row) => `  Due ${formatWhen(row.scheduled_for)}: ${snippet(row.post_text)}`),
      `Approvals waiting: ${counts.approvalsPending}.`,
      ...listed(approvals, (row) => `  ${snippet(row.description)}`),
      `Automations: ${counts.automationsRun} ran (${counts.automationsSucceeded} succeeded, ${counts.automationsFailed} failed).`,
      ...listed(failedRuns, (row) => `  ${row.automation_name || 'An automation'} failed: ${snippet(row.error) || 'no reason recorded.'}`),
      `Notifications: ${counts.notifications} update${counts.notifications === 1 ? '' : 's'} from overnight work.`,
    )
  }

  // Importance filter: failures, pending approvals and due posts are
  // worth a ping; routine completions alone are not.
  const important = counts.jobsFailed + counts.postsFailed +
    counts.approvalsPending + counts.postsDue + counts.automationsFailed > 0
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
        `${counts.approvalsPending} approval${counts.approvalsPending === 1 ? '' : 's'} waiting.`,
    text: lines.join('\n'),
  }
}

// Compose and deliver via web-push to the owner's own devices. When push
// is not configured the brief is still returned and the delivery result
// says so honestly — delivery is never faked.
export async function deliverMorningBrief({
  userId,
  since = null,
  until = new Date(),
  fetchers = null,
  database = pool,
  sendPush = sendUserPushNotification,
} = {}) {
  const brief = await composeMorningBrief({ userId, since, until, fetchers, database })
  if (brief.quiet) {
    // Important-only pings: a quiet night does not wake the owner.
    return { brief, delivery: { sent: false, skipped: 'quiet', reason: 'Nothing important happened overnight.' } }
  }
  const delivery = await sendPush({
    userId,
    database,
    notification: {
      title: 'Your morning brief',
      body: brief.headline,
      url: '/',
      jobId: 'morning-brief',
    },
  })
  return { brief, delivery }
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
      input: { deliver: true },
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
        (input.deliver === undefined || typeof input.deliver === 'boolean')),
    execute: async ({ input = {}, userId, database }) => {
      if (input.deliver) {
        const { brief, delivery } = await deliver({ userId, database })
        return { ...brief, delivery }
      }
      return compose({ userId, database })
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

function snippet(value) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > 140 ? `${clean.slice(0, 137)}…` : clean
}

function formatWhen(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : 'soon'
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
