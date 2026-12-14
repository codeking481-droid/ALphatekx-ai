import { randomUUID } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { authorizeMcpRunner } from './runner-pairings.js'
import { validateStdioServerConfig } from './stdio-config.js'
import { log } from '../observability/logger.js'

const RUNNER_PATH = /^\/api\/mcp\/runner\/([a-f0-9-]{36})$/i
const MAX_MESSAGE_BYTES = 1024 * 1024
const MAX_ACTIVE_REQUESTS = 4
const MAX_RUNNER_TIMEOUT_MS = 30_000
const MAX_TIMER_MS = 2_147_000_000
let activeGateway = null

export function attachMcpRunnerGateway(server, {
  authorize = authorizeMcpRunner,
  WebSocketServerClass = WebSocketServer,
  WebSocketClass = WebSocket,
  logger = log,
} = {}) {
  const connections = new Map()
  const webSocketServer = new WebSocketServerClass({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
  })

  const onUpgrade = (request, socket, head) => {
    let url
    try {
      url = new URL(request.url, 'http://localhost')
    } catch {
      return
    }
    const match = RUNNER_PATH.exec(url.pathname)
    if (!match) return
    socket.on('error', () => {})
    void authorizeUpgrade({ request, socket, head, pairingId: match[1] }).catch((error) => {
      logger('error', 'mcp.runner.upgrade_failed', {
        pairingId: match[1],
        message: error.message || 'MCP runner connection failed.',
      })
      rejectUpgrade(socket, 500, 'MCP runner connection failed')
    })
  }

  async function authorizeUpgrade({ request, socket, head, pairingId }) {
    const authorization = request.headers.authorization
    const token = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length)
      : ''
    if (request.headers.origin || !token) return rejectUpgrade(socket, 401, 'Unauthorized')
    const identity = await authorize({ pairingId, token })
    if (!identity) return rejectUpgrade(socket, 401, 'Unauthorized')
    webSocketServer.handleUpgrade(request, socket, head, (connection) => {
      const previous = connections.get(identity.pairingId)
      if (previous) closeConnection(previous, 'Runner reconnected')
      const active = { ...identity, connection, pending: new Map() }
      if (identity.expiresAt) {
        const expiresAt = new Date(identity.expiresAt).getTime()
        const remainingMs = expiresAt - Date.now()
        if (remainingMs <= 0) {
          connection.close(4001, 'MCP runner pairing expired')
          return
        }
        const expireConnection = () => {
          const timeRemaining = expiresAt - Date.now()
          if (timeRemaining <= 0) {
            closeConnection(active, 'MCP runner pairing expired')
            connection.close(4001, 'MCP runner pairing expired')
          } else {
            active.expirationTimer = setTimeout(expireConnection, Math.min(timeRemaining, MAX_TIMER_MS))
          }
        }
        active.expirationTimer = setTimeout(expireConnection, Math.min(remainingMs, MAX_TIMER_MS))
      }
      connections.set(identity.pairingId, active)
      connection.on('message', (data, isBinary) => handleMessage(active, data, isBinary))
      connection.on('close', () => closeConnection(active, 'MCP runner disconnected'))
      connection.on('error', () => closeConnection(active, 'MCP runner connection failed'))
      logger('info', 'mcp.runner.connected', {
        pairingId: identity.pairingId,
        userId: identity.userId,
        runnerName: identity.runnerName,
      })
    })
  }

  function handleMessage(active, data, isBinary) {
    if (isBinary || data.length > MAX_MESSAGE_BYTES) {
      active.connection.close(1009, 'Invalid MCP runner response')
      return
    }
    let message
    try {
      message = JSON.parse(data.toString('utf8'))
    } catch {
      active.connection.close(1007, 'Invalid MCP runner response')
      return
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
      typeof message.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(message.requestId)) {
      active.connection.close(1007, 'Invalid MCP runner response')
      return
    }
    const pending = active.pending.get(message.requestId)
    if (!pending) return
    if (Object.hasOwn(message, 'error')) {
      if (typeof message.error !== 'string' || message.error.length > 1000) {
        active.connection.close(1007, 'Invalid MCP runner response')
        return
      }
      pending.reject(new Error(message.error))
      return
    }
    if (!Object.hasOwn(message, 'result') || !message.result || typeof message.result !== 'object' ||
      Array.isArray(message.result) || Buffer.byteLength(JSON.stringify(message.result), 'utf8') > MAX_MESSAGE_BYTES) {
      active.connection.close(1007, 'Invalid MCP runner response')
      return
    }
    pending.resolve(message.result)
  }

  function closeConnection(active, reason) {
    if (connections.get(active.pairingId) === active) connections.delete(active.pairingId)
    if (active.expirationTimer) clearTimeout(active.expirationTimer)
    for (const [requestId, pending] of active.pending) {
      clearTimeout(pending.timeout)
      pending.signal?.removeEventListener('abort', pending.abort)
      pending.reject(new Error(`Local MCP server needs Paired Runner. ${reason}.`))
      active.pending.delete(requestId)
    }
  }

  const gateway = {
    async runRequest({ userId, serverName, command, args, env, method, toolName, toolArguments, signal }) {
      // Re-validate stored configs at relay time so servers saved before the
      // command allowlist existed cannot reach the paired laptop either.
      validateStdioServerConfig({ serverName, command, args, env })
      const active = [...connections.values()].find((item) => item.userId === userId &&
        item.connection.readyState === WebSocketClass.OPEN)
      if (!active) {
        throw new Error('Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.')
      }
      if (active.pending.size >= MAX_ACTIVE_REQUESTS) {
        throw new Error('The paired local MCP runner is busy. Try again when an active tool call finishes.')
      }
      const requestId = randomUUID()
      const message = {
        requestId,
        serverName,
        command,
        args,
        env,
        method,
        toolName,
        toolArguments,
      }
      if (Buffer.byteLength(JSON.stringify(message), 'utf8') > 256 * 1024) {
        throw new Error('Local MCP request exceeded the 256 KiB size limit.')
      }
      return new Promise((resolve, reject) => {
        let settled = false
        const finish = (callback, value) => {
          if (settled) return
          settled = true
          const pending = active.pending.get(requestId)
          if (pending) {
            clearTimeout(pending.timeout)
            pending.signal?.removeEventListener('abort', pending.abort)
            active.pending.delete(requestId)
          }
          callback(value)
        }
        const cancelRunnerRequest = () => {
          if (active.connection.readyState === WebSocketClass.OPEN) {
            try {
              active.connection.send(JSON.stringify({ cancelRequestId: requestId }), () => {})
            } catch {
              active.connection.terminate()
            }
          }
        }
        const abort = () => {
          cancelRunnerRequest()
          finish(reject, new Error('Local MCP request was cancelled before it completed.'))
        }
        const timeout = setTimeout(() => {
          cancelRunnerRequest()
          finish(reject, new Error(`Local MCP server "${serverName}" timed out after ${MAX_RUNNER_TIMEOUT_MS} ms.`))
        }, MAX_RUNNER_TIMEOUT_MS)
        active.pending.set(requestId, {
          resolve: (value) => finish(resolve, value),
          reject: (error) => finish(reject, error),
          timeout,
          signal,
          abort,
        })
        if (signal?.aborted) {
          abort()
          return
        }
        signal?.addEventListener('abort', abort, { once: true })
        try {
          active.connection.send(JSON.stringify(message), (error) => {
            if (error) finish(reject, new Error('The paired local MCP runner could not receive the request.'))
          })
        } catch {
          finish(reject, new Error('The paired local MCP runner could not receive the request.'))
        }
      })
    },
    getStatus(userId) {
      const active = [...connections.values()].find((item) => item.userId === userId &&
        item.connection.readyState === WebSocketClass.OPEN)
      return active
        ? { connected: true, runnerName: active.runnerName, pairingId: active.pairingId }
        : { connected: false, runnerName: null, pairingId: null }
    },
    disconnect(pairingId) {
      const active = connections.get(pairingId)
      if (!active) return false
      closeConnection(active, 'MCP runner pairing was revoked')
      active.connection.close(4001, 'Pairing revoked')
      return true
    },
    disconnectUser(userId) {
      for (const active of connections.values()) {
        if (active.userId === userId) {
          closeConnection(active, 'MCP runner pairing was replaced')
          active.connection.close(4001, 'Pairing replaced')
        }
      }
    },
    close() {
      server.off('upgrade', onUpgrade)
      for (const active of connections.values()) {
        closeConnection(active, 'MCP runner gateway stopped')
        active.connection.close(1001, 'MCP runner gateway stopped')
      }
      webSocketServer.close()
      if (activeGateway === gateway) activeGateway = null
    },
  }
  server.on('upgrade', onUpgrade)
  activeGateway = gateway
  return gateway
}

export function callMcpRunner(request) {
  if (!activeGateway) {
    throw new Error('Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.')
  }
  return activeGateway.runRequest(request)
}

export function getMcpRunnerStatus(userId) {
  return activeGateway?.getStatus(userId) || { connected: false, runnerName: null, pairingId: null }
}

function rejectUpgrade(socket, statusCode, statusText) {
  if (socket.destroyed) return
  socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}
