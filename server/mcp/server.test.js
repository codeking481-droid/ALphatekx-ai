import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { registerCalendarTools } from '../tools/calendar.js'
import { registerGmailTools } from '../tools/gmail.js'
import { getTool } from '../tools/registry.js'
import { registerSheetsTools } from '../tools/sheets.js'
import { registerTimeNowTool } from '../tools/time-now.js'
import { registerWebSearchTool } from '../tools/web-search.js'
import { registerLinkedInTools } from '../linkedin/tools.js'
import {
  createMcpCorsMiddleware,
  createMcpRequireUser,
  createMcpRouter,
  MCP_PROTOCOL_VERSION,
  runMcpServerToolCall,
} from './server.js'

registerCalendarTools()
registerGmailTools()
registerSheetsTools()
registerTimeNowTool()
registerWebSearchTool()
registerLinkedInTools()

const authenticated = (_req, _res, next) => {
  _req.user = { id: 'mcp-test-user' }
  next()
}

async function startServer(options = {}) {
  const app = express()
  app.use(express.json())
  app.use('/mcp', createMcpCorsMiddleware())
  app.use('/mcp', createMcpRouter({
    requireUser: options.requireUser || authenticated,
    database: {},
    withUserTools: (_context, operation) => operation(),
    runToolCall: options.runToolCall || (async ({ userId, toolId, input }) => {
      const tool = getTool(toolId)
      const result = await tool.execute({ userId, input, database: {} })
      return { status: 'completed', result }
    }),
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    }),
  }
}

async function postJson(url, payload, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  })
  return { response, body: await response.json() }
}

test('MCP initialize negotiates the supported protocol and identifies Biz', async (t) => {
  const server = await startServer()
  t.after(() => server.close())

  const { response, body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('mcp-protocol-version'), MCP_PROTOCOL_VERSION)
  assert.deepEqual(body.result, {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: 'Biz', version: '1.0.0' },
  })
})

test('MCP GET opens an authenticated server-sent event stream', async (t) => {
  const server = await startServer()
  t.after(() => server.close())
  const response = await fetch(server.url, { headers: { accept: 'text/event-stream' } })
  const reader = response.body.getReader()
  const firstChunk = await reader.read()

  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  assert.match(new TextDecoder().decode(firstChunk.value), /Biz MCP event stream ready/)
  await reader.cancel()
})

test('MCP tools/list exposes the requested Biz tools and approval notes', async (t) => {
  const server = await startServer()
  t.after(() => server.close())

  const { body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  })
  const tools = body.result.tools

  assert.ok(tools.length >= 8)
  assert.deepEqual(tools.map((tool) => tool.name), [
    'linkedin_post',
    'time_now',
    'web_search',
    'sheets_read',
    'sheets_append',
    'sheets_update',
    'calendar_list',
    'calendar_create',
    'calendar_delete',
    'gmail_read',
    'gmail_send',
  ])
  assert.ok(tools.find((tool) => tool.name === 'time_now').inputSchema)
  assert.match(tools.find((tool) => tool.name === 'linkedin_post').description, /Requires approval in Biz Approvals/)
})

test('MCP tools/call time_now returns a real, verifiable current time', async (t) => {
  const server = await startServer()
  t.after(() => server.close())
  const before = Date.now()

  const { body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'time_now', arguments: { timezone: 'Africa/Lagos' } },
  })

  const result = JSON.parse(body.result.content[0].text)
  assert.equal(body.result.isError, false)
  assert.equal(result.timezone, 'Africa/Lagos')
  assert.ok(Math.abs(Date.parse(result.iso) - before) < 5000)
  assert.ok(result.local)
})

test('MCP write tool calls return an approval id without executing the action', async (t) => {
  const server = await startServer({
    runToolCall: async ({ toolId }) => {
      assert.equal(toolId, 'linkedin_post')
      return { status: 'pending_approval', approvalId: 'approval-123' }
    },
  })
  t.after(() => server.close())

  const { body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'linkedin_post', arguments: { text: 'Approved only in Biz' } },
  })

  assert.equal(body.result.isError, false)
  assert.match(body.result.content[0].text, /Approval required in Biz Approvals/)
  assert.doesNotMatch(body.result.content[0].text, /approval-123/)
})

test('MCP forces approval for write tools but not read-only tools', async () => {
  const approvalFlags = []
  const database = {
    async query(sql) {
      if (sql.includes('INSERT INTO agent_runs')) return { rows: [{ id: 'agent-run-1' }], rowCount: 1 }
      if (sql.includes('UPDATE agent_runs SET status = \'waiting_approval\'')) {
        return { rows: [{ id: 'agent-run-1' }], rowCount: 1 }
      }
      return { rows: [], rowCount: 1 }
    },
  }
  const execute = async ({ forceApproval }) => {
    approvalFlags.push(forceApproval)
    return { status: 'pending_approval', approvalId: 'approval-1' }
  }

  await runMcpServerToolCall({
    userId: 'mcp-test-user',
    toolId: 'time_now',
    input: { timezone: 'UTC' },
    database,
    execute,
  })
  await runMcpServerToolCall({
    userId: 'mcp-test-user',
    toolId: 'linkedin_post',
    input: { text: 'A real post' },
    database,
    execute,
  })

  assert.deepEqual(approvalFlags, [false, true])
})

test('MCP unknown tool calls are rejected without invoking the tool runner', async (t) => {
  let invoked = false
  const server = await startServer({
    runToolCall: async () => {
      invoked = true
      return { status: 'completed', result: {} }
    },
  })
  t.after(() => server.close())

  const { body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'unknown_tool', arguments: {} },
  })

  assert.equal(body.result.isError, true)
  assert.match(body.result.content[0].text, /Unknown or unavailable Biz tool/)
  assert.equal(invoked, false)
})

test('MCP tool results redact credential fields and bearer values', async (t) => {
  const server = await startServer({
    runToolCall: async () => ({
      status: 'completed',
      result: {
        api_key: 'private-value',
        message: 'Authorization: Bearer a-session-secret',
      },
    }),
  })
  t.after(() => server.close())

  const { body } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'time_now', arguments: {} },
  })
  const result = JSON.parse(body.result.content[0].text)

  assert.equal(result.api_key, '[REDACTED]')
  assert.equal(result.message, 'Authorization: [REDACTED]')
})

test('MCP endpoint rejects unauthenticated calls with HTTP 401', async (t) => {
  const server = await startServer({ requireUser: createMcpRequireUser(async () => null) })
  t.after(() => server.close())

  const response = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }),
  })

  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'Authentication required' })
})

test('MCP bearer auth delegates session validation to Better Auth', async (t) => {
  let sessionCookie
  const requireUser = createMcpRequireUser(async (headers) => {
    sessionCookie = headers.get('cookie')
    return { user: { id: 'mcp-test-user', emailVerified: true }, session: { id: 'session' } }
  })
  const server = await startServer({ requireUser })
  t.after(() => server.close())

  const { response } = await postJson(server.url, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/list',
  }, { authorization: 'Bearer session-token-value' })

  assert.equal(response.status, 200)
  assert.match(sessionCookie, /better-auth\.session_token=session-token-value/)
  assert.match(sessionCookie, /__Secure-better-auth\.session_token=session-token-value/)
})

test('MCP initialized notifications are accepted without a response body', async (t) => {
  const server = await startServer()
  t.after(() => server.close())

  const response = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  })

  assert.equal(response.status, 202)
  assert.equal(await response.text(), '')
})

test('MCP CORS allows the app origin and rejects unrelated origins', async (t) => {
  const server = await startServer()
  t.after(() => server.close())

  const allowed = await fetch(server.url, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://alphatekx-ai.pages.dev',
      'access-control-request-method': 'POST',
    },
  })
  const localhost = await fetch(server.url, {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost:5173',
      'access-control-request-method': 'POST',
    },
  })
  const rejected = await fetch(server.url, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://untrusted.example',
      'access-control-request-method': 'POST',
    },
  })

  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://alphatekx-ai.pages.dev')
  assert.equal(localhost.status, 204)
  assert.equal(localhost.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(rejected.status, 403)
})
