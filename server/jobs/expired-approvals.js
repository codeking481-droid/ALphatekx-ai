// Reconcile paused work whose approval window has closed.
//
// Expiry is a truth transition, never an execution path: the approval
// becomes expired, its job/agent/workflow run becomes blocked, and the
// exact tool execution stays pending_approval so the owner can reissue
// the same action for a fresh decision (or dismiss/delete it). A run
// with another still-live pending approval keeps waiting on that one.
import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'

const EXPIRED_APPROVAL = `(a.status = 'expired'
  OR (a.status = 'pending' AND a.expires_at <= $1::timestamptz))`
const LIVE_APPROVAL_FOR_RUN = `EXISTS (
  SELECT 1 FROM approval_requests live
  JOIN tool_executions live_e ON live_e.id = live.tool_execution_id
  WHERE live_e.agent_run_id = r.id AND live.user_id = r.user_id
    AND live.status = 'pending' AND live.expires_at > $1::timestamptz
)`

export async function reconcileExpiredApprovals({ database = pool, now = new Date(), userId = null } = {}) {
  const at = now instanceof Date ? now : new Date(now)
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const approvals = await client.query(
      `UPDATE approval_requests
       SET status = 'expired', decided_at = COALESCE(decided_at, $1::timestamptz)
       WHERE status = 'pending' AND expires_at <= $1::timestamptz
         AND ($2::text IS NULL OR user_id = $2)
       RETURNING id`,
      [at.toISOString(), userId],
    )

    const jobs = await client.query(
      `WITH expired AS (
         SELECT j.id, COALESCE(j.approval_id, (
           SELECT a.id FROM approval_requests a
           JOIN tool_executions e ON e.id = a.tool_execution_id
           WHERE e.agent_run_id = j.agent_run_id AND a.user_id = j.user_id
             AND ${EXPIRED_APPROVAL}
           ORDER BY a.created_at DESC LIMIT 1
         )) AS approval_id
         FROM jobs j
         LEFT JOIN agent_runs r ON r.id = j.agent_run_id AND r.user_id = j.user_id
         WHERE j.status = 'waiting_approval'
           AND ($2::text IS NULL OR j.user_id = $2)
           AND (
             EXISTS (
               SELECT 1 FROM approval_requests a
               WHERE a.id = j.approval_id AND a.user_id = j.user_id
                 AND ${EXPIRED_APPROVAL}
             )
             OR (
               j.approval_id IS NULL AND r.id IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM approval_requests a
                 JOIN tool_executions e ON e.id = a.tool_execution_id
                 WHERE e.agent_run_id = r.id AND a.user_id = r.user_id
                   AND ${EXPIRED_APPROVAL}
               )
               AND NOT ${LIVE_APPROVAL_FOR_RUN}
             )
           )
       )
       UPDATE jobs j
       SET status = 'blocked', lease_owner = NULL, lease_expires_at = NULL,
           progress = COALESCE(j.progress, '{}'::jsonb) || jsonb_build_object(
             'stage', 'approval_expired',
             'message', 'Blocked — approval expired. Nothing ran. Reissue the exact action or dismiss it in Approvals.',
             'blocked_reason', 'approval_expired',
             'approval_id', expired.approval_id
           ),
           updated_at = $1::timestamptz
       FROM expired
       WHERE j.id = expired.id AND j.status = 'waiting_approval'
       RETURNING j.id`,
      [at.toISOString(), userId],
    )

    const agentRuns = await client.query(
      `UPDATE agent_runs r
       SET status = 'blocked',
           result = COALESCE(r.result, '{}'::jsonb) || jsonb_build_object(
             'status', 'blocked', 'reason', 'approval_expired',
             'message', 'Approval expired before a decision. Nothing ran.'
           )
       WHERE r.status = 'waiting_approval'
         AND ($2::text IS NULL OR r.user_id = $2)
         AND EXISTS (
           SELECT 1 FROM approval_requests a
           JOIN tool_executions e ON e.id = a.tool_execution_id
           WHERE e.agent_run_id = r.id AND a.user_id = r.user_id
             AND ${EXPIRED_APPROVAL}
         )
         AND NOT ${LIVE_APPROVAL_FOR_RUN}
       RETURNING r.id`,
      [at.toISOString(), userId],
    )

    // Denial is also a truth transition. If the decision request died
    // after recording "denied" (or an older build failed before queuing
    // the continuation), paused work must not sit in waiting_approval
    // forever. Cancel it; nothing executes from a denied approval.
    const deniedJobs = await client.query(
      `UPDATE jobs j
       SET status = 'cancelled', lease_owner = NULL, lease_expires_at = NULL,
           completed_at = COALESCE(j.completed_at, $1::timestamptz),
           progress = COALESCE(j.progress, '{}'::jsonb) || jsonb_build_object(
             'stage', 'cancelled',
             'message', 'Rejected. Nothing ran.'
           ),
           updated_at = $1::timestamptz
       WHERE j.status = 'waiting_approval'
         AND ($2::text IS NULL OR j.user_id = $2)
         AND EXISTS (
           SELECT 1 FROM approval_requests a
           LEFT JOIN tool_executions e ON e.id = a.tool_execution_id
           WHERE a.user_id = j.user_id AND a.status = 'denied'
             AND (a.id = j.approval_id OR e.agent_run_id = j.agent_run_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM approval_requests a
           LEFT JOIN tool_executions e ON e.id = a.tool_execution_id
           WHERE a.user_id = j.user_id AND a.status = 'pending'
             AND a.expires_at > $1::timestamptz
             AND (a.id = j.approval_id OR e.agent_run_id = j.agent_run_id)
         )
       RETURNING j.id`,
      [at.toISOString(), userId],
    )

    const deniedAgentRuns = await client.query(
      `UPDATE agent_runs r
       SET status = 'cancelled',
           result = COALESCE(r.result, '{}'::jsonb) || jsonb_build_object(
             'status', 'cancelled', 'reason', 'approval_denied',
             'message', 'Rejected. Nothing ran.'
           )
       WHERE r.status = 'waiting_approval'
         AND ($2::text IS NULL OR r.user_id = $2)
         AND EXISTS (
           SELECT 1 FROM approval_requests a
           JOIN tool_executions e ON e.id = a.tool_execution_id
           WHERE e.agent_run_id = r.id AND a.user_id = r.user_id
             AND a.status = 'denied'
         )
         AND NOT ${LIVE_APPROVAL_FOR_RUN}
       RETURNING r.id`,
      [at.toISOString(), userId],
    )

    const workflowSteps = await client.query(
      `UPDATE workflow_step_runs s
       SET status = 'blocked',
           error = 'Approval expired before a decision. Nothing ran.',
           updated_at = $1::timestamptz
       WHERE s.status = 'awaiting_approval'
         AND ($2::text IS NULL OR s.user_id = $2)
         AND EXISTS (
           SELECT 1 FROM approval_requests a
           WHERE a.id = s.approval_id AND a.user_id = s.user_id
             AND ${EXPIRED_APPROVAL}
         )
       RETURNING s.id, s.workflow_run_id`,
      [at.toISOString(), userId],
    )

    const workflowRuns = await client.query(
      `UPDATE workflow_runs wr
       SET status = 'blocked',
           error = 'Approval expired before a decision. Nothing ran.',
           lease_owner = NULL, lease_expires_at = NULL,
           updated_at = $1::timestamptz
       WHERE wr.status = 'awaiting_approval'
         AND ($2::text IS NULL OR wr.user_id = $2)
         AND EXISTS (
           SELECT 1 FROM workflow_step_runs s
           WHERE s.workflow_run_id = wr.id AND s.status = 'blocked'
             AND s.error = 'Approval expired before a decision. Nothing ran.'
         )
         AND NOT EXISTS (
           SELECT 1 FROM workflow_step_runs s
           JOIN approval_requests a ON a.id = s.approval_id
           WHERE s.workflow_run_id = wr.id AND s.status = 'awaiting_approval'
             AND a.status = 'pending' AND a.expires_at > $1::timestamptz
         )
       RETURNING wr.id`,
      [at.toISOString(), userId],
    ).catch(async (error) => {
      // Older workflow_runs schemas have no lease columns in some test
      // doubles; production migration 034 adds them. Only tolerate the
      // missing-column shape, never hide a real reconciliation failure.
      if (error?.code !== '42703') throw error
      return client.query(
        `UPDATE workflow_runs wr
         SET status = 'blocked',
             error = 'Approval expired before a decision. Nothing ran.',
             updated_at = $1::timestamptz
         WHERE wr.status = 'awaiting_approval'
           AND ($2::text IS NULL OR wr.user_id = $2)
           AND EXISTS (
             SELECT 1 FROM workflow_step_runs s
             WHERE s.workflow_run_id = wr.id AND s.status = 'blocked'
               AND s.error = 'Approval expired before a decision. Nothing ran.'
           )
         RETURNING wr.id`,
        [at.toISOString(), userId],
      )
    })

    await client.query('COMMIT')
    const result = {
      approvalsExpired: approvals.rowCount || 0,
      jobsBlocked: jobs.rowCount || 0,
      agentRunsBlocked: agentRuns.rowCount || 0,
      deniedJobsCancelled: deniedJobs.rowCount || 0,
      deniedAgentRunsCancelled: deniedAgentRuns.rowCount || 0,
      workflowStepsBlocked: workflowSteps.rowCount || 0,
      workflowRunsBlocked: workflowRuns.rowCount || 0,
      executed: 0,
    }
    if (Object.values(result).some(Boolean)) {
      log('info', 'approvals.expired_reconciled', result)
    }
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
