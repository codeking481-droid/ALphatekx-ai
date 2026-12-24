import test from 'node:test'
import assert from 'node:assert/strict'
import {
  claimNextGuestJob,
  completeGuestJob,
  createGuestToken,
  getGuestJob,
  hashGuestToken,
  isValidGuestToken,
  recoverStaleGuestJobs,
  resetGuestSession,
  submitCompletedGuestJob,
  submitGuestJob,
} from './jobs.js'
import { createJobWorker } from '../jobs/worker.js'

function fakeDb(handler) {
  const calls = []
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params })
      return handler(sql, params, calls.length)
    },
  }
}

test('guest token is random, valid, and only its hash is stored', async () => {
  const token = createGuestToken()
  assert.equal(isValidGuestToken(token), true)
  assert.equal(isValidGuestToken('short'), false)
  const db = fakeDb(async () => ({ rows: [{ id: 'job-1', status: 'queued' }], rowCount: 1 }))
  const job = await submitGuestJob({
    token, message: 'hello', timezone: 'Africa/Lagos',
    idempotencyKey: 'client-12345678', database: db,
  })
  assert.equal(job.id, 'job-1')
  assert.equal(db.calls[0].params[0], hashGuestToken(token))
  assert.notEqual(db.calls[0].params[0], token)
  assert.match(db.calls[0].sql, /ON CONFLICT \(token_hash, idempotency_key\)/)
})

test('duplicate guest submit returns the original job, never a duplicate', async () => {
  const token = createGuestToken()
  let call = 0
  const db = fakeDb(async () => {
    call += 1
    if (call === 1) return { rows: [], rowCount: 0 }
    return { rows: [{ id: 'job-1', status: 'running' }], rowCount: 1 }
  })
  const job = await submitGuestJob({
    token, message: 'hello', idempotencyKey: 'client-12345678', database: db,
  })
  assert.equal(job.id, 'job-1')
  assert.equal(job.deduplicated, true)
})

test('deterministic guest block submits already completed, no worker queue', async () => {
  const token = createGuestToken()
  const result = { reply: 'Guest mode cannot use Gmail.', results: {}, blocked: 'Gmail' }
  const db = fakeDb(async () => ({ rows: [{ id: 'job-1', status: 'completed', result }], rowCount: 1 }))
  const job = await submitCompletedGuestJob({
    token, message: 'Send an email from my Gmail to person@example.com saying hello.',
    timezone: 'Africa/Lagos', idempotencyKey: 'client-12345678', result, database: db,
  })
  assert.equal(job.status, 'completed')
  assert.deepEqual(job.result, result)
  assert.match(db.calls[0].sql, /'completed'/)
  assert.match(db.calls[0].sql, /completed_at/)
  assert.equal(db.calls[0].params[0], hashGuestToken(token))
  assert.equal(JSON.parse(db.calls[0].params[2]).blocked, 'Gmail')
})

test('guest job fetch is scoped to the token hash and unexpired rows', async () => {
  const token = createGuestToken()
  const db = fakeDb(async () => ({ rows: [{ id: 'job-1', status: 'completed' }], rowCount: 1 }))
  const job = await getGuestJob({ token, jobId: 'job-1', database: db })
  assert.equal(job.status, 'completed')
  assert.match(db.calls[0].sql, /token_hash = \$2 AND expires_at > now\(\)/)
  assert.equal(db.calls[0].params[1], hashGuestToken(token))
})

test('worker executes a guest job after the client disconnects and stores the result', async () => {
  let completed = null
  const worker = createJobWorker({
    database: {},
    registry: {},
    claim: async () => null,
    claimGuest: async () => ({
      id: 'guest-job-1',
      input: { message: 'plan my week', timezone: 'Africa/Lagos' },
    }),
    heartbeatGuest: async () => true,
    completeGuest: async (args) => { completed = args; return true },
    failGuest: async () => { throw new Error('must not fail') },
    processGuest: async ({ message, onProgress }) => {
      onProgress({ stage: 'planning', message: 'Biz is making your plan…' })
      return { reply: `done: ${message}`, results: {} }
    },
  })
  assert.equal(await worker.runNextGuest('lane-1'), true)
  assert.equal(completed.jobId, 'guest-job-1')
  assert.equal(completed.result.reply, 'done: plan my week')
})

test('stale guest jobs recover after a worker restart and expired rows are pruned', async () => {
  const db = fakeDb(async (sql) => {
    if (sql.includes('UPDATE guest_jobs')) {
      return { rows: [{ id: 'a', status: 'queued' }, { id: 'b', status: 'failed' }], rowCount: 2 }
    }
    return { rows: [], rowCount: 0 }
  })
  const recovered = await recoverStaleGuestJobs({ database: db })
  assert.deepEqual(recovered, { requeued: 1, failed: 1 })
  assert.ok(db.calls.some(({ sql }) => sql.includes('DELETE FROM guest_jobs WHERE expires_at')))
  assert.ok(db.calls.some(({ sql }) => sql.includes('DELETE FROM guest_artifacts WHERE expires_at')))
})

test('claim and complete are lease-guarded', async () => {
  const db = fakeDb(async () => ({ rows: [{ id: 'job-1' }], rowCount: 1 }))
  await claimNextGuestJob({ workerId: 'w1', database: db })
  assert.match(db.calls[0].sql, /FOR UPDATE SKIP LOCKED/)
  assert.match(db.calls[0].sql, /attempts < 3/)
  const done = fakeDb(async () => ({ rows: [], rowCount: 1 }))
  assert.equal(await completeGuestJob({
    jobId: 'job-1', workerId: 'w1', result: { reply: 'ok' }, database: done,
  }), true)
  assert.match(done.calls[0].sql, /lease_owner = \$2 AND status = 'running'/)
})

test('guest new chat reset cancels live work and deletes history for the token only', async () => {
  const token = createGuestToken()
  const db = fakeDb(async (sql) => ({
    rows: [],
    rowCount: sql.startsWith('UPDATE') ? 1 : 3,
  }))
  const reset = await resetGuestSession({ token, database: db })
  assert.deepEqual(reset, { cleared: true, cancelled_jobs: 1, deleted_jobs: 3 })
  assert.equal(db.calls.length, 2)
  assert.match(db.calls[0].sql, /cancel_requested_at = now\(\)/)
  assert.match(db.calls[0].sql, /status IN \('queued', 'running'\)/)
  assert.match(db.calls[1].sql, /DELETE FROM guest_jobs/)
  assert.match(db.calls[1].sql, /status IN \('completed', 'failed', 'cancelled'\)/)
  for (const call of db.calls) {
    assert.deepEqual(call.params, [hashGuestToken(token)])
    assert.ok(!call.sql.includes(token))
  }
})
