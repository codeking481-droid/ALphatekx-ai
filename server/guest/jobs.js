import { createHash, randomBytes } from 'node:crypto'
import { pool } from '../db/pool.js'
import { failureEnvelope } from '../observability/never-dead-end.js'

export const GUEST_JOB_TTL_HOURS = 24

export function createGuestToken() {
  return randomBytes(32).toString('base64url')
}

export function hashGuestToken(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

export function isValidGuestToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token)
}

export async function submitGuestJob({ token, message, timezone = 'UTC', requestId = null, idempotencyKey = null, database = pool }) {
  const tokenHash = hashGuestToken(token)
  const input = { message, timezone, request_id: requestId }
  const { rows } = await database.query(
    `INSERT INTO guest_jobs (token_hash, status, input, idempotency_key, expires_at)
     VALUES ($1, 'queued', $2::jsonb, $3, now() + interval '24 hours')
     ON CONFLICT (token_hash, idempotency_key) WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING id, status, progress, expires_at, created_at`,
    [tokenHash, JSON.stringify(input), idempotencyKey || null],
  )
  if (rows[0]) return rows[0]
  const existing = await database.query(
    `SELECT id, status, progress, result, error, expires_at, created_at
     FROM guest_jobs WHERE token_hash = $1 AND idempotency_key = $2 AND expires_at > now()`,
    [tokenHash, idempotencyKey],
  )
  if (!existing.rows[0]) throw new Error('The guest job could not be submitted.')
  return { ...existing.rows[0], deduplicated: true }
}

// Deterministic guest blocks complete at submit time: no worker,
// provider, or browser work exists to queue, and the completed row
// keeps the existing guest polling/history contract intact.
export async function submitCompletedGuestJob({ token, message, timezone = 'UTC', requestId = null, idempotencyKey = null, result, database = pool }) {
  const tokenHash = hashGuestToken(token)
  const input = { message, timezone, request_id: requestId }
  const { rows } = await database.query(
    `INSERT INTO guest_jobs (token_hash, status, input, result, progress, idempotency_key, expires_at, completed_at)
     VALUES ($1, 'completed', $2::jsonb, $3::jsonb,
             '{"stage":"completed","message":"Biz finished."}'::jsonb,
             $4, now() + interval '24 hours', now())
     ON CONFLICT (token_hash, idempotency_key) WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING id, status, progress, result, expires_at, created_at`,
    [tokenHash, JSON.stringify(input), JSON.stringify(result), idempotencyKey || null],
  )
  if (rows[0]) return rows[0]
  const existing = await database.query(
    `SELECT id, status, progress, result, error, expires_at, created_at
     FROM guest_jobs WHERE token_hash = $1 AND idempotency_key = $2 AND expires_at > now()`,
    [tokenHash, idempotencyKey],
  )
  if (!existing.rows[0]) throw new Error('The guest job could not be submitted.')
  return { ...existing.rows[0], deduplicated: true }
}

export async function getGuestJob({ token, jobId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, status, result, progress, error, attempts, expires_at,
            created_at, updated_at, started_at, completed_at
     FROM guest_jobs
     WHERE id = $1 AND token_hash = $2 AND expires_at > now()`,
    [jobId, hashGuestToken(token)],
  )
  return rows[0] || null
}

// Prior turns for this guest token (EX-32 fountain): guest chat is a
// conversation, not stateless one-shots. Last 3 completed jobs,
// oldest first, as user/assistant turns.
export async function getGuestHistory({ tokenHash, excludeJobId = null, database = pool }) {
  if (!tokenHash) return []
  const { rows } = await database.query(
    `SELECT input, result FROM guest_jobs
     WHERE token_hash = $1 AND status = 'completed' AND expires_at > now()
       AND ($2::uuid IS NULL OR id <> $2)
     ORDER BY created_at DESC LIMIT 3`,
    [tokenHash, excludeJobId],
  ).catch(() => ({ rows: [] }))
  return rows.reverse().flatMap((row) => {
    const input = typeof row.input === 'string' ? JSON.parse(row.input) : row.input
    const result = typeof row.result === 'string' ? JSON.parse(row.result) : row.result
    const turns = []
    if (input?.message) turns.push({ role: 'user', content: String(input.message) })
    const reply = result?.reply || result?.results?.linkedin?.error || null
    if (reply) turns.push({ role: 'assistant', content: String(reply) })
    return turns
  })
}

export async function claimNextGuestJob({ workerId, leaseMs = 30_000, database = pool }) {
  const { rows } = await database.query(
    `WITH candidate AS (
       SELECT id FROM guest_jobs
       WHERE expires_at > now()
         AND (status = 'queued'
           OR (status = 'running' AND cancel_requested_at IS NULL AND attempts < 3
               AND (lease_expires_at IS NULL OR lease_expires_at <= now())))
       ORDER BY CASE WHEN status = 'queued' THEN 0 ELSE 1 END, created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE guest_jobs AS job
     SET status = 'running', lease_owner = $1,
         lease_expires_at = now() + ($2 * interval '1 millisecond'),
         heartbeat_at = now(), started_at = COALESCE(job.started_at, now()),
         attempts = job.attempts + 1,
         progress = '{"stage":"starting","message":"Biz is working in the background."}'::jsonb,
         updated_at = now()
     FROM candidate WHERE job.id = candidate.id
     RETURNING job.*`,
    [workerId, leaseMs],
  )
  return rows[0] || null
}

export async function heartbeatGuestJob({ jobId, workerId, leaseMs = 30_000, progress, database = pool }) {
  const params = [jobId, workerId, leaseMs]
  let progressUpdate = ''
  if (progress) {
    params.push(JSON.stringify(progress))
    progressUpdate = ', progress = CASE WHEN cancel_requested_at IS NULL THEN $4::jsonb ELSE progress END'
  }
  const { rows } = await database.query(
    `UPDATE guest_jobs
     SET heartbeat_at = now(),
         lease_expires_at = now() + ($3 * interval '1 millisecond'),
         updated_at = now() ${progressUpdate}
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'
     RETURNING cancel_requested_at`,
    params,
  )
  return rows[0] ? { cancelRequested: Boolean(rows[0].cancel_requested_at) } : null
}

// Read-only lease/cancel check for the guest fast cancel poll (see
// checkJobLease): no heartbeat write, no updated_at churn.
export async function checkGuestLease({ jobId, workerId, database = pool }) {
  const { rows } = await database.query(
    `SELECT cancel_requested_at FROM guest_jobs
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
    [jobId, workerId],
  )
  return rows[0] ? { cancelRequested: Boolean(rows[0].cancel_requested_at) } : null
}

export async function cancelGuestJob({ token, jobId, database = pool }) {
  const tokenHash = hashGuestToken(token)
  const { rows } = await database.query(
    `SELECT id, status FROM guest_jobs
     WHERE id = $1 AND token_hash = $2 AND expires_at > now()`,
    [jobId, tokenHash],
  )
  const job = rows[0]
  if (!job) return null
  if (['completed', 'failed', 'cancelled'].includes(job.status)) {
    return { ...job, already_finished: true, cancel_outcome: 'already_finished' }
  }
  if (job.status === 'running') {
    await database.query(
      `UPDATE guest_jobs
       SET cancel_requested_at = now(),
           progress = progress || '{"stage":"cancelling","message":"Stopping…"}'::jsonb,
           updated_at = now()
       WHERE id = $1 AND token_hash = $2`,
      [jobId, tokenHash],
    )
    return { ...job, already_finished: false, cancel_outcome: 'cancel_requested' }
  }
  await database.query(
    `UPDATE guest_jobs
     SET status = 'cancelled', cancel_requested_at = now(),
         progress = '{"stage":"cancelled","message":"Task cancelled."}'::jsonb,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND token_hash = $2`,
    [jobId, tokenHash],
  )
  return { ...job, status: 'cancelled', already_finished: false, cancel_outcome: 'cancelled' }
}

// New guest chat = clear. The guest token IS the conversation
// (history is read back by token hash), so clearing only the
// screen would leak the old chat into the "new" one. Reset cancels
// queued/running work for the token and deletes its finished jobs,
// so prior turns can never be read back. Running jobs keep their
// row with cancel_requested_at set: complete/fail both require it
// NULL, so a late worker result cannot resurrect cleared history.
// The client drops the token; the next message mints a fresh one.
export async function resetGuestSession({ token, database = pool }) {
  const tokenHash = hashGuestToken(token)
  const cancelled = await database.query(
    `UPDATE guest_jobs
     SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
         cancel_requested_at = now(),
         progress = '{"stage":"cancelled","message":"Task cancelled."}'::jsonb,
         completed_at = CASE WHEN status = 'queued' THEN now() ELSE completed_at END,
         updated_at = now()
     WHERE token_hash = $1 AND status IN ('queued', 'running')`,
    [tokenHash],
  )
  const deleted = await database.query(
    `DELETE FROM guest_jobs
     WHERE token_hash = $1 AND status IN ('completed', 'failed', 'cancelled')`,
    [tokenHash],
  )
  return {
    cleared: true,
    cancelled_jobs: cancelled.rowCount || 0,
    deleted_jobs: deleted.rowCount || 0,
  }
}

export async function markGuestJobCancelled({ jobId, workerId, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE guest_jobs
     SET status = 'cancelled',
         progress = '{"stage":"cancelled","message":"Task cancelled."}'::jsonb,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'
       AND cancel_requested_at IS NOT NULL`,
    [jobId, workerId],
  )
  return rowCount > 0
}

export async function completeGuestJob({ jobId, workerId, result, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE guest_jobs
     SET status = 'completed', result = $3::jsonb,
         progress = '{"stage":"completed","message":"Biz finished."}'::jsonb,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running' AND cancel_requested_at IS NULL`,
    [jobId, workerId, JSON.stringify(result)],
  )
  return rowCount > 0
}

export async function failGuestJob({ jobId, workerId, error, database = pool }) {
  const envelope = failureEnvelope(error, { partial: error?.partial || null })
  const message = envelope.message
  const { rowCount } = await database.query(
    `UPDATE guest_jobs
     SET status = 'failed', error = $3::jsonb,
         progress = $4::jsonb,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running' AND cancel_requested_at IS NULL`,
    [jobId, workerId, JSON.stringify(envelope),
      JSON.stringify({
        stage: 'failed', message, retryable: envelope.retryable,
        ...(error?.partial ? { partial: error.partial } : {}),
      })],
  )
  return rowCount > 0
}

export async function recoverStaleGuestJobs({ database = pool } = {}) {
  await database.query(
    `UPDATE guest_jobs
     SET status = 'cancelled',
         progress = '{"stage":"cancelled","message":"Task cancelled."}'::jsonb,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE status = 'running' AND cancel_requested_at IS NOT NULL
       AND (lease_expires_at IS NULL OR lease_expires_at <= now())`,
  )
  const { rows } = await database.query(
    `UPDATE guest_jobs
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
         error = CASE WHEN attempts >= 3
           THEN '{"message":"I could not finish that one yet. Reason: the worker stopped repeatedly. Nothing was faked as done. Next step: tap Retry to run it again.","retryable":true}'::jsonb
           ELSE NULL END,
         progress = CASE WHEN attempts >= 3
           THEN '{"stage":"failed","message":"I could not finish that one yet. Reason: the worker stopped repeatedly. Nothing was faked as done. Next step: tap Retry to run it again."}'::jsonb
           ELSE '{"stage":"queued","message":"Recovered after a worker restart."}'::jsonb END,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = CASE WHEN attempts >= 3 THEN now() ELSE NULL END,
         updated_at = now()
     WHERE status = 'running' AND cancel_requested_at IS NULL
       AND (lease_expires_at IS NULL OR lease_expires_at <= now())
     RETURNING id, status`,
  )
  await database.query(`DELETE FROM guest_jobs WHERE expires_at <= now()`)
  await database.query(`DELETE FROM guest_artifacts WHERE expires_at <= now()`)
  return {
    requeued: rows.filter((row) => row.status === 'queued').length,
    failed: rows.filter((row) => row.status === 'failed').length,
  }
}

export async function storeGuestArtifactDb({ id, filename, content, size, expiresAt, database = pool }) {
  await database.query(
    `INSERT INTO guest_artifacts (id, filename, content, size, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id) DO UPDATE SET filename = EXCLUDED.filename,
       content = EXCLUDED.content, size = EXCLUDED.size, expires_at = EXCLUDED.expires_at`,
    [id, filename, content, size, new Date(expiresAt).toISOString()],
  )
}

export async function getGuestArtifactDb({ id, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, filename, content, size, expires_at
     FROM guest_artifacts WHERE id = $1 AND expires_at > now()`,
    [id],
  )
  return rows[0] || null
}
