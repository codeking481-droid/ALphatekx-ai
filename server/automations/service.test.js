import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseAutomationRequest,
  nextScheduledRun,
  processDueAutomations,
  executeAutomationStep,
  updateAutomation,
  deleteAutomation,
  listAutomationRuns,
} from './service.js'
import { registerTool } from '../tools/registry.js'

test('daily time automation parses Lagos timezone and approval-ready steps', () => {
  const parsed = parseAutomationRequest('Every day 10am, tell me time', 'Africa/Lagos', new Date('2026-11-29T08:00:00Z'))
  assert.equal(parsed.schedule.kind, 'daily')
  assert.equal(parsed.schedule.hour, 10)
  assert.equal(parsed.schedule.minute, 0)
  assert.equal(parsed.timezone, 'Africa/Lagos')
  assert.equal(parsed.steps[0].toolId, 'time_now')
})

test('scheduled requests preserve the actual task for execution through Biz tools', () => {
  const parsed = parseAutomationRequest(
    'Every day at 9am, research fresh AI news and summarize the three most important stories.',
    'America/Chicago',
    new Date('2026-11-29T08:00:00Z'),
  )

  assert.deepEqual(parsed.steps, [{
    toolId: 'biz_chat_task',
    input: { prompt: 'research fresh AI news and summarize the three most important stories.' },
    description: 'Run the scheduled request through Biz tools and approval flow.',
  }])
})

test('one-week LinkedIn request becomes a distinct daily series starting tomorrow at 10am', () => {
  const parsed = parseAutomationRequest(
    'post on LinkedIn for 1 week for me, about python programming',
    'America/Chicago',
    new Date('2026-11-29T21:00:00Z'),
  )

  assert.equal(parsed.name, 'LinkedIn python programming 1 Week')
  assert.deepEqual(parsed.schedule, {
    kind: 'daily',
    hour: 10,
    minute: 0,
    startAt: '2026-11-30T16:00:00.000Z',
    maxRuns: 7,
  })
  assert.equal(parsed.steps[0].toolId, 'linkedin_series_draft')
  assert.equal(parsed.steps[0].input.topic, 'python programming')
})

test('series draft automation queues one day prompt in the original conversation', async () => {
  let insertedInput
  await executeAutomationStep({
    automation: {
      user_id: 'u1',
      project_id: null,
      timezone: 'Africa/Lagos',
      name: 'LinkedIn Python 1 Week',
    },
    step: {
      toolId: 'linkedin_series_draft',
      input: { topic: 'Python', totalRuns: 7, conversation_id: 'conversation-1' },
    },
    runId: 'run-3',
    runNumber: 3,
    database: {
      async query(_sql, values) {
        insertedInput = JSON.parse(values[1])
        return { rows: [{ id: 'job-3' }] }
      },
    },
  })

  test('scheduled Biz steps enqueue a normal chat job with approvals intact', async () => {
    let insertedInput
    const result = await executeAutomationStep({
      automation: {
        user_id: 'u1',
        project_id: null,
        timezone: 'UTC',
        name: 'Daily research',
      },
      step: {
        toolId: 'biz_chat_task',
        input: { prompt: 'Find fresh AI news and summarize it.', conversation_id: 'conversation-1' },
      },
      runId: 'run-4',
      runNumber: 1,
      database: {
        async query(_sql, values) {
          insertedInput = JSON.parse(values[1])
          return { rows: [{ id: 'job-4' }] }
        },
      },
    })

    test('scheduled read-only tools receive the owning user and database context', async () => {
      let received
      const unregister = registerTool({
        id: 'automation_test_read',
        name: 'Automation test read',
        description: 'Read-only test tool.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        permissions: ['tool:read'],
        readOnly: true,
        requiresApproval: false,
        validate: () => true,
        execute: async (context) => {
          received = context
          return { read: true }
        },
      })
      const database = {}
      try {
        const result = await executeAutomationStep({
          automation: { user_id: 'u1' },
          step: { toolId: 'automation_test_read', input: {} },
          database,
        })
        assert.deepEqual(result, { read: true })
        assert.equal(received.userId, 'u1')
        assert.equal(received.database, database)
      } finally {
        unregister()
      }
    })

    assert.deepEqual(result, { queued: true, jobId: 'job-4' })
    assert.equal(insertedInput.automation_run_id, 'run-4')
    assert.equal(insertedInput.conversation_id, 'conversation-1')
    assert.match(insertedInput.message, /Find fresh AI news/)
    assert.match(insertedInput.message, /normal approval/)
  })

  assert.equal(insertedInput.automation_run_id, 'run-3')
  assert.equal(insertedInput.conversation_id, 'conversation-1')
  assert.match(insertedInput.message, /Day 3\/7/)
  assert.match(insertedInput.message, /conditionals and loops/i)
  assert.match(insertedInput.message, /hook.*lesson or story.*hashtags.*call to action/i)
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
      if (sql.includes('FROM automations a')) return { rows: [{ ...automation, runs_done: 0 }], rowCount: 1 }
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

test('last bounded series run completes the automation and does not schedule an eighth draft', async () => {
  const now = new Date('2026-11-29T10:00:00Z')
  const automation = {
    id: 'series-1',
    user_id: 'u1',
    status: 'active',
    trigger_type: 'schedule',
    schedule: { kind: 'daily', hour: 10, minute: 0, maxRuns: 7 },
    timezone: 'UTC',
    next_run_at: now.toISOString(),
    runs_done: 6,
    steps: [{ toolId: 'linkedin_series_draft', input: { topic: 'Python', totalRuns: 7 } }],
    conditions: [],
  }
  const statements = []
  const database = {
    async query(sql) {
      statements.push(sql)
      if (sql.includes('FROM automations a')) return { rows: [automation], rowCount: 1 }
      if (sql.includes('UPDATE automations SET next_run_at')) return { rowCount: 1, rows: [{ id: automation.id }] }
      if (sql.includes('INSERT INTO automation_runs')) return { rowCount: 1, rows: [{ id: 'run-7' }] }
      return { rowCount: 1, rows: [] }
    },
  }

  const result = await processDueAutomations({
    database,
    now,
    runStep: async ({ runNumber }) => ({ queued: true, day: runNumber }),
  })

  assert.equal(result[0].status, 'running')
  assert.match(statements.find((sql) => sql.includes('UPDATE automations SET next_run_at')), /'completed'/)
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
