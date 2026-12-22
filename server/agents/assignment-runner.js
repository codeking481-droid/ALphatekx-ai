// Autonomous assignment runner: the missing wire between durable
// dispatch (roster.js) and Biz execution. Safety contract:
// - Only `ready` assignments are claimed (claimAssignment re-checks
//   agent, capability, dependencies, concurrency and, for
//   consequential work, a current exact owner approval).
// - waiting_approval / denied / expired / blocked / cancelled /
//   completed assignments are never claimed.
// - Execution always runs unattended-deny: nested consequential tool
//   actions create their own approval instead of executing.
// - Completion requires recorded proof; a pending nested approval or
//   an incomplete execution fails the assignment honestly (never fake
//   done) with the approval id / reason preserved.
import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import {
  claimAssignment, completeAssignment, failAssignment, heartbeatAssignment,
  HEARTBEAT_STALE_MS,
} from './roster.js'

export function assignmentPrompt(assignment) {
  return [
    `Autonomous Biz assignment "${assignment.title}" for goal "${assignment.goal_title || 'Biz project'}".`,
    assignment.instructions || assignment.title,
    'Complete this internal/read/draft work now and return the deliverable with evidence.',
    'Any external send, post, purchase, delete, deploy or message must create a normal approval and wait; never bypass approval.',
  ].join('\n')
}

export function assignmentOutcome(result) {
  if (result?.pending_approval_id) {
    return { ok: false, reason: `Nested consequential action is waiting for owner approval (${result.pending_approval_id}); nothing consequential was executed.` }
  }
  const execution = result?.execution
  if (execution && execution.complete !== true) {
    return { ok: false, reason: `Execution did not complete (status: ${execution.status || 'incomplete'}). Partial work is preserved in the conversation.` }
  }
  const reply = typeof result?.reply === 'string' ? result.reply.trim() : ''
  if (!reply) return { ok: false, reason: 'Execution returned no deliverable.' }
  return {
    ok: true,
    proof: {
      kind: 'record',
      summary: reply.slice(0, 1900),
      reference: result.conversation_id ? `conversation:${result.conversation_id}` : null,
    },
  }
}

export async function recoverStaleAssignments({ database = pool, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - HEARTBEAT_STALE_MS)
  const { rows } = await database.query(
    `UPDATE agent_assignments
     SET status = 'ready', blocked_reason = NULL, updated_at = now()
     WHERE status = 'running'
       AND (heartbeat_at IS NULL OR heartbeat_at < $1)
       AND approval_status <> 'denied'
       AND (consequential = false OR (approval_status = 'approved'
         AND (approval_expires_at IS NULL OR approval_expires_at > now())))
     RETURNING id, user_id, agent_id`,
    [cutoff],
  )
  for (const row of rows) {
    await database.query(
      `INSERT INTO agent_assignment_events (user_id, assignment_id, agent_id, event, details)
       VALUES ($1, $2, $3, 'recovered_stale', '{}'::jsonb)`,
      [row.user_id, row.id, row.agent_id],
    ).catch(() => {})
  }
  return rows
}

export async function processReadyAssignments({
  database = pool,
  registry,
  wrapUser = null,
  execute = null,
  limit = 2,
  heartbeatMs = 30_000,
} = {}) {
  const recovered = await recoverStaleAssignments({ database })
  const { rows: candidates } = await database.query(
    `SELECT id, user_id FROM agent_assignments
     WHERE status = 'ready'
       AND approval_status <> 'denied'
       AND (consequential = false OR (approval_status = 'approved'
         AND (approval_expires_at IS NULL OR approval_expires_at > now())))
     ORDER BY created_at, position LIMIT $1`,
    [Math.min(Math.max(limit, 1), 5)],
  )
  const results = []
  for (const candidate of candidates) {
    let assignment
    try {
      assignment = await claimAssignment({
        userId: candidate.user_id, assignmentId: candidate.id, database,
      })
    } catch (error) {
      results.push({ assignmentId: candidate.id, status: 'skipped', reason: error.message })
      continue
    }
    const heartbeat = setInterval(() => {
      heartbeatAssignment({ userId: assignment.user_id, assignmentId: assignment.id, database })
        .catch(() => {})
    }, heartbeatMs)
    heartbeat.unref?.()
    try {
      const run = execute || (async () => {
        const { processChatRequest } = await import('../intelligence/orchestrator.js')
        return processChatRequest({
          userId: assignment.user_id,
          requestId: `assignment-${assignment.id}`,
          projectId: assignment.project_id || null,
          message: assignmentPrompt(assignment),
          timezone: 'Africa/Lagos',
          database,
          registry,
          // Unattended-deny execution context; finalizeAutomationRun
          // no-ops for a non-automation id.
          automationRunId: assignment.id,
        })
      })
      const result = wrapUser
        ? await wrapUser(assignment.user_id, run)
        : await run()
      const outcome = assignmentOutcome(result)
      if (outcome.ok) {
        await completeAssignment({
          userId: assignment.user_id, assignmentId: assignment.id,
          proof: outcome.proof, database,
        })
        results.push({ assignmentId: assignment.id, status: 'completed' })
      } else {
        await failAssignment({
          userId: assignment.user_id, assignmentId: assignment.id,
          error: outcome.reason, database,
        })
        results.push({ assignmentId: assignment.id, status: 'failed', reason: outcome.reason })
      }
    } catch (error) {
      await failAssignment({
        userId: assignment.user_id, assignmentId: assignment.id,
        error: String(error.message || error).slice(0, 1900), database,
      }).catch(() => {})
      results.push({ assignmentId: assignment.id, status: 'failed', reason: error.message })
    } finally {
      clearInterval(heartbeat)
    }
  }
  if (results.length || recovered.length) {
    log('info', 'agent.assignments.processed', {
      recovered: recovered.length,
      completed: results.filter((r) => r.status === 'completed').length,
      failed: results.filter((r) => r.status === 'failed').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
    })
  }
  return results
}
