import test from 'node:test'
import assert from 'node:assert/strict'
import { formatSseEvent, streamJobEvents } from './stream.js'
import { cancelOwnedJob, markRunningJobCancelled } from './service.js'
import { createJobWorker } from './worker.js'

const noSleep = async () => {}

test('job stream emits ordered snapshot/progress events and a final done event', async () => {
  const states = [
    { id: 'job-1', status: 'queued', progress: { stage: 'queued', message: 'Waiting.' } },
    { id: 'job-1', status: 'running', progress: { stage: 'planning', message: 'Planning.' } },
    { id: 'job-1', status: 'running', progress: { stage: 'planning', message: 'Planning.' } },
    { id: 'job-1', status: 'running', progress: { stage: 'writing', message: 'Writing.' } },
    {
      id: 'job-1',
      status: 'completed',
      progress: { stage: 'done', message: 'Finished.' },
      result: { reply: 'All done.' },
      completed_at: '2026-12-15T07:01:00.000Z',
    },
  ]
  let index = 0
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-1',
    database: {},
    getJob: async () => states[Math.min(index++, states.length - 1)],
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.deepEqual(events.map((event) => event.type), ['snapshot', 'progress', 'progress', 'done'])
  assert.deepEqual(events.map((event) => event.sequence), [1, 2, 3, 4])
  assert.deepEqual(events.map((event) => event.status), ['queued', 'running', 'running', 'completed'])
  assert.equal(events[3].result.reply, 'All done.')
  assert.ok(events[3].eventId)
  assert.match(formatSseEvent(events[3]), new RegExp(`^id: ${events[3].eventId}\\nevent: done\\ndata: \\{.*\\}\\n\\n$`))
})

test('job stream ends immediately with done for an already-terminal job', async () => {
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-2',
    database: {},
    getJob: async () => ({ id: 'job-2', status: 'failed', progress: { stage: 'failed' }, error: { message: 'Boom.' } }),
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'done')
  assert.equal(events[0].status, 'failed')
  assert.equal(events[0].error.message, 'Boom.')
})

test('job stream refuses another user\'s job (ownership-scoped lookup)', async () => {
  await assert.rejects(async () => {
    for await (const event of streamJobEvents({
      userId: 'user-2',
      jobId: 'job-1',
      database: {},
      // getOwnedJob returns null when the job belongs to someone else.
      getJob: async ({ userId }) => (userId === 'user-1' ? { id: 'job-1', status: 'running' } : null),
      sleep: noSleep,
    })) {
      assert.fail(`unexpected event ${JSON.stringify(event)}`)
    }
  }, (error) => error.status === 404 && /not found/i.test(error.message))
})

test('cancel mid-run aborts the handler, records cancelled (not failed), keeps partial progress, next job still runs', async () => {
  const jobs = [
    { id: 'job-long', user_id: 'user-1', input: { message: 'long task', attachments: [] } },
    { id: 'job-next', user_id: 'user-1', input: { message: 'next task', attachments: [] } },
  ]
  let claimIndex = 0
  let cancelRequested = false
  const progressSeen = []
  const cancelled = []
  const failed = []
  const completed = []
  const worker = createJobWorker({
    database: {},
    registry: {},
    workerId: 'worker-cancel',
    heartbeatMs: 5,
    maxJobDurationMs: 60_000,
    claim: async () => jobs[claimIndex++] || null,
    heartbeat: async () => ({ cancelRequested }),
    updateProgress: async ({ jobId, progress }) => progressSeen.push({ jobId, ...progress }),
    processChat: async ({ jobId, signal, onProgress }) => {
      if (jobId === 'job-next') {
        completed.push(jobId)
        return
      }
      await onProgress({ stage: 'writing', message: 'Halfway through the draft.' })
      cancelRequested = true
      await new Promise((resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
    cancel: async ({ jobId }) => cancelled.push(jobId),
    fail: async ({ jobId }) => failed.push(jobId),
    notifyPush: async () => ({ configured: false, sent: 0, removed: 0, failed: 0 }),
  })

  assert.equal(await worker.runNext(), true)
  assert.deepEqual(cancelled, ['job-long'])
  assert.deepEqual(failed, [])
  assert.deepEqual(completed, [])
  assert.ok(progressSeen.some((entry) =>
    entry.jobId === 'job-long' && entry.stage === 'writing'))

  cancelRequested = false
  assert.equal(await worker.runNext(), true)
  assert.deepEqual(completed, ['job-next'])
})

test('markRunningJobCancelled preserves partial progress in the cancelled record', async () => {
  let sql = ''
  const database = {
    query: async (statement) => {
      sql += statement
      return { rowCount: 1, rows: [] }
    },
  }
  assert.equal(await markRunningJobCancelled({ jobId: 'job-1', workerId: 'w1', database }), true)
  assert.match(sql, /status = 'cancelled'/)
  assert.match(sql, /'partial', progress/)
})

function fakeCancelDatabase(job) {
  const statements = []
  return {
    statements,
    connect: async () => ({
      query: async (sql) => {
        statements.push(sql)
        if (sql.includes('FOR UPDATE')) return { rows: job ? [job] : [] }
        return { rows: [], rowCount: 1 }
      },
      release: () => {},
    }),
  }
}

test('cancelling a finished job honestly reports already-finished and changes nothing', async () => {
  const database = fakeCancelDatabase({ id: 'job-1', status: 'completed', agent_run_id: null })
  const result = await cancelOwnedJob({ userId: 'user-1', jobId: 'job-1', database })
  assert.equal(result.status, 'completed')
  assert.equal(result.already_finished, true)
  assert.equal(result.cancel_outcome, 'already_finished')
  assert.match(result.message, /already finished with status "completed"/)
  assert.equal(database.statements.some((sql) => sql.includes('UPDATE jobs')), false)
})

test('cancelling a running job requests cancellation; cancelling a queued job cancels it with partial progress kept', async () => {
  const runningDb = fakeCancelDatabase({ id: 'job-1', status: 'running', agent_run_id: null })
  const running = await cancelOwnedJob({ userId: 'user-1', jobId: 'job-1', database: runningDb })
  assert.equal(running.cancel_outcome, 'cancel_requested')
  assert.equal(running.already_finished, false)
  assert.ok(runningDb.statements.some((sql) => sql.includes('cancel_requested_at = now()')))

  const queuedDb = fakeCancelDatabase({ id: 'job-2', status: 'queued', agent_run_id: null })
  const queued = await cancelOwnedJob({ userId: 'user-1', jobId: 'job-2', database: queuedDb })
  assert.equal(queued.status, 'cancelled')
  assert.equal(queued.cancel_outcome, 'cancelled')
  assert.ok(queuedDb.statements.some((sql) => sql.includes("'partial', progress")))
})

test('cancelling a job owned by someone else returns null', async () => {
  const database = fakeCancelDatabase(null)
  assert.equal(await cancelOwnedJob({ userId: 'user-2', jobId: 'job-1', database }), null)
})

test('resume with Last-Event-ID suppresses the already-seen snapshot', async () => {
  const { jobEventId } = await import('./stream.js')
  const running = { id: 'job-3', status: 'running', progress: { stage: 'writing' }, updated_at: '2026-12-17T08:00:00.000Z' }
  const states = [running, running, { ...running, status: 'completed', progress: { stage: 'done' }, result: { reply: 'ok' } }]
  let index = 0
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-3',
    database: {},
    getJob: async () => states[Math.min(index++, states.length - 1)],
    lastEventId: jobEventId(running),
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'done')
  assert.equal(events[0].resumed, true)
})

test('resume still delivers a terminal state the client has not seen', async () => {
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-4',
    database: {},
    getJob: async () => ({ id: 'job-4', status: 'failed', progress: { stage: 'failed', partial: { draft: 'kept' } }, error: { message: 'Boom.' } }),
    lastEventId: 'some-older-event',
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'done')
  assert.equal(events[0].progress.partial.draft, 'kept')
})

test('heartbeat updated_at churn emits no phantom progress events', async () => {
  let tick = 0
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-hb',
    database: {},
    getJob: async () => {
      tick += 1
      if (tick > 6) {
        return { id: 'job-hb', status: 'completed', progress: { stage: 'done' }, result: { reply: 'ok' }, updated_at: `t${tick}` }
      }
      // Same durable progress; only the heartbeat timestamp moves.
      return { id: 'job-hb', status: 'running', progress: { stage: 'writing', message: 'Writing.' }, updated_at: `t${tick}` }
    },
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.deepEqual(events.map((event) => event.type), ['snapshot', 'done'])
  assert.ok(events.every((event) => event.emittedAt))
})

test('adaptive polling: fast after change, backs off while idle', async () => {
  const delays = []
  let tick = 0
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-adaptive',
    database: {},
    pollMs: 100,
    maxPollMs: 1000,
    getJob: async () => {
      tick += 1
      if (tick <= 5) return { id: 'job-adaptive', status: 'running', progress: { stage: 'writing' } }
      if (tick === 6) return { id: 'job-adaptive', status: 'running', progress: { stage: 'synthesizing' } }
      return { id: 'job-adaptive', status: 'completed', progress: { stage: 'done' }, result: { reply: 'ok' } }
    },
    sleep: async (ms) => delays.push(ms),
  })) {
    events.push(event)
  }
  assert.equal(events.length, 3)
  // Idle polls back off 160 -> 256 -> 410 -> 656; after the change
  // the interval resets to the fast 100ms poll.
  assert.deepEqual(delays, [100, 160, 256, 410, 656, 100])
})

test('transient lookup failures recover in-stream; repeated failure surfaces', async () => {
  let tick = 0
  const events = []
  for await (const event of streamJobEvents({
    userId: 'user-1',
    jobId: 'job-blip',
    database: {},
    getJob: async () => {
      tick += 1
      if (tick === 2 || tick === 3) throw new Error('connection reset')
      if (tick === 1) return { id: 'job-blip', status: 'running', progress: { stage: 'writing' } }
      return { id: 'job-blip', status: 'completed', progress: { stage: 'done' }, result: { reply: 'recovered' } }
    },
    sleep: noSleep,
  })) {
    events.push(event)
  }
  assert.deepEqual(events.map((event) => event.type), ['snapshot', 'done'])
  assert.equal(events[1].result.reply, 'recovered')

  await assert.rejects(async () => {
    for await (const event of streamJobEvents({
      userId: 'user-1',
      jobId: 'job-down',
      database: {},
      maxLookupFailures: 2,
      getJob: async () => { throw new Error('db down') },
      sleep: noSleep,
    })) {
      assert.fail(`unexpected event ${JSON.stringify(event)}`)
    }
  }, /db down/)
})
