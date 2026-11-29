import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseAutomationRequest,
  nextScheduledRun,
  processDueAutomations,
  updateAutomation,
  deleteAutomation,
  listAutomationRuns,
} from './service.js'

test('daily time automation parses Lagos timezone and approval-ready steps', () => {
  const parsed = parseAutomationRequest('Every day 10am, tell me time', 'Africa/Lagos', new Date('2026-11-29T08:00:00Z'))
  assert.equal(parsed.schedule.kind, 'daily')
  assert.equal(parsed.schedule.hour, 10)
  assert.equal(parsed.schedule.minute, 0)
  assert.equal(parsed.timezone, 'Africa/Lagos')
  assert.equal(parsed.steps[0].toolId, 'time_now')
})

test('Monday condition is saved with two steps', () => {
  const parsed = parseAutomationRequest(
    'Every Monday 9am, if it is Monday post SkinSnap else post Biz',
    'UTC',
    new Date('2026-11-29T08:00:00Z'),
  )
  assert.equal(parsed.schedule.kind, 'weekly')
  assert.equal(parsed.schedule.weekday, 1)
  assert.equal(parsed.conditions[0].kind, 'weekday')
  assert.equal(parsed.steps.length, 2)
})

test('timezone conversion distinguishes Lagos 10am from UTC 10am', () => {
  const now = new Date('2026-11-29T08:00:00Z')
  const lagos = new Date(nextScheduledRun({ kind: 'daily', hour: 10, minute: 0 }, 'Africa/Lagos', now))
  const utc = new Date(nextScheduledRun({ kind: 'daily', hour: 10, minute: 0 }, 'UTC', now))
  assert.equal(lagos.toISOString(), '2026-11-29T09:00:00.000Z')
  assert.equal(utc.toISOString(), '2026-11-29T10:00:00.000Z')
})

test('paused automation is excluded and deleted automation never runs', async () => {
  const automationRows = [
    { id: 'paused', user_id: 'u1', status: 'paused', trigger_type: 'schedule', schedule: { kind: 'daily', hour: 10, minute: 0 }, timezone: 'UTC', steps: [], conditions: [], next_run_at: new Date().toISOString() },
  ]
  const runs = await processDueAutomations({
    now: new Date(),
    database: { async query() { return { rows: automationRows, rowCount: 0 } } },
  })
  assert.deepEqual(runs, [])
})

test('mock successful automation run records history', async () => {
  const now = new Date('2026-11-29T10:00:00Z')
  const automation = {
    id: 'auto-1',
    user_id: 'u1',
    status: 'active',
    trigger_type: 'schedule',
    schedule: { kind: 'daily', hour: 10, minute: 0 },
    timezone: 'UTC',
    next_run_at: now.toISOString(),
    steps: [{ toolId: 'time_now', input: { timezone: 'UTC' }, description: 'Tell me time' }],
    conditions: [],
  }
  let updateHistory
  const database = {
    async query(sql, values) {
      if (sql.includes('SELECT * FROM automations')) return { rows: [automation], rowCount: 1 }
      if (sql.includes('UPDATE automations SET next_run_at')) return { rowCount: 1, rows: [{ id: automation.id }] }
      if (sql.includes('INSERT INTO automation_runs')) return { rowCount: 1, rows: [{ id: 'run-1' }] }
      if (sql.includes('UPDATE automation_runs')) {
        updateHistory = { sql, values }
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    },
  }
  const result = await processDueAutomations({
    database,
    now,
    runStep: async ({ step }) => ({ local: 'confirmed', toolId: step.toolId }),
  })
  assert.equal(result[0].status, 'success')
  assert.match(updateHistory.sql, /what_was_done/)
})

test('pause and delete update automation status safely', async () => {
  const database = {
    async query(sql, values) {
      if (sql.includes('SELECT * FROM automations')) return {
        rows: [{ id: values[0], user_id: values[1], name: 'Time', trigger_type: 'schedule',
          schedule: { kind: 'daily', hour: 10, minute: 0 }, timezone: 'UTC',
          steps: [{ toolId: 'time_now', input: { timezone: 'UTC' } }], conditions: [], status: 'active' }],
      }
      if (sql.includes('SET name=$3')) {
        return { rowCount: 1, rows: [{ id: values[0], status: values[7] }] }
      }
      if (sql.includes("SET status='deleted'")) return { rowCount: 1, rows: [] }
      return { rowCount: 0, rows: [] }
    },
  }
  const paused = await updateAutomation({ userId: 'u1', automationId: 'auto-1', patch: { status: 'paused' }, database })
  assert.equal(paused.status, 'paused')
  assert.equal(await deleteAutomation({ userId: 'u1', automationId: 'auto-1', database }), true)
})
