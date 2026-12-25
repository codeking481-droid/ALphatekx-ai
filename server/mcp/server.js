import express from 'express'
import { fromNodeHeaders } from 'better-auth/node'
import { assignAgentTask, completeAgentTask, waitAgentTaskForApproval } from '../agents/manager.js'
import { pool } from '../db/pool.js'
import { evaluateToolResult } from '../intelligence/result-evaluator.js'
import { executeTool } from '../tools/executor.js'
import { getTool, listTools } from '../tools/registry.js'
import { withUserMcpTools } from './registry.js'
import { accountAccess, getAccountState } from '../auth/account.js'
import { config } from '../config.js'

export const MCP_PROTOCOL_VERSION = '2025-03-26'
const EXPOSED_TOOL_IDS = Object.freeze([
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
const EXPOSED_TOOL_ID_SET = new Set(EXPOSED_TOOL_IDS)
const SECRET_KEY = /(?:api.?key|private.?key|token|password|secret|credential|authorization|cookie)/i
const SECRET_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{30,})\b/g,
  /\b([A-Z][A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|SECRET|PASSWORD))\s*=\s*['"]?[^'"\s]+/gi,
]

export function createMcpRequireUser(getSession, { getState = getAccountState } = {}) {
  if (typeof getSession !== 'function') throw new TypeError('A session lookup function is required.')

  return async function requireMcpUser(req, res, next) {
    try {
      const headers = fromNodeHeaders(req.headers)
      const authorization = req.get('authorization')
      if (authorization) {
        const bearer = /^Bearer\s+([^\s,]+)$/i.exec(authorization)
        if (!bearer) return res.status(401).json({ error: 'Authentication required' })
        const token = encodeURIComponent(bearer[1])
        headers.set(
          'cookie',
          `better-auth.session_token=${token}; __Secure-better-auth.session_token=${token}`,
        )
      }

      const session = await getSession(headers)
      if (!session?.user?.id) return res.status(401).json({ error: 'Authentication required' })
      let state = null
      if (!session.user.emailVerified && !session.user.authGrandfatheredAt) {
        try { state = await getState(session.user.id) } catch { state = null }
      }
      const user = state ? { ...session.user, ...state } : session.user
      if (accountAccess(user).verificationRequired) {
        return res.status(403).json({ error: 'Verify your email before using Biz tools.', code: 'email_verification_required' })
      }
      req.user = user
      req.session = session.session
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function createMcpCorsMiddleware() {
  return (req, res, next) => {
    const origin = req.get('origin')
    if (origin && !isAllowedMcpOrigin(origin)) {
      return res.status(403).json({ error: 'Request origin is not allowed.' })
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Credentials', 'true')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id',
      )
      res.setHeader('Access-Control-Expose-Headers', 'MCP-Protocol-Version, MCP-Session-Id')
      res.setHeader('Access-Control-Max-Age', '600')
      res.setHeader('Vary', 'Origin')
    }

    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  }
}

export function createMcpRouter({
  requireUser,
  database = pool,
  runToolCall = runMcpServerToolCall,
  withUserTools = withUserMcpTools,
} = {}) {
  if (typeof requireUser !== 'function') throw new TypeError('An MCP authentication middleware is required.')
  if (typeof runToolCall !== 'function') throw new TypeError('An MCP tool-call handler is required.')

  const router = express.Router()
  router.use(requireUser)

  router.get('/', (_req, res) => {
    res.status(200).set({
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders?.()
    res.write(': Biz MCP event stream ready\n\n')
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000)
    res.on('close', () => clearInterval(heartbeat))
  })

  router.post('/', async (req, res, next) => {
    try {
      res.setHeader('MCP-Protocol-Version', MCP_PROTOCOL_VERSION)
      const request = req.body
      if (!isJsonRpcRequest(request)) {
        return res.status(400).json(jsonRpcError(null, -32600, 'Invalid JSON-RPC request.'))
      }
      if (request.method === 'notifications/initialized' && request.id === undefined) {
        return res.status(202).end()
      }
      if (request.id === undefined) return res.status(202).end()

      const response = await handleMcpRequest({
        request,
        userId: req.user.id,
        database,
        runToolCall,
        withUserTools,
      })
      res.json(response)
    } catch (error) {
      next(error)
    }
  })

  return router
}

export async function runMcpServerToolCall({
  userId,
  toolId,
  input,
  database = pool,
  requestId = null,
  execute = executeTool,
}) {
  const agentRunId = await assignAgentTask({
    agentId: 'execution',
    userId,
    input: { source: 'mcp', toolId, arguments: input },
    database,
  })

  let execution
  try {
    const tool = getTool(toolId)
    if (!tool) throw new Error(`Tool "${toolId}" is not registered.`)
    execution = await execute({
      toolId,
      userId,
      input,
      agentRunId,
      database,
      requestId,
      forceApproval: tool.requiresApproval,
    })
  } catch (error) {
    await completeAgentTask(agentRunId, {
      status: 'failed',
      error: { message: error.message, toolId },
      database,
    })
    throw error
  }

  if (execution.status === 'pending_approval') {
    await waitAgentTaskForApproval(agentRunId, database)
    return execution
  }

  const evaluation = evaluateToolResult(getTool(toolId), execution.result)
  if (!evaluation.accepted) {
    await completeAgentTask(agentRunId, {
      status: 'failed',
      error: { message: evaluation.reason, toolId, executionId: execution.executionId },
      database,
    })
    throw new Error(`The tool result was not verified: ${evaluation.reason}`)
  }

  await completeAgentTask(agentRunId, {
    status: 'completed',
    result: { status: 'verified', result: execution.result ?? null },
    database,
  })
  return execution
}

async function handleMcpRequest({ request, userId, database, runToolCall, withUserTools }) {
  if (request.jsonrpc !== '2.0') return jsonRpcError(request.id, -32600, 'Invalid JSON-RPC version.')

  if (request.method === 'initialize') {
    return jsonRpcResult(request.id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'Biz', version: '1.0.0' },
    })
  }

  if (request.method === 'tools/list') {
    const toolsById = new Map(listTools().map((tool) => [tool.id, tool]))
    const tools = EXPOSED_TOOL_IDS.flatMap((id) => {
      const tool = toolsById.get(id)
      if (!tool) return []
      const approvalNote = 'Requires approval in Biz Approvals.'
      return [{
        name: tool.id,
        description: tool.requiresApproval && !tool.description.toLowerCase().includes(approvalNote.toLowerCase())
          ? `${tool.description} ${approvalNote}`
          : tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
      }]
    })
    return jsonRpcResult(request.id, { tools })
  }

  if (request.method === 'tools/call') {
    const params = request.params
    const toolId = params?.name
    if (typeof toolId !== 'string' || !EXPOSED_TOOL_ID_SET.has(toolId)) {
      return toolCallError(request.id, 'Unknown or unavailable Biz tool.')
    }
    const input = params.arguments === undefined ? {} : params.arguments
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return toolCallError(request.id, 'Tool arguments must be a JSON object.')
    }
    if (!getTool(toolId)) return toolCallError(request.id, 'The requested Biz tool is not registered.')

    try {
      const execution = await withUserTools(
        { userId, database },
        () => runToolCall({ userId, toolId, input, database, requestId: request.id }),
      )
      if (execution?.status === 'pending_approval' && typeof execution.approvalId === 'string') {
        return jsonRpcResult(request.id, {
          content: [{
            type: 'text',
            text: 'Approval required in Biz Approvals. Open Approvals to approve it; nothing has been executed yet.',
          }],
          isError: false,
        })
      }
      if (!execution || execution.status !== 'completed') {
        return toolCallError(request.id, 'The tool did not return a confirmed completion.')
      }
      return jsonRpcResult(request.id, {
        content: [{ type: 'text', text: serializeMcpContent(execution.result) }],
        isError: false,
      })
    } catch (error) {
      return toolCallError(request.id, redactText(error.message || 'The tool call failed.'))
    }
  }

  return jsonRpcError(request.id, -32601, 'Method not found.')
}

function isAllowedMcpOrigin(origin) {
  if (origin === 'https://alphabiz.pages.dev' || origin === 'https://alphatekx-ai.pages.dev' || config.trustedOrigins.includes(origin)) return true
  try {
    const parsed = new URL(origin)
    return ['http:', 'https:'].includes(parsed.protocol) &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
  } catch {
    return false
  }
}

function isJsonRpcRequest(request) {
  return Boolean(
    request &&
    typeof request === 'object' &&
    !Array.isArray(request) &&
    request.jsonrpc === '2.0' &&
    typeof request.method === 'string' &&
    request.method.length > 0 &&
    (request.id === undefined || request.id === null || ['string', 'number'].includes(typeof request.id)),
  )
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function toolCallError(id, message) {
  return jsonRpcResult(id, {
    content: [{ type: 'text', text: redactText(message) }],
    isError: true,
  })
}

function serializeMcpContent(value) {
  let serialized
  try {
    serialized = JSON.stringify(redactMcpValue(value))
  } catch {
    throw new Error('The tool returned data that could not be safely serialized.')
  }
  if (typeof serialized !== 'string') throw new Error('The tool returned no serializable result.')
  return serialized
}

function redactMcpValue(value) {
  if (Array.isArray(value)) return value.map(redactMcpValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) ? '[REDACTED]' : redactMcpValue(item),
    ]))
  }
  return typeof value === 'string' ? redactText(value) : value
}

function redactText(value) {
  return SECRET_VALUE_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[REDACTED]'), String(value))
}
