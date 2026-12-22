import test from 'node:test'
import assert from 'node:assert/strict'
import { createJobWorker } from './worker.js'
import { recoverStaleJobs, submitChatJob, getOwnedJob } from './service.js'

test('job worker runs chat outside the HTTP submitter and passes a durable lease', async () => {
  const calls = []
  const notifications = []
  const registry = { name: 'shared-provider-registry' }
  const worker = createJobWorker({
    database: {},
    registry,
    workerId: 'worker-1',
    heartbeatMs: 60_000,
    maxJobDurationMs: 60_000,
    claim: async ({ workerId }) => {
      assert.equal(workerId, 'worker-1')
      return {
        id: 'job-1',
        user_id: 'user-1',
        input: {
          message: 'Search for current AI news',
          conversation_id: null,
          attachments: [],
          clarification_answers: [{ question_id: 'q1', answer_text: 'Use same text 7 times' }],
        },
      }
    },
    heartbeat: async () => ({ cancelRequested: false }),
    updateProgress: async ({ progress }) => calls.push(progress.stage),
    processChat: async (request) => {
      calls.push(request.jobId)
      assert.equal(request.workerId, 'worker-1')
      assert.equal(request.message, 'Search for current AI news')
      assert.deepEqual(request.clarificationAnswers, [{ question_id: 'q1', answer_text: 'Use same text 7 times' }])
      assert.equal(request.signal.aborted, false)
      assert.strictEqual(request.registry, registry)
      assert.strictEqual(request.motionRegistry, registry)
    },
    notifyPush: async ({ userId, jobId }) => notifications.push({ userId, jobId }),
  })

  assert.equal(await worker.runNext(), true)
  assert.deepEqual(calls, ['job-1'])
  assert.deepEqual(notifications, [{ userId: 'user-1', jobId: 'job-1' }])
})

test('approval continuation executes and resumes in the worker process', async () => {
  const calls = []
  const notifications = []
  const worker = createJobWorker({
    database: {},
    registry: {},
    workerId: 'worker-2',
    heartbeatMs: 60_000,
    maxJobDurationMs: 60_000,
    claim: async () => ({
      id: 'job-2',
      user_id: 'user-1',
      approval_id: 'approval-1',
      input: { message: 'Search for current AI news', attachments: [] },
    }),
    heartbeat: async () => ({ cancelRequested: false }),
    runApprovedTool: async ({ approvalId, jobId }) => {
      calls.push(`tool:${approvalId}:${jobId}`)
      return { status: 'verified', result: { results: [] } }
    },
    resumeApproval: async ({ approvalId, approvalResult, jobId, workerId }) => {
      calls.push(`resume:${approvalId}:${approvalResult.status}:${jobId}:${workerId}`)
    },
    notifyPush: async ({ jobId }) => notifications.push(jobId),
  })

  assert.equal(await worker.runNext(), true)
  assert.deepEqual(calls, ['tool:approval-1:job-2', 'resume:approval-1:verified:job-2:worker-2'])
  assert.deepEqual(notifications, ['job-2'])
})

test('worker restart recovery requeues only expired running jobs and fails exhausted attempts', async () => {
  let recoverQuery
  const database = {
    async query(sql) {
      if (sql.includes("SET status = 'cancelled'")) return { rowCount: 0 }
      recoverQuery = sql
      return { rows: [{ id: 'job-requeued', status: 'queued' }, { id: 'job-failed', status: 'failed' }] }
    },
  }
  const recovered = await recoverStaleJobs({ database })
  assert.match(recoverQuery, /status = 'running'/)
  assert.match(recoverQuery, /lease_expires_at <= now\(\)/)
  assert.deepEqual(recovered, { cancelled: 0, requeued: 1, failed: 1 })
})

test('slow provider job completes in the worker with real progress, directMode preserved', async () => {
  const progress = []
  let seenDirectMode = null
  const worker = createJobWorker({
    database: {},
    registry: {},
    workerId: 'worker-slow',
    heartbeatMs: 60_000,
    claim: async () => ({
      id: 'job-slow', user_id: 'user-1',
      input: { message: 'About python', attachments: [], direct_mode: true },
    }),
    heartbeat: async () => ({ cancelRequested: false }),
    updateProgress: async ({ progress: update }) => progress.push(update),
    processChat: async (request) => {
      seenDirectMode = request.directMode
      await request.onProgress({ stage: 'drafting', message: 'Draft 1 of 7 written…' })
      await new Promise((resolve) => setTimeout(resolve, 250)) // slow lane
      await request.onProgress({ stage: 'drafting', message: 'Draft 7 of 7 written…' })
    },
    notifyPush: async () => {},
  })
  const started = Date.now()
  assert.equal(await worker.runNext(), true)
  assert.ok(Date.now() - started >= 250)
  assert.equal(seenDirectMode, true)
  assert.deepEqual(progress.map((item) => item.message),
    ['Draft 1 of 7 written…', 'Draft 7 of 7 written…'])
})

test('fault injection: chat throw keeps checkpoint partial in fail record', async () => {
  let failArgs = null
  const worker = createJobWorker({
    database: {}, registry: {}, workerId: 'worker-checkpoint', heartbeatMs: 60_000,
    claim: async () => ({ id: 'job-cp', user_id: 'user-1', input: { message: 'Draft 7 posts', attachments: [] } }),
    heartbeat: async () => ({ cancelRequested: false }),
    updateProgress: async () => {},
    processChat: async (request) => {
      await request.onProgress({ stage: 'drafting', message: '3 of 7 drafts ready…', draftsCompleted: 3 })
      throw Object.assign(new Error('provider lanes exhausted'), { retryable: true })
    },
    fail: async (args) => { failArgs = args; return true },
    notifyPush: async () => {},
  })
  assert.equal(await worker.runNext(), true)
  assert.equal(failArgs.partial.draftsCompleted, 3)
  assert.match(failArgs.error.message, /provider lanes/)
})

test('fault injection: guest job deadline fails plainly with partial, never hangs', async () => {
  let failArgs = null
  const worker = createJobWorker({
    database: {}, registry: {}, workerId: 'worker-guest', heartbeatMs: 60_000,
    maxGuestDurationMs: 60,
    claimGuest: async () => ({ id: 'guest-1', input: { message: 'hello', timezone: 'UTC' } }),
    heartbeatGuest: async () => true,
    processGuest: async ({ onProgress }) => {
      onProgress({ stage: 'drafting', message: 'Working…' })
      await new Promise((resolve) => setTimeout(resolve, 5_000))
      return { reply: 'late' }
    },
    failGuest: async (args) => { failArgs = args; return true },
    completeGuest: async () => { throw new Error('must not complete after deadline') },
  })
  const started = Date.now()
  assert.equal(await worker.runNextGuest(), true)
  assert.ok(Date.now() - started < 2_000)
  assert.equal(failArgs.error.code, 'GUEST_TIMEOUT')
  assert.match(failArgs.error.message, /Tap Retry/)
  assert.equal(failArgs.error.partial.message, 'Working…')
})

// EX-27 owner path, fake-DB integration: the REAL submit/claim/
// heartbeat/progress SQL runs against an in-memory jobs table. The
// owner submits, leaves (zero status polls), the worker completes
// the job with nobody watching, and the owner returns to exactly one
// completed result — a duplicate submit never re-executes it.
test('owner leave-chat EX-27: submit, no polling, worker completes, return exactly once', async () => {
  const jobs = new Map()
  const seenSql = []
  let sequence = 0
  let ownerPolls = 0
  const database = {
    async query(sql, params = []) {
      seenSql.push(sql)
      if (/INSERT INTO jobs/i.test(sql)) {
        const [userId, inputJson, idempotencyKey] = params
        const duplicate = [...jobs.values()].find(
          (job) => job.user_id === userId && idempotencyKey && job.idempotency_key === idempotencyKey)
        if (duplicate) return { rows: [], rowCount: 0 }
        sequence += 1
        const job = {
          id: `job-${sequence}`, user_id: userId, status: 'queued',
          input: JSON.parse(inputJson), idempotency_key: idempotencyKey,
          progress: null, result: null, error: null, attempts: 0,
          conversation_id: null, approval_id: null, lease_owner: null,
          cancel_requested_at: null, created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(), started_at: null, completed_at: null,
        }
        jobs.set(job.id, job)
        return { rows: [{ id: job.id, status: job.status, progress: null, created_at: job.created_at }], rowCount: 1 }
      }
      if (/SELECT id, status, progress, created_at FROM jobs/i.test(sql)) {
        const job = [...jobs.values()].find(
          (item) => item.user_id === params[0] && item.idempotency_key === params[1])
        return { rows: job ? [{ id: job.id, status: job.status, progress: job.progress, created_at: job.created_at }] : [], rowCount: job ? 1 : 0 }
      }
      if (/WITH candidate AS/i.test(sql)) {
        assert.match(sql, /FOR UPDATE SKIP LOCKED/)
        const job = [...jobs.values()].find((item) => item.status === 'queued')
        if (!job) return { rows: [], rowCount: 0 }
        job.status = 'running'
        job.lease_owner = params[0]
        job.attempts += 1
        job.started_at = new Date().toISOString()
        job.progress = { stage: 'starting', message: 'Worker claimed the task.' }
        return { rows: [{ ...job }], rowCount: 1 }
      }
      if (/RETURNING cancel_requested_at/i.test(sql)) {
        const job = jobs.get(params[0])
        const owned = job && job.lease_owner === params[1] && job.status === 'running'
        return { rows: owned ? [{ cancel_requested_at: job.cancel_requested_at }] : [], rowCount: owned ? 1 : 0 }
      }
      if (/UPDATE jobs SET progress = \$3/i.test(sql)) {
        const job = jobs.get(params[0])
        if (job && job.lease_owner === params[1] && job.status === 'running') {
          job.progress = JSON.parse(params[2])
          return { rows: [], rowCount: 1 }
        }
        return { rows: [], rowCount: 0 }
      }
      if (/UPDATE jobs SET status = 'completed'/i.test(sql)) {
        const job = jobs.get(params[0])
        const owned = job && job.lease_owner === params[1] && job.status === 'running' && !job.cancel_requested_at
        if (!owned) return { rows: [], rowCount: 0 }
        job.status = 'completed'
        job.conversation_id = params[2]
        job.result = JSON.parse(params[3])
        job.progress = JSON.parse(params[4])
        job.lease_owner = null
        job.completed_at = new Date().toISOString()
        return { rows: [], rowCount: 1 }
      }
      if (/SELECT id, conversation_id, status, result/i.test(sql)) {
        ownerPolls += 1
        const job = jobs.get(params[0])
        const owned = job && job.user_id === params[1]
        return { rows: owned ? [{ ...job }] : [], rowCount: owned ? 1 : 0 }
      }
      throw new Error(`Unexpected SQL in EX-27 fake DB: ${sql.slice(0, 80)}`)
    },
  }

  const submitted = await submitChatJob({
    userId: 'owner-1',
    message: 'Research note-taking apps and write the report',
    conversationId: 'conv-1',
    idempotencyKey: 'owner-message-1',
    database,
  })
  assert.equal(submitted.status, 'queued')
  // Double-tap / retry while away returns the same job, no duplicate.
  const duplicate = await submitChatJob({
    userId: 'owner-1',
    message: 'Research note-taking apps and write the report',
    conversationId: 'conv-1',
    idempotencyKey: 'owner-message-1',
    database,
  })
  assert.equal(duplicate.id, submitted.id)
  assert.equal(duplicate.deduplicated, true)
  assert.equal(jobs.size, 1)

  let processChatCalls = 0
  const worker = createJobWorker({
    database,
    registry: {},
    workerId: 'worker-ex27',
    heartbeatMs: 60_000,
    maxJobDurationMs: 60_000,
    notifyPush: async () => {},
    // Mirrors the orchestrator's durable completion write: lease-
    // guarded UPDATE to completed with the exact result payload.
    processChat: async (request) => {
      processChatCalls += 1
      await request.onProgress({ stage: 'working', message: 'Researching…' })
      const result = { conversation_id: 'conv-1', reply: 'Report ready: 5 apps compared.' }
      const updated = await database.query(
        `UPDATE jobs SET status = 'completed', conversation_id = $3, result = $4::jsonb,
           progress = $5::jsonb,
           lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
           completed_at = now(), updated_at = now()
         WHERE id = $1 AND lease_owner = $2 AND status = 'running'
           AND cancel_requested_at IS NULL`,
        [request.jobId, request.workerId, 'conv-1', JSON.stringify(result),
          JSON.stringify({ stage: 'completed', message: 'Done.' })],
      )
      assert.equal(updated.rowCount, 1)
      return result
    },
  })

  // Owner leaves: nobody polls while the worker runs the job.
  assert.equal(ownerPolls, 0)
  assert.equal(await worker.runNext(), true)
  assert.equal(processChatCalls, 1)
  assert.equal(ownerPolls, 0, 'completion happened with zero owner polling')

  // Owner returns: exactly one completed result waiting.
  const returned = await getOwnedJob({ userId: 'owner-1', jobId: submitted.id, database })
  assert.equal(returned.status, 'completed')
  assert.equal(returned.result.reply, 'Report ready: 5 apps compared.')
  assert.ok(returned.completed_at)

  // Nothing re-runs: no queued job, duplicate submit stays deduped.
  assert.equal(await worker.runNext(), false)
  const afterReturn = await submitChatJob({
    userId: 'owner-1',
    message: 'Research note-taking apps and write the report',
    conversationId: 'conv-1',
    idempotencyKey: 'owner-message-1',
    database,
  })
  assert.equal(afterReturn.id, submitted.id)
  assert.equal(processChatCalls, 1, 'job executed exactly once')
  assert.equal(jobs.size, 1)
})

test('progress burst coalesces to bounded writes and cancel poll is read-only', async () => {
  const writes = []
  let heartbeatWrites = 0
  let leaseReads = 0
  let cancelRequested = false
  const cancelled = []
  const worker = createJobWorker({
    database: {},
    registry: {},
    workerId: 'worker-coalesce',
    heartbeatMs: 60_000,
    cancelPollMs: 5,
    progressIntervalMs: 120,
    maxJobDurationMs: 60_000,
    claim: async () => ({ id: 'job-burst', user_id: 'user-1', input: { message: 'stream', attachments: [] } }),
    heartbeat: async () => { heartbeatWrites += 1; return { cancelRequested: false } },
    checkLease: async () => { leaseReads += 1; return { cancelRequested } },
    updateProgress: async ({ progress }) => writes.push(progress),
    processChat: async ({ onProgress, signal }) => {
      for (let i = 0; i < 40; i += 1) {
        await onProgress({ stage: 'thinking', partialReply: `chunk ${i}` })
      }
      cancelRequested = true
      await new Promise((resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
    cancel: async ({ jobId }) => cancelled.push(jobId),
    notifyPush: async () => {},
  })
  assert.equal(await worker.runNext(), true)
  assert.deepEqual(cancelled, ['job-burst'], 'cancel discovered via read-only lease check')
  assert.ok(leaseReads >= 1)
  assert.ok(writes.length <= 3, `40 progress events -> ${writes.length} writes`)
  assert.equal(writes.at(-1).partialReply, 'chunk 39', 'latest progress flushed before cancel record')
  // Only the initial lease heartbeat wrote; the 250ms-style cancel
  // poll performed reads, not heartbeat UPDATEs.
  assert.ok(heartbeatWrites <= 2, `heartbeat writes: ${heartbeatWrites}`)
})
