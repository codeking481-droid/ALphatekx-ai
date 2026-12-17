import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyJobNotification,
  dispatchNotification,
  flushNotificationDigest,
  listNotificationEvents,
} from './dispatch.js'

// In-memory stand-in for notification_events (migration 033). It answers
// exactly the queries dispatch.js issues, scoped by user_id.
function fakeDb() {
  const events = []
  let nextId = 1
  const db = {
    events,
    async query(sql, values = []) {
      if (sql.includes('pg_advisory_xact_lock') || sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 }
      }
      if (sql.includes('SELECT klass, action, dedupe_key')) {
        const [userId, since] = values
        return {
          rows: events
            .filter((e) => e.user_id === userId && e.created_at >= since)
            .map((e) => ({
              klass: e.klass, action: e.action,
              dedupe_key: e.dedupe_key, created_at: e.created_at,
            })),
        }
      }
      if (sql.includes('SELECT created_at FROM notification_events')) {
        const [userId, dedupeKey, since] = values
        const rows = events
          .filter((e) => e.user_id === userId && e.dedupe_key === dedupeKey && e.created_at >= since)
          .sort((a, b) => b.created_at - a.created_at)
        return { rows: rows.slice(0, 1).map((e) => ({ created_at: e.created_at })) }
      }
      if (sql.includes('INSERT INTO notification_events')) {
        const [user_id, klass, action, dedupe_key, title, body, url, payload, created_at] = values
        const event = {
          id: `event-${nextId++}`, user_id, klass, action, dedupe_key,
          title, body, url, payload: JSON.parse(payload), created_at,
          delivered_at: null,
        }
        events.push(event)
        return { rows: [{ id: event.id }], rowCount: 1 }
      }
      if (sql.includes('UPDATE notification_events') && sql.includes('payload = payload')) {
        const event = events.find((e) => e.id === values[0] && e.user_id === values[1])
        if (event) event.delivered_at = new Date()
        return { rows: [], rowCount: event ? 1 : 0 }
      }
      if (sql.includes('SELECT DISTINCT user_id')) {
        const [before] = values
        const userIds = [...new Set(events
          .filter((e) => e.action === 'digest' && !e.delivered_at && e.created_at <= before)
          .map((e) => e.user_id))]
        return { rows: userIds.map((user_id) => ({ user_id })) }
      }
      if (sql.includes("action = 'digest' AND delivered_at IS NULL") || sql.includes('id = ANY')) {
        if (sql.startsWith('UPDATE')) {
          const [userId, ids] = values
          let count = 0
          for (const event of events) {
            if (event.user_id === userId && ids.includes(event.id)) {
              event.delivered_at = new Date()
              count += 1
            }
          }
          return { rows: [], rowCount: count }
        }
        const [userId, before] = values
        return {
          rows: events
            .filter((e) => e.user_id === userId && e.action === 'digest' &&
              !e.delivered_at && e.created_at <= before)
            .map((e) => ({ id: e.id, title: e.title, body: e.body, created_at: e.created_at })),
        }
      }
      if (sql.includes('SELECT id, klass, action')) {
        const [userId, limit] = values
        return {
          rows: events.filter((e) => e.user_id === userId)
            .sort((a, b) => b.created_at - a.created_at).slice(0, limit),
        }
      }
      if (sql.includes('SELECT 1 FROM notification_events')) {
        const [userId, dedupeKey, since] = values
        const found = events.some((e) =>
          e.user_id === userId && e.dedupe_key === dedupeKey && e.created_at >= since)
        return { rows: found ? [{ '?column?': 1 }] : [] }
      }
      throw new Error(`Unexpected query: ${sql}`)
    },
    async connect() {
      return { query: db.query, release() {} }
    },
  }
  return db
}

const noon = new Date('2026-12-17T11:00:00Z') // 12:00 Africa/Lagos
const night = new Date('2026-12-17T22:30:00Z') // 23:30 Africa/Lagos

test('job classification: routine batches, approval urgent, cancelled quiet', () => {
  assert.deepEqual(classifyJobNotification('completed'), { klass: 'digest', urgent: false })
  assert.deepEqual(classifyJobNotification('waiting_approval'), { klass: 'interrupt', urgent: true })
  assert.deepEqual(classifyJobNotification('failed'), { klass: 'interrupt', urgent: false })
  assert.deepEqual(classifyJobNotification('cancelled'), { klass: 'silent', urgent: false })
})

test('10 routine events in an hour batch into one digest push, not 10 pings', async () => {
  const database = fakeDb()
  const pushes = []
  const sendPush = async (request) => {
    pushes.push(request)
    return { configured: true, sent: 1, removed: 0, failed: 0 }
  }
  for (let i = 0; i < 10; i += 1) {
    const result = await dispatchNotification({
      userId: 'user-1', klass: 'digest', dedupeKey: `job:${i}:completed`,
      title: 'Biz finished a task', timezone: 'Africa/Lagos',
      now: new Date(noon.getTime() + i * 60_000), database, sendPush,
    })
    // First digest of the day may push; the rest must not.
    assert.ok(['push', 'store_only', 'digest'].includes(result.action))
  }
  assert.ok(pushes.length <= 1, `routine pushes: ${pushes.length}`)
  const stored = await listNotificationEvents({ userId: 'user-1', database })
  assert.equal(stored.length, 10)
  // A later flush cannot push a second digest the same day.
  const flush = await flushNotificationDigest({
    userId: 'user-1', timezone: 'Africa/Lagos',
    now: new Date(noon.getTime() + 2 * 60 * 60 * 1000),
    minAgeMs: 0, database, sendPush,
  })
  assert.equal(flush.flushed, 0)
  assert.ok(pushes.length <= 1)
})

test('batched digest flush sends one summary after the coalescing window', async () => {
  const database = fakeDb()
  const pushes = []
  const sendPush = async (request) => {
    pushes.push(request)
    return { configured: true, sent: 1, removed: 0, failed: 0 }
  }
  // Seed pending digest events directly (as demoted routine updates).
  for (let i = 0; i < 3; i += 1) {
    database.events.push({
      id: `seed-${i}`, user_id: 'user-1', klass: 'digest', action: 'digest',
      dedupe_key: `job:${i}`, title: `Task ${i} done`, body: '', url: '/',
      payload: {}, created_at: noon, delivered_at: null,
    })
  }
  const early = await flushNotificationDigest({
    userId: 'user-1', timezone: 'Africa/Lagos',
    now: new Date(noon.getTime() + 5 * 60_000), database, sendPush,
  })
  assert.equal(early.flushed, 0)
  assert.equal(pushes.length, 0)
  const flushed = await flushNotificationDigest({
    userId: 'user-1', timezone: 'Africa/Lagos',
    now: new Date(noon.getTime() + 15 * 60_000), database, sendPush,
  })
  assert.equal(flushed.flushed, 1)
  assert.equal(pushes.length, 1)
  assert.match(pushes[0].notification.body, /3 Biz updates/)
  assert.ok(database.events.every((e) => e.action !== 'digest' || e.delivered_at))
})

test('urgent interrupt pushes immediately at night; routine stays quiet; dedupe holds', async () => {
  const database = fakeDb()
  const pushes = []
  const sendPush = async (request) => {
    pushes.push(request)
    return { configured: true, sent: 1, removed: 0, failed: 0 }
  }
  const urgent = await dispatchNotification({
    userId: 'user-1', klass: 'interrupt', urgent: true,
    dedupeKey: 'job:9:waiting_approval', title: 'Biz needs your approval',
    timezone: 'Africa/Lagos', now: night, database, sendPush,
  })
  assert.equal(urgent.action, 'push')
  assert.equal(pushes.length, 1)
  const duplicate = await dispatchNotification({
    userId: 'user-1', klass: 'interrupt', urgent: true,
    dedupeKey: 'job:9:waiting_approval', title: 'Biz needs your approval',
    timezone: 'Africa/Lagos', now: new Date(night.getTime() + 60_000),
    database, sendPush,
  })
  assert.equal(duplicate.action, 'store_only')
  assert.equal(pushes.length, 1)
  const routine = await dispatchNotification({
    userId: 'user-1', klass: 'digest', dedupeKey: 'job:10:completed',
    title: 'Biz finished a task', timezone: 'Africa/Lagos',
    now: night, database, sendPush,
  })
  assert.notEqual(routine.action, 'push')
  assert.equal(pushes.length, 1)
  const silent = await dispatchNotification({
    userId: 'user-1', klass: 'silent', dedupeKey: 'job:11:cancelled',
    title: 'Biz task cancelled', timezone: 'Africa/Lagos',
    now: noon, database, sendPush,
  })
  assert.equal(silent.action, 'store_only')
  assert.equal(pushes.length, 1)
  // Quiet-inside record: everything is stored for the in-app list.
  const stored = await listNotificationEvents({ userId: 'user-1', database })
  assert.equal(stored.length, 4)
  assert.deepEqual(await listNotificationEvents({ userId: 'user-2', database }), [])
})

test('interrupt cap demotes to digest instead of dropping or spamming', async () => {
  const database = fakeDb()
  let pushes = 0
  const sendPush = async () => {
    pushes += 1
    return { configured: true, sent: 1, removed: 0, failed: 0 }
  }
  const actions = []
  for (let i = 0; i < 8; i += 1) {
    const result = await dispatchNotification({
      userId: 'user-1', klass: 'interrupt', dedupeKey: `fail:${i}`,
      title: 'Biz needs your attention', timezone: 'Africa/Lagos',
      now: new Date(noon.getTime() + i * 1000), database, sendPush,
    })
    actions.push(result.action)
  }
  assert.equal(actions.filter((a) => a === 'push').length, 6)
  assert.equal(actions.filter((a) => a === 'digest').length, 2)
  assert.equal(pushes, 6)
})

test('missing notification table: urgent falls back to direct push, routine does not fake-send', async () => {
  const database = {
    async query() {
      throw Object.assign(new Error('relation "notification_events" does not exist'), { code: '42P01' })
    },
  }
  let pushes = 0
  const sendPush = async () => {
    pushes += 1
    return { configured: true, sent: 1, removed: 0, failed: 0 }
  }
  const urgent = await dispatchNotification({
    userId: 'user-1', klass: 'interrupt', urgent: true, title: 'Approval',
    now: noon, database, sendPush,
  })
  assert.equal(urgent.action, 'push')
  assert.equal(urgent.fallback, true)
  const routine = await dispatchNotification({
    userId: 'user-1', klass: 'digest', title: 'Done', now: noon, database, sendPush,
  })
  assert.equal(routine.action, 'store_only')
  assert.equal(routine.sent, 0)
  assert.equal(pushes, 1)
})
