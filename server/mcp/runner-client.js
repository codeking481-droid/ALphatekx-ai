import { WebSocket } from 'ws'
import { runStdioMcpRequest } from './stdio-runtime.js'

const MAX_ACTIVE_REQUESTS = 4
const MAX_RUNNER_TIMEOUT_MS = 28_000
const MAX_MESSAGE_BYTES = 1024 * 1024

export async function connectMcpRunner({
  url,
  pairingId,
  token,
  WebSocketClass = WebSocket,
  runRequest = runStdioMcpRequest,
  logger = console,
} = {}) {
  if (typeof url !== 'string' || typeof pairingId !== 'string' || typeof token !== 'string' || token.length < 32) {
    throw new TypeError('A valid MCP runner URL and pairing credential are required.')
  }
  const socket = new WebSocketClass(url, {
    headers: { Authorization: `Bearer ${token}` },
    perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
  })
  const active = new Map()
  await waitForOpen(socket)

  socket.on('message', (data, isBinary) => {
    if (isBinary || data.length > 256 * 1024) {
      socket.close(1009, 'Invalid MCP request')
      return
    }
    let message
    try {
      message = JSON.parse(data.toString('utf8'))
    } catch {
      socket.close(1007, 'Invalid MCP request')
      return
    }
    if (message && typeof message === 'object' && !Array.isArray(message) &&
      typeof message.cancelRequestId === 'string' &&
      /^[a-f0-9-]{36}$/i.test(message.cancelRequestId) &&
      Object.keys(message).length === 1) {
      active.get(message.cancelRequestId)?.abort()
      return
    }
    if (!isValidRunnerRequest(message)) {
      socket.close(1007, 'Invalid MCP request')
      return
    }
    if (active.size >= MAX_ACTIVE_REQUESTS) {
      sendResult(socket, { requestId: message.requestId, error: 'The local MCP runner is busy.' })
      return
    }
    const controller = new AbortController()
    active.set(message.requestId, controller)
    void runRequest({
      serverName: message.serverName,
      command: message.command,
      args: message.args,
      env: message.env,
      method: message.method,
      toolName: message.toolName,
      toolArguments: message.toolArguments,
      timeoutMs: MAX_RUNNER_TIMEOUT_MS,
      signal: controller.signal,
    }).then((result) => {
      if (!controller.signal.aborted) sendResult(socket, { requestId: message.requestId, result })
    }).catch((error) => {
      if (!controller.signal.aborted) {
        sendResult(socket, {
          requestId: message.requestId,
          error: sanitizeRunnerError(error, message.env),
        })
      }
    }).finally(() => active.delete(message.requestId))
  })
  socket.on('close', () => {
    for (const controller of active.values()) controller.abort()
    active.clear()
  })
  socket.on('error', () => {
    logger.error('MCP runner connection failed.')
  })
  return {
    socket,
    pairingId,
    waitUntilClosed: () => socket.readyState === WebSocketClass.CLOSED
      ? Promise.resolve()
      : new Promise((resolve) => socket.once('close', resolve)),
    close: () => {
      for (const controller of active.values()) controller.abort()
      socket.close(1000, 'MCP runner stopped')
    },
  }
}

function isValidRunnerRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    typeof value.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.requestId)) return false
  const permitted = new Set([
    'requestId',
    'serverName',
    'command',
    'args',
    'env',
    'method',
    'toolName',
    'toolArguments',
  ])
  return Object.keys(value).every((key) => permitted.has(key)) &&
    typeof value.serverName === 'string' && Array.isArray(value.args) &&
    value.env && typeof value.env === 'object' && !Array.isArray(value.env) &&
    ['tools/list', 'tools/call'].includes(value.method) &&
    (value.method !== 'tools/call' ||
      typeof value.toolName === 'string' && value.toolArguments &&
      typeof value.toolArguments === 'object' && !Array.isArray(value.toolArguments))
}

function sendResult(socket, response) {
  if (socket.readyState !== WebSocket.OPEN) return
  const payload = JSON.stringify(response)
  const message = Buffer.byteLength(payload, 'utf8') <= MAX_MESSAGE_BYTES
    ? payload
    : JSON.stringify({
        requestId: response.requestId,
        error: 'Local MCP server response exceeded the 1 MiB size limit.',
      })
  try {
    socket.send(message)
  } catch {
    return
  }
}

function sanitizeRunnerError(error, env = {}) {
  let message = typeof error?.message === 'string' ? error.message : 'Local MCP request failed.'
  for (const value of Object.values(env)) {
    if (typeof value === 'string' && value) message = message.split(value).join('[REDACTED]')
  }
  return message.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]').slice(0, 1000)
}

function waitForOpen(socket) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.terminate()
      reject(new Error('Timed out connecting to the Biz MCP runner gateway.'))
    }, MAX_RUNNER_TIMEOUT_MS)
    socket.once('open', () => {
      clearTimeout(timeout)
      resolve()
    })
    socket.once('error', () => {
      clearTimeout(timeout)
      reject(new Error('Could not connect to the Biz MCP runner gateway. Check the API URL and network.'))
    })
    socket.once('close', () => {
      clearTimeout(timeout)
      reject(new Error('Biz closed the MCP runner connection before pairing completed.'))
    })
  })
}
