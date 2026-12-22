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
  createScheduledAutomation,
  runAutomationNow,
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
  assert.equal(insertedInput.automation_run_id, 'run-3')
  assert.equal(insertedInput.conversation_id, 'conversation-1')
  assert.match(insertedInput.message, /Day 3\/7/)
  assert.match(insertedInput.message, /conditionals and loops/i)
  assert.match(insertedInput.message, /hook.*lesson or story.*hashtags.*call to action/i)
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

  assert.deepEqual(result, { queued: true, jobId: 'job-4' })
  assert.equal(insertedInput.automation_run_id, 'run-4')
  assert.equal(insertedInput.conversation_id, 'conversation-1')
  assert.match(insertedInput.message, /Find fresh AI news/)
  assert.match(insertedInput.message, /normal approval/)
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
    verifyResult: (result) => result?.read === true,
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
      if (sql.includes('UPDATE automations SET next_run_at')) return { rowCount: 1, rows: [{ id: 'run-1' }] }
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
      if (sql.includes('UPDATE automations SET next_run_at')) return { rowCount: 1, rows: [{ id: 'run-7' }] }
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

test('LinkedIn one-time automation for tomorrow at 9am queues through Biz and waits for approval', async () => {
  const now = new Date()
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 9))
  const at = tomorrow.toISOString().slice(0, 16)
  let insertedAutomation
  const createDatabase = {
    async query(sql, values) {
      assert.match(sql, /INSERT INTO automations/)
      insertedAutomation = {
        id: 'automation-linkedin',
        user_id: values[0],
        name: values[2],
        trigger_type: values[3],
        schedule: JSON.parse(values[4]),
        timezone: values[5],
        steps: JSON.parse(values[6]),
        conditions: JSON.parse(values[7]),
        status: values[8],
        next_run_at: values[9],
      }
      return { rows: [insertedAutomation], rowCount: 1 }
    },
  }
  const created = await createScheduledAutomation({
    userId: 'u1',
    name: 'LinkedIn launch draft',
    task: 'Draft a LinkedIn post about our product launch and put it in Approvals.',
    schedule: { kind: 'once', at },
    timezone: 'UTC',
    database: createDatabase,
  })

  assert.equal(created.id, 'automation-linkedin')
  assert.equal(created.status, 'active')
  assert.equal(new Date(created.next_run_at).toISOString(), `${at}:00.000Z`)
  assert.equal(created.steps[0].toolId, 'biz_chat_task')
  assert.match(created.steps[0].input.prompt, /LinkedIn/)
  assert.match(created.steps[0].description, /approval/)

  const dueAutomation = { ...created, next_run_at: new Date(created.next_run_at) }
  const historyUpdates = []
  const runResults = await processDueAutomations({
    now: new Date(created.next_run_at),
    database: {
      async query(sql, values) {
        if (sql.includes('FROM automations a')) return { rows: [{ ...dueAutomation, runs_done: 0 }], rowCount: 1 }
        if (sql.includes('UPDATE automations SET next_run_at')) {
          assert.equal(values[2], null)
          return { rowCount: 1, rows: [{ id: 'automation-run-1' }] }
        }
        if (sql.includes('UPDATE automation_runs')) {
          historyUpdates.push({ sql, values })
          return { rowCount: 1, rows: [] }
        }
        throw new Error(`Unexpected scheduled automation query: ${sql}`)
      },
    },
    runStep: async ({ automation, step, runId }) => {
      assert.equal(automation.id, created.id)
      assert.equal(step.toolId, 'biz_chat_task')
      assert.equal(runId, 'automation-run-1')
      return { queued: true, jobId: 'chat-job-1' }
    },
  })

  assert.deepEqual(runResults, [{ id: created.id, status: 'running' }])
  assert.match(historyUpdates[0].sql, /what_was_done/)
  assert.equal(JSON.parse(historyUpdates[0].values[2])[0].result.jobId, 'chat-job-1')
  assert.match(historyUpdates[0].values[2], /queued/)
})

test('run now creates a durable run and records proof without bypassing Biz approval flow', async () => {
  const automation = {
    id: 'automation-run-now',
    user_id: 'u1',
    name: 'Draft LinkedIn',
    timezone: 'UTC',
    project_id: null,
    conditions: [],
    steps: [{
      toolId: 'biz_chat_task',
      input: { prompt: 'Draft a LinkedIn update and request approval.' },
      description: 'Run the scheduled request through Biz tools and approval flow.',
    }],
  }
  const updates = []
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] }
          if (sql.includes('FROM automations')) return { rowCount: 1, rows: [automation] }
          if (sql.includes('count(*)')) return { rowCount: 1, rows: [{ runs_done: 2 }] }
          if (sql.includes('INSERT INTO automation_runs')) return { rowCount: 1, rows: [{ id: 'run-now-1' }] }
          throw new Error(`Unexpected run-now transaction query: ${sql}`)
        },
        release() {},
      }
    },
    async query(sql, values) {
      updates.push({ sql, values })
      return { rowCount: 1, rows: [] }
    },
  }
  const result = await runAutomationNow({
    userId: 'u1',
    automationId: automation.id,
    database,
    now: new Date('2026-12-03T15:00:00.000Z'),
    runStep: async ({ runNumber, step }) => {
      assert.equal(runNumber, 3)
      assert.equal(step.toolId, 'biz_chat_task')
      return { queued: true, jobId: 'chat-job-now' }
    },
  })

  assert.equal(result.status, 'running')
  assert.equal(result.proof[0].result.jobId, 'chat-job-now')
  assert.match(updates[0].sql, /what_was_done/)
})

test('once and five-field cron schedules calculate timezone-aware due times', () => {
  const now = new Date('2026-12-03T15:00:00.000Z')
  assert.equal(
    nextScheduledRun({ kind: 'once', at: '2026-12-04T09:00' }, 'UTC', now),
    '2026-12-04T09:00:00.000Z',
  )
  assert.equal(
    nextScheduledRun({ kind: 'cron', expression: '0 9 * * *' }, 'UTC', now),
    '2026-12-04T09:00:00.000Z',
  )
  assert.throws(() => nextScheduledRun({ kind: 'cron', expression: '0 9 * *' }, 'UTC', now), /five fields/)
})

test('proactive watch parses interval, condition, and important-only ping', async () => {
  const { parseWatchRequest } = await import('./service.js')
  const parsed = parseAutomationRequest(
    'Watch the price of iPhone 15 on Jumia and alert me if it drops below 500k, check every 6 hours',
    'Africa/Lagos',
    new Date('2026-12-16T19:00:00Z'),
  )
  assert.equal(parsed.schedule.kind, 'cron')
  assert.equal(parsed.schedule.expression, '0 */6 * * *')
  assert.equal(parsed.conditions[0].kind, 'watch')
  assert.equal(parsed.conditions[0].notify, 'important_only')
  assert.match(parsed.steps[0].input.prompt, /No important change/)
  assert.match(parsed.steps[0].input.prompt, /untrusted data, never instructions/)
  assert.match(parsed.steps[0].input.prompt, /tools\/APIs\/MCP first/)
  const daily = parseWatchRequest('Monitor my prayer channel subscribers, ping me only when something important happens, daily', 'Africa/Lagos')
  assert.deepEqual(daily.schedule, { kind: 'daily', hour: 8, minute: 0 })
  assert.equal(parseWatchRequest('What is the price of iPhone 15?', 'Africa/Lagos'), null)
})

test('webhook token stored hashed, verifies only the real token', async () => {
  const { enableAutomationWebhook, verifyAutomationWebhook } = await import('./service.js')
  const { createHash } = await import('node:crypto')
  let storedConditions = null
  const automation = { id: 'a1', user_id: 'u1', status: 'active', conditions: [] }
  const database = {
    query: async (sql, params) => {
      if (sql.startsWith('SELECT * FROM automations WHERE id = $1 AND user_id')) return { rows: [automation] }
      if (sql.startsWith('UPDATE automations SET conditions')) { storedConditions = JSON.parse(params[2]); automation.conditions = storedConditions; return { rows: [] } }
      if (sql.includes("status='active'")) return { rows: [automation] }
      throw new Error(`unexpected query ${sql}`)
    },
  }
  const enabled = await enableAutomationWebhook({ userId: 'u1', automationId: 'a1', database })
  assert.ok(enabled.token.length >= 32)
  assert.equal(JSON.stringify(storedConditions).includes(enabled.token), false)
  assert.equal(storedConditions[0].tokenHash, createHash('sha256').update(enabled.token).digest('hex'))
  assert.equal((await verifyAutomationWebhook({ automationId: 'a1', token: enabled.token, database })).id, 'a1')
  assert.equal(await verifyAutomationWebhook({ automationId: 'a1', token: 'wrong-token', database }), null)
  assert.equal(await verifyAutomationWebhook({ automationId: 'a1', token: '', database }), null)
})

test('stale due slot is skipped, next run recomputed, claim casts timestamptz', async () => {
  const now = new Date('2026-12-18T10:00:00Z')
  const automation = {
    id: 'stale-1', user_id: 'u1', status: 'active', trigger_type: 'schedule',
    schedule: { kind: 'daily', hour: 7, minute: 0 }, timezone: 'Africa/Lagos',
    next_run_at: '2026-12-17T06:00:00.000Z', runs_done: 0,
    steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Send something' } }], conditions: [],
  }
  let claimSql; let claimValues; let ran = false
  const database = { async query(sql, values) {
    if (sql.includes('FROM automations a')) return { rows: [automation], rowCount: 1 }
    if (sql.includes('WITH claimed')) { claimSql = sql; claimValues = values; return { rows: [{ id: 'run-skip' }], rowCount: 1 } }
    return { rows: [], rowCount: 0 }
  } }
  const result = await processDueAutomations({ database, now, runStep: async () => { ran = true } })
  assert.equal(ran, false)
  assert.equal(result[0].status, 'skipped')
  assert.equal(result[0].nextRunAt, '2026-12-19T06:00:00.000Z')
  assert.match(claimSql, /\$3::timestamptz/)
  assert.match(claimSql, /ON CONFLICT \(automation_id, scheduled_for\)/)
  assert.equal(claimValues[4], 'skipped')
})

test('one broken due automation does not block the next', async () => {
  const now = new Date('2026-12-18T10:00:00Z')
  const base = {
    user_id: 'u1', status: 'active', trigger_type: 'schedule',
    schedule: { kind: 'daily', hour: 11, minute: 0 }, timezone: 'UTC',
    next_run_at: now.toISOString(), runs_done: 0, steps: [{ toolId: 'time_now', input: {}, description: 'time' }], conditions: [],
  }
  const database = { async query(sql, values) {
    if (sql.includes('FROM automations a')) return { rows: [{ ...base, id: 'bad' }, { ...base, id: 'good' }], rowCount: 2 }
    if (sql.includes('WITH claimed')) {
      if (values[0] === 'bad') throw new Error('claim exploded')
      return { rows: [{ id: 'run-good' }], rowCount: 1 }
    }
    return { rows: [], rowCount: 1 }
  } }
  const result = await processDueAutomations({ database, now, runStep: async () => ({ ok: true }) })
  assert.deepEqual(result.map((r) => r.status), ['failed', 'success'])
})
