import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

test('computer tools require approval for every action and never remember grants', async () => {
  const unregister = registerComputerTools()
  const approvals = []
  let executions = 0
  const database = {
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('FROM agent_runs')) {
            return { rowCount: 1, rows: [{ status: 'running', permissions: ['tool:approved'] }] }
          }
          if (sql.includes('FROM tool_permission_grants')) assert.fail('Computer actions must never accept remembered approval.')
          if (sql.includes('SELECT id, status FROM tool_executions')) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO tool_executions')) {
            executions += 1
            return { rowCount: 1, rows: [{ id: `computer-execution-${executions}` }] }
          }
          if (sql.includes('INSERT INTO approval_requests')) {
            const id = `computer-approval-${approvals.length + 1}`
            approvals.push({ id, values })
            return { rowCount: 1, rows: [{ id }] }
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
    const openResult = await executeTool({
      toolId: 'computer_open_app',
      userId: 'user-computer',
      agentRunId: 'run-computer',
      input: { app_name: 'Notepad' },
      database,
    })
    const typeResult = await executeTool({
      toolId: 'computer_type',
      userId: 'user-computer',
      agentRunId: 'run-computer',
      input: { text: 'Hello from Biz' },
      database,
    })
    assert.deepEqual(openResult, {
      status: 'pending_approval',
      executionId: 'computer-execution-1',
      approvalId: 'computer-approval-1',
    })
    assert.deepEqual(typeResult, {
      status: 'pending_approval',
      executionId: 'computer-execution-2',
      approvalId: 'computer-approval-2',
    })
    assert.equal(approvals.length, 2)
    assert.equal(getTool('computer_screenshot').requiresApproval, false)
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

test('computer screenshot tool returns the original image format from an existing command', async () => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM computer_agent_commands')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'computer-command-1',
            status: 'completed',
            result: { success: true, screen_size: { width: 1280, height: 720 } },
            screenshot_after: jpeg,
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
  assert.equal(result.screenshot.mimeType, 'image/jpeg')
  assert.deepEqual(Buffer.from(result.screenshot.data, 'base64'), jpeg)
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
    async capture(name, _format, directory) {
      await writeFile(path.join(directory, name), 'mock capture')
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
      MIME_JPEG: 'image/jpeg',
      MIME_PNG: 'image/png',
      async read() {
        return {
          bitmap: { width: 1000, height: 1000 },
          scaleToFit() { return this },
          quality() { return this },
          async getBufferAsync() { return jpeg },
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
  assert.equal(result.screenshot.mimeType, 'image/jpeg')
  assert.deepEqual(Buffer.from(result.screenshot.data, 'base64'), jpeg)
  assert.deepEqual(result.screen_size, { width: 1000, height: 1000 })
})

test('screenshots are JPEGs resized to 800px or less and capped below the agent context limit', async () => {
  const dimensions = []
  const quality = []
  const screenApi = {
    async capture() {},
    async width() { return 3840 },
    async height() { return 2160 },
  }
  const driver = createNutDriver({
    platform: 'win32',
    screenApi,
    imageProcessor: {
      MIME_JPEG: 'image/jpeg',
      async read() {
        return {
          scaleToFit(width, height) {
            dimensions.push([width, height])
            return this
          },
          quality(value) {
            quality.push(value)
            return this
          },
          async getBufferAsync(mimeType) {
            assert.equal(mimeType, 'image/jpeg')
            const width = dimensions[dimensions.length - 1][0]
            const output = Buffer.alloc(width > 640 ? 40 * 1024 : 30 * 1024)
            output.set([0xff, 0xd8, 0xff])
            return output
          },
        }
      },
    },
  })

  const result = await driver.execute('computer_screenshot', {})
  const bytes = Buffer.from(result.screenshot.data, 'base64')

  assert.equal(result.screenshot.mimeType, 'image/jpeg')
  assert.equal(bytes.length, 30 * 1024)
  assert.ok(dimensions.every(([width, height]) => width <= 800 && height <= 800))
  assert.deepEqual(quality, [60])
  assert.deepEqual(result.screen_size, { width: 3840, height: 2160 })
})

test('label click resolves one visible safe element to its center', async () => {
  const positions = []
  const driver = createNutDriver({
    platform: 'win32',
    screenApi: {
      async capture() {},
      async width() { return 1000 },
      async height() { return 600 },
    },
    mouseApi: {
      async setPosition(point) { positions.push(point) },
      async click() {},
    },
    activeWindow: async () => ({
      async getTitle() { return 'Untitled - Notepad' },
      async getElements() {
        return {
          children: [{
            title: 'Save',
            role: 'button',
            region: { left: 100, top: 50, width: 80, height: 30 },
          }],
        }
      },
    }),
    imageProcessor: {
      MIME_JPEG: 'image/jpeg',
      MIME_PNG: 'image/png',
      async read() {
        return {
          scaleToFit() { return this },
          quality() { return this },
          async getBufferAsync() { return jpeg },
        }
      },
    },
  })

  await driver.execute('computer_click', { target_label: 'Save' })
  assert.deepEqual(positions, [{ x: 140, y: 65 }])
})

test('mocked Notepad open, type, and screenshot are separate one-action steps', async () => {
  const launches = []
  const capturedText = []
  let text = ''
  let windowChecks = 0
  const screenApi = {
    async capture() { capturedText.push(text) },
    async width() { return 1280 },
    async height() { return 720 },
  }
  const driver = createNutDriver({
    platform: 'win32',
    screenApi,
    spawnProcess(executable, args, options) {
      launches.push({ executable, args, options })
      const child = new EventEmitter()
      child.unref = () => {}
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
    windowsApi: async () => {
      windowChecks += 1
      return windowChecks === 1 ? [] : [{
        async getTitle() { return 'Untitled - Notepad' },
        async getRegion() { return { width: 500, height: 300 } },
      }]
    },
    wait: async () => {},
    activeWindow: async () => ({
      async getTitle() { return 'Untitled - Notepad' },
      async getElements() { return { children: [] } },
    }),
    keyboardApi: {
      async type(value) { text += value },
    },
    imageProcessor: {
      MIME_JPEG: 'image/jpeg',
      MIME_PNG: 'image/png',
      async read() {
        return {
          scaleToFit() { return this },
          quality() { return this },
          async getBufferAsync() { return Buffer.concat([jpeg, Buffer.from(text)]) },
        }
      },
    },
  })

  await driver.execute('computer_open_app', { app_name: 'Notepad' })
  const typed = await driver.execute('computer_type', { text: 'Hello from Biz' })
  const screenshot = await driver.execute('computer_screenshot', {})

  assert.equal(launches.length, 2)
  assert.equal(windowChecks, 2)
  assert.equal(launches[0].executable, 'notepad.exe')
  assert.equal(launches[0].args.length, 0)
  assert.deepEqual(capturedText, ['', 'Hello from Biz', 'Hello from Biz'])
  assert.ok(Buffer.from(typed.screenshot.data, 'base64').includes(Buffer.from('Hello from Biz')))
  assert.ok(Buffer.from(screenshot.screenshot.data, 'base64').includes(Buffer.from('Hello from Biz')))
})

test('opening an app reports failure after two launches when its window never appears', async () => {
  let launches = 0
  const driver = createNutDriver({
    platform: 'win32',
    screenApi: {
      async capture() {},
      async width() { return 1280 },
      async height() { return 720 },
    },
    spawnProcess() {
      launches += 1
      const child = new EventEmitter()
      child.unref = () => {}
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
    windowsApi: async () => [],
    wait: async () => {},
  })

  await assert.rejects(
    driver.execute('computer_open_app', { app_name: 'Notepad' }),
    /Failed to open Notepad; tried launching it twice, but no matching window appeared/,
  )
  assert.equal(launches, 2)
})

test('local workspace file opens only in Notepad, URLs open only in Chrome, and visible windows are listed', async () => {
  const launches = []
  const screenApi = {
    async capture() {},
    async width() { return 1280 },
    async height() { return 720 },
  }
  const driver = createNutDriver({
    platform: 'win32',
    screenApi,
    spawnProcess(executable, args) {
      launches.push({ executable, args })
      const child = new EventEmitter()
      child.unref = () => {}
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
    windowsApi: async () => [
      { async getTitle() { return 'Untitled - Notepad' }, async getRegion() { return { width: 500, height: 300 } } },
      { async getTitle() { return '' }, async getRegion() { return { width: 0, height: 0 } } },
    ],
    imageProcessor: {
      MIME_JPEG: 'image/jpeg',
      MIME_PNG: 'image/png',
      async read() {
        return {
          scaleToFit() { return this },
          quality() { return this },
          async getBufferAsync() { return jpeg },
        }
      },
    },
  })
  const file = await driver.execute('computer_open_file', { path: path.join('server', 'computer', 'safety.js') })
  const url = await driver.execute('computer_open_url', { url: 'https://example.com/docs' })
  const listed = await driver.execute('computer_list_windows', {})

  assert.equal(file.success, true)
  assert.equal(launches[0].executable, 'notepad.exe')
  assert.equal(launches[0].args[0], path.join(process.cwd(), 'server', 'computer', 'safety.js'))
  assert.equal(url.success, true)
  assert.deepEqual(launches[1], { executable: 'chrome.exe', args: ['https://example.com/docs'] })
  assert.deepEqual(listed.windows, [{ title: 'Untitled - Notepad' }])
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

test('safe keys and scrolling stay blocked when a system command window is active', async () => {
  const keyCalls = []
  const scrollCalls = []
  let title = 'Windows PowerShell'
  let elements = { children: [] }
  const driver = createNutDriver({
    platform: 'win32',
    screenApi: {
      async width() { return 1000 },
      async height() { return 600 },
    },
    mouseApi: {
      async setPosition() {},
      async scrollDown(amount) { scrollCalls.push(amount) },
      async scrollUp(amount) { scrollCalls.push(amount) },
    },
    keyboardApi: {
      async pressKey(...keys) { keyCalls.push(keys) },
      async releaseKey() {},
      async type(value) { keyCalls.push(value) },
    },
    activeWindow: async () => ({
      async getTitle() { return title },
      async getElements() { return elements },
    }),
  })

  await assert.rejects(driver.execute('computer_key', { keys: 'ctrl+a' }), /blocked in Terminal/)
  await assert.rejects(
    driver.execute('computer_scroll', { x: 500, y: 300, direction: 'down', amount: 1 }),
    /blocked in Terminal/,
  )
  assert.deepEqual(keyCalls, [])
  assert.deepEqual(scrollCalls, [])

  title = 'project - Visual Studio Code'
  elements = { children: [{ isFocused: true, role: 'text', subRole: 'terminal' }] }
  await assert.rejects(driver.execute('computer_type', { text: 'not a command' }), /Typing in Terminal/)
  assert.deepEqual(keyCalls, [])
})
