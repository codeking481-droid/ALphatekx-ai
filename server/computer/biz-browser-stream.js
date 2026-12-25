import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { log } from '../observability/logger.js'

const STREAM_PATH = '/api/computer/live'
const TOKEN_TTL_MS = 15 * 60_000
export const MAX_BIZ_BROWSER_FRAME_BYTES = 512 * 1024
export const MIN_FRAME_INTERVAL_MS = 40

export function getBizBrowserLiveFrameUrl(streamId, jobId) {
  const path = `/api/computer/live/${encodeURIComponent(streamId)}/frame`
  return jobId ? `${path}?jobId=${encodeURIComponent(jobId)}` : path
}

export function attachBizBrowserStreamServer(server, {
  secret,
  authorizeViewer,
  allowedOrigins = [],
} = {}) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new TypeError('Biz Browser live streaming requires a signing secret.')
  }
  if (typeof authorizeViewer !== 'function') {
    throw new TypeError('Biz Browser live streaming requires a viewer authorization function.')
  }

  const streams = new Map()
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_BIZ_BROWSER_FRAME_BYTES,
    perMessageDeflate: false,
  })

  const onUpgrade = (request, socket, head) => {
    let url
    try {
      url = new URL(request.url, 'http://localhost')
    } catch {
      return
    }
    const match = url.pathname.match(/^\/api\/computer\/live\/([a-f0-9-]{36})$/i)
    if (!match) return

    socket.on('error', () => {})
    void authorizeUpgrade({ request, socket, head, url, streamId: match[1] }).catch((error) => {
      log('error', 'computer.biz_browser_stream.upgrade_failed', {
        streamId: match[1],
        error: { name: error.name || 'Error', message: error.message || 'Stream upgrade failed.' },
      })
      rejectUpgrade(socket, 500, 'Live video service error')
    })
  }

  async function authorizeUpgrade({ request, socket, head, url, streamId }) {
    const role = url.searchParams.get('role')
    if (role === 'producer') {
      const authorization = request.headers.authorization
      const token = typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : null
      const identity = verifyPublisherToken(token, secret)
      if (!identity || identity.streamId !== streamId) return rejectUpgrade(socket, 401, 'Unauthorized')
      if (streams.has(streamId)) return rejectUpgrade(socket, 409, 'Stream already exists')
      return webSocketServer.handleUpgrade(request, socket, head, (connection) => {
        const stream = {
          id: streamId,
          userId: identity.userId,
          jobId: identity.jobId,
          producer: connection,
          viewers: new Set(),
          lastFrameAt: 0,
          latestFrame: null,
          pendingFrame: null,
          pendingFrameTimer: null,
        }
        streams.set(streamId, stream)
        log('info', 'computer.biz_browser_stream.producer_connected', {
          streamId,
          jobId: identity.jobId,
        })
        connection.on('message', (data, isBinary) => {
          if (!isBinary) {
            connection.close(1008, 'Only video frames are accepted')
            return
          }
          publishFrame(streamId, Buffer.isBuffer(data) ? data : Buffer.from(data))
        })
        connection.on('close', () => finishStream(stream))
        connection.on('error', () => finishStream(stream))
        sendJson(connection, { type: 'stream_started', viewer_count: 0 })
      })
    }

    if (role !== 'viewer' || !isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      return rejectUpgrade(socket, 403, 'Forbidden')
    }
    const stream = streams.get(streamId)
    if (!stream || stream.producer.readyState !== WebSocket.OPEN) {
      return rejectUpgrade(socket, 404, 'Live video stream not found')
    }
    if (url.searchParams.get('jobId') !== stream.jobId) {
      return rejectUpgrade(socket, 403, 'Chat job mismatch')
    }
    let userId
    try {
      userId = await authorizeViewer(request, stream.jobId)
    } catch (error) {
      log('error', 'computer.biz_browser_stream.viewer_authorization_failed', {
        error: { name: error.name || 'Error', message: error.message || 'Viewer authorization failed.' },
      })
      return rejectUpgrade(socket, 500, 'Authorization service unavailable')
    }
    if (!userId || userId !== stream.userId) return rejectUpgrade(socket, 403, 'Forbidden')

    webSocketServer.handleUpgrade(request, socket, head, (connection) => {
      stream.viewers.add(connection)
      log('info', 'computer.biz_browser_stream.viewer_connected', {
        streamId, jobId: stream.jobId, viewerCount: stream.viewers.size,
      })
      // Owner control channel (interrupt/redirect/takeover/approve): the
      // authenticated viewer sends small JSON control messages; they are
      // validated and forwarded to the producer in the worker, where the
      // agent loop consumes them. Frames never flow this direction.
      connection.on('message', (data, isBinary) => {
        if (isBinary || data.length > 4096) return
        let message
        try {
          message = JSON.parse(data.toString())
        } catch {
          return
        }
        const control = sanitizeControlMessage(message)
        if (!control) {
          log('warn', 'computer.biz_browser_stream.control_dropped', {
            streamId, jobId: stream.jobId, reason: 'invalid_control',
          })
          return
        }
        forwardControl(stream, control, 'viewer_websocket')
      })
      connection.on('close', () => {
        stream.viewers.delete(connection)
        publishViewerCount(stream)
      })
      connection.on('error', () => {
        stream.viewers.delete(connection)
        publishViewerCount(stream)
      })
      sendJson(connection, { type: 'stream_started', viewer_count: stream.viewers.size })
      // A viewer who joins after frames were published (fast recipe
      // replay, static page with no repaints) must see the current
      // page at once, not a black frame until the next repaint.
      if (stream.latestFrame && connection.readyState === WebSocket.OPEN) {
        connection.send(stream.latestFrame, { binary: true })
      }
      publishViewerCount(stream)
    })
  }

  // One forwarding road for viewer-WebSocket controls AND the HTTP
  // control fallback. The Pages function proxy does not deliver the
  // viewer WebSocket upgrade to this API (it lands on the HTTP status
  // route), so frames poll and socket controls queued forever —
  // Apply edits / Approve / Reject never reached the worker and the
  // approval timed out (EX-13 live proof 2026-12-24, 3/3). Critical
  // controls therefore also travel over plain HTTP with an ack.
  function forwardControl(stream, control, via) {
    if (!stream || stream.producer.readyState !== WebSocket.OPEN) {
      log('warn', 'computer.biz_browser_stream.control_dropped', {
        streamId: stream?.id || null, jobId: stream?.jobId || null,
        action: control?.action || null, via, reason: 'producer_not_open',
      })
      return false
    }
    stream.producer.send(JSON.stringify(control))
    log('info', 'computer.biz_browser_stream.control_forwarded', {
      streamId: stream.id, jobId: stream.jobId, action: control.action, via,
    })
    return true
  }

  function publishFrame(streamId, frame) {
    const stream = streams.get(streamId)
    if (!stream || !Buffer.isBuffer(frame) || frame.length === 0 || frame.length > MAX_BIZ_BROWSER_FRAME_BYTES) return false
    const now = Date.now()
    const waitMs = MIN_FRAME_INTERVAL_MS - (now - stream.lastFrameAt)
    if (waitMs > 0) {
      // Latest-frame coalescing: never drop the final position of a
      // scroll (that read as a jump/shake); keep only the newest
      // frame and flush it on the next pacing tick.
      stream.pendingFrame = Buffer.from(frame)
      if (!stream.pendingFrameTimer) {
        stream.pendingFrameTimer = setTimeout(() => {
          stream.pendingFrameTimer = null
          const pending = stream.pendingFrame
          stream.pendingFrame = null
          if (pending && streams.get(streamId) === stream) publishFrame(streamId, pending)
        }, waitMs)
        stream.pendingFrameTimer.unref?.()
      }
      return true
    }
    stream.lastFrameAt = now
    stream.latestFrame = Buffer.from(frame)
    for (const viewer of stream.viewers) {
      if (viewer.readyState === WebSocket.OPEN && viewer.bufferedAmount <= MAX_BIZ_BROWSER_FRAME_BYTES) {
        viewer.send(frame, { binary: true })
      }
    }
    return true
  }

  function finishStream(stream) {
    if (streams.get(stream.id) !== stream) return
    clearTimeout(stream.pendingFrameTimer)
    stream.pendingFrame = null
    streams.delete(stream.id)
    for (const viewer of stream.viewers) {
      sendJson(viewer, { type: 'stream_ended' })
      viewer.close(1000, 'Live video ended')
    }
    stream.viewers.clear()
  }

  server.on('upgrade', onUpgrade)
  return {
    publishFrame,
    close() {
      server.off('upgrade', onUpgrade)
      for (const stream of streams.values()) finishStream(stream)
      webSocketServer.close()
    },
    getViewerCount(streamId) {
      return streams.get(streamId)?.viewers.size || 0
    },
    getFrame(streamId) {
      const stream = streams.get(streamId)
      return stream
        ? { frame: stream.latestFrame, jobId: stream.jobId, userId: stream.userId, timestamp: stream.lastFrameAt }
        : null
    },
    getActiveStreamCount() {
      return streams.size
    },
    sendControl(streamId, control) {
      const stream = streams.get(streamId)
      if (!stream) return false
      return forwardControl(stream, control, 'http_fallback')
    },
  }
}

export async function createBizBrowserFramePublisher({
  userId,
  jobId,
  secret,
  streamId = randomUUID(),
  apiUrl = 'http://127.0.0.1:3001',
  signal,
  WebSocketClass = WebSocket,
  connectTimeoutMs = 5_000,
} = {}) {
  if (typeof userId !== 'string' || !userId || typeof jobId !== 'string' || !jobId) {
    throw new Error('Biz Browser live video requires an authenticated chat job.')
  }
  const expiresAt = Date.now() + TOKEN_TTL_MS
  const token = signPublisherToken({ streamId, userId, jobId, expiresAt }, secret)
  const url = new URL(`${STREAM_PATH}/${streamId}`, apiUrl)
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:'
  url.searchParams.set('role', 'producer')
  let socket = null
  let closed = false
  let lastFrameAt = 0
  let pendingFrame = null
  let pendingFrameTimer = null
  let reconnectTimer = null
  let connectTimeout = null
  let retryDelay = 250
  let connecting = false
  const statusListeners = new Set()
  const errorListeners = new Set()
  const controlListeners = new Set()
  let connected = false
  let lastConnectionError = null
  const notifyStatus = (nextConnected) => {
    if (connected === nextConnected) return
    connected = nextConnected
    for (const listener of statusListeners) listener(connected)
  }
  const notifyError = (error) => {
    const reason = error instanceof Error ? error.message : String(error || 'Unknown WebSocket error.')
    lastConnectionError = `Could not connect the Biz Browser producer to ${url.origin}${url.pathname}: ${reason}`
    log('warn', 'computer.biz_browser_stream.producer_connection_failed', {
      streamId,
      jobId,
      endpoint: `${url.origin}${url.pathname}`,
      error: { name: error?.name || 'Error', message: reason },
    })
    for (const listener of errorListeners) listener(lastConnectionError)
  }
  const scheduleReconnect = (candidate) => {
    clearTimeout(connectTimeout)
    if (socket === candidate) socket = null
    connecting = false
    notifyStatus(false)
    if (closed || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, retryDelay)
    retryDelay = Math.min(5_000, retryDelay * 2)
    reconnectTimer.unref?.()
  }
  const connect = () => {
    if (closed || connecting || socket?.readyState === WebSocket.OPEN) return
    connecting = true
    const candidate = new WebSocketClass(url, {
      perMessageDeflate: false,
      headers: { authorization: `Bearer ${token}` },
    })
    socket = candidate
    connectTimeout = setTimeout(() => {
      if (candidate.readyState !== WebSocket.OPEN) candidate.terminate()
    }, connectTimeoutMs)
    connectTimeout.unref?.()
    candidate.once('open', () => {
      clearTimeout(connectTimeout)
      connecting = false
      retryDelay = 250
      lastConnectionError = null
      notifyStatus(true)
    })
    candidate.on('message', (data, isBinary) => {
      if (isBinary || data.length > 4096) return
      let message
      try {
        message = JSON.parse(data.toString())
      } catch {
        return
      }
      if (message?.type !== 'control') return
      log('info', 'computer.biz_browser_stream.control_received', {
        streamId, jobId, action: message.action || null,
      })
      for (const listener of controlListeners) {
        try { listener(message) } catch { /* control listener errors never kill the stream */ }
      }
    })
    candidate.once('error', (error) => {
      notifyError(error)
      if (candidate.readyState !== WebSocket.OPEN) candidate.terminate()
    })
    candidate.once('close', () => scheduleReconnect(candidate))
  }
  const abort = () => publisher.close()
  const publisher = {
    streamId,
    get connected() {
      return connected
    },
    get lastConnectionError() {
      return lastConnectionError
    },
    onStatus(listener) {
      statusListeners.add(listener)
      listener(connected)
      return () => statusListeners.delete(listener)
    },
    onError(listener) {
      errorListeners.add(listener)
      if (lastConnectionError) listener(lastConnectionError)
      return () => errorListeners.delete(listener)
    },
    onControl(listener) {
      controlListeners.add(listener)
      return () => controlListeners.delete(listener)
    },
    sendFrame(frame) {
      if (closed || !socket || socket.readyState !== WebSocket.OPEN || !Buffer.isBuffer(frame) ||
        frame.length === 0 || frame.length > MAX_BIZ_BROWSER_FRAME_BYTES) {
        return false
      }
      const now = Date.now()
      const waitMs = MIN_FRAME_INTERVAL_MS - (now - lastFrameAt)
      if (waitMs > 0 || socket.bufferedAmount > MAX_BIZ_BROWSER_FRAME_BYTES) {
        pendingFrame = Buffer.from(frame)
        if (!pendingFrameTimer) {
          pendingFrameTimer = setTimeout(() => {
            pendingFrameTimer = null
            const pending = pendingFrame
            pendingFrame = null
            if (pending) publisher.sendFrame(pending)
          }, Math.max(waitMs, 16))
          pendingFrameTimer.unref?.()
        }
        return true
      }
      lastFrameAt = now
      socket.send(frame, { binary: true })
      return true
    },
    close() {
      if (closed) return
      closed = true
      clearTimeout(reconnectTimer)
      clearTimeout(pendingFrameTimer)
      pendingFrame = null
      clearTimeout(connectTimeout)
      signal?.removeEventListener('abort', abort)
      notifyStatus(false)
      statusListeners.clear()
      errorListeners.clear()
      controlListeners.clear()
      socket?.close(1000, 'Biz Browser finished')
    },
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  else connect()
  return publisher
}

const CONTROL_ACTIONS = new Set([
  'stop', 'redirect', 'takeover', 'handback', 'approve', 'reject', 'edit_form_values',
  'takeover_click', 'takeover_type', 'takeover_key', 'takeover_scroll', 'takeover_drag',
])
const CONTROL_KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Control+A', 'Meta+A'])

export function sanitizeControlMessage(message) {
  if (!message || message.type !== 'control' || !CONTROL_ACTIONS.has(message.action)) return null
  const control = { type: 'control', action: message.action }
  if (message.action === 'redirect') {
    if (typeof message.text !== 'string' || !message.text.trim()) return null
    control.text = message.text.slice(0, 500)
  }
  if (message.action === 'takeover_type') {
    // Space-only typing is real typing; never drop it.
    if (typeof message.text !== 'string' || message.text.length === 0) return null
    control.text = message.text.slice(0, 500)
  }
  if (message.action === 'takeover_click') {
    const x = Number(message.x)
    const y = Number(message.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    control.x = Math.min(1, Math.max(0, x))
    control.y = Math.min(1, Math.max(0, y))
  }
  if (message.action === 'takeover_key') {
    if (!CONTROL_KEYS.has(message.key)) return null
    control.key = message.key
  }
  if (message.action === 'takeover_scroll') {
    const dx = Number(message.dx); const dy = Number(message.dy)
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return null
    control.dx = Math.max(-2000, Math.min(2000, dx))
    control.dy = Math.max(-2000, Math.min(2000, dy))
    control.x = Math.min(1, Math.max(0, Number(message.x) || 0.5))
    control.y = Math.min(1, Math.max(0, Number(message.y) || 0.5))
  }
  if (message.action === 'approve' || message.action === 'reject' ||
      message.action === 'edit_form_values') {
    // Hash-bound decisions: a tap for pre-edit values cannot decide
    // the edited re-pause.
    if (typeof message.payloadHash === 'string' && /^[a-f0-9]{64}$/.test(message.payloadHash)) {
      control.payloadHash = message.payloadHash
    }
  }
  if (message.action === 'edit_form_values') {
    if (!message.values || typeof message.values !== 'object' || Array.isArray(message.values)) return null
    const values = {}
    for (const [key, value] of Object.entries(message.values).slice(0, 60)) {
      if (!/^[A-Za-z0-9 _.:-]{1,120}$/.test(key) || typeof value !== 'string') continue
      values[key] = value.slice(0, 2000)
    }
    if (!Object.keys(values).length) return null
    control.values = values
  }
  if (message.action === 'takeover_drag') {
    const vals = [message.fromX, message.fromY, message.toX, message.toY].map(Number)
    if (!vals.every(Number.isFinite)) return null
    ;[control.fromX, control.fromY, control.toX, control.toY] = vals.map((v) => Math.min(1, Math.max(0, v)))
  }
  return control
}

function signPublisherToken(payload, secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new TypeError('Biz Browser live video requires a signing secret.')
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

function verifyPublisherToken(token, secret) {
  if (typeof token !== 'string' || token.length > 2048) return null
  const [encoded, suppliedSignature, ...extra] = token.split('.')
  if (!encoded || !suppliedSignature || extra.length) return null
  const expectedSignature = createHmac('sha256', secret).update(encoded).digest()
  let receivedSignature
  try {
    receivedSignature = Buffer.from(suppliedSignature, 'base64url')
  } catch {
    return null
  }
  if (expectedSignature.length !== receivedSignature.length ||
    !timingSafeEqual(expectedSignature, receivedSignature)) return null
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (typeof payload.streamId !== 'string' || typeof payload.userId !== 'string' ||
      typeof payload.jobId !== 'string' || !Number.isSafeInteger(payload.expiresAt) ||
      payload.expiresAt <= Date.now()) return null
    return payload
  } catch {
    return null
  }
}

function isAllowedOrigin(origin, allowedOrigins) {
  return typeof origin === 'string' && allowedOrigins.includes(origin)
}

function publishViewerCount(stream) {
  const payload = JSON.stringify({ type: 'viewer_count', viewer_count: stream.viewers.size })
  if (stream.producer.readyState === WebSocket.OPEN) stream.producer.send(payload)
  for (const viewer of stream.viewers) {
    if (viewer.readyState === WebSocket.OPEN) viewer.send(payload)
  }
}

function sendJson(socket, value) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value))
}

function rejectUpgrade(socket, status, message) {
  if (socket.destroyed) return
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`)
  socket.destroy()
}
