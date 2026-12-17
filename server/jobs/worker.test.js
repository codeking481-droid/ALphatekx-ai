import test from 'node:test'
import assert from 'node:assert/strict'
import { createJobWorker } from './worker.js'
import { recoverStaleJobs } from './service.js'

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
