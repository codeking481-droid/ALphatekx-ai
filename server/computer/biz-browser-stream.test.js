import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import {
  attachBizBrowserStreamServer,
  createBizBrowserFramePublisher,
} from './biz-browser-stream.js'

const secret = 'live-video-test-secret-that-is-long-enough'

test('authenticated Biz Browser WebSocket viewers receive live binary frames', async () => {
  const server = createServer()
  const streamServer = attachBizBrowserStreamServer(server, {
    secret,
    allowedOrigins: ['https://biz.test'],
    authorizeViewer: async (request, jobId) => {
      assert.equal(request.headers.cookie, 'biz_session=valid')
      return jobId === 'job-1' ? 'user-1' : null
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const apiUrl = `http://127.0.0.1:${address.port}`
  let publisher
  let viewer
  const expectedStreamId = '123e4567-e89b-42d3-a456-426614174000'

  try {
    publisher = await createBizBrowserFramePublisher({
      userId: 'user-1',
      jobId: 'job-1',
      secret,
      streamId: expectedStreamId,
      apiUrl,
    })
    assert.equal(publisher.streamId, expectedStreamId)
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        clearInterval(check)
        reject(new Error('Timed out waiting for the producer connection.'))
      }, 2_000)
      const check = setInterval(() => {
        if (!publisher.connected) return
        clearTimeout(deadline)
        clearInterval(check)
        resolve()
      }, 10)
    })
    const missingJobUrl = new URL(`/api/computer/live/${publisher.streamId}?role=viewer`, apiUrl)
    missingJobUrl.protocol = 'ws:'
    const missingJobViewer = new WebSocket(missingJobUrl, {
      origin: 'https://biz.test',
      headers: { cookie: 'biz_session=valid' },
    })
    missingJobViewer.on('error', () => {})
    const missingJobStatus = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for the missing-job rejection.')), 2_000)
      missingJobViewer.once('unexpected-response', (_request, response) => {
        clearTimeout(timeout)
        response.resume()
        resolve(response.statusCode)
      })
    })
    assert.equal(missingJobStatus, 403)

    const viewerUrl = new URL(`/api/computer/live/${publisher.streamId}?role=viewer&jobId=job-1`, apiUrl)
    viewerUrl.protocol = 'ws:'
    viewer = new WebSocket(viewerUrl, {
      origin: 'https://biz.test',
      headers: { cookie: 'biz_session=valid' },
    })
    const frameReceived = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for a live frame.')), 2_000)
      viewer.on('message', (data, isBinary) => {
        if (!isBinary) return
        clearTimeout(timeout)
        resolve(data)
      })
    })
    await once(viewer, 'open')

    const expectedFrame = Buffer.from([0xff, 0xd8, 0x10, 0x20, 0xff, 0xd9])
    assert.equal(publisher.sendFrame(expectedFrame), true)
    assert.deepEqual(await frameReceived, expectedFrame)
    assert.equal(streamServer.getViewerCount(publisher.streamId), 1)
    assert.equal(streamServer.getActiveStreamCount(), 1)
    const polledFrame = streamServer.getFrame(publisher.streamId)
    assert.deepEqual(polledFrame.frame, expectedFrame)
    assert.equal(polledFrame.jobId, 'job-1')
    assert.ok(polledFrame.timestamp > 0)
  } finally {
    publisher?.close()
    viewer?.close()
    streamServer.close()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('Biz Browser publisher exposes its producer endpoint when the API connection fails', async () => {
  class FailedWebSocket extends EventEmitter {
    constructor(url) {
      super()
      this.url = url
      this.readyState = WebSocket.CONNECTING
      setImmediate(() => this.emit('error', Object.assign(
        new Error('connect ECONNREFUSED 127.0.0.1:3001'),
        { code: 'ECONNREFUSED' },
      )))
    }

    terminate() {
      this.readyState = WebSocket.CLOSED
      queueMicrotask(() => this.emit('close', 1006, Buffer.alloc(0)))
    }

    close() {
      this.readyState = WebSocket.CLOSED
      this.emit('close', 1000, Buffer.alloc(0))
    }
  }
  const publisher = await createBizBrowserFramePublisher({
    userId: 'user-1',
    jobId: 'job-1',
    secret,
    streamId: '123e4567-e89b-42d3-a456-426614174001',
    apiUrl: 'http://127.0.0.1:3001',
    WebSocketClass: FailedWebSocket,
  })
  const connectionError = new Promise((resolve) => publisher.onError(resolve))

  try {
    const message = await connectionError
    assert.match(message, /Could not connect the Biz Browser producer to ws:\/\/127\.0\.0\.1:3001\/api\/computer\/live\//)
    assert.match(message, /ECONNREFUSED/)
    assert.equal(publisher.connected, false)
  } finally {
    publisher.close()
  }
})

// Slice A: a viewer joining after frames were published (fast recipe
// replay / static page) immediately receives the latest frame instead
// of a black frame that later flickers into the fallback overlay.
test('late-joining viewer immediately receives the latest frame', async () => {
  const server = createServer()
  const streamServer = attachBizBrowserStreamServer(server, {
    secret,
    allowedOrigins: ['https://biz.test'],
    authorizeViewer: async () => 'user-1',
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const apiUrl = `http://127.0.0.1:${server.address().port}`
  let publisher
  let viewer
  try {
    publisher = await createBizBrowserFramePublisher({
      userId: 'user-1', jobId: 'job-1', secret,
      streamId: '123e4567-e89b-42d3-a456-426614174002', apiUrl,
    })
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (publisher.connected) { clearInterval(check); resolve() }
      }, 10)
    })
    // Frame published BEFORE any viewer joins; page then goes static.
    const frame = Buffer.from([0xff, 0xd8, 0x42, 0xff, 0xd9])
    publisher.sendFrame(frame)
    await new Promise((resolve) => setTimeout(resolve, 150))

    const viewerUrl = new URL(`/api/computer/live/${publisher.streamId}?role=viewer&jobId=job-1`, apiUrl)
    viewerUrl.protocol = 'ws:'
    viewer = new WebSocket(viewerUrl, {
      origin: 'https://biz.test',
      headers: { cookie: 'biz_session=valid' },
    })
    const received = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('late viewer got no frame')), 2_000)
      viewer.on('message', (data, isBinary) => {
        if (!isBinary) return
        clearTimeout(timeout)
        resolve(data)
      })
    })
    assert.deepEqual(received, frame)
  } finally {
    publisher?.close()
    viewer?.close()
    streamServer.close()
    await new Promise((resolve) => server.close(resolve))
  }
})

// EX-13 live proof 2026-12-24: viewer WebSocket upgrade never arrived
// through the Pages proxy, so Apply edits queued in the page and the
// approval timed out 3/3. Critical controls must also be deliverable
// over HTTP (sendControl) and viewer-socket controls must forward.
test('edit_form_values forwards via viewer socket and HTTP sendControl', async () => {
  const server = createServer()
  const streamServer = attachBizBrowserStreamServer(server, {
    secret,
    allowedOrigins: ['https://biz.test'],
    authorizeViewer: async () => 'user-1',
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const apiUrl = `http://127.0.0.1:${server.address().port}`
  let publisher
  let viewer
  try {
    publisher = await createBizBrowserFramePublisher({
      userId: 'user-1', jobId: 'job-1', secret,
      streamId: '123e4567-e89b-42d3-a456-426614174003', apiUrl,
    })
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (publisher.connected) { clearInterval(check); resolve() }
      }, 10)
    })
    const received = []
    publisher.onControl((message) => received.push(message))
    const hash = 'a'.repeat(64)
    // HTTP fallback road (what the card uses when the socket is dead).
    assert.equal(streamServer.sendControl(publisher.streamId, {
      type: 'control', action: 'edit_form_values',
      values: { 'field-6': 'Call me when you arrive.' }, payloadHash: hash,
    }), true)
    assert.equal(streamServer.sendControl('123e4567-e89b-42d3-a456-426614174099', {
      type: 'control', action: 'reject', payloadHash: hash,
    }), false, 'unknown stream is an honest not-delivered')
    // Viewer socket road.
    const viewerUrl = new URL(`/api/computer/live/${publisher.streamId}?role=viewer&jobId=job-1`, apiUrl)
    viewerUrl.protocol = 'ws:'
    viewer = new WebSocket(viewerUrl, {
      origin: 'https://biz.test',
      headers: { cookie: 'biz_session=valid' },
    })
    await once(viewer, 'open')
    viewer.send(JSON.stringify({
      type: 'control', action: 'reject', payloadHash: hash,
    }))
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('controls not forwarded')), 2_000)
      const check = setInterval(() => {
        if (received.length >= 2) {
          clearTimeout(deadline); clearInterval(check); resolve()
        }
      }, 10)
    })
    assert.equal(received[0].action, 'edit_form_values')
    assert.equal(received[0].values['field-6'], 'Call me when you arrive.')
    assert.equal(received[1].action, 'reject')
  } finally {
    publisher?.close()
    viewer?.close()
    streamServer.close()
    await new Promise((resolve) => server.close(resolve))
  }
})
