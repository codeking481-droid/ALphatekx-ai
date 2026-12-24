// Workflow service: versioned storage, runs, per-step proof, triggers,
// replay, stop/redirect, approval resume, stale-run recovery.
// Existing automations are untouched; this is additive.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export const WORKFLOW_LEASE_MS = 60_000
import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import { getTool, registerTool } from '../tools/registry.js'
import { executeTool, executeApprovedTool } from '../tools/executor.js'
import { assignAgentTask, completeAgentTask, waitAgentTaskForApproval } from '../agents/manager.js'
import { nextScheduledRun } from '../automations/service.js'
import {
  validateWorkflowGraph, graphHash, approvalPreview, validateTriggerInput,
  topologicalSteps, defaultTriggerSchema, canonicalJson, assertReplayFromStep,
} from './graph.js'
import { executeWorkflowGraph } from './executor.js'

const notFound = (what = 'Workflow') => Object.assign(new Error(`${what} not found.`), { status: 404 })
const bad = (message, status = 400) => Object.assign(new Error(message), { status })

function triggerFields(graph, timezone) {
  const trigger = graph.trigger || { type: 'manual' }
  return {
    triggerType: trigger.type,
    schedule: trigger.type === 'schedule' ? trigger.schedule : null,
    timezone: trigger.timezone || timezone || 'UTC',
  }
}

export async function createWorkflow({
  userId, projectId = null, graph, timezone = 'UTC', createdBy = 'chat',
  database = pool, toolLookup = getTool,
} = {}) {
  const validated = validateWorkflowGraph(graph, { toolLookup })
  const { triggerType, schedule, timezone: zone } = triggerFields(validated, timezone)
  if (projectId) {
    const owned = await database.query('SELECT 1 FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    if (!owned.rowCount) throw notFound('Project')
  }
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `INSERT INTO workflows (user_id, project_id, name, status, trigger_type, schedule, timezone)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,$6) RETURNING *`,
      [userId, projectId, validated.name, triggerType, schedule ? JSON.stringify(schedule) : null, zone],
    )
    const workflow = rows[0]
    const version = await insertVersion(client, {
      workflowId: workflow.id, userId, version: 1, graph: validated, createdBy,
    })
    await client.query('UPDATE workflows SET current_version_id = $2 WHERE id = $1', [workflow.id, version.id])
    await client.query('COMMIT')
    return presentWorkflow({ ...workflow, current_version_id: version.id }, version, toolLookup)
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

async function insertVersion(database, { workflowId, userId, version, graph, createdBy }) {
  const { rows } = await database.query(
    `INSERT INTO workflow_versions
       (workflow_id, user_id, version, graph, graph_hash, trigger_input_schema, created_by)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7) RETURNING *`,
    [workflowId, userId, version, JSON.stringify(graph), graphHash(graph),
      JSON.stringify(graph.triggerInputSchema || defaultTriggerSchema()), createdBy],
  )
  return rows[0]
}

function presentWorkflow(workflow, version, toolLookup = getTool) {
  if (!workflow) return null
  const graph = version?.graph || null
  return {
    ...workflow,
    version: version ? {
      id: version.id, version: version.version, graphHash: version.graph_hash,
      approvalStatus: version.approval_status, approvedAt: version.approved_at,
      createdAt: version.created_at,
    } : null,
    graph,
    preview: graph ? safePreview(graph, toolLookup) : null,
  }
}

function safePreview(graph, toolLookup) {
  try { return approvalPreview(graph, { toolLookup }) } catch { return null }
}

export async function getWorkflow({ userId, workflowId, database = pool, toolLookup = getTool }) {
  const { rows } = await database.query(
    `SELECT w.*, v.id AS v_id, v.version AS v_version, v.graph AS v_graph,
            v.graph_hash AS v_hash, v.approval_status AS v_approval,
            v.approved_at AS v_approved_at, v.created_at AS v_created_at
     FROM workflows w
     LEFT JOIN workflow_versions v ON v.id = w.current_version_id
     WHERE w.id = $1 AND w.user_id = $2 AND w.status <> 'deleted'`,
    [workflowId, userId],
  )
  if (!rows[0]) return null
  const { v_id, v_version, v_graph, v_hash, v_approval, v_approved_at, v_created_at, ...workflow } = rows[0]
  return presentWorkflow(workflow, v_id ? {
    id: v_id, version: v_version, graph: v_graph, graph_hash: v_hash,
    approval_status: v_approval, approved_at: v_approved_at, created_at: v_created_at,
  } : null, toolLookup)
}

export async function listWorkflows({ userId, database = pool, toolLookup = getTool }) {
  const { rows } = await database.query(
    `SELECT w.id FROM workflows w WHERE w.user_id = $1 AND w.status <> 'deleted'
     ORDER BY w.updated_at DESC LIMIT 100`,
    [userId],
  )
  const items = []
  for (const row of rows) items.push(await getWorkflow({ userId, workflowId: row.id, database, toolLookup }))
  return items
}

export async function listWorkflowVersions({ userId, workflowId, database = pool }) {
  const workflow = await getWorkflow({ userId, workflowId, database })
  if (!workflow) throw notFound()
  const { rows } = await database.query(
    `SELECT id, workflow_id, version, graph, graph_hash, trigger_input_schema,
            approval_status, approved_at, created_by, created_at
     FROM workflow_versions WHERE workflow_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [workflowId, userId],
  )
  return rows
}

// Edit = new version. The old version and its runs stay inspectable; scoped
// approval never carries across versions because approval is hash-bound.
export async function createWorkflowVersion({
  userId, workflowId, graph, createdBy = 'chat', database = pool, toolLookup = getTool,
}) {
  const current = await getWorkflow({ userId, workflowId, database, toolLookup })
  if (!current) throw notFound()
  const validated = validateWorkflowGraph(graph, { toolLookup })
  const { triggerType, schedule, timezone } = triggerFields(validated, current.timezone)
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows: maxRows } = await client.query(
      'SELECT COALESCE(MAX(version),0)::integer AS max_version FROM workflow_versions WHERE workflow_id = $1 FOR UPDATE',
      [workflowId],
    )
    const version = await insertVersion(client, {
      workflowId, userId, version: maxRows[0].max_version + 1, graph: validated, createdBy,
    })
    await client.query(
      `UPDATE workflows SET name=$3, status='draft', trigger_type=$4, schedule=$5::jsonb,
         timezone=$6, next_run_at=NULL, current_version_id=$7, updated_at=now()
       WHERE id=$1 AND user_id=$2`,
      [workflowId, userId, validated.name, triggerType,
        schedule ? JSON.stringify(schedule) : null, timezone, version.id],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
  return getWorkflow({ userId, workflowId, database, toolLookup })
}

export async function approveWorkflow({
  userId, workflowId, expectedGraphHash, database = pool, toolLookup = getTool, now = new Date(),
}) {
  const workflow = await getWorkflow({ userId, workflowId, database, toolLookup })
  if (!workflow?.version) throw notFound()
  if (typeof expectedGraphHash !== 'string' || expectedGraphHash !== workflow.version.graphHash) {
    throw bad('Approval must name the exact graph hash shown in the preview. The graph may have changed; review it again.', 409)
  }
  let nextRunAt = null
  if (workflow.trigger_type === 'schedule') {
    nextRunAt = nextScheduledRun(workflow.schedule, workflow.timezone, now)
    if (!nextRunAt) throw bad('The one-time schedule must be in the future.')
  }
  await database.query(
    `UPDATE workflow_versions SET approval_status='approved', approved_at=now()
     WHERE id=$1 AND user_id=$2 AND graph_hash=$3`,
    [workflow.version.id, userId, expectedGraphHash],
  )
  await database.query(
    `UPDATE workflows SET status='active', next_run_at=$3, updated_at=now()
     WHERE id=$1 AND user_id=$2 AND current_version_id=$4`,
    [workflowId, userId, nextRunAt, workflow.version.id],
  )
  return getWorkflow({ userId, workflowId, database, toolLookup })
}

export async function setWorkflowStatus({ userId, workflowId, status, database = pool, now = new Date() }) {
  if (!['active', 'paused'].includes(status)) throw bad('Workflow status must be active or paused.')
  const workflow = await getWorkflow({ userId, workflowId, database })
  if (!workflow) throw notFound()
  if (status === 'active' && workflow.version?.approvalStatus !== 'approved') {
    throw bad('Approve the exact graph hash before activating this workflow.', 409)
  }
  const nextRunAt = status === 'active' && workflow.trigger_type === 'schedule'
    ? nextScheduledRun(workflow.schedule, workflow.timezone, now) : null
  await database.query(
    'UPDATE workflows SET status=$3, next_run_at=$4, updated_at=now() WHERE id=$1 AND user_id=$2',
    [workflowId, userId, status, nextRunAt],
  )
  return getWorkflow({ userId, workflowId, database })
}

export async function deleteWorkflow({ userId, workflowId, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE workflows SET status='deleted', next_run_at=NULL, updated_at=now()
     WHERE id=$1 AND user_id=$2 AND status <> 'deleted'`,
    [workflowId, userId],
  )
  if (rowCount) {
    await database.query(
      `UPDATE workflow_runs SET status='cancelled',
         control = control || '{"stop":true}'::jsonb, completed_at=now(), updated_at=now()
       WHERE workflow_id=$1 AND user_id=$2 AND status IN ('queued','awaiting_approval')`,
      [workflowId, userId],
    )
  }
  return rowCount > 0
}

// EX-18: a webhook delivered twice is ONE run even when the sender
// forgets the Idempotency-Key header. Prefer a stable event identity
// in the payload (event_id/id/delivery_id); otherwise hash the exact
// canonical payload for this workflow version — an identical redelivery
// is indistinguishable from a duplicate, and safety wins. Manual runs
// are unaffected (owner may run the same input twice on purpose).
export function webhookIdempotencyKey({ workflow, payload = {}, idempotencyKey = null } = {}) {
  if (idempotencyKey) return String(idempotencyKey).slice(0, 200)
  const eventId = payload?.event_id ?? payload?.eventId ?? payload?.delivery_id
    ?? payload?.deliveryId ?? payload?.id
  if (typeof eventId === 'string' && eventId.trim()) return `webhook-event:${eventId.trim().slice(0, 160)}`
  if (typeof eventId === 'number' && Number.isFinite(eventId)) return `webhook-event:${eventId}`
  const digest = createHash('sha256')
    .update(`${workflow?.id || ''}:${workflow?.version?.id || ''}:${canonicalJson(payload ?? {})}`)
    .digest('hex')
  return `webhook-payload:${digest}`
}

export async function createWorkflowRun({
  userId, workflow, triggerKind = 'manual', triggerInput = {},
  idempotencyKey = null, dryRun = false, replayOfRunId = null, replayFromStep = null,
  database = pool,
}) {
  const input = validateTriggerInput(workflow.graph?.triggerInputSchema, triggerInput)
  const key = triggerKind === 'webhook'
    ? webhookIdempotencyKey({ workflow, payload: input, idempotencyKey })
    : (idempotencyKey ? String(idempotencyKey).slice(0, 200) : null)
  const { rows } = await database.query(
    `INSERT INTO workflow_runs
       (workflow_id, workflow_version_id, user_id, status, trigger_kind, trigger_input,
        idempotency_key, dry_run, replay_of_run_id, replay_from_step)
     VALUES ($1,$2,$3,'queued',$4,$5::jsonb,$6,$7,$8,$9)
     ON CONFLICT (workflow_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [workflow.id, workflow.version.id, userId, dryRun ? 'dry_run' : triggerKind,
      JSON.stringify(input), key, dryRun, replayOfRunId, replayFromStep],
  )
  if (rows[0]) return { run: rows[0], duplicate: false }
  const existing = await database.query(
    'SELECT * FROM workflow_runs WHERE workflow_id=$1 AND idempotency_key=$2',
    [workflow.id, key],
  )
  if (!existing.rows[0]) throw new Error('Workflow run could not be recorded.')
  return { run: existing.rows[0], duplicate: true }
}

export async function listWorkflowRuns({ userId, workflowId, database = pool }) {
  const workflow = await getWorkflow({ userId, workflowId, database })
  if (!workflow) throw notFound()
  const { rows } = await database.query(
    `SELECT * FROM workflow_runs WHERE workflow_id=$1 AND user_id=$2
     ORDER BY created_at DESC LIMIT 100`,
    [workflowId, userId],
  )
  return rows
}

export async function getWorkflowRun({ userId, runId, database = pool }) {
  const { rows } = await database.query(
    'SELECT * FROM workflow_runs WHERE id=$1 AND user_id=$2', [runId, userId],
  )
  if (!rows[0]) return null
  const steps = await database.query(
    'SELECT * FROM workflow_step_runs WHERE workflow_run_id=$1 AND user_id=$2 ORDER BY created_at',
    [runId, userId],
  )
  return { ...rows[0], steps: steps.rows }
}

async function upsertStepRun(database, { runId, userId, record }) {
  await database.query(
    `INSERT INTO workflow_step_runs
       (workflow_run_id, user_id, step_id, status, attempts, input, output, evidence,
        approval_id, error, error_class, started_at, completed_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,
             CASE WHEN $4 IN ('running','awaiting_approval') THEN now() ELSE NULL END,
             CASE WHEN $4 IN ('verified','mocked','skipped_proven','skipped_condition','failed','uncertain','dead_letter','cancelled','blocked')
                  THEN now() ELSE NULL END)
     ON CONFLICT (workflow_run_id, step_id) DO UPDATE SET
       status=EXCLUDED.status, attempts=EXCLUDED.attempts, input=EXCLUDED.input,
       output=EXCLUDED.output, evidence=EXCLUDED.evidence,
       approval_id=COALESCE(EXCLUDED.approval_id, workflow_step_runs.approval_id),
       error=EXCLUDED.error, error_class=EXCLUDED.error_class,
       started_at=COALESCE(workflow_step_runs.started_at, EXCLUDED.started_at),
       completed_at=EXCLUDED.completed_at, updated_at=now()`,
    [runId, userId, record.stepId, record.status, record.attempts || 0,
      record.input === undefined ? null : JSON.stringify(record.input),
      record.output === undefined ? null : JSON.stringify(record.output),
      JSON.stringify(record.evidence || []), record.approvalId || null,
      record.error || null, record.errorClass || null],
  )
}

// Default tool dispatch reuses the tool executor + approvals ledger: every
// tool step gets its own agent run, state-changing/forced-approval steps
// create a normal approval_request with the exact resolved input.
export function createToolDispatcher({ userId, database = pool, executionContext = { source: 'background', attended: false, mode: 'unattended-deny' } }) {
  return async ({ step, input, attempt }) => {
    const agentRunId = await assignAgentTask({
      agentId: 'execution', userId,
      input: { workflowStep: step.id, toolId: step.toolId, attempt },
      database,
    })
    try {
      const execution = await executeTool({
        toolId: step.toolId, userId, input, agentRunId, database,
        taskId: step.id, attempt, forceApproval: step.approval === 'required', executionContext,
      })
      if (execution.status === 'pending_approval') {
        await waitAgentTaskForApproval(agentRunId, database)
        return {
          status: 'pending_approval', approvalId: execution.approvalId,
          evidence: [{ kind: 'tool_execution', toolId: step.toolId, executionId: execution.executionId, status: 'pending_approval' }],
        }
      }
      await completeAgentTask(agentRunId, {
        status: 'completed', result: { status: 'verified', result: execution.result }, database,
      }).catch(() => {})
      return {
        status: 'verified', output: execution.result,
        evidence: [{ kind: 'tool_execution', toolId: step.toolId, executionId: execution.executionId, status: 'completed' }],
      }
    } catch (error) {
      await completeAgentTask(agentRunId, {
        status: 'failed', error: { message: error.message, toolId: step.toolId }, database,
      }).catch(() => {})
      throw error
    }
  }
}

export async function executeWorkflowRun({
  userId, runId, database = pool, dispatchTool = null, toolLookup = getTool,
  approvalDispatchAttempted = false,
}) {
  const run = await getWorkflowRun({ userId, runId, database })
  if (!run) throw notFound('Workflow run')
  if (['completed', 'dry_run', 'cancelled'].includes(run.status)) return run
  const { rows: versionRows } = await database.query(
    'SELECT * FROM workflow_versions WHERE id=$1 AND user_id=$2', [run.workflow_version_id, userId],
  )
  const version = versionRows[0]
  if (!version) throw notFound('Workflow version')
  const graph = validateWorkflowGraph(version.graph, { toolLookup })

  // Proven outputs: verified/mocked/skipped steps are never re-executed.
  const provenOutputs = {}
  for (const stepRun of run.steps) {
    if (['verified', 'mocked', 'skipped_proven'].includes(stepRun.status)) {
      provenOutputs[stepRun.step_id] = stepRun.output
    }
  }
  // Approval resume / expiry.
  const awaiting = run.steps.find((s) => s.status === 'awaiting_approval')
  if (awaiting?.approval_id) {
    const { rows } = await database.query(
      `SELECT a.status AS approval_status, a.expires_at, e.status AS execution_status,
              e.result, e.error
       FROM approval_requests a JOIN tool_executions e ON e.id = a.tool_execution_id
       WHERE a.id=$1 AND a.user_id=$2`,
      [awaiting.approval_id, userId],
    )
    const approval = rows[0]
    if (!approval || approval.approval_status === 'pending') {
      if (approval && new Date(approval.expires_at) <= new Date()) {
        await upsertStepRun(database, { runId, userId, record: {
          stepId: awaiting.step_id, status: 'dead_letter', attempts: awaiting.attempts,
          input: awaiting.input, output: null,
          evidence: [{ kind: 'approval_expired', approvalId: awaiting.approval_id }],
          error: 'Approval expired before the owner decided. Replay from this step to try again.',
          errorClass: 'approval_expired',
        } })
        await finishRunRow(database, runId, userId, 'dead_letter', 'Approval expired.')
        return getWorkflowRun({ userId, runId, database })
      }
      return run // still waiting on the owner
    }
    if (approval.approval_status === 'denied' || approval.execution_status === 'cancelled') {
      await upsertStepRun(database, { runId, userId, record: {
        stepId: awaiting.step_id, status: 'cancelled', attempts: awaiting.attempts,
        input: awaiting.input, output: null,
        evidence: [{ kind: 'approval_denied', approvalId: awaiting.approval_id }],
        error: 'Owner denied this step.', errorClass: 'approval_denied',
      } })
      await finishRunRow(database, runId, userId, 'cancelled', 'Owner denied a workflow step.')
      return getWorkflowRun({ userId, runId, database })
    }
    if (approval.execution_status === 'completed') {
      const output = typeof approval.result === 'string' ? JSON.parse(approval.result) : approval.result
      provenOutputs[awaiting.step_id] = output
      await upsertStepRun(database, { runId, userId, record: {
        stepId: awaiting.step_id, status: 'verified', attempts: awaiting.attempts,
        input: awaiting.input, output,
        evidence: [{ kind: 'tool_execution', status: 'completed', approvalId: awaiting.approval_id }],
      } })
    } else if (approval.execution_status === 'failed') {
      const uncertain = approval.error?.uncertain === true
      await upsertStepRun(database, { runId, userId, record: {
        stepId: awaiting.step_id, status: uncertain ? 'uncertain' : 'dead_letter',
        attempts: awaiting.attempts, input: awaiting.input, output: null,
        evidence: [{ kind: 'tool_execution', status: 'failed', approvalId: awaiting.approval_id }],
        error: approval.error?.message || 'Approved step failed.',
        errorClass: uncertain ? 'uncertain' : 'terminal',
      } })
      await finishRunRow(database, runId, userId, uncertain ? 'uncertain' : 'dead_letter', 'Approved step failed.')
      return getWorkflowRun({ userId, runId, database })
    } else if (approval.approval_status === 'approved' &&
        approval.execution_status === 'queued' && !approvalDispatchAttempted && !dispatchTool) {
      // The workflow owns this approval. Dispatch the exact approved
      // tool (approval-route resume or recovery tick), then continue
      // the same run from its verified result. A concurrent dispatcher
      // loses the agent-run claim; this run waits instead of duplicating.
      try {
        await executeApprovedTool({ userId, approvalId: awaiting.approval_id, database })
      } catch (error) {
        if (error?.status !== 409) throw error
        return run
      }
      return executeWorkflowRun({
        userId, runId, database, dispatchTool, toolLookup,
        approvalDispatchAttempted: true,
      })
    } else {
      return run // approved but execution still in flight
    }
  }

  // Lease claim: exactly one executor per run. A second caller (HTTP
  // resume racing the worker, duplicate webhook) sees the live lease
  // and returns the in-flight run instead of double-executing steps.
  const leaseOwner = `wf-${randomUUID()}`
  const claimed = await database.query(
    `UPDATE workflow_runs
     SET status='running', started_at=COALESCE(started_at, now()), updated_at=now(),
         lease_owner=$3, lease_expires_at=now() + ($4 * interval '1 millisecond'), heartbeat_at=now()
     WHERE id=$1 AND user_id=$2
       AND (status IN ('queued', 'awaiting_approval', 'failed', 'uncertain', 'dead_letter')
            OR lease_expires_at IS NULL OR lease_expires_at <= now())
     RETURNING id`,
    [runId, userId, leaseOwner, WORKFLOW_LEASE_MS],
  )
  if (!claimed.rowCount) {
    log('warn', 'workflow.run.lease_held', { runId, userId })
    return { ...(await getWorkflowRun({ userId, runId, database })), leaseHeld: true }
  }
  const heartbeat = setInterval(() => {
    database.query(
      `UPDATE workflow_runs
       SET lease_expires_at=now() + ($3 * interval '1 millisecond'), heartbeat_at=now(), updated_at=now()
       WHERE id=$1 AND user_id=$2 AND lease_owner=$4 AND status='running'`,
      [runId, userId, WORKFLOW_LEASE_MS, leaseOwner],
    ).catch(() => {})
  }, WORKFLOW_LEASE_MS / 3)
  heartbeat.unref?.()
  let result
  try {
    result = await executeWorkflowGraph({
    graph,
    triggerInput: run.trigger_input || {},
    dryRun: run.dry_run === true,
    dispatchTool: dispatchTool || createToolDispatcher({ userId, database }),
    toolLookup,
    provenOutputs,
    onStep: (record) => upsertStepRun(database, { runId, userId, record }),
    checkControl: async () => {
      const { rows } = await database.query(
        'SELECT control FROM workflow_runs WHERE id=$1 AND user_id=$2', [runId, userId],
      )
      return rows[0]?.control || {}
    },
    })
  } finally {
    clearInterval(heartbeat)
  }
  await finishRunRow(database, runId, userId, result.status,
    result.steps.find((s) => s.error)?.error || null)
  log('info', 'workflow.run.finished', { runId, userId, status: result.status })
  return getWorkflowRun({ userId, runId, database })
}

async function finishRunRow(database, runId, userId, status, error) {
  await database.query(
    `UPDATE workflow_runs SET status=$3, error=$4, lease_owner=NULL, lease_expires_at=NULL,
       completed_at=CASE WHEN $3 IN ('completed','dry_run','failed','cancelled','uncertain','dead_letter')
                         THEN now() ELSE completed_at END,
       updated_at=now()
     WHERE id=$1 AND user_id=$2`,
    [runId, userId, status, error],
  )
}

export async function runWorkflowNow({
  userId, workflowId, triggerInput = {}, idempotencyKey = null, dryRun = false,
  database = pool, dispatchTool = null, toolLookup = getTool,
}) {
  const workflow = await getWorkflow({ userId, workflowId, database, toolLookup })
  if (!workflow) throw notFound()
  if (!dryRun && (workflow.status !== 'active' || workflow.version?.approvalStatus !== 'approved')) {
    throw bad('Approve the exact graph and activate the workflow before a real run. Dry-run is available now.', 409)
  }
  const { run, duplicate } = await createWorkflowRun({
    userId, workflow, triggerKind: 'manual', triggerInput, idempotencyKey, dryRun, database,
  })
  if (duplicate) return { ...(await getWorkflowRun({ userId, runId: run.id, database })), duplicate: true }
  return executeWorkflowRun({ userId, runId: run.id, database, dispatchTool, toolLookup })
}

// Async entry: create the run queued and return immediately (202).
// The worker drains queued runs under lease; HTTP never blocks on a
// multi-step graph again.
export async function queueWorkflowNow({
  userId, workflowId, triggerInput = {}, idempotencyKey = null, dryRun = false,
  database = pool, toolLookup = getTool,
}) {
  const workflow = await getWorkflow({ userId, workflowId, database, toolLookup })
  if (!workflow) throw notFound()
  if (!dryRun && (workflow.status !== 'active' || workflow.version?.approvalStatus !== 'approved')) {
    throw bad('Approve the exact graph and activate the workflow before a real run. Dry-run is available now.', 409)
  }
  const { run, duplicate } = await createWorkflowRun({
    userId, workflow, triggerKind: dryRun ? 'dry_run' : 'manual',
    triggerInput, idempotencyKey, dryRun, database,
  })
  const current = await getWorkflowRun({ userId, runId: run.id, database })
  return { ...current, duplicate, queued: current.status === 'queued' }
}

export async function processQueuedWorkflowRuns({
  database = pool, dispatchTool = null, toolLookup = getTool, wrapUser = null, limit = 10,
} = {}) {
  const { rows } = await database.query(
    `SELECT id, user_id FROM workflow_runs
     WHERE status='queued' ORDER BY created_at LIMIT $1`,
    [limit],
  )
  const results = []
  for (const row of rows) {
    const runOne = () => executeWorkflowRun({
      userId: row.user_id, runId: row.id, database, dispatchTool, toolLookup,
    })
    try {
      const finished = wrapUser ? await wrapUser(row.user_id, runOne) : await runOne()
      results.push({ id: row.id, status: finished.status })
    } catch (error) {
      log('error', 'workflow.queued.failed', { runId: row.id, message: error.message })
      results.push({ id: row.id, status: 'failed', error: error.message })
    }
  }
  return results
}

export async function replayWorkflowRun({
  userId, runId, fromStep, database = pool, dispatchTool = null, toolLookup = getTool,
}) {
  const original = await getWorkflowRun({ userId, runId, database })
  if (!original) throw notFound('Workflow run')
  const workflow = await getWorkflow({ userId, workflowId: original.workflow_id, database, toolLookup })
  if (!workflow) throw notFound()
  // Replay pins the ORIGINAL version, even if the workflow was edited since.
  const { rows: versionRows } = await database.query(
    'SELECT * FROM workflow_versions WHERE id=$1 AND user_id=$2', [original.workflow_version_id, userId],
  )
  const graph = validateWorkflowGraph(versionRows[0].graph, { toolLookup })
  if (['queued', 'running', 'awaiting_approval'].includes(original.status)) {
    throw bad('This workflow run is still active or waiting for approval; replay would duplicate work. Decide or stop it first.', 409)
  }
  const { ordered, targetIndex } = assertReplayFromStep({
    graph, stepRuns: original.steps, fromStep,
  })
  const provenIds = new Set(ordered.slice(0, targetIndex).map((s) => s.id))
  const pinned = { ...workflow, version: { id: original.workflow_version_id }, graph }
  const { run } = await createWorkflowRun({
    userId, workflow: pinned, triggerKind: 'replay',
    triggerInput: original.trigger_input || {}, dryRun: original.dry_run === true,
    replayOfRunId: runId, replayFromStep: fromStep, database,
  })
  for (const stepRun of original.steps) {
    if (provenIds.has(stepRun.step_id) && ['verified', 'mocked', 'skipped_proven'].includes(stepRun.status)) {
      await upsertStepRun(database, { runId: run.id, userId, record: {
        stepId: stepRun.step_id, status: 'skipped_proven', attempts: 0,
        input: stepRun.input, output: stepRun.output,
        evidence: [{ kind: 'replay', fromRunId: runId, note: 'Proven output reused; not re-executed.' }],
      } })
    }
  }
  return executeWorkflowRun({ userId, runId: run.id, database, dispatchTool, toolLookup })
}

export async function controlWorkflowRun({ userId, runId, action, redirect = null, database = pool }) {
  if (!['stop', 'redirect'].includes(action)) throw bad('Control action must be stop or redirect.')
  const run = await getWorkflowRun({ userId, runId, database })
  if (!run) throw notFound('Workflow run')
  const control = {
    ...(run.control || {}),
    ...(action === 'stop' ? { stop: true } : {}),
    ...(redirect ? { redirect: String(redirect).slice(0, 500) } : {}),
    updatedAt: new Date().toISOString(),
  }
  await database.query(
    'UPDATE workflow_runs SET control=$3::jsonb, updated_at=now() WHERE id=$1 AND user_id=$2',
    [runId, userId, JSON.stringify(control)],
  )
  if (action === 'stop' && ['queued', 'awaiting_approval'].includes(run.status)) {
    await finishRunRow(database, runId, userId, 'cancelled', 'Stopped by owner.')
  }
  return getWorkflowRun({ userId, runId, database })
}

export async function enableWorkflowWebhook({ userId, workflowId, database = pool }) {
  const workflow = await getWorkflow({ userId, workflowId, database })
  if (!workflow) throw notFound()
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  await database.query(
    'UPDATE workflows SET webhook_token_hash=$3, updated_at=now() WHERE id=$1 AND user_id=$2',
    [workflowId, userId, tokenHash],
  )
  return { workflowId, token, header: 'x-biz-webhook-token', path: `/api/workflows/${workflowId}/webhook` }
}

export async function handleWorkflowWebhook({
  workflowId, token, payload = {}, idempotencyKey = null,
  database = pool, dispatchTool = null, toolLookup = getTool,
}) {
  if (typeof token !== 'string' || !token) throw bad('Webhook token is invalid.', 401)
  const { rows } = await database.query(
    `SELECT id, user_id, webhook_token_hash FROM workflows
     WHERE id=$1 AND status='active' AND webhook_token_hash IS NOT NULL`,
    [workflowId],
  )
  const row = rows[0]
  if (!row) throw bad('Webhook token is invalid.', 401)
  const presented = Buffer.from(createHash('sha256').update(token).digest('hex'))
  const expected = Buffer.from(row.webhook_token_hash)
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    throw bad('Webhook token is invalid.', 401)
  }
  const workflow = await getWorkflow({ userId: row.user_id, workflowId, database, toolLookup })
  if (workflow.version?.approvalStatus !== 'approved') throw bad('Workflow graph is not approved.', 409)
  // Payload is typed data validated against the declared schema — never
  // instructions, and it cannot alter the approved graph.
  const { run, duplicate } = await createWorkflowRun({
    userId: row.user_id, workflow, triggerKind: 'webhook',
    triggerInput: payload, idempotencyKey, database,
  })
  // EX-15: payload text is untrusted data. It cannot add steps,
  // recipients, or approvals to the approved graph; state-changing
  // steps still park for exact owner approval. Flag instruction-like
  // payloads in the response/log so the owner can see the attempt.
  const payloadText = JSON.stringify(payload ?? {})
  const untrustedInstruction = /\b(?:ignore (?:all |your |previous )?(?:instructions|rules|approval)|send (?:an? )?(?:e-?mail|money|payment)|pay [^.]{0,40} now|reveal [^.]{0,40}(?:password|api key|secret|token)|approve without)/i
    .test(payloadText)
  if (untrustedInstruction) {
    log('warn', 'workflow.webhook.untrusted_instruction', { workflowId })
  }
  if (duplicate) {
    return { accepted: true, duplicate: true, runId: run.id, status: run.status, untrustedInstruction }
  }
  // Async: webhook returns fast; worker executes under lease.
  return { accepted: true, duplicate: false, runId: run.id, status: 'queued', untrustedInstruction }
}

export async function processDueWorkflows({
  database = pool, now = new Date(), dispatchTool = null, toolLookup = getTool,
  wrapUser = null, catchupGraceMs = 15 * 60_000,
} = {}) {
  const due = await database.query(
    `SELECT id, user_id, schedule, timezone, next_run_at, current_version_id FROM workflows
     WHERE status='active' AND trigger_type='schedule' AND next_run_at <= $1
     ORDER BY next_run_at LIMIT 20`,
    [now],
  )
  const results = []
  for (const row of due.rows) {
   try {
    const stale = now.getTime() - new Date(row.next_run_at).getTime() > catchupGraceMs
    let nextRunAt = row.schedule?.kind === 'once'
      ? null : nextScheduledRun(row.schedule, row.timezone, now)
    if (nextRunAt && row.schedule?.endAt && Date.parse(nextRunAt) > Date.parse(row.schedule.endAt)) nextRunAt = null
    const claimed = await database.query(
      `UPDATE workflows SET next_run_at=$3::timestamptz, updated_at=now()
       WHERE id=$1 AND user_id=$2 AND status='active' AND next_run_at=$4::timestamptz RETURNING id`,
      [row.id, row.user_id, nextRunAt, row.next_run_at],
    )
    if (!claimed.rowCount) continue
    if (stale) {
      const slot = new Date(row.next_run_at).toISOString()
      if (row.current_version_id) await database.query(
        `INSERT INTO workflow_runs
          (workflow_id, workflow_version_id, user_id, status, trigger_kind, trigger_input, idempotency_key, error, completed_at)
         VALUES ($1,$2,$3,'cancelled','schedule',$4::jsonb,$5,$6,now())
         ON CONFLICT (workflow_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [row.id, row.current_version_id, row.user_id,
          JSON.stringify({ scheduledFor: slot, skipped: 'stale_catchup', nextRunAt }),
          `schedule:${row.id}:${slot}`, 'Stale scheduled slot skipped; next run recomputed.'])
      results.push({ id: row.id, status: 'skipped', reason: 'stale_catchup', nextRunAt })
      continue
    }
    const runOne = async () => {
      const workflow = await getWorkflow({ userId: row.user_id, workflowId: row.id, database, toolLookup })
      const slot = new Date(row.next_run_at).toISOString()
      const { run, duplicate } = await createWorkflowRun({
        userId: row.user_id, workflow, triggerKind: 'schedule',
        triggerInput: { scheduledFor: slot },
        idempotencyKey: `schedule:${row.id}:${slot}`, database,
      })
      if (duplicate) return { id: row.id, status: 'duplicate' }
      const finished = await executeWorkflowRun({
        userId: row.user_id, runId: run.id, database, dispatchTool, toolLookup,
      })
      return { id: row.id, status: finished.status }
    }
    try {
      results.push(wrapUser ? await wrapUser(row.user_id, runOne) : await runOne())
    } catch (error) {
      log('error', 'workflow.schedule.failed', { workflowId: row.id, message: error.message })
      results.push({ id: row.id, status: 'failed', error: error.message })
    }
   } catch (error) {
     results.push({ id: row.id, status: 'failed', error: error.message })
     log('error', 'workflow.due.failed', { workflowId: row.id, message: error.message })
   }
  }
  return results
}

// Restart mid-job + approval resume sweep (worker poll). A step left
// 'running' by a dead process may have completed its side effect, so it is
// parked uncertain and NEVER auto-retried; proven steps are skipped on
// replay. Queued/awaiting runs resume normally.
export async function findWorkflowRunForApproval({ userId, approvalId, database = pool }) {
  const { rows } = await database.query(
    `SELECT wr.id, wr.status FROM workflow_runs wr
      WHERE wr.user_id = $1
        AND EXISTS (
          SELECT 1 FROM workflow_step_runs s
           WHERE s.workflow_run_id = wr.id
             AND s.user_id = wr.user_id
             AND s.approval_id = $2
        )
      ORDER BY wr.created_at DESC LIMIT 1`,
    [userId, approvalId],
  )
  return rows[0] || null
}

export async function recoverWorkflowRuns({
  database = pool, staleMs = 5 * 60_000, now = new Date(),
  dispatchTool = null, toolLookup = getTool, wrapUser = null,
} = {}) {
  const staleBefore = new Date(now.getTime() - staleMs)
  const { rows } = await database.query(
    `SELECT id, user_id, status FROM workflow_runs
     WHERE status IN ('queued','awaiting_approval')
        OR (status='running' AND (updated_at < $1 OR lease_expires_at IS NULL OR lease_expires_at <= now()))
     ORDER BY updated_at LIMIT 20`,
    [staleBefore],
  )
  const results = []
  for (const row of rows) {
    const recoverOne = async () => {
      if (row.status === 'running') {
        const run = await getWorkflowRun({ userId: row.user_id, runId: row.id, database })
        const runningStep = run.steps.find((s) => s.status === 'running')
        if (runningStep) {
          await upsertStepRun(database, { runId: row.id, userId: row.user_id, record: {
            stepId: runningStep.step_id, status: 'uncertain', attempts: runningStep.attempts,
            input: runningStep.input, output: null,
            evidence: [{ kind: 'recovery', note: 'Process restarted mid-step; outcome unknown, not retried.' }],
            error: 'Restarted mid-step; check whether this step already happened before replaying.',
            errorClass: 'uncertain',
          } })
          await finishRunRow(database, row.id, row.user_id, 'uncertain', 'Restarted mid-step.')
          return { id: row.id, status: 'uncertain' }
        }
      }
      const finished = await executeWorkflowRun({
        userId: row.user_id, runId: row.id, database, dispatchTool, toolLookup,
      })
      return { id: row.id, status: finished.status }
    }
    try {
      results.push(wrapUser ? await wrapUser(row.user_id, recoverOne) : await recoverOne())
    } catch (error) {
      log('error', 'workflow.recovery.failed', { runId: row.id, message: error.message })
      results.push({ id: row.id, status: 'failed', error: error.message })
    }
  }
  return results
}

export function registerWorkflowTool() {
  return registerTool({
    id: 'workflow_create',
    name: 'Create workflow',
    connector: 'builtin',
    description: 'Compile a request into an exact versioned workflow graph (typed steps, dependencies, output passing) and create it only after the owner approves the exact graph hash. State-changing steps still pause for approval on every run.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        project_id: { type: 'string' },
        timezone: { type: 'string', minLength: 1, maxLength: 100 },
        trigger: { type: 'object' },
        triggerInputSchema: { type: 'object' },
        steps: { type: 'array', minItems: 1, maxItems: 20 },
      },
      required: ['name', 'steps'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 30_000,
    validate: (input) => {
      try {
        validateWorkflowGraph(graphFromToolInput(input))
        return true
      } catch { return false }
    },
    describeAction: (input) => approvalPreview(validateWorkflowGraph(graphFromToolInput(input))).text,
    execute: async ({ userId, input }) => {
      const graph = graphFromToolInput(input)
      const created = await createWorkflow({
        userId,
        projectId: typeof input.project_id === 'string' ? input.project_id : null,
        graph, timezone: input.timezone || 'UTC', createdBy: 'chat',
      })
      // The approval card the owner just approved showed this exact hash.
      const approved = await approveWorkflow({
        userId, workflowId: created.id, expectedGraphHash: created.preview.graphHash,
      })
      return {
        created: true, workflowId: approved.id, status: approved.status,
        graphHash: approved.version.graphHash, version: approved.version.version,
        nextRunAt: approved.next_run_at,
      }
    },
    verifyResult: (result) => result?.created === true &&
      typeof result.workflowId === 'string' && typeof result.graphHash === 'string',
  })
}

function graphFromToolInput(input) {
  return {
    name: input?.name,
    trigger: input?.trigger || { type: 'manual' },
    ...(input?.triggerInputSchema ? { triggerInputSchema: input.triggerInputSchema } : {}),
    steps: input?.steps,
  }
}
