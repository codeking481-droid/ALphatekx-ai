import { pool } from '../db/pool.js'
import { failureEnvelope } from '../observability/never-dead-end.js'

// jobs.progress is JSONB NOT NULL with a queued default. An explicit
// NULL insert overrides that default and Postgres rejects the whole
// submit (23502) — every normal signed-in chat 500'd that way when
// quota queueing passed initialProgress=null (owner exam 2026-12-17
// 11:28 WAT). Progress is therefore always a real object here, and
// the SQL COALESCEs as a second belt.
export const DEFAULT_JOB_PROGRESS = Object.freeze({ stage: 'queued', message: 'Waiting for a worker.' })

export async function submitChatJob({ userId, message, conversationId = null, projectId = null, attachments = [], clarificationAnswers = [], requestId = null, timezone = null, automationRunId = null, computerMode = 'laptop', idempotencyKey = null, directMode = false, notBefore = null, initialProgress = null, database = pool }) {
  const input = {
    message,
    conversation_id: conversationId,
    project_id: projectId,
    attachments,
    clarification_answers: clarificationAnswers,
    request_id: requestId,
    timezone,
    computer_mode: computerMode,
    direct_mode: directMode === true,
    ...(automationRunId ? { automation_run_id: automationRunId } : {}),
  }
  // Idempotent submit: the same client_message_id (Retry tap, double
  // tap, network replay) returns the original job — never a duplicate
  // message, job, or approval draft.
  const { rows } = await database.query(
    `INSERT INTO jobs (user_id, status, input, idempotency_key, not_before, progress)
     VALUES ($1, 'queued', $2::jsonb, $3, $4, COALESCE($5::jsonb, '{"stage":"queued","message":"Waiting for a worker."}'::jsonb))
     ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING id, status, progress, not_before, created_at`,
    [userId, JSON.stringify(input), idempotencyKey || null, notBefore, JSON.stringify(
      initialProgress && typeof initialProgress === 'object' && !Array.isArray(initialProgress)
        ? initialProgress : DEFAULT_JOB_PROGRESS)],
  )
  if (rows[0]) return rows[0]
  const existing = await database.query(
    `SELECT id, status, progress, created_at FROM jobs
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey],
  )
  if (!existing.rows[0]) throw new Error('The chat job could not be submitted.')
  // A fresh send must never resurrect a cancelled/failed job as its
  // result (false "Task cancelled" on a new prompt). Re-submit under a
  // derived key; true double-taps of a live/completed job still dedupe.
  if (['cancelled', 'failed'].includes(existing.rows[0].status) && idempotencyKey) {
    return submitChatJob({ userId, message, conversationId, projectId, attachments, clarificationAnswers, requestId, timezone, automationRunId, computerMode, directMode, notBefore, initialProgress, database,
      idempotencyKey: `${idempotencyKey}:retry:${existing.rows[0].id}` })
  }
  return { ...existing.rows[0], deduplicated: true }
}

export async function getOwnedJob({ userId, jobId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, conversation_id, status, result, progress, error, attempts,
            created_at, updated_at, started_at, completed_at
     FROM jobs WHERE id = $1 AND user_id = $2`,
    [jobId, userId],
  )
  return rows[0] || null
}

export async function getActiveJobs({ userId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, conversation_id, status, progress, result, error,
            input->>'message' AS message, created_at, updated_at
     FROM jobs
     WHERE user_id = $1
       AND status IN ('queued', 'running', 'waiting_approval')
       AND created_at >= now() - interval '24 hours'
     ORDER BY created_at DESC
     LIMIT 10`,
    [userId],
  )
  return rows
}

export async function getRecentJobNotifications({ userId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, status,
            COALESCE(result->>'reply', error->>'message', progress->>'message') AS message,
            COALESCE(completed_at, updated_at) AS completed_at
     FROM jobs
     WHERE user_id = $1
       AND status IN ('completed', 'failed', 'cancelled', 'waiting_approval')
       AND COALESCE(completed_at, updated_at) >= now() - interval '15 minutes'
     ORDER BY COALESCE(completed_at, updated_at) DESC
     LIMIT 25`,
    [userId],
  )
  return rows
}

export async function claimNextJob({ workerId, leaseMs = 30_000, database = pool }) {
  const { rows } = await database.query(
    `WITH candidate AS (
       SELECT id FROM jobs
       WHERE (status = 'queued' AND (not_before IS NULL OR not_before <= now()))
          OR (status = 'running' AND cancel_requested_at IS NULL AND attempts < 3
              AND (lease_expires_at IS NULL OR lease_expires_at <= now()))
       ORDER BY CASE WHEN status = 'queued' THEN 0 ELSE 1 END, created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs AS job
     SET status = 'running',
         lease_owner = $1,
         lease_expires_at = now() + ($2 * interval '1 millisecond'),
         heartbeat_at = now(),
         started_at = COALESCE(job.started_at, now()),
         attempts = job.attempts + 1,
         progress = jsonb_build_object(
           'stage', 'starting',
           'message', 'Worker claimed the task.',
           'checkpoint', COALESCE(job.progress->'checkpoint', job.progress)
         ),
         updated_at = now()
     FROM candidate
     WHERE job.id = candidate.id
     RETURNING job.*`,
    [workerId, leaseMs],
  )
  return rows[0] || null
}

export async function heartbeatJob({ jobId, workerId, leaseMs = 30_000, progress, database = pool }) {
  const parameters = [jobId, workerId, leaseMs]
  let progressUpdate = ''
  if (progress) {
    parameters.push(JSON.stringify(progress))
    progressUpdate = ', progress = CASE WHEN cancel_requested_at IS NULL THEN $4::jsonb ELSE progress END'
  }
  const { rows } = await database.query(
    `UPDATE jobs
     SET heartbeat_at = now(),
         lease_expires_at = now() + ($3 * interval '1 millisecond'),
         updated_at = now()
         ${progressUpdate}
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'
     RETURNING cancel_requested_at`,
    parameters,
  )
  return rows[0] ? { cancelRequested: Boolean(rows[0].cancel_requested_at) } : null
}

// Read-only lease/cancel check for the fast cancel poll. The poll
// runs every 250ms; using the heartbeat UPDATE for it wrote to
// Postgres 4x/sec/job and bumped updated_at, which also made SSE
// watchers see phantom progress. Lease extension stays with the
// 5s heartbeat; this only reads.
export async function checkJobLease({ jobId, workerId, database = pool }) {
  const { rows } = await database.query(
    `SELECT cancel_requested_at FROM jobs
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
    [jobId, workerId],
  )
  return rows[0] ? { cancelRequested: Boolean(rows[0].cancel_requested_at) } : null
}

export async function setJobProgress({ jobId, workerId, progress, database = pool }) {
  await database.query(
    `UPDATE jobs SET progress = $3::jsonb, updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'
       AND cancel_requested_at IS NULL`,
    [jobId, workerId, JSON.stringify(progress)],
  )
}

export async function failJob({ jobId, workerId, error, partial = null, database = pool }) {
  // Checkpoint: the last progress + any partial work survive the
  // failure instead of being overwritten by a bare failed stage.
  const checkpoint = partial ?? error?.partial ?? null
  const partialDrafts = Array.isArray(error?.partialDrafts) ? error.partialDrafts : null
  const envelope = failureEnvelope(error, { partial: checkpoint })
  const { rowCount } = await database.query(
    `UPDATE jobs
     SET status = 'failed', error = $3::jsonb,
         progress = $4::jsonb,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running'
       AND cancel_requested_at IS NULL`,
    [
      jobId,
      workerId,
      JSON.stringify({ ...envelope, ...(partialDrafts?.length ? { partialDrafts } : {}) }),
      JSON.stringify({
        stage: 'failed', message: envelope.message,
        retryable: envelope.retryable,
        ...(checkpoint ? { partial: checkpoint } : {}),
        ...(partialDrafts?.length ? { partialDrafts } : {}),
      }),
    ],
  )
  if (rowCount) {
    await database.query(
      `UPDATE automation_runs
       SET status='failed', error=$2, completed_at=now()
       WHERE id = (
         SELECT NULLIF(input->>'automation_run_id', '')::uuid
         FROM jobs WHERE id=$1
       ) AND status='running'`,
      [jobId, envelope.message],
    )
  }
  return rowCount > 0
}

export async function recoverStaleJobs({ database = pool } = {}) {
  const cancelled = await database.query(
    `UPDATE jobs
     SET status = 'cancelled',
         progress = jsonb_build_object('stage', 'cancelled', 'message', 'Task cancelled.', 'partial', progress),
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE status = 'running' AND cancel_requested_at IS NOT NULL
       AND (lease_expires_at IS NULL OR lease_expires_at <= now())`,
  )
  await database.query(
    `UPDATE automation_runs
     SET status='cancelled', error='Scheduled task was cancelled.', completed_at=now()
     WHERE status='running' AND id IN (
     SELECT NULLIF(input->>'automation_run_id', '')::uuid
     FROM jobs
     WHERE status='cancelled' AND cancel_requested_at IS NOT NULL
       AND input->>'automation_run_id' IS NOT NULL
     )`,
  )
  const { rows } = await database.query(
    `UPDATE jobs
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'queued' END,
         error = CASE WHEN attempts >= 3
           THEN '{"message":"I could not finish that one yet. Reason: the worker stopped repeatedly before completing it. Nothing was faked as done. Next step: tap Retry — Biz resumes from its checkpoint and tries another road.","retryable":true}'::jsonb
           ELSE NULL END,
         progress = CASE WHEN attempts >= 3
           THEN jsonb_build_object('stage', 'failed', 'message', 'I could not finish that one yet. Reason: the worker stopped repeatedly. Nothing was faked as done. Next step: tap Retry — Biz resumes from its checkpoint.', 'checkpoint', COALESCE(progress->'checkpoint', progress))
           ELSE jsonb_build_object('stage', 'queued', 'message', 'Recovered after a worker restart. Resuming from the last checkpoint.', 'checkpoint', COALESCE(progress->'checkpoint', progress)) END,
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = CASE WHEN attempts >= 3 THEN now() ELSE NULL END,
         updated_at = now()
     WHERE status = 'running' AND cancel_requested_at IS NULL
       AND (lease_expires_at IS NULL OR lease_expires_at <= now())
     RETURNING id, status`,
  )
  return {
    cancelled: cancelled.rowCount,
    requeued: rows.filter((row) => row.status === 'queued').length,
    failed: rows.filter((row) => row.status === 'failed').length,
  }
}

export async function markRunningJobCancelled({ jobId, workerId, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE jobs
     SET status = 'cancelled',
         progress = jsonb_build_object('stage', 'cancelled', 'message', 'Task cancelled.', 'partial', progress),
         lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
         completed_at = now(), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND status = 'running' AND cancel_requested_at IS NOT NULL`,
    [jobId, workerId],
  )
  if (rowCount) {
    await database.query(
      `UPDATE automation_runs
       SET status='cancelled', error='Scheduled task was cancelled.', completed_at=now()
       WHERE status='running' AND id = (
         SELECT NULLIF(input->>'automation_run_id', '')::uuid FROM jobs WHERE id=$1
       )`,
      [jobId],
    )
  }
  return rowCount > 0
}

export async function cancelOwnedJob({ userId, jobId, database = pool }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      'SELECT id, status, agent_run_id FROM jobs WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [jobId, userId],
    )
    const job = rows[0]
    if (!job) {
      await client.query('ROLLBACK')
      return null
    }
    if (['completed', 'failed', 'cancelled'].includes(job.status)) {
      await client.query('COMMIT')
      return {
        ...job,
        already_finished: true,
        cancel_outcome: 'already_finished',
        message: `This task already finished with status "${job.status}"; there was nothing to cancel.`,
      }
    }
    if (job.status === 'running') {
      await client.query(
        `UPDATE jobs SET cancel_requested_at = now(),
           progress = progress || '{"stage":"cancelling","message":"Stopping…"}'::jsonb,
           updated_at = now()
         WHERE id = $1`,
        [jobId],
      )
    } else {
      await client.query(
        `UPDATE jobs SET status = 'cancelled', cancel_requested_at = now(),
           progress = jsonb_build_object('stage', 'cancelled', 'message', 'Task cancelled.', 'partial', progress),
           completed_at = now(), updated_at = now()
         WHERE id = $1`,
        [jobId],
      )
      await client.query(
        `UPDATE automation_runs
         SET status='cancelled', error='Scheduled task was cancelled.', completed_at=now()
         WHERE status='running' AND id = (
           SELECT NULLIF(input->>'automation_run_id', '')::uuid FROM jobs WHERE id=$1
         )`,
        [jobId],
      )
      if (job.agent_run_id) {
        await client.query(
          `UPDATE approval_requests SET status = 'expired', decided_at = now()
           WHERE tool_execution_id IN (SELECT id FROM tool_executions WHERE agent_run_id = $1)
             AND status = 'pending'`,
          [job.agent_run_id],
        )
        await client.query(
          `UPDATE tool_executions SET status = 'cancelled', completed_at = now()
           WHERE agent_run_id = $1 AND status IN ('pending_approval', 'queued')`,
          [job.agent_run_id],
        )
        await client.query(
          `UPDATE agent_runs SET status = 'cancelled', completed_at = now()
           WHERE id = $1 AND status IN ('queued', 'running', 'waiting_approval')`,
          [job.agent_run_id],
        )
      }
    }
    await client.query('COMMIT')
    return {
      ...job,
      status: job.status === 'running' ? 'running' : 'cancelled',
      already_finished: false,
      cancel_outcome: job.status === 'running' ? 'cancel_requested' : 'cancelled',
      message: job.status === 'running'
        ? 'Cancellation requested; the worker will stop the task and record it as cancelled.'
        : 'Task cancelled.',
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}


