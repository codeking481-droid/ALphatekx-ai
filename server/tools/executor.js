import { getTool, getToolActionFingerprint, parseApprovalDescription, serializeApprovalDescription } from './registry.js'
import { validateJsonSchema } from './schema-validation.js'
import { completeAgentTask } from '../agents/manager.js'
import { evaluateToolResult } from '../intelligence/result-evaluator.js'
import { log } from '../observability/logger.js'
import { audit } from '../observability/audit.js'
import { pool } from '../db/pool.js'
import { hasToolPermissionGrant, insertToolPermissionGrant } from './permissions.js'
import { syncToolDefinition } from './sync.js'
import { decideExecution, normalizeExecutionContext } from '../governance/policy.js'
import { actionProof, actionSurface, createActionLedger } from '../observability/action-ledger.js'

export function approvalWindowMinutes(toolId) {
  if (toolId?.startsWith('computer_')) return 30
  if (toolId?.startsWith('biz_browser_')) return 24 * 60
  // Drafts and external actions are often reviewed hours or days later.
  // The exact stored action/fingerprint is still checked on approval.
  return 7 * 24 * 60
}

export function approvalLifecycle(row = {}, now = new Date()) {
  const expiresAt = row.expires_at ? new Date(row.expires_at) : null
  const expired = row.status === 'expired' ||
    (row.status === 'pending' && expiresAt && expiresAt <= now)
  const effectiveStatus = expired ? 'expired' : row.status
  const executionStatus = row.execution_status || row.tool_status || null
  const agentStatus = row.agent_status || null
  const agentActive = !agentStatus || ['running', 'waiting_approval', 'blocked'].includes(agentStatus)
  const canDecide = effectiveStatus === 'pending' && executionStatus === 'pending_approval' && agentActive
  const canReissue = effectiveStatus === 'expired' && executionStatus === 'pending_approval' && agentActive
  const approvedInFlight = effectiveStatus === 'approved' && ['queued', 'running'].includes(executionStatus)
  return {
    effective_status: effectiveStatus,
    is_expired: expired,
    can_decide: canDecide,
    can_reissue: canReissue,
    // Pending/expired/denied records can be dismissed-and-deleted: the
    // waiting task is cancelled and nothing executes. Approved work that
    // is queued/running cannot be deleted out from under the worker.
    can_delete: !approvedInFlight,
    can_dismiss: ['pending', 'expired'].includes(effectiveStatus),
    stale_reason: effectiveStatus === 'pending' && !agentActive
      ? 'The task that created this approval has ended.'
      : effectiveStatus === 'expired'
        ? 'This approval expired before a decision. Nothing ran.'
        : null,
  }
}

/**
 * AgentZero exact-relay evidence: qualified MCP name plus a bounded
 * verbatim excerpt of the tool's own text output, so proof shows what
 * the tool returned (e.g. BENCH:1000), not a model paraphrase.
 * Structured payloads are not dumped; secrets stay out by bounding to
 * text content only.
 */
export function toolExecutionEvidence({ tool = {}, result = null, executionId = null, status = 'completed', verified = null, verificationFailure = null, actionLedger = null } = {}) {
  const texts = (Array.isArray(result?.content) ? result.content : [])
    .filter((item) => typeof item?.text === 'string').map((item) => item.text.trim()).filter(Boolean)
  const exact = texts.length ? texts.join('\n') : (typeof result?.text === 'string' ? result.text.trim() : '')
  // Unified browser/computer/terminal proof: surface + structural,
  // redacted outcome proof + ledger head, whether the ledger came
  // from this run or is re-derived from a stored result.
  const ledger = actionLedger || {
    surface: actionSurface(tool.id),
    proof: result ? actionProof(tool.id, result) : null,
    durationMs: null,
    headHash: null,
  }
  return {
    kind: 'tool_execution',
    toolId: tool.id,
    surface: ledger.surface,
    ...(tool.qualifiedName ? { qualifiedName: tool.qualifiedName } : {}),
    executionId,
    status,
    ...(verified !== null ? { verified } : {}),
    ...(ledger.proof ? { proof: ledger.proof } : {}),
    ...(Number.isFinite(ledger.durationMs) ? { durationMs: ledger.durationMs } : {}),
    ...(ledger.headHash ? { ledgerHead: ledger.headHash } : {}),
    ...(exact ? { exactOutput: exact.slice(0, 500) } : {}),
    ...(verificationFailure ? { verificationFailure } : {}),
  }
}

export async function executeTool({
  toolId,
  userId,
  input,
  agentRunId = null,
  database = pool,
  signal = null,
  requestId = null,
  objectiveId = null,
  planId = null,
  taskId = null,
  attempt = null,
  providerId = null,
  jobId = null,
  forceApproval = false,
  executionContext = null,
  onProgress = async () => {},
}) {
  const tool = getTool(toolId)
  if (!tool) throw Object.assign(new Error(`Tool "${toolId}" is not registered.`), { status: 404 })
  if (!agentRunId) throw Object.assign(new Error('Tool execution must be assigned to an agent run.'), { status: 403 })
  let serializedInput
  try {
    serializedInput = JSON.stringify(input)
  } catch (cause) {
    throw Object.assign(new Error('Tool input must be JSON serializable.', { cause }), { status: 400 })
  }
  if (typeof serializedInput !== 'string') {
    throw Object.assign(new Error('Tool input must be JSON serializable.'), { status: 400 })
  }
  let executionInput = JSON.parse(serializedInput)
  assertToolInput(tool, executionInput)
  let approvalRequired = forceApproval || (tool.requiresApprovalForInput
    ? await tool.requiresApprovalForInput({ userId, input: executionInput, database, signal })
    : tool.requiresApproval)
  if (typeof approvalRequired !== 'boolean') {
    throw new TypeError(`Tool "${tool.id}" returned an invalid approval requirement.`)
  }
  const preview = approvalRequired && tool.prepareApproval
    ? await tool.prepareApproval({ userId, input: executionInput, database, signal })
    : null
  // Exact-approval binding: preparation may read back the real
  // target (e.g. the exact Calendar event) and bind it into the
  // approved input + card description. The bound input is what is
  // fingerprinted, stored, and later executed — never a bare ID
  // the owner could not verify, and never planner-invented detail.
  let approvalDescription = null
  if (preview && typeof preview === 'object') {
    if (preview.approval_input && typeof preview.approval_input === 'object' &&
        !Array.isArray(preview.approval_input)) {
      const boundInput = JSON.parse(JSON.stringify(preview.approval_input))
      assertToolInput(tool, boundInput)
      executionInput = boundInput
      serializedInput = JSON.stringify(executionInput)
    }
    if (typeof preview.approval_description === 'string' &&
        preview.approval_description.trim()) {
      approvalDescription = preview.approval_description
    }
  }
  // A tool may legitimately have no preview (e.g. browser task before any
  // page exists) — null/empty is honest; a present screenshot must be valid.
  if (preview !== null && preview !== undefined && (!preview || typeof preview !== 'object' ||
    (preview.screenshot !== undefined && preview.screenshot !== null &&
      (typeof preview.screenshot !== 'string' || preview.screenshot.length > 50 * 1024 ||
        !/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(preview.screenshot))))) {
    throw new Error('The approval preview was invalid or exceeded the 50 KB limit.')
  }
  const client = await database.connect()
  let execution
  let approvalId
  let policy = null
  try {
    await client.query('BEGIN')
    const agent = await client.query(
      `SELECT r.status, d.permissions
       FROM agent_runs r JOIN agent_definitions d ON d.id = r.agent_id
       WHERE r.id = $1 AND r.user_id = $2
       FOR UPDATE OF r`,
      [agentRunId, userId],
    )
    if (!agent.rows[0]) throw Object.assign(new Error('Agent run not found.'), { status: 404 })
    if (agent.rows[0].status !== 'running') {
      throw Object.assign(new Error('Agent run is not allowed to execute tools in its current state.'), { status: 409 })
    }
    const grantedPermissions = Array.isArray(agent.rows[0].permissions) ? agent.rows[0].permissions : []
    if (!tool.permissions.every((permission) => grantedPermissions.includes(permission))) {
      throw Object.assign(new Error('Agent is not authorized to execute this tool.'), { status: 403 })
    }
    if (tool.connector === 'mcp') await syncToolDefinition(tool, client)
    let rememberedGrant = false
    if (!forceApproval && approvalRequired && tool.connector !== 'mcp' && tool.id !== 'linkedin_post' &&
      !tool.id.startsWith('computer_') && !tool.id.startsWith('biz_browser_') &&
      !/(?:^|_)(?:send|post|pay|payment|delete|remove|publish|charge|transfer|submit)(?:_|$)/i.test(tool.id)) {
      rememberedGrant = await hasToolPermissionGrant({ userId, tool, database: client })
    }
    policy = decideExecution({
      tool, approvalRequired, rememberedGrant,
      executionContext: normalizeExecutionContext(executionContext || {}),
    })
    if (policy.decision === 'allow' && !forceApproval) approvalRequired = false
    const duplicate = await client.query(
      `SELECT id, status FROM tool_executions
       WHERE agent_run_id = $1 AND tool_id = $2 AND input = $3::jsonb
         AND (NOT $4::boolean OR status <> 'failed' OR COALESCE((error->>'uncertain')::boolean, false))
       LIMIT 1`,
      [agentRunId, toolId, serializedInput, tool.retrySafe],
    )
    if (duplicate.rowCount) {
      throw Object.assign(new Error('This tool call has already been recorded for the agent run.'), {
        status: 409,
        executionId: duplicate.rows[0].id,
        executionStatus: duplicate.rows[0].status,
      })
    }
    const { rows } = await client.query(
      `INSERT INTO tool_executions (tool_id, user_id, agent_run_id, status, input)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [toolId, userId, agentRunId, approvalRequired ? 'pending_approval' : 'queued', serializedInput],
    )
    execution = rows[0]
    await audit({
      userId,
      event: 'tool.execution.requested',
      resourceType: 'tool_execution',
      resourceId: execution.id,
      details: {
        tool_id: tool.id,
        agent_run_id: agentRunId,
        approval_required: approvalRequired,
        approval_policy: policy,
        input: toolAuditDetails(tool, executionInput),
      },
    }, client)
    if (approvalRequired) {
      const approval = await client.query(
        `INSERT INTO approval_requests (user_id, tool_execution_id, status, description, preview, expires_at)
         VALUES ($1, $2, 'pending', $3, $4::jsonb, now() + ($5 * interval '1 minute')) RETURNING id`,
        [userId, execution.id, serializeApprovalDescription(tool, executionInput, approvalDescription), preview ? JSON.stringify(preview) : null, approvalWindowMinutes(tool.id)],
      )
      approvalId = approval.rows[0].id
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  if (approvalRequired) {
    log('info', 'tool.execution.awaiting_approval', {
      requestId, objectiveId, planId, taskId, attempt, providerId,
      userId, toolId, agentRunId, executionId: execution.id, approvalId,
    })
    return { status: 'pending_approval', executionId: execution.id, approvalId, approvalPolicy: policy }
  }
  return runTool(tool, {
    userId, input: executionInput, executionId: execution.id, database, signal,
    requestId, objectiveId, planId, taskId, attempt, providerId,
    agentRunId,
    jobId,
    onProgress,
  })
}

export async function editPendingApproval({ userId, approvalId, input, database = pool }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Object.assign(new Error('Edited tool input must be a JSON object.'), { status: 400 })
  }
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT a.id, a.description, e.id AS tool_execution_id, e.tool_id, e.input AS tool_input,
              r.id AS agent_run_id, r.input AS agent_input
       FROM approval_requests a
       JOIN tool_executions e ON e.id = a.tool_execution_id
       JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
       WHERE a.id = $1 AND a.user_id = $2 AND a.status = 'pending'
         AND a.expires_at > now() AND e.status = 'pending_approval'
         AND r.status = 'waiting_approval'
       FOR UPDATE OF a, e, r`,
      [approvalId, userId],
    )
    const approval = rows[0]
    if (!approval) throw Object.assign(new Error('Approval request not found, expired, or already decided.'), { status: 404 })
    const tool = getTool(approval.tool_id)
    if (!tool || tool.connector === 'mcp') {
      throw Object.assign(new Error('This approval cannot be edited here. Reject it and create a new request instead.'), { status: 409 })
    }
    assertToolInput(tool, input)
    const agentInput = parseJsonObject(approval.agent_input)
    const continuation = agentInput?.continuation
    const pausedState = continuation?.executionReport?.tasks?.find((task) => task.status === 'awaiting_approval')
    const pausedTask = continuation?.planGraph?.tasks?.find((task) => task.id === pausedState?.taskId)
    const reference = pausedTask?.requiredInputs?.find((item) => item.kind === 'tool_output')
    if (!continuation || reference?.toolId !== tool.id || !sameJson(pausedTask.toolInput, approval.tool_input)) {
      throw Object.assign(new Error('This approval no longer matches its saved execution plan.'), { status: 409 })
    }
    // Exact-target tools re-prepare on edit: the edited ID is read
    // back and re-bound before the card updates, so an edit can
    // never leave a stale exact-event description over a new target.
    let editedInput = input
    let editedPreview = null
    let editedDescription = null
    if (tool.prepareApprovalOnEdit && tool.prepareApproval) {
      editedPreview = await tool.prepareApproval({
        userId, input, database: client, signal: null,
      })
      if (editedPreview?.approval_input &&
          typeof editedPreview.approval_input === 'object' &&
          !Array.isArray(editedPreview.approval_input)) {
        editedInput = JSON.parse(JSON.stringify(editedPreview.approval_input))
        assertToolInput(tool, editedInput)
      }
      if (typeof editedPreview?.approval_description === 'string' &&
          editedPreview.approval_description.trim()) {
        editedDescription = editedPreview.approval_description
      }
    }
    pausedTask.toolInput = JSON.parse(JSON.stringify(editedInput))
    const description = serializeApprovalDescription(tool, editedInput, editedDescription)
    const updateExecution = await client.query(
      `UPDATE tool_executions SET input = $2::jsonb
       WHERE id = $1 AND status = 'pending_approval'`,
      [approval.tool_execution_id, JSON.stringify(editedInput)],
    )
    if (!updateExecution.rowCount) throw Object.assign(new Error('The approval action is no longer editable.'), { status: 409 })
    const updateAgentRun = await client.query(
      'UPDATE agent_runs SET input = $2::jsonb WHERE id = $1 AND status = $3',
      [approval.agent_run_id, JSON.stringify(agentInput), 'waiting_approval'],
    )
    if (!updateAgentRun.rowCount) throw Object.assign(new Error('The saved approval continuation is no longer editable.'), { status: 409 })
    if (editedPreview) {
      await client.query(
        'UPDATE approval_requests SET description = $2, preview = $3::jsonb WHERE id = $1 AND status = $4',
        [approvalId, description, JSON.stringify(editedPreview), 'pending'],
      )
    } else {
      await client.query(
        'UPDATE approval_requests SET description = $2 WHERE id = $1 AND status = $3',
        [approvalId, description, 'pending'],
      )
    }
    await audit({
      userId,
      event: 'tool.approval.edited',
      resourceType: 'approval_request',
      resourceId: approvalId,
      details: { tool_id: tool.id, input: toolAuditDetails(tool, editedInput) },
    }, client)
    await client.query('COMMIT')
    return {
      id: approvalId,
      tool_id: tool.id,
      tool_name: tool.name,
      connector: tool.connector,
      input: JSON.parse(JSON.stringify(editedInput)),
      description: parseApprovalDescription(description).description,
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function recoverStaleExecutions({ database = pool } = {}) {
  const client = await database.connect()
  const recovered = { uncertainTools: 0, interruptedAgents: 0, uncertainAgents: 0 }
  try {
    await client.query('BEGIN')
    const staleTools = await client.query(
      `UPDATE tool_executions
       SET status = 'failed',
           error = '{"message":"Process stopped before the tool outcome was recorded.","uncertain":true,"reconciliationRequired":true}'::jsonb,
           completed_at = now()
       WHERE status = 'running' AND started_at < now() - interval '6 minutes'
       RETURNING id, user_id, agent_run_id, tool_id`,
    )
    for (const execution of staleTools.rows) {
      await client.query(
        `UPDATE agent_runs SET status = 'failed',
           error = $2::jsonb, completed_at = now()
         WHERE id = $1 AND status = 'running'`,
        [execution.agent_run_id, JSON.stringify({
          outcome: 'uncertain',
          toolExecutionId: execution.id,
          reason: 'process_interruption',
        })],
      )
      await markPersistedTaskRecovery(client, execution.agent_run_id, 'uncertain', execution.id)
      recovered.uncertainTools += 1
      await auditSafely({
        userId: execution.user_id,
        event: 'tool.execution.recovered_uncertain',
        resourceType: 'tool_execution',
        resourceId: execution.id,
        details: { tool_id: execution.tool_id, outcome: 'uncertain', reconciliation_required: true },
      }, client)
    }

    const staleAgents = await client.query(
      `SELECT r.id, r.user_id, r.task_id,
              EXISTS (SELECT 1 FROM tool_executions e
                      WHERE e.agent_run_id = r.id AND e.status = 'completed') AS has_completed_tool,
              EXISTS (SELECT 1 FROM tool_executions e
                      WHERE e.agent_run_id = r.id
                        AND COALESCE((e.error->>'uncertain')::boolean, false)) AS has_uncertain_tool
       FROM agent_runs r
       WHERE r.status = 'running' AND r.started_at < now() - interval '20 minutes'
         AND NOT EXISTS (SELECT 1 FROM approval_requests a
                         JOIN tool_executions e ON e.id = a.tool_execution_id
                         WHERE e.agent_run_id = r.id AND a.status = 'pending')
         AND NOT EXISTS (SELECT 1 FROM tool_executions e
                         WHERE e.agent_run_id = r.id AND e.status = 'running')
       FOR UPDATE OF r SKIP LOCKED`,
    )
    for (const agent of staleAgents.rows) {
      const outcome = agent.has_completed_tool || agent.has_uncertain_tool ? 'uncertain' : 'interrupted'
      await client.query(
        `UPDATE agent_runs SET status = 'failed', error = $2::jsonb, completed_at = now()
         WHERE id = $1 AND status = 'running'`,
        [agent.id, JSON.stringify({
          outcome,
          reason: 'stale_agent_run',
          reconciliationRequired: outcome === 'uncertain',
        })],
      )
      await markPersistedTaskRecovery(client, agent.id, outcome, null)
      recovered[`${outcome}Agents`] += 1
      await auditSafely({
        userId: agent.user_id,
        event: `agent.run.recovered_${outcome}`,
        resourceType: 'agent_run',
        resourceId: agent.id,
        details: { task_id: agent.task_id, outcome, reconciliation_required: outcome === 'uncertain' },
      }, client)
    }
    await client.query('COMMIT')
    return recovered
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

// Expired approval is not a dead end: the exact same action (same
// fingerprint, same input) can be reissued for a fresh decision
// window. Nothing executes on reissue; approval is still required.
export async function reissueExpiredApproval({ userId, approvalId, database = pool }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT a.id, a.status, a.expires_at, a.description, e.status AS tool_status,
              e.tool_id, e.input, r.id AS agent_run_id, r.status AS agent_status
       FROM approval_requests a
       JOIN tool_executions e ON e.id = a.tool_execution_id
       JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
       WHERE a.id = $1 AND a.user_id = $2
       FOR UPDATE OF a, e, r`,
      [approvalId, userId],
    )
    const approval = rows[0]
    if (!approval) throw Object.assign(new Error('Approval request not found.'), { status: 404 })
    const expired = approval.status === 'expired' ||
      (approval.status === 'pending' && new Date(approval.expires_at) <= new Date())
    if (!expired && approval.status === 'pending' && approval.tool_status === 'pending_approval' &&
        ['waiting_approval', 'running', 'blocked'].includes(approval.agent_status)) {
      await client.query('COMMIT')
      return { id: approval.id, status: 'pending', expires_at: approval.expires_at, reissued: false, alreadyPending: true }
    }
    if (!expired || approval.tool_status !== 'pending_approval' ||
        !['waiting_approval', 'running', 'blocked'].includes(approval.agent_status)) {
      throw Object.assign(new Error(
        'This approval cannot be reissued — it was already decided or its task ended. Ask Biz again and a fresh approval will be created.'),
        { status: 409 })
    }
    const tool = getTool(approval.tool_id)
    const storedAction = parseApprovalDescription(approval.description)
    if (!tool || (storedAction && storedAction.fingerprint !== getToolActionFingerprint(tool, approval.input))) {
      throw Object.assign(new Error('The approved action changed; ask Biz again for a fresh approval.'), { status: 409 })
    }
    const updated = await client.query(
      `UPDATE approval_requests
       SET status = 'pending', decided_at = NULL, expires_at = now() + ($2 * interval '1 minute')
       WHERE id = $1 RETURNING id, status, expires_at`,
      [approvalId, approvalWindowMinutes(approval.tool_id)],
    )
    // Revive only the paused containers; the exact action still needs
    // a fresh approval decision before anything can execute.
    await client.query(
      `UPDATE agent_runs SET status = 'waiting_approval'
       WHERE id = $1 AND status = 'blocked'`,
      [approval.agent_run_id],
    )
    await client.query(
      `UPDATE jobs
       SET status = 'waiting_approval', updated_at = now(),
           progress = COALESCE(progress, '{}'::jsonb) || jsonb_build_object(
             'stage', 'awaiting_approval',
             'message', 'Waiting for approval before using the requested tool.',
             'blocked_reason', NULL, 'approval_id', $2::uuid)
       WHERE user_id = $1 AND status = 'blocked'
         AND (approval_id = $2 OR agent_run_id = $3)`,
      [userId, approvalId, approval.agent_run_id],
    )
    await client.query(
      `UPDATE workflow_step_runs SET status = 'awaiting_approval', error = NULL, updated_at = now()
       WHERE user_id = $1 AND approval_id = $2 AND status = 'blocked'`,
      [userId, approvalId],
    )
    await client.query(
      `UPDATE workflow_runs wr SET status = 'awaiting_approval', error = NULL, updated_at = now()
       WHERE wr.user_id = $1 AND wr.status = 'blocked'
         AND EXISTS (SELECT 1 FROM workflow_step_runs s
                     WHERE s.workflow_run_id = wr.id AND s.approval_id = $2)`,
      [userId, approvalId],
    )
    await audit({
      userId, event: 'tool.approval.reissued', resourceType: 'approval_request',
      resourceId: approvalId, details: { tool_id: approval.tool_id },
    }, client)
    await client.query('COMMIT')
    return { ...updated.rows[0], reissued: true }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function decideApproval({
  userId,
  approvalId,
  decision,
  database = pool,
  requestId = null,
  deferExecution = false,
  rememberForWorkspace = false,
  onProgress = async () => {},
}) {
  if (!['approved', 'denied'].includes(decision)) {
    throw Object.assign(new Error('Approval decision must be approved or denied.'), { status: 400 })
  }
  if (typeof rememberForWorkspace !== 'boolean' || (rememberForWorkspace && decision !== 'approved')) {
    throw Object.assign(new Error('Workspace permission can only be remembered for an approved action.'), { status: 400 })
  }
  const client = await database.connect()
  let approval
  let alreadyDecided = null
  let transactionCommitted = false
  try {
    await client.query('BEGIN')
    const selection = `SELECT a.id, a.tool_execution_id, a.status AS approval_status, a.description, a.expires_at,
              e.status AS tool_status, e.result AS tool_result, e.error AS tool_error, e.tool_id, e.input,
              r.id AS agent_run_id, r.status AS agent_status, r.input AS agent_input
       FROM approval_requests a JOIN tool_executions e ON e.id = a.tool_execution_id
       JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id`
    const { rows } = await client.query(
      `${selection}
       WHERE a.id = $1 AND a.user_id = $2
       FOR UPDATE OF a, e, r`,
      [approvalId, userId],
    )
    const record = rows[0]
    if (!record) {
      throw Object.assign(new Error('Approval request not found. It may already have been deleted.'), {
        status: 404, code: 'approval_not_found',
      })
    }
    const lifecycle = approvalLifecycle({
      status: record.approval_status,
      expires_at: record.expires_at,
      execution_status: record.tool_status,
      agent_status: record.agent_status,
    })
    if (['approved', 'denied'].includes(record.approval_status)) {
      if (record.approval_status !== decision) {
        throw Object.assign(new Error(
          `This approval was already ${record.approval_status}; that decision cannot be changed. ` +
          'You can delete it from Approvals history once the task has finished.'),
        { status: 409, code: 'approval_already_decided', approvalStatus: record.approval_status })
      }
      alreadyDecided = record
      const priorTool = getTool(alreadyDecided.tool_id)
      const priorAction = parseApprovalDescription(alreadyDecided.description)
      if (!priorTool || (alreadyDecided.description != null && (!priorAction ||
        priorAction.fingerprint !== getToolActionFingerprint(priorTool, alreadyDecided.input)))) {
        throw Object.assign(new Error('The approved action changed or its approval record is stale. Delete it and ask Biz again.'), {
          status: 409, code: 'approval_stale',
        })
      }
      if (rememberForWorkspace) {
        await insertToolPermissionGrant({ userId, tool: priorTool, database: client })
        await audit({
          userId,
          event: 'tool.permission.granted',
          resourceType: 'tool_definition',
          resourceId: priorTool.id,
          details: { scope: priorTool.approvalScope },
        }, client)
      }
      await client.query('COMMIT'); transactionCommitted = true
    } else if (lifecycle.effective_status === 'expired') {
      // Persist the honest state, keep the exact action available for
      // reissue, and tell the UI precisely what to offer next.
      await client.query(
        "UPDATE approval_requests SET status = 'expired', decided_at = COALESCE(decided_at, now()) WHERE id = $1 AND status = 'pending'",
        [approvalId],
      )
      await client.query('COMMIT'); transactionCommitted = true
      throw Object.assign(new Error(
        'This approval expired before you decided, so nothing ran. Reissue it for a fresh decision window, or delete it.'),
      { status: 410, code: 'approval_expired', approvalStatus: 'expired', canReissue: lifecycle.can_reissue })
    } else {
      approval = record
      if (!['running', 'waiting_approval'].includes(approval.agent_status) ||
          approval.tool_status !== 'pending_approval') {
        await client.query(
          "UPDATE approval_requests SET status = 'expired', decided_at = now() WHERE id = $1 AND status = 'pending'",
          [approvalId],
        )
        await client.query(
          "UPDATE tool_executions SET status = 'cancelled', completed_at = now() WHERE id = $1 AND status = 'pending_approval'",
          [approval.tool_execution_id],
        )
        await client.query('COMMIT'); transactionCommitted = true
        throw Object.assign(new Error(
          'This approval is stale because its task has ended, so nothing ran. Delete it from Approvals, or ask Biz again.'),
        { status: 409, code: 'approval_stale', approvalStatus: 'expired' })
      }
      const tool = getTool(approval.tool_id)
      if (!tool) {
        throw Object.assign(new Error(
          'This approval is stale because its tool is no longer available. Reject or delete it; nothing will run.'),
        { status: 409, code: 'approval_stale' })
      }
      assertToolInput(tool, approval.input, 409)
      const storedAction = parseApprovalDescription(approval.description)
      if (storedAction && storedAction.fingerprint !== getToolActionFingerprint(tool, approval.input)) {
        throw Object.assign(new Error(
          'The action changed after this approval was created, so Biz will not run it. Reject or delete it and ask Biz again.'),
        { status: 409, code: 'approval_stale' })
      }
      const decided = await client.query(
        "UPDATE approval_requests SET status = $2, decided_at = now() WHERE id = $1 AND status = 'pending' AND expires_at > now() RETURNING id",
        [approvalId, decision],
      )
      if (!decided.rowCount) {
        throw Object.assign(new Error('This approval just expired or was already decided. Refresh Approvals to see its current status.'), {
          status: 409, code: 'approval_changed',
        })
      }
      const executionUpdate = await client.query(
        'UPDATE tool_executions SET status = $2 WHERE id = $1 AND status = $3 RETURNING id',
        [approval.tool_execution_id, decision === 'approved' ? 'queued' : 'cancelled', 'pending_approval'],
      )
      if (!executionUpdate.rowCount) {
        throw Object.assign(new Error('This approval action is no longer waiting. Refresh Approvals to see its current status.'), {
          status: 409, code: 'approval_changed',
        })
      }
      if (rememberForWorkspace) {
        await insertToolPermissionGrant({ userId, tool, database: client })
        await audit({
          userId,
          event: 'tool.permission.granted',
          resourceType: 'tool_definition',
          resourceId: tool.id,
          details: { scope: tool.approvalScope },
        }, client)
      }
      await client.query('COMMIT'); transactionCommitted = true
    }
    if (decision === 'approved' && (approval || alreadyDecided?.tool_status === 'queued') && !deferExecution) {
      const resumed = await database.query(
        `UPDATE agent_runs SET status = 'running'
         WHERE id = $1 AND status = 'waiting_approval' RETURNING id`,
        [(approval || alreadyDecided).agent_run_id],
      )
      if (!resumed.rowCount && approval) throw Object.assign(new Error('The agent run is no longer waiting for approval.'), { status: 409 })
    }
  } catch (error) {
    if (!transactionCommitted) await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
  if (alreadyDecided) {
    if (decision === 'denied') return { status: 'denied', executionId: alreadyDecided.tool_execution_id, agentRunId: alreadyDecided.agent_run_id, alreadyDecided: true }
    if (alreadyDecided.tool_status !== 'completed') {
      return {
        status: deferExecution && alreadyDecided.tool_status === 'queued'
          ? 'queued'
          : alreadyDecided.tool_error?.uncertain === true ? 'uncertain' : alreadyDecided.tool_status,
        executionId: alreadyDecided.tool_execution_id,
        agentRunId: alreadyDecided.agent_run_id,
        alreadyDecided: true,
      }
    }
    const priorTool = getTool(alreadyDecided.tool_id)
    const result = parseJsonValue(alreadyDecided.tool_result)
    const evaluation = evaluateToolResult(priorTool, result)
    const evidence = toolExecutionEvidence({ tool: priorTool, result: result, executionId: alreadyDecided.tool_execution_id, verified: evaluation.accepted, verificationFailure: evaluation.accepted ? null : evaluation.reason })
    return {
      status: 'completed',
      executionId: alreadyDecided.tool_execution_id,
      result,
      verification: evaluation.accepted
        ? { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] }
        : null,
      verificationFailure: evaluation.accepted ? null : evaluation.reason,
      evidence: [evidence],
      agentRunId: alreadyDecided.agent_run_id,
      alreadyDecided: true,
    }
  }
  if (deferExecution) {
    log('info', 'tool.approval.decision_queued', {
      requestId,
      userId,
      approvalId,
      executionId: approval.tool_execution_id,
      agentRunId: approval.agent_run_id,
      toolId: approval.tool_id,
      decision,
    })
    await auditSafely({
      userId,
      event: `tool.approval.${decision}`,
      resourceType: 'tool_execution',
      resourceId: approval.tool_execution_id,
      details: {
        request_id: requestId,
        approval_id: approvalId,
        agent_run_id: approval.agent_run_id,
        tool_id: approval.tool_id,
        decision,
        remember_for_workspace: rememberForWorkspace,
        execution_deferred_to_worker: true,
      },
    }, database)
    return {
      status: decision === 'approved' ? 'queued' : 'denied',
      executionId: approval.tool_execution_id,
      agentRunId: approval.agent_run_id,
    }
  }
  if (decision === 'denied') {
    await completeAgentTask(approval.agent_run_id, {
      status: 'cancelled',
      result: {
        status: 'cancelled',
        result: null,
        evidence: [{
          kind: 'tool_execution',
          toolId: approval.tool_id,
          executionId: approval.tool_execution_id,
          status: 'cancelled',
        }],
      },
      database,
    })
    log('info', 'tool.approval.decided', {
      requestId,
      userId,
      approvalId,
      executionId: approval.tool_execution_id,
      agentRunId: approval.agent_run_id,
      toolId: approval.tool_id,
      decision: 'denied',
    })
    await auditSafely({
      userId,
      event: 'tool.approval.denied',
      resourceType: 'tool_execution',
      resourceId: approval.tool_execution_id,
      details: {
        request_id: requestId,
        approval_id: approvalId,
        agent_run_id: approval.agent_run_id,
        tool_id: approval.tool_id,
        decision: 'denied',
      },
    }, database)
    return { status: 'denied', executionId: approval.tool_execution_id }
  }
  const tool = getTool(approval.tool_id)
  const agentInput = parseJsonObject(approval.agent_input)
  const workflowContext = agentInput?.continuation || agentInput?.workflowContext || {}
  try {
    const execution = await runTool(tool, {
      userId,
      input: approval.input,
      executionId: approval.tool_execution_id,
      database,
      requestId,
      objectiveId: workflowContext.objectiveId,
      planId: workflowContext.planId,
      taskId: agentInput?.task?.id || null,
      attempt: agentInput?.attempt || null,
      providerId: workflowContext.providerId,
      agentRunId: approval.agent_run_id,
      onProgress,
    })
    const evaluation = evaluateToolResult(tool, execution.result)
    const evidence = toolExecutionEvidence({ tool: tool, result: execution.result, executionId: execution.executionId, verified: evaluation.accepted, verificationFailure: evaluation.accepted ? null : evaluation.reason, actionLedger: execution.actionLedger || null })
    await completeAgentTask(approval.agent_run_id, {
      status: 'completed',
      result: {
        status: evaluation.accepted ? 'verified' : 'executed',
        result: execution.result,
        evidence: [evidence],
        ...(evaluation.accepted
          ? { verification: { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] } }
          : { verificationFailure: evaluation.reason }),
      },
      database,
    })
    log('info', 'tool.approval.decided', {
      requestId,
      userId,
      approvalId,
      executionId: execution.executionId,
      agentRunId: approval.agent_run_id,
      toolId: tool.id,
      decision: 'approved',
      verified: evaluation.accepted,
    })
    await auditSafely({
      userId,
      event: 'tool.approval.approved',
      resourceType: 'tool_execution',
      resourceId: execution.executionId,
      details: {
        request_id: requestId,
        approval_id: approvalId,
        agent_run_id: approval.agent_run_id,
        tool_id: tool.id,
        verified: evaluation.accepted,
      },
    }, database)
    return {
      ...execution,
      status: 'completed',
      verification: evaluation.accepted
        ? { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] }
        : null,
      verificationFailure: evaluation.accepted ? null : evaluation.reason,
      evidence: [evidence],
      agentRunId: approval.agent_run_id,
    }
  } catch (error) {
    await completeAgentTask(approval.agent_run_id, {
      status: 'failed',
      error: { message: error.message, toolId: tool.id, executionId: approval.tool_execution_id },
      database,
    })
    throw error
  }
}

export async function supersedePendingApproval({ userId, approvalId, database = pool, requestId = null }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT a.id, a.status, a.expires_at, e.id AS execution_id, e.agent_run_id
       FROM approval_requests a
       JOIN tool_executions e ON e.id = a.tool_execution_id
       WHERE a.id = $1 AND a.user_id = $2 AND e.tool_id = 'linkedin_post'
       FOR UPDATE OF a, e`,
      [approvalId, userId],
    )
    const approval = rows[0]
    if (!approval || approval.status !== 'pending' || new Date(approval.expires_at) <= new Date()) {
      throw Object.assign(new Error('The previous LinkedIn approval is no longer pending; no replacement was created.'), {
        status: 409,
      })
    }
    await client.query(
      `UPDATE approval_requests SET status = 'denied', decided_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
      [approvalId, userId],
    )
    await client.query(
      `UPDATE tool_executions SET status = 'cancelled', completed_at = now()
       WHERE id = $1 AND status = 'pending_approval'`,
      [approval.execution_id],
    )
    await client.query(
      `UPDATE agent_runs SET status = 'cancelled',
           result = '{"status":"cancelled","reason":"superseded_by_schedule_update"}'::jsonb,
           completed_at = now()
       WHERE id = $1 AND status = 'waiting_approval'`,
      [approval.agent_run_id],
    )
    await client.query(
      `UPDATE jobs SET status = 'cancelled',
           progress = '{"stage":"cancelled","message":"Superseded by a corrected LinkedIn schedule."}'::jsonb,
           completed_at = now(), updated_at = now()
       WHERE approval_id = $1 AND status = 'waiting_approval'`,
      [approvalId],
    )
    await audit({
      userId,
      event: 'tool.approval.superseded',
      resourceType: 'approval_request',
      resourceId: approvalId,
      details: {
        request_id: requestId,
        execution_id: approval.execution_id,
        reason: 'corrected_linkedin_schedule',
      },
    }, client)
    await client.query('COMMIT')
    log('info', 'tool.approval.superseded', {
      requestId,
      userId,
      approvalId,
      executionId: approval.execution_id,
    })
    return { status: 'superseded', approvalId }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function deleteResolvedApproval({ userId, approvalId, database = pool }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT a.id, a.status, a.expires_at, e.id AS execution_id, e.status AS execution_status,
              e.agent_run_id, r.status AS agent_status,
              EXISTS (
                SELECT 1 FROM jobs j
                WHERE j.approval_id = a.id AND j.status IN ('queued', 'running')
              ) AS has_running_job
       FROM approval_requests a
       JOIN tool_executions e ON e.id = a.tool_execution_id
       JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
       WHERE a.id = $1 AND a.user_id = $2
       FOR UPDATE OF a, e, r`,
      [approvalId, userId],
    )
    const approval = rows[0]
    if (!approval) {
      await client.query('COMMIT')
      return { deleted: true, already_deleted: true }
    }
    const lifecycle = approvalLifecycle(approval)
    if (!lifecycle.can_delete || (approval.status === 'approved' && approval.has_running_job)) {
      throw Object.assign(new Error(
        'This approval was already approved and its task is queued or running, so it cannot be deleted. ' +
        'Cancel the task first if you do not want it to continue.'),
      { status: 409, code: 'approval_in_flight' })
    }

    const dismissing = ['pending', 'expired'].includes(lifecycle.effective_status)
    if (dismissing || approval.status === 'denied') {
      // Dismiss/delete is a safe cancellation, never an execution path:
      // cancel this action, any sibling pending approvals in the same
      // paused task, the waiting job, and the agent run.
      await client.query(
        `UPDATE approval_requests SET status = 'expired', decided_at = now()
         WHERE id <> $1 AND status = 'pending'
           AND tool_execution_id IN (SELECT id FROM tool_executions WHERE agent_run_id = $2)`,
        [approvalId, approval.agent_run_id],
      )
      await client.query(
        `UPDATE tool_executions SET status = 'cancelled', completed_at = now()
         WHERE agent_run_id = $1 AND status IN ('pending_approval', 'queued')`,
        [approval.agent_run_id],
      )
      await client.query(
        `UPDATE jobs
         SET status = 'cancelled', cancel_requested_at = now(), completed_at = now(), updated_at = now(),
             progress = '{"stage":"cancelled","message":"Approval dismissed and deleted by you. Nothing ran."}'::jsonb
         WHERE user_id = $1 AND status IN ('waiting_approval', 'queued', 'blocked')
           AND (approval_id = $2 OR (status IN ('waiting_approval', 'blocked') AND agent_run_id = $3))`,
        [userId, approvalId, approval.agent_run_id],
      )
      await client.query(
        `UPDATE agent_runs
         SET status = 'cancelled', completed_at = now(),
             result = '{"status":"cancelled","reason":"approval_dismissed"}'::jsonb
         WHERE id = $1 AND status IN ('queued', 'running', 'waiting_approval', 'blocked')`,
        [approval.agent_run_id],
      )
      await client.query(
        `UPDATE workflow_step_runs SET status = 'cancelled', completed_at = now(), updated_at = now()
         WHERE user_id = $1 AND approval_id = $2 AND status IN ('awaiting_approval', 'blocked')`,
        [userId, approvalId],
      )
      await client.query(
        `UPDATE workflow_runs wr SET status = 'cancelled', completed_at = now(), updated_at = now()
         WHERE wr.user_id = $1 AND wr.status IN ('awaiting_approval', 'blocked')
           AND EXISTS (SELECT 1 FROM workflow_step_runs s
                       WHERE s.workflow_run_id = wr.id AND s.approval_id = $2)`,
        [userId, approvalId],
      )
    }
    await client.query(
      'DELETE FROM approval_requests WHERE id = $1 AND user_id = $2',
      [approvalId, userId],
    )
    await audit({
      userId,
      event: dismissing ? 'tool.approval.dismissed_deleted' : 'tool.approval.history_deleted',
      resourceType: 'approval_request',
      resourceId: approvalId,
      details: {
        status: approval.status,
        effective_status: lifecycle.effective_status,
        execution_status: approval.execution_status,
        nothing_executed: dismissing,
      },
    }, client)
    await client.query('COMMIT')
    return { deleted: true, dismissed: dismissing, status: lifecycle.effective_status }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function executeApprovedTool({
  userId,
  approvalId,
  database = pool,
  signal = null,
  requestId = null,
  jobId = null,
  onProgress = async () => {},
}) {
  const { rows } = await database.query(
    `SELECT a.status AS approval_status, a.description, a.preview,
            e.id AS execution_id, e.status AS tool_status, e.tool_id, e.input AS tool_input,
            e.result AS tool_result, e.error AS tool_error,
            r.id AS agent_run_id, r.status AS agent_status, r.input AS agent_input
     FROM approval_requests a
     JOIN tool_executions e ON e.id = a.tool_execution_id
     JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
     WHERE a.id = $1 AND a.user_id = $2`,
    [approvalId, userId],
  )
  const approval = rows[0]
  if (!approval) throw Object.assign(new Error('Approval request not found.'), { status: 404 })
  if (approval.approval_status === 'denied' || approval.tool_status === 'cancelled') {
    if (approval.agent_status === 'waiting_approval') {
      await completeAgentTask(approval.agent_run_id, {
        status: 'cancelled',
        result: {
          status: 'cancelled',
          result: null,
          evidence: [{ kind: 'tool_execution', toolId: approval.tool_id, executionId: approval.execution_id, status: 'cancelled' }],
        },
        database,
      })
    }
    return { status: 'denied', executionId: approval.execution_id, agentRunId: approval.agent_run_id }
  }
  if (approval.approval_status !== 'approved') {
    throw Object.assign(new Error('The approval has not been granted.'), { status: 409 })
  }
  const tool = getTool(approval.tool_id)
  if (!tool) throw Object.assign(new Error(`Tool "${approval.tool_id}" is no longer registered.`), { status: 409 })
  assertToolInput(tool, approval.tool_input, 409)
  const storedAction = parseApprovalDescription(approval.description)
  if (storedAction && storedAction.fingerprint !== getToolActionFingerprint(tool, approval.tool_input)) {
    throw Object.assign(new Error('The approved action changed or its approval record is stale.'), { status: 409 })
  }

  if (approval.tool_status === 'completed') {
    const result = parseJsonValue(approval.tool_result)
    const evaluation = evaluateToolResult(tool, result)
    return {
      status: evaluation.accepted ? 'verified' : 'executed',
      executionId: approval.execution_id,
      result,
      verification: evaluation.accepted
        ? { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] }
        : null,
      verificationFailure: evaluation.accepted ? null : evaluation.reason,
      evidence: [{
        kind: 'tool_execution',
        toolId: tool.id,
        executionId: approval.execution_id,
        status: 'completed',
        verified: evaluation.accepted,
        ...(!evaluation.accepted ? { verificationFailure: evaluation.reason } : {}),
      }],
      agentRunId: approval.agent_run_id,
    }
  }
  if (approval.tool_status !== 'queued') {
    throw Object.assign(new Error('The approved tool execution is not ready to resume.'), { status: 409 })
  }
  if (approval.agent_status === 'waiting_approval') {
    const resumed = await database.query(
      `UPDATE agent_runs SET status = 'running'
       WHERE id = $1 AND status = 'waiting_approval' RETURNING id`,
      [approval.agent_run_id],
    )
    if (!resumed.rowCount) throw Object.assign(new Error('The agent run is no longer waiting for approval.'), { status: 409 })
  } else if (approval.agent_status !== 'running') {
    throw Object.assign(new Error('The agent run is no longer active.'), { status: 409 })
  }

  const agentInput = parseJsonObject(approval.agent_input)
  const workflowContext = agentInput?.continuation || agentInput?.workflowContext || {}
  try {
    const preview = parseJsonValue(approval.preview)
    if (typeof preview?.screenshot === 'string') {
      await onProgress({
        stage: getApprovalProgressStage(tool.id),
        message: `Starting the approved ${tool.name} action.`,
        screenshot: preview.screenshot,
      })
    }
    const execution = await runTool(tool, {
      userId,
      input: approval.tool_input,
      executionId: approval.execution_id,
      database,
      signal,
      requestId,
      objectiveId: workflowContext.objectiveId,
      planId: workflowContext.planId,
      taskId: agentInput?.task?.id || null,
      attempt: agentInput?.attempt || null,
      providerId: workflowContext.providerId,
      agentRunId: approval.agent_run_id,
      jobId,
      onProgress,
    })
    const evaluation = evaluateToolResult(tool, execution.result)
    const evidence = toolExecutionEvidence({ tool: tool, result: execution.result, executionId: execution.executionId, verified: evaluation.accepted, verificationFailure: evaluation.accepted ? null : evaluation.reason, actionLedger: execution.actionLedger || null })
    await completeAgentTask(approval.agent_run_id, {
      status: 'completed',
      result: {
        status: evaluation.accepted ? 'verified' : 'executed',
        result: execution.result,
        evidence: [evidence],
        ...(evaluation.accepted
          ? { verification: { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] } }
          : { verificationFailure: evaluation.reason }),
      },
      database,
    })
    return {
      ...execution,
      status: evaluation.accepted ? 'verified' : 'executed',
      verification: evaluation.accepted
        ? { method: evaluation.method, scope: 'tool_result', checks: ['registered verifier returned true'] }
        : null,
      verificationFailure: evaluation.accepted ? null : evaluation.reason,
      evidence: [evidence],
      agentRunId: approval.agent_run_id,
    }
  } catch (error) {
    await completeAgentTask(approval.agent_run_id, {
      status: 'failed',
      error: { message: error.message, toolId: tool.id, executionId: approval.execution_id },
      database,
    })
    throw error
  }
}

async function runTool(tool, {
  userId,
  input,
  executionId,
  database,
  signal = null,
  requestId = null,
  objectiveId = null,
  planId = null,
  taskId = null,
  attempt = null,
  providerId = null,
  agentRunId = null,
  jobId = null,
  onProgress = async () => {},
}) {
  const started = await database.query(
    `UPDATE tool_executions SET status = $2, started_at = now()
     WHERE id = $1 AND status = 'queued' RETURNING id`,
    [executionId, 'running'],
  )
  if (!started.rowCount) throw Object.assign(new Error('Tool execution is no longer queued.'), { status: 409 })
  const ledger = createActionLedger({ toolId: tool.id, executionId, jobId })
  const ledgerStartedAt = Date.now()
  ledger.record('started', { attempt: 1 })
  const controller = new AbortController()
  log('info', 'tool.execution.started', {
    requestId, objectiveId, planId, taskId, attempt, providerId,
    userId, toolId: tool.id, executionId, agentRunId,
  })
  let timeout
  let abortHandler
  let operation
  let resultReceived = false
  try {
    if (signal?.aborted) {
      const error = new Error('Tool execution was interrupted before the action started.')
      error.name = 'AbortError'
      throw error
    }
    // Read-only + retry-safe tools retry transient failures with
    // backoff inside the same execution record. Consequential tools
    // never auto-retry: a timeout there stays uncertain.
    const maxAttempts = tool.readOnly && tool.retrySafe ? 3 : 1
    operation = (async () => {
      let lastError
      for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
        try {
          return await tool.execute({
            userId, input, signal: controller.signal, executionId,
            database, jobId, onProgress,
          })
        } catch (error) {
          lastError = error
          const transient = error?.retryable !== false && error?.uncertain !== true &&
            (error?.status === undefined || error.status >= 500 || error.status === 429 || error.status === 408)
          if (attemptNumber >= maxAttempts || !transient || controller.signal.aborted) throw error
          ledger.record('retrying', {
            attempt: attemptNumber + 1,
            durationMs: Date.now() - ledgerStartedAt,
            code: error?.code || error?.name || null,
          })
          log('warn', 'tool.execution.readonly_retry', {
            toolId: tool.id, executionId, attempt: attemptNumber,
          })
          await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attemptNumber - 1)))
        }
      }
      throw lastError
    })()
    const timeoutPromise = new Promise((resolve, reject) => {
      timeout = setTimeout(() => {
        const error = Object.assign(
          new Error(`Tool execution timed out after ${tool.timeoutMs} ms; its side-effect status is unknown.`),
          { code: 'TOOL_TIMEOUT', uncertain: true },
        )
        controller.abort(error)
        reject(error)
      }, tool.timeoutMs)
    })
    const interruptionPromise = signal
      ? new Promise((resolve, reject) => {
          abortHandler = () => {
            const error = Object.assign(
              new Error('Tool execution was interrupted; its side-effect status is unknown.'),
              { name: 'AbortError', code: 'TOOL_INTERRUPTED', uncertain: true },
            )
            controller.abort(error)
            reject(error)
          }
          signal.addEventListener('abort', abortHandler, { once: true })
          if (signal.aborted) abortHandler()
        })
      : new Promise(() => {})
    const result = await Promise.race([operation, timeoutPromise, interruptionPromise])
    resultReceived = true
    let serializedResult
    try {
      serializedResult = JSON.stringify(result)
    } catch (cause) {
      throw Object.assign(new Error('Tool returned a non-serializable result; its side-effect status is unknown.', { cause }), {
        code: 'TOOL_RESULT_INVALID',
        uncertain: true,
      })
    }
    if (typeof serializedResult !== 'string') {
      throw Object.assign(new Error('Tool did not return a JSON result; its side-effect status is unknown.'), {
        code: 'TOOL_RESULT_INVALID',
        uncertain: true,
      })
    }
    await database.query(
      'UPDATE tool_executions SET status = $2, result = $3::jsonb, completed_at = now() WHERE id = $1',
      [executionId, 'completed', serializedResult],
    )
    ledger.record('completed', {
      durationMs: Date.now() - ledgerStartedAt,
      proof: actionProof(tool.id, result),
    })
    const actionLedger = ledger.snapshot()
    await auditSafely({
      userId,
      event: 'tool.execution.completed',
      resourceType: 'tool_execution',
      resourceId: executionId,
      details: { tool_id: tool.id, action_ledger: actionLedger },
    }, database)
    log('info', 'tool.execution.response_recorded', {
      requestId, objectiveId, planId, taskId, attempt, providerId,
      userId, toolId: tool.id, executionId,
      surface: actionLedger.surface, durationMs: actionLedger.durationMs,
    })
    return { status: 'completed', executionId, result, actionLedger }
  } catch (error) {
    const readOnlySafe = tool.readOnly && tool.retrySafe && !resultReceived
    const uncertain = !readOnlySafe && (error.uncertain === true || resultReceived ||
      ['TOOL_TIMEOUT', 'TOOL_INTERRUPTED'].includes(error.code))
    ledger.record(uncertain ? 'uncertain' : 'failed', {
      durationMs: Date.now() - ledgerStartedAt,
      uncertain,
      code: error.code || error.name || null,
    })
    const actionLedger = ledger.snapshot()
    await database.query(
      'UPDATE tool_executions SET status = $2, error = $3::jsonb, completed_at = now() WHERE id = $1',
      [executionId, 'failed', JSON.stringify({ message: error.message, uncertain, actionLedger })],
    )
    await auditSafely({
      userId,
      event: uncertain ? 'tool.execution.uncertain' : 'tool.execution.failed',
      resourceType: 'tool_execution',
      resourceId: executionId,
      details: { tool_id: tool.id, action_ledger: actionLedger },
    }, database)
    log('error', 'tool.execution.failed', {
      requestId, objectiveId, planId, taskId, attempt, providerId,
      userId, toolId: tool.id, executionId, uncertain,
      surface: actionLedger.surface, durationMs: actionLedger.durationMs,
      error: { name: error.name || 'Error', code: error.code || null },
    })
    if (['TOOL_TIMEOUT', 'TOOL_INTERRUPTED'].includes(error.code) && operation) {
      reconcileLateToolResult(operation, { executionId, database, ledger, ledgerStartedAt, toolId: tool.id, userId })
    }
    const failure = new Error(error.message || 'Tool execution failed.', { cause: error })
    failure.toolExecution = { id: executionId, status: 'failed', uncertain, actionLedger }
    failure.retryable = (tool.retrySafe || readOnlySafe) && !uncertain
    throw failure
  } finally {
    clearTimeout(timeout)
    if (signal && abortHandler) signal.removeEventListener('abort', abortHandler)
  }
}

function reconcileLateToolResult(operation, { executionId, database, ledger = null, ledgerStartedAt = null, toolId = null, userId = null }) {
  operation.then(
    async (result) => {
      const serialized = JSON.stringify(result)
      if (typeof serialized !== 'string') throw new Error('Late tool result is not JSON serializable.')
      const updated = await database.query(
        `UPDATE tool_executions SET status = 'completed', result = $2::jsonb, completed_at = now()
         WHERE id = $1 AND status = 'failed'`,
        [executionId, serialized],
      )
      if (!updated.rowCount) {
        log('warn', 'tool.execution.late_result_unreconciled', { executionId })
      } else if (ledger) {
        // The uncertain entry stays in the chain; reconciliation is
        // appended, never rewritten — the ledger shows both truths.
        ledger.record('reconciled_completed', {
          durationMs: ledgerStartedAt ? Date.now() - ledgerStartedAt : null,
          uncertain: false,
          proof: actionProof(toolId, result),
        })
        await auditSafely({
          userId,
          event: 'tool.execution.reconciled',
          resourceType: 'tool_execution',
          resourceId: executionId,
          details: { tool_id: toolId, action_ledger: ledger.snapshot() },
        }, database)
      }
    },
    async (error) => {
      if (ledger) {
        ledger.record('reconciled_failed', {
          durationMs: ledgerStartedAt ? Date.now() - ledgerStartedAt : null,
          uncertain: false,
          code: error.code || error.name || null,
        })
        await auditSafely({
          userId,
          event: 'tool.execution.reconciled',
          resourceType: 'tool_execution',
          resourceId: executionId,
          details: { tool_id: toolId, action_ledger: ledger.snapshot() },
        }, database)
      }
      await database.query(
        `UPDATE tool_executions SET error = $2::jsonb
         WHERE id = $1 AND status = 'failed'`,
        [executionId, JSON.stringify({ message: error.message || 'Late tool execution failed.', ...(ledger ? { actionLedger: ledger.snapshot() } : {}) })],
      )
    },
  ).catch((error) => {
    log('error', 'tool.execution.reconciliation_failed', {
      executionId,
      error: { name: error.name || 'Error', message: error.message || 'Late tool outcome could not be reconciled.' },
    })
  })
}

function assertToolInput(tool, input, invalidStatus = 400) {
  const schemaErrors = validateJsonSchema(tool.inputSchema, input)
  if (schemaErrors.length) {
    throw Object.assign(new Error(`Tool input does not match its registered schema: ${schemaErrors.join('; ')}`), {
      status: invalidStatus,
    })
  }
  const valid = tool.validate(input)
  if (typeof valid !== 'boolean') {
    throw new TypeError(`Tool "${tool.id}" validator must return a boolean synchronously.`)
  }
  if (!valid) {
    const message = tool.validationMessage?.(input)
    throw Object.assign(new Error(typeof message === 'string' && message.trim()
      ? message
      : 'Tool input does not match its registered schema.'), { status: invalidStatus })
  }
}

function toolAuditDetails(tool, input) {
  const details = tool.auditDetails
    ? tool.auditDetails(input)
    : { input_fields: Object.keys(input || {}).slice(0, 20) }
  let serialized
  try {
    serialized = JSON.stringify(details)
  } catch (cause) {
    throw new TypeError(`Tool "${tool.id}" audit details must be JSON serializable.`, { cause })
  }
  if (typeof serialized !== 'string' || !details || typeof details !== 'object' || Array.isArray(details)) {
    throw new TypeError(`Tool "${tool.id}" audit details must be a JSON object.`)
  }
  return JSON.parse(serialized)
}

function parseJsonObject(value) {
  const parsed = parseJsonValue(value)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function sameJson(left, right) {
  const normalize = (value) => {
    if (Array.isArray(value)) return `[${value.map(normalize).join(',')}]`
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${normalize(value[key])}`).join(',')}}`
    }
    return JSON.stringify(value)
  }
  return normalize(left) === normalize(right)
}

function parseJsonValue(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function getApprovalProgressStage(toolId) {
  if (toolId === 'biz_browser_browse') return 'biz_browser'
  if (toolId === 'coder_create_project') return 'coder_project'
  if (toolId === 'coder_build_project') return 'coder_build'
  if (toolId === 'github_push') return 'coder_github'
  if (toolId === 'cloudflare_deploy') return 'coder_cloudflare'
  return 'approved_action'
}

async function markPersistedTaskRecovery(client, agentRunId, outcome, toolExecutionId) {
  await client.query(
    `UPDATE tasks t SET status = $2,
       metadata = jsonb_set(t.metadata, '{execution}', $3::jsonb, true),
       updated_at = now()
     FROM agent_runs r
     WHERE r.id = $1 AND t.id = r.task_id`,
    [
      agentRunId,
      outcome === 'interrupted' ? 'cancelled' : 'failed',
      JSON.stringify({
        status: outcome,
        ...(toolExecutionId ? { toolExecutionId } : {}),
        reconciliationRequired: outcome === 'uncertain',
      }),
    ],
  )
}

async function auditSafely(event, database) {
  try {
    await audit(event, database)
  } catch (error) {
    log('error', 'tool.approval.audit_failed', {
      userId: event.userId,
      resourceId: event.resourceId,
      error: { name: error.name || 'Error', message: error.message || 'Approval audit could not be persisted.' },
    })
  }
}
