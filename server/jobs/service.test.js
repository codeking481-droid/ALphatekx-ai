import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cancelOwnedJob,
  claimNextJob,
  failJob,
  getOwnedJob,
  getRecentJobNotifications,
  markRunningJobCancelled,
  submitChatJob,
  DEFAULT_JOB_PROGRESS,
} from './service.js'

test('chat submission persists the input and structured clarification answers in a queued job', async () => {
  let inserted
  const clarificationAnswers = [{
    question_id: 'assistant-1:q1',
    question_text: 'Same text or different versions?',
    option_clicked: 'Use same text 7 times',
    answer_text: 'Use same text 7 times',
  }]
  const database = {
    async query(sql, params) {
      assert.match(sql, /INSERT INTO jobs/)
      inserted = JSON.parse(params[1])
      return { rows: [{ id: 'job-1', status: 'queued', progress: { stage: 'queued' }, created_at: 'now' }] }
    },
  }

  const job = await submitChatJob({
    userId: 'user-1',
    message: 'Search current weather',
    attachments: [],
    projectId: 'skinsnap-id',
    clarificationAnswers,
    database,
  })

  assert.equal(job.id, 'job-1')
  assert.equal(inserted.message, 'Search current weather')
  assert.equal(inserted.conversation_id, null)
  assert.equal(inserted.project_id, 'skinsnap-id')
  assert.deepEqual(inserted.clarification_answers, clarificationAnswers)
})

test('job claims use row locks and recover only expired leases', async () => {
  const database = {
    async query(sql, params) {
      assert.match(sql, /FOR UPDATE SKIP LOCKED/)
      assert.match(sql, /lease_expires_at <= now\(\)/)
      // Exhausted jobs are failed by stale recovery, never reclaimed forever.
      assert.match(sql, /attempts < 3/)
      assert.doesNotMatch(sql, /cancel_requested_at IS NULL\s+AND\s+\(lease_expires_at[^)]*\)\s+OR/)
      assert.equal(params[0], 'worker-1')
      return { rows: [{ id: 'job-1', status: 'running', lease_owner: 'worker-1', attempts: 1 }] }
    },
  }

  const job = await claimNextJob({ workerId: 'worker-1', database })
  assert.equal(job.lease_owner, 'worker-1')
})

test('job status lookup is scoped to the owning user', async () => {
  const database = {
    async query(sql, params) {
      assert.match(sql, /WHERE id = \$1 AND user_id = \$2/)
      assert.deepEqual(params, ['job-1', 'user-1'])
      return { rows: [] }
    },
  }

  assert.equal(await getOwnedJob({ userId: 'user-1', jobId: 'job-1', database }), null)
})

test('recent notifications expose owned completed and approval-waiting jobs', async () => {
  const database = {
    async query(sql, params) {
      assert.match(sql, /user_id = \$1/)
      assert.match(sql, /status IN \('completed', 'failed', 'cancelled', 'waiting_approval'\)/)
      assert.doesNotMatch(sql, /SELECT \*/)
      assert.deepEqual(params, ['user-1'])
      return { rows: [{ id: 'job-1', status: 'completed', message: 'Done', completed_at: 'now' }] }
    },
  }
  const items = await getRecentJobNotifications({ userId: 'user-1', database })
  assert.equal(items[0].message, 'Done')
})

test('a failed scheduled chat job marks its automation run failed', async () => {
  const statements = []
  const parameters = []
  const database = {
    async query(sql, params) {
      statements.push(sql)
      parameters.push(params)
      return { rowCount: 1, rows: [] }
    },
  }
  const failed = await failJob({
    jobId: 'job-1',
    workerId: 'worker-1',
    error: new Error('Provider unavailable'),
    database,
  })

  assert.equal(failed, true)
  assert.match(statements[0], /progress = \$4::jsonb/)
  const progress = JSON.parse(parameters[0][3])
  assert.equal(progress.stage, 'failed')
  assert.match(progress.message, /Reason: Provider unavailable/)
  assert.match(progress.message, /Next step:/)
  assert.equal(progress.retryable, true)
  assert.match(statements[1], /UPDATE automation_runs/)
  assert.match(statements[1], /automation_run_id/)
})

test('cancelling a queued scheduled job also completes its automation run as cancelled', async () => {
  const statements = []
  const client = {
    async query(sql) {
      statements.push(sql)
      if (sql.startsWith('SELECT id, status, agent_run_id')) {
        return { rows: [{ id: 'job-1', status: 'queued', agent_run_id: null }] }
      }
      return { rows: [], rowCount: 1 }
    },
    release() {},
  }
  const database = { async connect() { return client } }

  const result = await cancelOwnedJob({ userId: 'user-1', jobId: 'job-1', database })

  assert.equal(result.status, 'cancelled')
  assert.ok(statements.some((sql) => /UPDATE automation_runs/.test(sql)))
})

test('a running scheduled job marks its automation run cancelled when the worker acknowledges cancellation', async () => {
  const statements = []
  const database = {
    async query(sql) {
      statements.push(sql)
      return { rowCount: 1, rows: [] }
    },
  }

  const cancelled = await markRunningJobCancelled({
    jobId: 'job-1',
    workerId: 'worker-1',
    database,
  })

  assert.equal(cancelled, true)
  assert.match(statements[1], /UPDATE automation_runs/)
})

test('idempotent chat submit returns the original job on retry, never a duplicate', async () => {
  const queries = []
  const database = {
    async query(sql, params) {
      queries.push({ sql, params })
      if (/INSERT INTO jobs/.test(sql)) {
        assert.match(sql, /ON CONFLICT \(user_id, idempotency_key\)/)
        assert.equal(params[2], 'client-msg-123')
        assert.equal(JSON.parse(params[1]).direct_mode, true)
        return { rows: [] } // conflict: already submitted
      }
      assert.match(sql, /WHERE user_id = \$1 AND idempotency_key = \$2/)
      return { rows: [{ id: 'job-original', status: 'running', progress: { stage: 'drafting' }, created_at: 'now' }] }
    },
  }
  const job = await submitChatJob({
    userId: 'user-1', message: 'About python',
    idempotencyKey: 'client-msg-123', directMode: true, database,
  })
  assert.equal(job.id, 'job-original')
  assert.equal(job.deduplicated, true)
  assert.equal(queries.length, 2)
})

test('submit without initialProgress never inserts NULL progress (owner exam 23502 regression)', async () => {
  let params
  let sqlText
  const database = {
    async query(sql, p) {
      sqlText = sql
      params = p
      // Emulate Postgres NOT NULL: explicit null progress is rejected.
      if (p[4] === null) {
        throw Object.assign(new Error('null value in column "progress" of relation "jobs" violates not-null constraint'), { code: '23502' })
      }
      return { rows: [{ id: 'job-1', status: 'queued', progress: JSON.parse(p[4]) }] }
    },
  }
  const job = await submitChatJob({ userId: 'user-1', message: 'open youtube search mr beast', database })
  assert.equal(job.id, 'job-1')
  assert.deepEqual(JSON.parse(params[4]), { ...DEFAULT_JOB_PROGRESS })
  assert.match(sqlText, /COALESCE\(\$5::jsonb/)
  // Quota-queued progress is preserved verbatim.
  const queued = { stage: 'queued', message: 'Queued by quota.' }
  await submitChatJob({ userId: 'user-1', message: 'hi', initialProgress: queued, database })
  assert.deepEqual(JSON.parse(params[4]), queued)
})
