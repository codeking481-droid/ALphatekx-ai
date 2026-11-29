import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { validateComputerInput } from './safety.js'
import { verifyComputerAuthorization } from './authorization.js'

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024

export function createLocalComputerAgent({
  token,
  driver,
  publicKey = '',
  port = 3002,
  allowedOrigins = [
    'https://alphatekx-ai.pages.dev',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ],
  WebSocketServerClass = WebSocketServer,
}) {
  if (typeof token !== 'string' || token.length < 32) throw new TypeError('A 32-character local agent token is required.')
  if (!driver || typeof driver.execute !== 'function') throw new TypeError('A computer-control driver is required.')
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin))
  const server = new WebSocketServerClass({
    host: '127.0.0.1',
    port,
    maxPayload: MAX_PAYLOAD_BYTES,
    verifyClient: ({ origin }, done) => {
      done(Boolean(origin && allowed.has(safeOrigin(origin))), 403, 'Origin not allowed')
    },
  })
  const seenRequestIds = new Set()
  let actionQueue = Promise.resolve()

  server.on('connection', (socket) => {
    let authenticated = false
    let agentId = null
    const agentNonce = randomBytes(32).toString('base64url')
    socket.on('message', (raw) => {
      void handleMessage(raw, socket, {
        token,
        driver,
        publicKey,
        agentNonce,
        getAgentId: () => agentId,
        setAgentId: (value) => { agentId = value },
        isAuthenticated: () => authenticated,
        setAuthenticated: (value) => { authenticated = value },
        seenRequestIds,
        enqueue: (operation) => {
          actionQueue = actionQueue.then(operation, operation)
          return actionQueue
        },
      })
    })
  })

  return {
    server,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    }),
  }
}

async function handleMessage(raw, socket, context) {
  let message
  try {
    message = JSON.parse(raw.toString())
  } catch {
    send(socket, { type: 'error', error: 'Invalid computer-agent message.' })
    return
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    send(socket, { type: 'error', error: 'Invalid computer-agent message.' })
    return
  }
  if (message.type === 'authenticate') {
    const accepted = sameSecret(message.token, context.token) &&
      typeof message.agent_id === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(message.agent_id)
    context.setAgentId(accepted ? message.agent_id : null)
    context.setAuthenticated(accepted)
    send(socket, {
      type: 'authenticated',
      ok: accepted,
      ...(accepted ? { agent_nonce: context.agentNonce } : {}),
    })
    if (!accepted) socket.close(1008, 'Invalid pairing token')
    return
  }
  if (!context.isAuthenticated()) {
    send(socket, { type: 'error', error: 'Pair this browser with the local computer agent first.' })
    return
  }
  if (message.type !== 'command' || typeof message.id !== 'string' ||
    !/^[a-z0-9-]{1,80}$/i.test(message.id)) {
    send(socket, { type: 'error', error: 'Invalid computer-agent command.' })
    return
  }
  if (context.seenRequestIds.has(message.id)) {
    send(socket, { type: 'result', id: message.id, ok: false, error: 'Duplicate computer command was blocked.' })
    return
  }
  context.seenRequestIds.add(message.id)
  if (context.seenRequestIds.size > 2000) {
    const oldest = context.seenRequestIds.values().next().value
    context.seenRequestIds.delete(oldest)
  }
  const validationError = validateComputerInput(message.action, message.input || {})
  if (validationError) {
    send(socket, { type: 'result', id: message.id, ok: false, error: validationError })
    return
  }
  if (!['computer_screenshot', 'computer_list_windows'].includes(message.action) && !verifyComputerAuthorization({
    authorization: message.authorization,
    publicKey: context.publicKey,
    agentId: context.getAgentId(),
    agentNonce: context.agentNonce,
    commandId: message.id,
    toolId: message.action,
    input: message.input || {},
  })) {
    send(socket, {
      type: 'result',
      id: message.id,
      ok: false,
      error: 'A valid one-time approval from Biz is required before this computer action.',
    })
    return
  }
  try {
    const result = await context.enqueue(() => context.driver.execute(message.action, message.input || {}))
    send(socket, { type: 'result', id: message.id, ok: true, result })
  } catch (error) {
    send(socket, {
      type: 'result',
      id: message.id,
      ok: false,
      error: error.message || 'The local computer action failed.',
    })
  }
}

function sameSecret(candidate, expected) {
  if (typeof candidate !== 'string') return false
  const candidateBuffer = Buffer.from(candidate)
  const expectedBuffer = Buffer.from(expected)
  return candidateBuffer.length === expectedBuffer.length && timingSafeEqual(candidateBuffer, expectedBuffer)
}

function safeOrigin(origin) {
  try {
    return new URL(origin).origin
  } catch {
    return ''
  }
}

function send(socket, message) {
  if (socket.readyState === 1) socket.send(JSON.stringify(message))
}
