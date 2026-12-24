import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import { decideNotification, DEFAULT_BUDGET } from './budget.js'
// Lazy default sender: web-push.js imports dispatch for job notifications,
// so a static import here would be a cycle.
const defaultSendPush = async (args) =>
  (await import('./web-push.js')).sendUserPushNotification(args)

// Real notification sending through the budget guard (exam 46/47).
//
// Every notification Biz wants to send goes through dispatchNotification:
//   - interrupt (approval waiting, failure, urgent deadline): pushes
//     immediately when within the daily cap; urgent bypasses quiet hours.
//   - digest (routine completions, reports, morning brief): stored and
//     batched — one summary push per day via flushNotificationDigest or
//     the morning brief, never one ping per event.
//   - silent (cancelled, routine proactivity records): stored only,
//     visible in-app (GET /api/notifications) and in the brief; this is
//     the quiet-inside record, complementing the client's hidden-only
//     foreground rule.
//
// The decision + insert run under a per-user advisory lock when the
// database supports transactions, so concurrent jobs cannot both spend
// the last interrupt slot. If migration 033 has not run yet (worker
// booted before the API migrated), interrupt notifications fall back to
// the old direct push and routine ones are dropped to store-only with a
// warning — never a crash, never a fake "sent".

export function classifyJobNotification(status) {
  switch (status) {
    case 'waiting_approval': return { klass: 'interrupt', urgent: true }
    case 'failed': return { klass: 'interrupt', urgent: false }
    case 'completed': return { klass: 'digest', urgent: false }
    case 'cancelled': return { klass: 'silent', urgent: false }
    default: return { klass: 'silent', urgent: false }
  }
}

export async function dispatchNotification({
  userId,
  klass = 'digest',
  urgent = false,
  dedupeKey = null,
  dedupeWindowMs = null,
  title = 'Biz update',
  body = '',
  url = '/',
  jobId = null,
  payload = {},
  timezone = 'UTC',
  now = new Date(),
  database = pool,
  sendPush = defaultSendPush,
  budget = DEFAULT_BUDGET,
} = {}) {
  if (!userId) throw new Error('A notification requires a user.')
  const at = now instanceof Date ? now : new Date(now)
  const effectiveBudget = dedupeWindowMs
    ? { ...budget, dedupeWindowMs }
    : budget
  let decision
  let eventId = null
  try {
    const recorded = await recordDecision({
      userId, klass, urgent, dedupeKey, title, body, url, payload,
      timezone, at, database, budget: effectiveBudget,
    })
    decision = recorded.decision
    eventId = recorded.eventId
  } catch (error) {
    if (!isMissingTable(error)) throw error
    log('warn', 'notification.dispatch.table_missing', {
      userId, klass, message: 'notification_events missing (migration 033 pending); using fallback.',
    })
    if (klass !== 'interrupt') {
      return {
        action: 'store_only', klass, sent: 0, removed: 0, failed: 0,
        fallback: true, reason: 'Notification log unavailable; routine update not pushed.',
      }
    }
    const delivery = await sendPush({
      userId, database,
      notification: { title, body, url, jobId: jobId || dedupeKey || 'update' },
    })
    return {
      action: 'push', klass, fallback: true,
      reason: 'Notification log unavailable; urgent interrupt pushed directly.',
      ...deliveryFields(delivery), delivery,
    }
  }

  if (decision.action !== 'push') {
    return {
      action: decision.action, klass, eventId,
      sent: 0, removed: 0, failed: 0, reason: decision.reason,
    }
  }
  const delivery = await sendPush({
    userId, database,
    notification: { title, body, url, jobId: jobId || dedupeKey || 'update' },
  })
  if (eventId) {
    await database.query(
      `UPDATE notification_events
       SET delivered_at = now(), payload = payload || $3::jsonb
       WHERE id = $1 AND user_id = $2`,
      [eventId, userId, JSON.stringify({ delivery: deliveryFields(delivery) })],
    ).catch(() => {})
  }
  return {
    action: 'push', klass, eventId, reason: decision.reason,
    ...deliveryFields(delivery), delivery,
  }
}

async function recordDecision({
  userId, klass, urgent, dedupeKey, title, body, url, payload,
  timezone, at, database, budget,
}) {
  const run = async (db) => {
    const since = startOfDayInTimezone(at, timezone)
    const { rows } = await db.query(
      `SELECT klass, action, dedupe_key, created_at
       FROM notification_events
       WHERE user_id = $1 AND created_at >= $2
       ORDER BY created_at ASC LIMIT 500`,
      [userId, since],
    )
    const sentToday = rows.map((row) => ({
      klass: row.klass,
      action: row.action,
      dedupeKey: row.dedupe_key,
      at: row.created_at,
    }))
    // Dedupe can look back further than today (proactivity fingerprints
    // use a multi-day window); check that explicitly when asked.
    if (dedupeKey && budget.dedupeWindowMs > 24 * 60 * 60 * 1000) {
      const existing = await db.query(
        `SELECT created_at FROM notification_events
         WHERE user_id = $1 AND dedupe_key = $2
           AND created_at >= $3
         ORDER BY created_at DESC LIMIT 1`,
        [userId, dedupeKey, new Date(at.getTime() - budget.dedupeWindowMs)],
      )
      if (existing.rows[0]) {
        sentToday.push({
          klass, action: 'push', dedupeKey, at: existing.rows[0].created_at,
        })
      }
    }
    const decision = decideNotification({
      klass, dedupeKey, now: at, timezone, sentToday, budget, urgent,
    })
    const inserted = await db.query(
      `INSERT INTO notification_events
         (user_id, klass, action, dedupe_key, title, body, url, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       RETURNING id`,
      [
        userId, klass, decision.action, dedupeKey,
        String(title).slice(0, 200), String(body).slice(0, 500),
        safeUrl(url), JSON.stringify({ ...(payload || {}), timezone }), at,
      ],
    )
    return { decision, eventId: inserted.rows[0]?.id || null }
  }

  if (typeof database.connect === 'function') {
    const client = await database.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`notification:${userId}`])
      const result = await run(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  return run(database)
}

// Send ONE summary push for pending batched (digest) events, if the
// budget allows it now. Called by the worker poll and after the morning
// brief. Pending events older than minAgeMs batch together, so a burst
// of 10 routine completions in an hour becomes a single ping.
export async function flushNotificationDigest({
  userId = null,
  timezone = 'UTC',
  now = new Date(),
  minAgeMs = 10 * 60 * 1000,
  database = pool,
  sendPush = defaultSendPush,
} = {}) {
  const at = now instanceof Date ? now : new Date(now)
  let userIds
  try {
    if (userId) {
      userIds = [userId]
    } else {
      const { rows } = await database.query(
        `SELECT DISTINCT user_id FROM notification_events
         WHERE action = 'digest' AND delivered_at IS NULL AND created_at <= $1
         LIMIT 100`,
        [new Date(at.getTime() - minAgeMs)],
      )
      userIds = rows.map((row) => row.user_id)
    }
  } catch (error) {
    if (isMissingTable(error)) return { flushed: 0, skipped: 'table_missing' }
    throw error
  }
  let flushed = 0
  const results = []
  for (const ownerId of userIds) {
    const { rows: pending } = await database.query(
      `SELECT id, title, body, payload, created_at FROM notification_events
       WHERE user_id = $1 AND action = 'digest' AND delivered_at IS NULL
         AND created_at <= $2
       ORDER BY created_at ASC LIMIT 50`,
      [ownerId, new Date(at.getTime() - minAgeMs)],
    )
    if (!pending.length) continue
    const summary = pending.length === 1
      ? pending[0].title
      : `${pending.length} Biz updates are waiting`
    const result = await dispatchNotification({
      userId: ownerId,
      klass: 'digest',
      dedupeKey: `digest-flush:${pending[0].id}`,
      title: 'Biz updates',
      body: summary,
      url: '/',
      payload: { batched: pending.length },
      timezone: pending[0].payload?.timezone || timezone,
      now: at,
      database,
      sendPush,
    })
    results.push({ userId: ownerId, pending: pending.length, action: result.action })
    if (result.action === 'push') {
      flushed += 1
      await database.query(
        `UPDATE notification_events SET delivered_at = now()
         WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        [ownerId, pending.map((row) => row.id)],
      )
    }
  }
  return { flushed, results }
}

export async function listNotificationEvents({ userId, limit = 50, database = pool } = {}) {
  try {
    const { rows } = await database.query(
      `SELECT id, klass, action, dedupe_key, title, body, url, payload,
              delivered_at, created_at
       FROM notification_events
       WHERE user_id = $1
       ORDER BY created_at DESC LIMIT $2`,
      [userId, Math.min(100, Math.max(1, limit))],
    )
    return rows
  } catch (error) {
    if (isMissingTable(error)) return []
    throw error
  }
}

// Counts from the same notification_events rows the list and the
// morning brief read, so every surface reports the same number
// (the capped list length alone under-reported past 50).
export async function countNotificationEvents({ userId, database = pool } = {}) {
  try {
    const { rows } = await database.query(
      `SELECT count(*)::integer AS total,
              count(*) FILTER (WHERE delivered_at IS NULL)::integer AS pending,
              count(*) FILTER (WHERE delivered_at IS NOT NULL)::integer AS delivered,
              count(*) FILTER (WHERE action = 'push')::integer AS pushed,
              count(*) FILTER (WHERE action = 'digest' AND delivered_at IS NULL)::integer AS pending_digest
       FROM notification_events
       WHERE user_id = $1`,
      [userId],
    )
    const row = rows[0] || {}
    return {
      total: row.total || 0,
      pending: row.pending || 0,
      delivered: row.delivered || 0,
      pushed: row.pushed || 0,
      pendingDigest: row.pending_digest || 0,
    }
  } catch (error) {
    if (isMissingTable(error)) return { total: 0, pending: 0, delivered: 0, pushed: 0, pendingDigest: 0 }
    throw error
  }
}

export async function hasRecentNotification({ userId, dedupeKey, since, database = pool }) {
  try {
    const { rows } = await database.query(
      `SELECT 1 FROM notification_events
       WHERE user_id = $1 AND dedupe_key = $2 AND created_at >= $3 LIMIT 1`,
      [userId, dedupeKey, since],
    )
    return rows.length > 0
  } catch (error) {
    if (isMissingTable(error)) return false
    throw error
  }
}

export function startOfDayInTimezone(date, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const value = Object.fromEntries(
      parts.filter((item) => item.type !== 'literal').map((item) => [item.type, Number(item.value)]),
    )
    const elapsedMs = ((value.hour * 60 + value.minute) * 60 + value.second) * 1000 +
      (date.getTime() % 1000)
    return new Date(date.getTime() - elapsedMs)
  } catch {
    const start = new Date(date)
    start.setUTCHours(0, 0, 0, 0)
    return start
  }
}

function deliveryFields(delivery) {
  return {
    configured: delivery?.configured !== false,
    sent: Number(delivery?.sent) || 0,
    removed: Number(delivery?.removed) || 0,
    failed: Number(delivery?.failed) || 0,
  }
}

function isMissingTable(error) {
  return error?.code === '42P01' || /notification_events.*does not exist/i.test(error?.message || '')
}

function safeUrl(value) {
  return typeof value === 'string' && /^\/(?!\/)/.test(value) ? value.slice(0, 500) : '/'
}
