import test from 'node:test'
import assert from 'node:assert/strict'
import { createJobWorker } from './worker.js'

// In-memory store mirroring server/jobs/service.js semantics: claim
// takes queued jobs or running jobs whose lease expired (attempts < 3),
// heartbeat extends the lease, fail/cancel are terminal.
function createJobStore() {
  const jobs = new Map()
  return {
    jobs,
    enqueue(id, message) {
      jobs.set(id, {
        id, user_id: 'user-1', status: 'queued', attempts: 0,
        lease_owner: null, lease_expires_at: 0, error: null,
        input: { message, attachments: [] },
      })
    },
    async claim({ workerId, leaseMs }) {
      const now = Date.now()
      const job = [...jobs.values()].find((candidate) =>
        candidate.status === 'queued' ||
        (candidate.status === 'running' && candidate.attempts < 3 && candidate.lease_expires_at <= now))
      if (!job) return null
      job.status = 'running'
      job.attempts += 1
      job.lease_owner = workerId
      job.lease_expires_at = now + leaseMs
      return { ...job }
    },
    async heartbeat({ jobId, workerId, leaseMs }) {
      const job = jobs.get(jobId)
      if (!job || job.lease_owner !== workerId || job.status !== 'running') return null
      job.lease_expires_at = Date.now() + leaseMs
      return { cancelRequested: false }
    },
    async fail({ jobId, workerId, error }) {
      const job = jobs.get(jobId)
      if (!job || job.lease_owner !== workerId || job.status !== 'running') return false
      job.status = 'failed'
      job.error = error.message
      job.lease_owner = null
      return true
    },
    async cancel({ jobId }) {
      const job = jobs.get(jobId)
      if (job) job.status = 'cancelled'
      return true
    },
    expireLease(jobId) {
      jobs.get(jobId).lease_expires_at = 0
    },
    complete(jobId) {
      const job = jobs.get(jobId)
      job.status = 'completed'
      job.lease_owner = null
    },
  }
}

function workerFor(store, processChat, workerId = 'worker-1') {
  return createJobWorker({
    database: {}, registry: {}, workerId,
    pollIntervalMs: 5, leaseMs: 60_000, heartbeatMs: 60_000, maxJobDurationMs: 60_000,
    claim: store.claim, heartbeat: store.heartbeat, fail: store.fail, cancel: store.cancel,
    updateProgress: async () => {},
    processChat,
    notifyPush: async () => {},
  })
}

test('job survives worker dying mid-job and resumes to exactly one completion', async () => {
  const store = createJobStore()
  store.enqueue('job-1', 'long task')
  const completions = []

  // Worker 1 claims the job and "dies" mid-execution: its processChat
  // never returns and the worker object is abandoned (no fail record,
  // exactly like a killed process). The lease is then expired.
  let started
  const startedPromise = new Promise((resolve) => { started = resolve })
  const dyingWorker = workerFor(store, async () => {
    started()
    await new Promise(() => {}) // killed here; never settles
  }, 'worker-dying')
  const abandoned = dyingWorker.runNext()
  abandoned.catch(() => {})
  await startedPromise
  assert.equal(store.jobs.get('job-1').status, 'running')
  assert.equal(store.jobs.get('job-1').attempts, 1)
  store.expireLease('job-1')

  // Worker 2 (the restart) reclaims the stale-running job and finishes it.
  const restartedWorker = workerFor(store, async ({ jobId }) => {
    completions.push(jobId)
    store.complete(jobId)
  }, 'worker-restarted')
  assert.equal(await restartedWorker.runNext(), true)
  assert.deepEqual(completions, ['job-1'])
  assert.equal(store.jobs.get('job-1').status, 'completed')
  assert.equal(store.jobs.get('job-1').attempts, 2)
  // Nothing left to reclaim: no duplicate execution.
  assert.equal(await restartedWorker.runNext(), false)
  assert.deepEqual(completions, ['job-1'])
})

test('poison job fails with its real reason and the worker keeps processing', async () => {
  const store = createJobStore()
  store.enqueue('job-poison', 'explode')
  store.enqueue('job-good', 'hello')
  const done = []
  const worker = workerFor(store, async ({ jobId, message }) => {
    if (message === 'explode') throw new Error('poison: unparseable provider payload')
    done.push(jobId)
    store.complete(jobId)
  })
  assert.equal(await worker.runNext(), true)
  assert.equal(store.jobs.get('job-poison').status, 'failed')
  assert.match(store.jobs.get('job-poison').error, /poison: unparseable/)
  assert.equal(await worker.runNext(), true)
  assert.deepEqual(done, ['job-good'])
  assert.equal(store.jobs.get('job-good').status, 'completed')
})

test('invalid stored job input fails that job only, not the worker', async () => {
  const store = createJobStore()
  store.enqueue('job-bad', 'x')
  store.jobs.get('job-bad').input = '{not json'
  store.enqueue('job-good', 'hello')
  const worker = workerFor(store, async ({ jobId }) => store.complete(jobId))
  assert.equal(await worker.runNext(), true)
  assert.equal(store.jobs.get('job-bad').status, 'failed')
  assert.match(store.jobs.get('job-bad').error, /invalid JSON/)
  assert.equal(await worker.runNext(), true)
  assert.equal(store.jobs.get('job-good').status, 'completed')
})

test('worker loop survives database claim failures with backoff and recovers', async () => {
  const store = createJobStore()
  store.enqueue('job-1', 'hello')
  let claimCalls = 0
  const worker = createJobWorker({
    database: {}, registry: {}, workerId: 'worker-flaky-db',
    pollIntervalMs: 5, leaseMs: 60_000, heartbeatMs: 60_000, maxJobDurationMs: 60_000,
    claim: async (args) => {
      claimCalls += 1
      if (claimCalls <= 2) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      return store.claim(args)
    },
    heartbeat: store.heartbeat, fail: store.fail, cancel: store.cancel,
    updateProgress: async () => {},
    processChat: async ({ jobId }) => { store.complete(jobId); worker.stop() },
    notifyPush: async () => {},
  })
  await worker.start() // must not throw despite the DB being down twice
  assert.equal(store.jobs.get('job-1').status, 'completed')
  assert.ok(claimCalls >= 3)
})

test('fail-record DB error does not kill the worker loop', async () => {
  const store = createJobStore()
  store.enqueue('job-1', 'explode')
  store.enqueue('job-2', 'hello')
  const worker = createJobWorker({
    database: {}, registry: {}, workerId: 'worker-1',
    pollIntervalMs: 5, leaseMs: 60_000, heartbeatMs: 60_000, maxJobDurationMs: 60_000,
    claim: store.claim, heartbeat: store.heartbeat,
    fail: async () => { throw new Error('database is down') },
    cancel: store.cancel,
    updateProgress: async () => { throw new Error('database is down') },
    processChat: async ({ jobId, message, onProgress }) => {
      await onProgress({ stage: 'working' }) // must not throw
      if (message === 'explode') throw new Error('boom')
      store.complete(jobId)
    },
    notifyPush: async () => {},
  })
  assert.equal(await worker.runNext(), true) // poison job, fail-record also fails
  assert.equal(await worker.runNext(), true) // next job still processed
  assert.equal(store.jobs.get('job-2').status, 'completed')
})
