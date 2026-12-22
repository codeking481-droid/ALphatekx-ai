import test from 'node:test'
import assert from 'node:assert/strict'
import { decideApproval, deleteResolvedApproval, editPendingApproval, executeTool, reissueExpiredApproval, toolExecutionEvidence } from './executor.js'
import { getTool, registerTool, serializeApprovalDescription, withScopedTools } from './registry.js'
import { registerLinkedInTools } from '../linkedin/tools.js'
import { registerGmailTools } from './gmail.js'

function createTool(id, overrides = {}) {
  return registerTool({
    id,
    description: 'Test action requiring an authorized agent.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:approved'],
    validate: (input) => typeof input?.value === 'string',
    execute: async () => ({ completed: true }),
    ...overrides,
  })
}

function createApprovalDatabase(toolId = 'test-approval-decision') {
  const state = {
    approvalStatus: 'pending',
    toolStatus: 'pending_approval',
    agentStatus: 'running',
    result: null,
    grants: [],
    audits: [],
  }
  const database = {
    state,
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] }
          if (sql.includes('SELECT a.id, a.tool_execution_id')) {
            return {
              rowCount: 1,
              rows: [{
                id: 'approval-1',
                tool_execution_id: 'execution-1',
                approval_status: state.approvalStatus,
                description: null,
                expires_at: state.expiresAt || new Date(Date.now() + 60 * 60_000),
                tool_status: state.toolStatus,
                tool_result: state.result,
                tool_error: null,
                tool_id: toolId,
                input: { value: 'approved' },
                agent_run_id: 'run-1',
                agent_status: state.agentStatus,
                agent_input: {},
              }],
            }
          }
          if (sql.includes('UPDATE approval_requests')) {
            state.approvalStatus = sql.includes("status = 'expired'") ? 'expired' : values[1]
            return { rowCount: 1, rows: [{ id: 'approval-1' }] }
          }
          if (sql.includes('UPDATE tool_executions SET status')) {
            state.toolStatus = sql.includes("status = 'cancelled'") ? 'cancelled' : values[1]
            return { rowCount: 1, rows: [{ id: 'execution-1' }] }
          }
          if (sql.includes('INSERT INTO tool_permission_grants')) {
            state.grants.push(values)
            return { rowCount: 1, rows: [] }
          }
          if (sql.includes('INSERT INTO audit_logs')) {
            state.audits.push(values)
            return { rowCount: 1, rows: [] }
          }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO audit_logs')) {
        state.audits.push(values)
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('UPDATE tool_executions SET status') && sql.includes('started_at')) {
        if (state.toolStatus !== 'queued') return { rowCount: 0, rows: [] }
        state.toolStatus = values[1]
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('UPDATE tool_executions SET status') && sql.includes('result =')) {
        state.toolStatus = values[1]
        state.result = JSON.parse(values[2])
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('UPDATE agent_runs SET status')) {
        state.agentStatus = values[1]
        return { rowCount: 1, rows: [{ id: 'run-1' }] }
      }
      assert.fail(`Unexpected database query: ${sql}`)
    },
  }
  return database
}

function createEditableApprovalDatabase(tool) {
  const toolInput = { value: 'before edit' }
  const state = {
    executionInput: toolInput,
    agentInput: {
      continuation: {
        planGraph: {
          tasks: [{
            id: 'task-1',
            toolInput,
            requiredInputs: [{ kind: 'tool_output', toolId: tool.id }],
          }],
        },
        executionReport: {
          tasks: [{ taskId: 'task-1', status: 'awaiting_approval' }],
        },
      },
    },
  }
  const database = {
    state,
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('SELECT a.id, a.description')) {
            return {
              rowCount: 1,
              rows: [{
                id: 'approval-1',
                description: serializeApprovalDescription(tool, toolInput),
                tool_execution_id: 'execution-1',
                tool_id: tool.id,
                tool_input: state.executionInput,
                agent_run_id: 'run-1',
                agent_input: state.agentInput,
              }],
            }
          }
          if (sql.includes('UPDATE tool_executions SET input')) {
            state.executionInput = JSON.parse(values[1])
            return { rowCount: 1, rows: [] }
          }
          if (sql.includes('UPDATE agent_runs SET input')) {
            state.agentInput = JSON.parse(values[1])
            return { rowCount: 1, rows: [] }
          }
          if (sql.includes('UPDATE approval_requests SET description')) return { rowCount: 1, rows: [] }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
  }
  return database
}

function registerEditableApprovalTool() {
  return registerTool({
    id: 'test-editable-approval',
    name: 'Editable action',
    connector: 'test',
    description: 'Editable approval test action.',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    validate: (input) => typeof input?.value === 'string',
    execute: async () => ({ completed: true }),
  })
}

test('tool execution requires an agent run', async () => {
  const unregister = createTool('test-no-agent')
  try {
    await assert.rejects(
      executeTool({
        toolId: 'test-no-agent',
        userId: 'user-1',
        input: { value: 'x' },
        database: { connect: async () => assert.fail('Must reject before connecting') },
      }),
      (error) => error.status === 403,
    )
  } finally {
    unregister()
  }
})

test('approval deletion dismisses pending/expired safely, blocks in-flight, and is idempotent', async () => {
  const createDatabase = (state) => ({
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('SELECT a.id, a.status, a.expires_at')) {
            return state.missing ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ id: 'approval-1', execution_id: 'execution-1', agent_run_id: 'run-1', agent_status: 'waiting_approval', has_running_job: false, ...state }] }
          }
          if (sql.startsWith('UPDATE approval_requests')) { state.siblingsExpired = true; return { rowCount: 1, rows: [] } }
          if (sql.startsWith('UPDATE tool_executions')) { state.executionsCancelled = true; return { rowCount: 1, rows: [] } }
          if (sql.startsWith('UPDATE jobs')) { state.jobsCancelled = true; return { rowCount: 1, rows: [] } }
          if (sql.startsWith('UPDATE agent_runs')) { state.agentCancelled = true; return { rowCount: 1, rows: [] } }
          if (sql.startsWith('UPDATE workflow_step_runs') || sql.startsWith('UPDATE workflow_runs')) return { rowCount: 1, rows: [] }
          if (sql.startsWith('DELETE FROM approval_requests')) {
            state.deleted = true
            return { rowCount: 1, rows: [] }
          }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
  })

  const pending = { status: 'pending', execution_status: 'pending_approval', expires_at: new Date(Date.now() + 60_000) }
  const dismissed = await deleteResolvedApproval({ userId: 'user-1', approvalId: 'approval-1', database: createDatabase(pending) })
  assert.deepEqual(dismissed, { deleted: true, dismissed: true, status: 'pending' })
  assert.equal(pending.deleted, true)
  assert.equal(pending.executionsCancelled, true)
  assert.equal(pending.jobsCancelled, true)
  assert.equal(pending.agentCancelled, true)

  const expired = { status: 'pending', execution_status: 'pending_approval', expires_at: new Date(Date.now() - 60_000) }
  assert.deepEqual(
    await deleteResolvedApproval({ userId: 'user-1', approvalId: 'approval-1', database: createDatabase(expired) }),
    { deleted: true, dismissed: true, status: 'expired' },
  )

  const active = { status: 'approved', execution_status: 'running', expires_at: new Date(Date.now() + 60_000) }
  await assert.rejects(
    deleteResolvedApproval({ userId: 'user-1', approvalId: 'approval-1', database: createDatabase(active) }),
    (error) => error.status === 409 && error.code === 'approval_in_flight',
  )

  const denied = { status: 'denied', execution_status: 'cancelled', expires_at: new Date(Date.now() + 60_000) }
  assert.deepEqual(await deleteResolvedApproval({
    userId: 'user-1',
    approvalId: 'approval-1',
    database: createDatabase(denied),
  }), { deleted: true, dismissed: false, status: 'denied' })
  assert.equal(denied.deleted, true)

  assert.deepEqual(
    await deleteResolvedApproval({ userId: 'user-1', approvalId: 'gone', database: createDatabase({ missing: true }) }),
    { deleted: true, already_deleted: true },
  )
})

test('tool execution forwards the durable chat job ID to the tool', async () => {
  let observedJobId
  const unregister = registerTool({
    id: 'test-chat-job-context',
    description: 'Read the active chat job context.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    validate: () => true,
    execute: async ({ jobId }) => {
      observedJobId = jobId
      return { jobId }
    },
  })
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:read'] }] }
          }
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) return { rowCount: 1, rows: [{ id: 'job-context-execution' }] }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
    async query(sql) {
      if (sql.includes('UPDATE tool_executions SET status') && sql.includes('started_at')) {
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('UPDATE tool_executions SET status') && sql.includes('result =')) {
        return { rowCount: 1, rows: [] }
      }
      assert.fail(`Unexpected database query: ${sql}`)
    },
  }

  try {
    const execution = await executeTool({
      toolId: 'test-chat-job-context',
      userId: 'user-1',
      agentRunId: 'run-1',
      input: { value: 'test' },
      jobId: 'chat-job-1',
      database,
    })
    assert.equal(execution.status, 'completed')
    assert.equal(observedJobId, 'chat-job-1')
  } finally {
    unregister()
  }
})

test('editing a pending approval updates both its tool input and saved continuation', async () => {
  const unregister = registerEditableApprovalTool()
  try {
    const tool = getTool('test-editable-approval')
    const database = createEditableApprovalDatabase(tool)
    const updated = await editPendingApproval({
      userId: 'user-1',
      approvalId: 'approval-1',
      input: { value: 'edited value' },
      database,
    })

    assert.deepEqual(updated.input, { value: 'edited value' })
    assert.deepEqual(database.state.executionInput, { value: 'edited value' })
    assert.deepEqual(database.state.agentInput.continuation.planGraph.tasks[0].toolInput, { value: 'edited value' })
  } finally {
    unregister()
  }
})

test('editing a pending approval rejects input that violates the tool schema', async () => {
  const unregister = registerEditableApprovalTool()
  try {
    const tool = getTool('test-editable-approval')
    const database = createEditableApprovalDatabase(tool)
    await assert.rejects(
      editPendingApproval({
        userId: 'user-1',
        approvalId: 'approval-1',
        input: { unexpected: true },
        database,
      }),
      (error) => error.status === 400 && /schema/.test(error.message),
    )
    assert.deepEqual(database.state.executionInput, { value: 'before edit' })
  } finally {
    unregister()
  }
})

test('tool input must satisfy its registered schema before database work begins', async () => {
  const unregister = registerTool({
    id: 'test-schema-validation',
    description: 'Tool with a required schema property.',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    validate: () => true,
    execute: async () => ({ completed: true }),
  })
  try {
    await assert.rejects(
      executeTool({
        toolId: 'test-schema-validation',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { unexpected: true },
        database: { connect: async () => assert.fail('Invalid input must be rejected before connecting') },
      }),
      (error) => error.status === 400 && /schema/.test(error.message),
    )
  } finally {
    unregister()
  }
})

test('agent permissions are checked before tool execution is recorded', async () => {
  const unregister = createTool('test-permission')
  let insertedExecution = false
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rowCount: 0 }
          if (sql.includes('FROM agent_runs')) {
            return { rows: [{ status: 'running', permissions: ['tool:read'] }] }
          }
          if (sql.includes('INSERT INTO tool_executions')) insertedExecution = true
          return { rows: [], rowCount: 0 }
        },
        release() {},
      }
    },
  }

  try {
    await assert.rejects(
      executeTool({
        toolId: 'test-permission',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { value: 'x' },
        database,
      }),
      (error) => error.status === 403,
    )
    assert.equal(insertedExecution, false)
  } finally {
    unregister()
  }
})

test('LinkedIn posts still require a fresh approval even when a permission grant exists', async () => {
  const unregister = registerLinkedInTools()
  let approvalCreated = false
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_permission_grants')) return { rowCount: 1, rows: [{}] }
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) return { rowCount: 1, rows: [{ id: 'execution-1' }] }
          if (sql.includes('INSERT INTO approval_requests')) {
            approvalCreated = true
            return { rowCount: 1, rows: [{ id: 'approval-1' }] }
          }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected query: ${sql}`)
        },
        release() {},
      }
    },
  }

  try {
    const execution = await executeTool({
      toolId: 'linkedin_post',
      userId: 'user-1',
      agentRunId: 'run-1',
      input: { text: 'A draft that must be approved.' },
      database,
    })
    assert.equal(execution.status, 'pending_approval')
    assert.equal(approvalCreated, true)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('MCP approval does not honor a saved permission grant', async () => {
  const unregister = createTool('test-mcp-forced-approval', {
    connector: 'mcp',
    requiresApproval: true,
  })
  let grantChecked = false
  let approvalCreated = false
  let toolDefinitionEnsured = false
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_permission_grants')) {
            grantChecked = true
            return { rowCount: 1, rows: [{}] }
          }
          if (sql.includes('INSERT INTO tool_definitions')) { toolDefinitionEnsured = true; return { rowCount: 1, rows: [] } }
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) return { rowCount: 1, rows: [{ id: 'execution-1' }] }
          if (sql.includes('INSERT INTO approval_requests')) {
            approvalCreated = true
            return { rowCount: 1, rows: [{ id: 'approval-1' }] }
          }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected query: ${sql}`)
        },
        release() {},
      }
    },
  }

  try {
    const execution = await executeTool({
      toolId: 'test-mcp-forced-approval',
      userId: 'user-1',
      agentRunId: 'run-1',
      input: { value: 'write' },
      database,
    })
    assert.equal(execution.status, 'pending_approval')
    assert.equal(approvalCreated, true)
    assert.equal(grantChecked, false)
    assert.equal(toolDefinitionEnsured, true)
  } finally {
    unregister()
  }
})

test('duplicate tool calls for the same agent run are rejected before recording another execution', async () => {
  let executions = 0
  const unregister = registerTool({
    id: 'test-duplicate-execution',
    description: 'Tool call used to test duplicate prevention.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:approved'],
    validate: (input) => typeof input?.value === 'string',
    execute: async () => {
      executions += 1
      return { completed: true }
    },
  })
  let inserted = false
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rowCount: 0 }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_executions')) {
            return { rowCount: 1, rows: [{ id: 'execution-existing', status: 'completed' }] }
          }
          if (sql.includes('INSERT INTO tool_executions')) inserted = true
          return { rowCount: 0, rows: [] }
        },
        release() {},
      }
    },
  }
  try {
    await assert.rejects(
      executeTool({
        toolId: 'test-duplicate-execution',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { value: 'x' },
        database,
      }),
      (error) => error.status === 409 && error.executionStatus === 'completed',
    )
    assert.equal(inserted, false)
    assert.equal(executions, 0)
  } finally {
    unregister()
  }
})

test('approval decisions finish the associated agent run with executed or cancelled evidence', async () => {
  let executions = 0
  const unregister = registerTool({
    id: 'test-approval-decision',
    description: 'Action requiring user approval.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:approved'],
    validate: (input) => typeof input?.value === 'string',
    execute: async () => {
      executions += 1
      return { accepted: true }
    },
  })
  try {
    const approvedDatabase = createApprovalDatabase()
    const approved = await decideApproval({
      userId: 'user-1',
      approvalId: 'approval-1',
      decision: 'approved',
      database: approvedDatabase,
    })
    assert.equal(approved.status, 'completed')
    assert.equal(approved.executionId, 'execution-1')
    assert.equal(approvedDatabase.state.agentStatus, 'completed')
    assert.equal(executions, 1)

    const deniedDatabase = createApprovalDatabase()
    const denied = await decideApproval({
      userId: 'user-1',
      approvalId: 'approval-1',
      decision: 'denied',
      database: deniedDatabase,
    })
    assert.equal(denied.status, 'denied')
    assert.equal(deniedDatabase.state.agentStatus, 'cancelled')
    assert.equal(executions, 1)
  } finally {
    unregister()
  }
})

test('deferred approval records a decision without executing the tool in the API process', async () => {
  let executions = 0
  const unregister = registerTool({
    id: 'test-approval-decision',
    description: 'Read-only action deferred to a worker.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:approved'],
    validate: (input) => typeof input?.value === 'string',
    execute: async () => {
      executions += 1
      return { accepted: true }
    },
  })

  test('approval can grant and audit a persistent workspace-scoped file-write permission', async () => {
    const toolId = 'test-approval-remember'
    const unregister = registerTool({
      id: toolId,
      description: 'Workspace write used to test remembered approval.',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      permissions: ['tool:approved'],
      approvalScope: 'workspace:test-scope',
      validate: (input) => typeof input?.value === 'string',
      execute: async () => ({ accepted: true }),
    })
    try {
      const database = createApprovalDatabase(toolId)
      const result = await decideApproval({
        userId: 'user-1',
        approvalId: 'approval-1',
        decision: 'approved',
        database,
        deferExecution: true,
        rememberForWorkspace: true,
      })
      assert.equal(result.status, 'queued')
      assert.deepEqual(database.state.grants[0], ['user-1', toolId, 'workspace:test-scope'])
      assert.ok(database.state.audits.some((values) => (
        values[1] === 'tool.permission.granted' &&
        JSON.parse(values[4]).scope === 'workspace:test-scope'
      )))
    } finally {
      unregister()
    }
  })

  test('remembered workspace permission skips repeat approval but retains permission checks and audit', async () => {
    let executions = 0
    let recordedStatus
    const auditEvents = []
    const unregister = registerTool({
      id: 'test-granted-workspace-write',
      description: 'Workspace write used to test persistent grants.',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      permissions: ['tool:approved'],
      approvalScope: 'workspace:test-scope',
      validate: (input) => typeof input?.value === 'string',
      execute: async () => {
        executions += 1
        return { accepted: true }
      },
    })
    const database = {
      async connect() {
        return {
          async query(sql, values = []) {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] }
            if (sql.includes('FROM agent_runs')) {
              return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
            }
            if (sql.includes('FROM tool_permission_grants')) return { rowCount: 1, rows: [{}] }
            if (sql.includes('FROM tool_executions')) return { rowCount: 0, rows: [] }
            if (sql.includes('INSERT INTO tool_executions')) {
              recordedStatus = values[3]
              return { rowCount: 1, rows: [{ id: 'granted-execution' }] }
            }
            if (sql.includes('INSERT INTO audit_logs')) {
              auditEvents.push(values)
              return { rowCount: 1, rows: [] }
            }
            assert.fail(`Unexpected transaction query: ${sql}`)
          },
          release() {},
        }
      },
      async query(sql, values = []) {
        if (sql.includes('started_at')) return { rowCount: 1, rows: [{ id: 'granted-execution' }] }
        if (sql.includes('result =')) return { rowCount: 1, rows: [] }
        assert.fail(`Unexpected database query: ${sql}`)
      },
    }

    try {
      const result = await executeTool({
        toolId: 'test-granted-workspace-write',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { value: 'write' },
        database,
      })
      assert.equal(result.status, 'completed')
      assert.equal(recordedStatus, 'queued')
      assert.equal(executions, 1)
      assert.equal(auditEvents[0][1], 'tool.execution.requested')
      assert.equal(JSON.parse(auditEvents[0][4]).approval_required, false)
    } finally {
      unregister()
    }
  })
  try {
    const database = createApprovalDatabase()
    const result = await decideApproval({
      userId: 'user-1',
      approvalId: 'approval-1',
      decision: 'approved',
      database,
      deferExecution: true,
    })
    assert.equal(result.status, 'queued')
    assert.equal(database.state.toolStatus, 'queued')
    assert.equal(database.state.agentStatus, 'running')
    assert.equal(executions, 0)
  } finally {
    unregister()
  }
})

test('tool timeouts are marked uncertain, never retry-safe, and reconciled if a late result arrives', async () => {
  const state = { execution: null }
  const auditEvents = []
  let executions = 0
  const unregister = registerTool({
    id: 'test-tool-timeout',
    description: 'Slow action used to test timeout reconciliation.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    permissions: ['tool:approved'],
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 5,
    validate: (input) => typeof input?.value === 'string',
    execute: async () => {
      executions += 1
      await new Promise((resolve) => setTimeout(resolve, 25))
      return { accepted: true }
    },
  })
  const database = {
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO audit_logs')) {
            auditEvents.push(values)
            return { rowCount: 1, rows: [] }
          }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_executions')) {
            return state.execution
              ? { rowCount: 1, rows: [{ id: state.execution.id, status: state.execution.status }] }
              : { rowCount: 0, rows: [] }
          }
          if (sql.includes('INSERT INTO tool_executions')) {
            state.execution = {
              id: 'timeout-execution',
              agentRunId: values[2],
              toolId: values[0],
              input: JSON.parse(values[4]),
              status: values[3],
            }
            return { rowCount: 1, rows: [{ id: state.execution.id }] }
          }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
    async query(sql, values = []) {
      if (sql.includes('started_at')) {
        state.execution.status = values[1]
        return { rowCount: 1, rows: [{ id: state.execution.id }] }
      }
      if (sql.includes("status = 'failed'") && sql.includes("status = 'completed'")) {
        state.execution.status = 'completed'
        state.execution.result = JSON.parse(values[1])
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('SET status = $2, error =')) {
        state.execution.status = values[1]
        state.execution.error = JSON.parse(values[2])
        return { rowCount: 1, rows: [] }
      }
      assert.fail(`Unexpected database query: ${sql}`)
    },
  }

  try {
    await assert.rejects(
      executeTool({
        toolId: 'test-tool-timeout',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { value: 'x' },
        database,
      }),
      (error) => error.toolExecution?.uncertain === true && error.retryable === false,
    )
    assert.equal(state.execution.status, 'failed')
    await assert.rejects(
      executeTool({
        toolId: 'test-tool-timeout',
        userId: 'user-1',
        agentRunId: 'run-1',
        input: { value: 'x' },
        database,
      }),
      (error) => error.status === 409 && error.executionStatus === 'failed',
    )
    assert.equal(executions, 1)
    assert.equal(auditEvents.length, 1)
    assert.equal(auditEvents[0][0], 'user-1')
    assert.equal(auditEvents[0][1], 'tool.execution.requested')
    assert.equal(JSON.parse(auditEvents[0][4]).tool_id, 'test-tool-timeout')
    await new Promise((resolve) => setTimeout(resolve, 35))
    assert.equal(state.execution.status, 'completed')
    assert.deepEqual(state.execution.result, { accepted: true })
  } finally {
    unregister()
  }
})

function createPendingApprovalDatabase() {
  const state = { approvalCreated: false, executionStatus: null }
  const database = {
    state,
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved', 'tool:read'] }] }
          }
          if (sql.includes('FROM tool_permission_grants')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_definitions')) return { rowCount: 1, rows: [] }
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) {
            state.executionStatus = values[3]
            return { rowCount: 1, rows: [{ id: 'execution-1' }] }
          }
          if (sql.includes('INSERT INTO approval_requests')) {
            state.approvalCreated = true
            return { rowCount: 1, rows: [{ id: 'approval-1' }] }
          }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected query (tool handler must not run): ${sql}`)
        },
        release() {},
      }
    },
    async query(sql) {
      assert.fail(`Unexpected database query (tool handler must not run): ${sql}`)
    },
  }
  return database
}

test('gmail_send without approval is blocked pending approval and its handler never runs', async () => {
  const unregister = registerGmailTools()
  const database = createPendingApprovalDatabase()
  try {
    assert.equal(getTool('gmail_send').requiresApproval, true)
    const execution = await executeTool({
      toolId: 'gmail_send',
      userId: 'user-1',
      agentRunId: 'run-1',
      input: { to: 'person@example.com', subject: 'Hello', body: 'This must wait for approval.' },
      database,
    })
    assert.equal(execution.status, 'pending_approval')
    assert.equal(execution.approvalId, 'approval-1')
    assert.equal(database.state.approvalCreated, true)
    assert.equal(database.state.executionStatus, 'pending_approval')
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('scoped tool with no approval flag defaults to approval-required and handler never runs', async () => {
  let executions = 0
  const database = createPendingApprovalDatabase()
  const scopedTool = {
    id: 'mcp_unclassified_send',
    name: 'Unclassified Send',
    connector: 'mcp',
    description: 'Send something through an MCP server.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
    validate: (input) => typeof input?.value === 'string',
    execute: async () => { executions += 1; return { sent: true } },
    // requiresApproval/readOnly deliberately omitted: must fail closed.
  }
  const execution = await withScopedTools([scopedTool], () => executeTool({
    toolId: 'mcp_unclassified_send',
    userId: 'user-1',
    agentRunId: 'run-1',
    input: { value: 'x' },
    database,
  }))
  assert.equal(execution.status, 'pending_approval')
  assert.equal(executions, 0)
  assert.equal(database.state.approvalCreated, true)
})

function createReadOnlyDatabase() {
  const state = { toolStatus: 'queued', result: null, error: null }
  const handle = async (sql, values = []) => {
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
    if (sql.includes('FROM agent_runs r JOIN agent_definitions')) {
      return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:read'] }] }
    }
    if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
    if (sql.includes('INSERT INTO tool_executions')) return { rowCount: 1, rows: [{ id: 'exec-ro' }] }
    if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
    if (sql.includes('UPDATE tool_executions SET status') && sql.includes('started_at')) {
      state.toolStatus = 'running'; return { rowCount: 1, rows: [{ id: 'exec-ro' }] }
    }
    if (sql.includes('UPDATE tool_executions SET status') && sql.includes('result =')) {
      state.toolStatus = 'completed'; state.result = JSON.parse(values[2]); return { rowCount: 1, rows: [] }
    }
    if (sql.includes('UPDATE tool_executions SET status') && sql.includes('error =')) {
      state.toolStatus = 'failed'; state.error = JSON.parse(values[2]); return { rowCount: 1, rows: [] }
    }
    assert.fail(`Unexpected query: ${sql}`)
  }
  return { state, query: handle, async connect() { return { query: handle, release() {} } } }
}

test('fault injection: read-only tool retries transient failures with backoff', async () => {
  let calls = 0
  const unregister = createTool('test-readonly-retry', {
    permissions: ['tool:read'], requiresApproval: false, readOnly: true, retrySafe: true,
    execute: async () => {
      calls += 1
      if (calls < 3) throw Object.assign(new Error('upstream 503'), { status: 503 })
      return { completed: true, calls }
    },
  })
  try {
    const database = createReadOnlyDatabase()
    const outcome = await executeTool({
      toolId: 'test-readonly-retry', userId: 'user-1', input: { value: 'x' },
      agentRunId: 'run-ro', database,
    })
    assert.equal(outcome.status, 'completed')
    assert.equal(calls, 3)
    assert.equal(database.state.toolStatus, 'completed')
  } finally { unregister() }
})

test('fault injection: read-only timeout is retryable, never uncertain', async () => {
  const unregister = createTool('test-readonly-timeout', {
    permissions: ['tool:read'], requiresApproval: false, readOnly: true, retrySafe: true,
    timeoutMs: 30,
    execute: async () => { await new Promise((resolve) => setTimeout(resolve, 5_000)); return { completed: true } },
  })
  try {
    const database = createReadOnlyDatabase()
    await assert.rejects(executeTool({
      toolId: 'test-readonly-timeout', userId: 'user-1', input: { value: 'x' },
      agentRunId: 'run-ro', database,
    }), (error) => {
      assert.equal(error.retryable, true)
      assert.equal(error.toolExecution.uncertain, false)
      return true
    })
    assert.equal(database.state.error.uncertain, false)
  } finally { unregister() }
})

test('expired approval reissues the exact action; decided approval cannot', async () => {
  const unregister = createTool('test-reissue-tool')
  try {
    const tool = getTool('test-reissue-tool')
    const makeDb = (approvalStatus, expiresAt) => ({
      async connect() {
        return {
          async query(sql) {
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
            if (sql.includes('FROM approval_requests a')) {
              return { rowCount: 1, rows: [{
                id: 'approval-exp', status: approvalStatus, expires_at: expiresAt,
                description: serializeApprovalDescription(tool, { value: 'exact' }),
                tool_status: 'pending_approval', tool_id: tool.id,
                input: { value: 'exact' }, agent_run_id: 'run-exp', agent_status: 'blocked',
              }] }
            }
            if (sql.includes('UPDATE approval_requests')) {
              return { rowCount: 1, rows: [{ id: 'approval-exp', status: 'pending', expires_at: new Date(Date.now() + 1800_000) }] }
            }
            if (/^\s*UPDATE (agent_runs|jobs|workflow_step_runs|workflow_runs)/.test(sql)) return { rowCount: 1, rows: [] }
            if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
            assert.fail(`Unexpected query: ${sql}`)
          },
          release() {},
        }
      },
    })
    const reissued = await reissueExpiredApproval({
      userId: 'user-1', approvalId: 'approval-exp',
      database: makeDb('pending', new Date(Date.now() - 60_000)),
    })
    assert.equal(reissued.reissued, true)
    assert.equal(reissued.status, 'pending')
    await assert.rejects(reissueExpiredApproval({
      userId: 'user-1', approvalId: 'approval-exp',
      database: makeDb('approved', new Date(Date.now() - 60_000)),
    }), /cannot be reissued/)
  } finally { unregister() }
})


test('approval decisions are idempotent and opposite/expired decisions are explicit', async () => {
  const unregister = createTool('test-approval-decision')
  try {
    const deniedDb = createApprovalDatabase()
    const first = await decideApproval({ userId: 'user-1', approvalId: 'approval-1', decision: 'denied', database: deniedDb })
    assert.equal(first.status, 'denied')
    const again = await decideApproval({ userId: 'user-1', approvalId: 'approval-1', decision: 'denied', database: deniedDb })
    assert.equal(again.alreadyDecided, true)
    await assert.rejects(
      decideApproval({ userId: 'user-1', approvalId: 'approval-1', decision: 'approved', database: deniedDb }),
      (error) => error.status === 409 && error.code === 'approval_already_decided',
    )

    const expiredDb = createApprovalDatabase()
    expiredDb.state.expiresAt = new Date(Date.now() - 60_000)
    await assert.rejects(
      decideApproval({ userId: 'user-1', approvalId: 'approval-1', decision: 'approved', database: expiredDb }),
      (error) => error.status === 410 && error.code === 'approval_expired' && error.canReissue === true,
    )
    assert.equal(expiredDb.state.approvalStatus, 'expired')
    assert.equal(expiredDb.state.toolStatus, 'pending_approval')
  } finally { unregister() }
})

test('tool evidence carries qualified MCP name and exact output excerpt', () => {
  const evidence = toolExecutionEvidence({
    tool: { id: 'mcp:x:reverse:1', qualifiedName: 'benchtools.reverse_text' },
    result: { content: [{ type: 'text', text: 'BENCH:oreztnega' }] },
    executionId: 'e1', verified: true,
  })
  assert.equal(evidence.qualifiedName, 'benchtools.reverse_text')
  assert.equal(evidence.exactOutput, 'BENCH:oreztnega')
})
