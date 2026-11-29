import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getTool } from '../tools/registry.js'
import { executeTool } from '../tools/executor.js'
import { createNutDriver } from './nut-driver.js'
import {
  claimNextComputerCommand,
  executeComputerTool,
  recordComputerCommandResult,
} from './commands.js'
import { registerComputerTools } from './tools.js'

const png = Buffer.from('89504e470d0a1a0a', 'hex')

test('computer tools require approval for every action and never remember grants', async () => {
  const unregister = registerComputerTools()
  let approvalCreated = false
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_permission_grants')) assert.fail('Computer actions must never accept remembered approval.')
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) return { rowCount: 1, rows: [{ id: 'computer-execution-1' }] }
          if (sql.includes('INSERT INTO approval_requests')) {
            approvalCreated = true
            return { rowCount: 1, rows: [{ id: 'computer-approval-1' }] }
          }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
  }
  try {
    const tool = getTool('computer_click')
    assert.equal(tool.requiresApproval, true)
    const result = await executeTool({
      toolId: 'computer_click',
      userId: 'user-computer',
      agentRunId: 'run-computer',
      input: { x: 500, y: 300, button: 'left', target_label: 'Notepad canvas' },
      database,
    })
    assert.deepEqual(result, {
      status: 'pending_approval',
      executionId: 'computer-execution-1',
      approvalId: 'computer-approval-1',
    })
    assert.equal(approvalCreated, true)
  } finally {
    unregister()
  }
})

test('computer tool validators explain blocked passwords and dangerous buttons before approval', async () => {
  const unregister = registerComputerTools()
  try {
    await assert.rejects(
      executeTool({
        toolId: 'computer_type',
        userId: 'user-computer',
        agentRunId: 'run-computer',
        input: { text: 'password123' },
        database: { connect: async () => assert.fail('Secret typing must be blocked before database access.') },
      }),
      (error) => /Never type passwords or secrets/.test(error.message),
    )
    await assert.rejects(
      executeTool({
        toolId: 'computer_click',
        userId: 'user-computer',
        agentRunId: 'run-computer',
        input: { x: 500, y: 300, target_label: 'Pay Now' },
        database: { connect: async () => assert.fail('Dangerous clicks must be blocked before database access.') },
      }),
      (error) => /blocked for safety/.test(error.message),
    )
  } finally {
    unregister()
  }
})

test('computer screenshot tool returns a confirmed PNG from an existing one-time command', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM computer_agent_commands')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'computer-command-1',
            status: 'completed',
            result: { success: true, screen_size: { width: 1280, height: 720 } },
            screenshot_after: png,
          }],
        }
      }
      assert.fail(`Unexpected computer screenshot query: ${sql}`)
    },
  }
  const result = await executeComputerTool({
    userId: 'user-computer',
    toolId: 'computer_screenshot',
    input: {},
    executionId: 'computer-execution-1',
    database,
  })
  assert.equal(result.success, true)
  assert.deepEqual(result.screen_size, { width: 1280, height: 720 })
  assert.deepEqual(Buffer.from(result.screenshot.data, 'base64'), png)
})

test('computer tool fails clearly without an active local agent', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM computer_agent_commands')) return { rowCount: 0, rows: [] }
      if (sql.includes('FROM computer_agent_sessions')) return { rowCount: 0, rows: [] }
      assert.fail(`Unexpected computer-agent query: ${sql}`)
    },
  }
  await assert.rejects(
    executeComputerTool({
      userId: 'user-computer',
      toolId: 'computer_screenshot',
      input: {},
      executionId: 'computer-execution-offline',
      database,
    }),
    /Computer Use needs local Biz agent running on your Windows PC - not available on server/,
  )
})

test('command claim is scoped to the user and waits for approved chat actions', async () => {
  const queries = []
  const database = {
    async connect() {
      return {
        async query(sql, values = []) {
          queries.push({ sql, values })
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO computer_agent_sessions')) return { rowCount: 1, rows: [] }
          if (sql.includes('WITH candidate AS')) {
            return {
              rowCount: 1,
              rows: [{
                id: 'command-1',
                tool_id: 'computer_click',
                input: { x: 500, y: 300, button: 'left' },
                screenshot_before: png,
                approval_id: 'approval-1',
                expires_at: new Date(Date.now() + 30_000),
              }],
            }
          }
          if (sql.includes('UPDATE computer_agent_commands')) return { rowCount: 0, rows: [] }
          if (sql.includes('UPDATE jobs j')) return { rowCount: 0, rows: [] }
          assert.fail(`Unexpected command claim query: ${sql}`)
        },
        release() {},
      }
    },
  }
  const result = await claimNextComputerCommand({
    userId: 'user-computer',
    agentId: 'agent-1',
    agentNonce: 'local-agent-nonce-with-at-least-32-characters',
    secret: 'computer-signing-test-secret-with-at-least-32-characters',
    database,
  })
  const { authorization, ...command } = result
  assert.deepEqual(command, {
    id: 'command-1',
    action: 'computer_click',
    input: { x: 500, y: 300, button: 'left' },
    approval_id: 'approval-1',
    screenshot_before: png.toString('base64'),
  })
  assert.equal(authorization.payload.userId, 'user-computer')
  assert.equal(authorization.payload.agentId, 'agent-1')
  assert.equal(authorization.payload.commandId, 'command-1')
  assert.equal(authorization.payload.toolId, 'computer_click')
  assert.match(authorization.payload.inputHash, /^[a-f0-9]{64}$/)
  assert.ok(Number.isInteger(authorization.payload.expiresAt))
  assert.ok(authorization.signature.length > 30)
  const claimQuery = queries.find(({ sql }) => sql.includes('WITH candidate AS'))?.sql || ''
  assert.match(claimQuery, /c\.user_id = \$1/)
  assert.match(claimQuery, /a\.status = 'approved'/)
  assert.match(claimQuery, /j\.status = 'waiting_approval'/)
})

test('recorded action stores the after screenshot, audits hashes, and resumes its job once', async () => {
  const queries = []
  const database = {
    async connect() {
      return {
        async query(sql, values = []) {
          queries.push({ sql, values })
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('SELECT id, tool_execution_id')) {
            return {
              rowCount: 1,
              rows: [{
                id: 'command-1',
                tool_execution_id: 'execution-1',
                approval_id: 'approval-1',
                tool_id: 'computer_click',
                screenshot_before_sha256: 'before-hash',
                status: 'claimed',
              }],
            }
          }
          if (sql.includes('UPDATE computer_agent_commands')) return { rowCount: 1, rows: [{ id: 'command-1' }] }
          if (sql.includes('UPDATE jobs')) return { rowCount: 1, rows: [{ id: 'job-1' }] }
          if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
          assert.fail(`Unexpected command result query: ${sql}`)
        },
        release() {},
      }
    },
  }
  const result = await recordComputerCommandResult({
    userId: 'user-computer',
    agentId: 'agent-1',
    commandId: 'command-1',
    status: 'completed',
    result: {
      success: true,
      screen_size: { width: 1000, height: 600 },
      screenshot: { mimeType: 'image/png', data: png.toString('base64') },
    },
    database,
  })
  assert.deepEqual(result, { status: 'completed', job_id: 'job-1' })
  const commandUpdate = queries.find(({ sql }) => sql.includes('UPDATE computer_agent_commands'))
  assert.deepEqual(commandUpdate.values[4], png)
  const audit = queries.find(({ sql }) => sql.includes('INSERT INTO audit_logs'))
  const auditDetails = JSON.parse(audit.values[4])
  assert.equal(auditDetails.approval_id, 'approval-1')
  assert.equal(auditDetails.screenshot_before_sha256, 'before-hash')
  assert.match(auditDetails.screenshot_after_sha256, /^[a-f0-9]{64}$/)
})

test('approved click runs one mocked click and returns the after-action screenshot', async () => {
  const clicked = []
  const positions = []
  const screenApi = {
    async capture(_name, _format, directory) {
      await writeFile(path.join(directory, 'screen.png'), 'mock capture')
    },
    async width() { return 1000 },
    async height() { return 1000 },
  }
  const driver = createNutDriver({
    platform: 'win32',
    screenApi,
    mouseApi: {
      async setPosition(point) { positions.push(point) },
      async click(button) { clicked.push(button) },
    },
    keyboardApi: {},
    activeWindow: async () => ({
      async getTitle() { return 'Untitled - Notepad' },
      async getElements() {
        return {
          children: [{
            title: 'Notepad canvas',
            role: 'text',
            region: { left: 400, top: 200, width: 200, height: 200 },
          }],
        }
      },
    }),
    imageProcessor: {
      MIME_PNG: 'image/png',
      async read() {
        return {
          bitmap: { width: 1000, height: 1000 },
          scaleToFit() { return this },
          deflateLevel() { return this },
          async getBufferAsync() { return png },
        }
      },
    },
  })
  const result = await driver.execute('computer_click', {
    x: 500,
    y: 300,
    button: 'left',
    target_label: 'Notepad canvas',
  })
  assert.deepEqual(positions, [{ x: 500, y: 300 }])
  assert.deepEqual(clicked, [0])
  assert.deepEqual(Buffer.from(result.screenshot.data, 'base64'), png)
  assert.deepEqual(result.screen_size, { width: 1000, height: 1000 })
})

test('computer click fails closed when the active window target cannot be verified', async () => {
  let clicked = false
  const driver = createNutDriver({
    platform: 'win32',
    screenApi: { async width() { return 1000 }, async height() { return 1000 } },
    mouseApi: {
      async setPosition() {},
      async click() { clicked = true },
    },
    activeWindow: async () => ({
      async getElements() { throw new Error('Accessibility unavailable') },
    }),
  })

  await assert.rejects(
    driver.execute('computer_click', {
      x: 500,
      y: 300,
      button: 'left',
      target_label: 'Notepad canvas',
    }),
    /could not verify the click target.*blocked/,
  )
  assert.equal(clicked, false)
})
