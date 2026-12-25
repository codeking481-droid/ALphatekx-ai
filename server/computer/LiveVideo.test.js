import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { api } from '../../src/api/client.js'
import LiveVideo, {
  BizBrowserPreview,
  BizBrowserScreenshot,
  fetchBizBrowserFrame,
  getLiveVideoNoFrameError,
  getLiveVideoUrl,
  LIVE_VIDEO_FRAME_TIMEOUT_MS,
  mergeBizBrowserProgress,
} from '../../src/components/chat/LiveVideo.js'

test('LiveVideo renders a canvas stream surface instead of a static image by default', () => {
  const markup = renderToStaticMarkup(React.createElement(LiveVideo, {
    streamId: 'stream-1',
    jobId: 'job-1',
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
    steps: ['Opened browser'],
  }))

  assert.match(markup, /aria-label="Biz Computer live video"/)
  assert.equal((markup.match(/<canvas\b/g) || []).length, 2, 'double-buffered canvases, one visible surface')
  assert.doesNotMatch(markup, /<img\b/)
  assert.match(markup, /Biz Computer/)
  assert.match(markup, /Biz is opening your page/)
  assert.match(markup, /Opened browser/)
})

test('BizBrowserPreview shows the captured screenshot without a live stream', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
    steps: ['Opened Dreamina AI'],
  }))

  assert.match(markup, /aria-label="Biz Computer screenshot"/)
  assert.match(markup, /src="data:image\/jpeg;base64,abc"/)
  assert.match(markup, /Opened Dreamina AI/)
  assert.doesNotMatch(markup, /<canvas\b|Connecting Live Video|Live video unavailable/)
})

test('BizBrowserPreview exposes the publisher failure reason with the screenshot fallback', () => {
  const reason = 'The worker could not connect to the API live-video service.'
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    liveStreamUnavailable: true,
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
    connectionError: reason,
  }))

  assert.match(markup, /Live video unavailable: The worker could not connect to the API live-video service\./)
})

test('BizBrowserPreview renders live video for an open stream', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: 'stream-1',
    jobId: 'job-1',
    streamOpen: true,
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
  }))

  assert.match(markup, /aria-label="Biz Computer live video"/)
  assert.equal((markup.match(/<canvas\b/g) || []).length, 2, 'double-buffered canvases, one visible surface')
  assert.doesNotMatch(markup, /aria-label="Biz Computer screenshot"/)
})

test('Biz Browser stream metadata flows from progress into the Chat viewer', async () => {
  const progress = mergeBizBrowserProgress(null, {
    stage: 'biz_browser',
    streamId: 'stream-123',
    jobId: 'job-456',
    liveFrameUrl: '/api/computer/live/stream-123/frame?jobId=job-456',
    screenshot: 'data:image/jpeg;base64,abc',
  })
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: progress.streamId,
    jobId: progress.jobId,
    liveFrameUrl: progress.liveFrameUrl,
    fallbackScreenshot: progress.screenshot,
  }))
  let frameRequest
  await fetchBizBrowserFrame(progress.streamId, (...args) => {
    frameRequest = args
    return null
  }, progress.liveFrameUrl, progress.jobId)

  assert.match(markup, /aria-label="Biz Computer live video"/)
  assert.deepEqual(frameRequest, [
    'stream-123',
    undefined,
    '/api/computer/live/stream-123/frame?jobId=job-456',
    'job-456',
    null,
    null,
  ])
})

test('LiveVideo WebSocket viewer includes the job ID and missing IDs are explicit', () => {
  const viewerUrl = new URL(getLiveVideoUrl(
    '123e4567-e89b-42d3-a456-426614174000',
    '123e4567-e89b-42d3-a456-426614174001',
    'https://biz.test',
  ))
  const missingJobMarkup = renderToStaticMarkup(React.createElement(LiveVideo, {
    streamId: '123e4567-e89b-42d3-a456-426614174000',
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
  }))

  assert.equal(viewerUrl.protocol, 'wss:')
  assert.equal(viewerUrl.searchParams.get('role'), 'viewer')
  assert.equal(viewerUrl.searchParams.get('jobId'), '123e4567-e89b-42d3-a456-426614174001')
  assert.match(missingJobMarkup, /Missing jobId; the viewer cannot be authenticated to this chat job\./)
  assert.throws(() => getLiveVideoUrl('stream-1', null, 'https://biz.test'), /Missing jobId/)
})

test('LiveVideo reports the exact stream endpoints after two seconds without frames', () => {
  assert.equal(LIVE_VIDEO_FRAME_TIMEOUT_MS, 2_000)
  assert.equal(
    getLiveVideoNoFrameError('stream-1', 'job-1'),
    'No video frames arrived from /api/computer/live/stream-1 within 2 seconds; polling /api/computer/live/stream-1/frame?jobId=job-1.',
  )
})

test('BizBrowserPreview replaces an ended stream with its screenshot', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: 'stream-1',
    streamOpen: false,
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
  }))

  assert.match(markup, /aria-label="Biz Computer screenshot"/)
  assert.doesNotMatch(markup, /<canvas\b/)
})

test('BizBrowserScreenshot renders the persisted final screenshot', () => {
  const screenshot = 'data:image/jpeg;base64,/9j/2Q=='
  const markup = renderToStaticMarkup(React.createElement(BizBrowserScreenshot, { screenshot, pageUrl: 'https://en.wikipedia.org/wiki/Python', pageTitle: 'Python' }))

  assert.match(markup, /src="data:image\/jpeg;base64,\/9j\/2Q=="/)
  assert.match(markup, /alt="Screenshot of Biz Computer"/)
  assert.match(markup, /Python/)
  assert.match(markup, /en\.wikipedia\.org\/wiki\/Python/)
})

test('LiveVideo polling fetches private JPEG frames without caching', async () => {
  let request
  const expectedFrame = new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
  const frame = await api.computer.liveFrame('stream-1', async (...args) => {
    request = args
    return { status: 200, ok: true, blob: async () => expectedFrame }
  }, '/api/computer/live/stream-1/frame?jobId=job-1', 'job-1')

  assert.equal(request[0], '/api/computer/live/stream-1/frame?jobId=job-1')
  assert.equal(request[1].credentials, 'include')
  assert.equal(request[1].cache, 'no-store')
  assert.equal(request[1].headers.accept, 'image/jpeg')
  assert.equal(frame, expectedFrame)
})

test('LiveVideo polling waits for frames while a stream is connecting', async () => {
  const frame = await fetchBizBrowserFrame('stream-1', async (streamId) => {
    assert.equal(streamId, 'stream-1')
    return null
  })

  assert.equal(frame, null)
})

test('LiveVideo polling distinguishes an active-but-empty stream from a missing stream', async () => {
  const notStarted = await api.computer.liveFrame('stream-1', async () => ({
    status: 204,
    ok: false,
  }))
  await assert.rejects(api.computer.liveFrame('stream-1', async () => ({
    status: 404,
    ok: false,
    text: async () => JSON.stringify({
      error: 'No active producer stream at /api/computer/live/stream-1.',
    }),
  })), /No active producer stream at \/api\/computer\/live\/stream-1/)
  await assert.rejects(api.computer.liveFrame('stream-2', async () => ({
    status: 503,
    ok: false,
    text: async () => 'API stream endpoint is not attached.',
  })), /API stream endpoint is not attached/)

  assert.equal(notStarted, null)
})

// EX-48: exactly ONE Chrome-like live view — one tab (hostname), one
// address bar carrying the full current URL, one canvas, LIVE state
// badge, and no screenshot fallback competing beside it.
test('one Chrome live view renders exactly one tab, address bar and URL', () => {
  const currentUrl = 'https://www.youtube.com/results?search_query=alphatekx'
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: 'stream-1',
    jobId: 'job-1',
    streamOpen: true,
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
    currentUrl,
    steps: ['Searching YouTube'],
  }))

  const count = (pattern) => (markup.match(pattern) || []).length
  assert.equal(count(/aria-label="Biz Computer Live Video"/g), 1, 'exactly one live view')
  assert.equal(count(/<canvas\b/g), 2, 'double-buffered canvases behind one live view')
  assert.equal(count(/aria-label="Biz Computer screenshot"/g), 0, 'no screenshot fallback beside the live view')
  assert.equal(count(/<img\b/g), 0)
  // Tab strip shows the hostname; address bar shows the full URL.
  assert.match(markup, />www\.youtube\.com</)
  assert.match(markup, /🔒 https:\/\/www\.youtube\.com\/results\?search_query=alphatekx/)
  assert.match(markup, /Connecting|LIVE/)
})

// EX-49: after success the preview must not leave a blank box — with
// no screenshot and no error it renders nothing at all.
test('BizBrowserPreview renders nothing when there is no screenshot or error', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamOpen: false,
    fallbackScreenshot: null,
    connectionError: null,
  }))
  assert.equal(markup, '')
})

// Slice A (owner: shaking overlay while searching): nothing may cover
// the browser frame — no caption pill, no dimmed fallback overlay, no
// ended badge inside the frame. Status lives below the frame.
test('live view has no overlay covering the browser frame', () => {
  const markup = renderToStaticMarkup(React.createElement(LiveVideo, {
    streamId: 'stream-1',
    jobId: 'job-1',
    currentUrl: 'https://www.youtube.com/results?search_query=mr+beast',
    currentAction: 'Typing "mr beast" into Search',
    steps: ['Opening youtube.com'],
    agentState: 'agent',
  }))
  assert.doesNotMatch(markup, /biz-live-caption/)
  assert.doesNotMatch(markup, /bg-black\/80|bg-black\/75|opacity-60/)
  assert.doesNotMatch(markup, /absolute bottom-2/)
  // Double-buffered canvases, fixed 1280x800 internal size (never resized).
  assert.match(markup, /<canvas[^>]*width="1280"[^>]*height="800"/)
  assert.equal((markup.match(/<canvas\b/g) || []).length, 2)
  // Status bar below the frame carries the current action.
  assert.match(markup, /biz-live-status/)
  assert.match(markup, /Typing &quot;mr beast&quot; into Search/)
  assert.ok(markup.indexOf('biz-live-frame') < markup.indexOf('biz-live-status'),
    'status bar is below the frame, not over it')
})

test('fitFrameRect contain-fits frames into the fixed canvas', async () => {
  const { fitFrameRect, LIVE_VIDEO_STALE_MS } = await import('../../src/components/chat/LiveVideo.js')
  assert.deepEqual(fitFrameRect(1280, 800, 1280, 800), { x: 0, y: 0, width: 1280, height: 800 })
  assert.deepEqual(fitFrameRect(1280, 800, 640, 800), { x: 320, y: 0, width: 640, height: 800 })
  assert.ok(LIVE_VIDEO_STALE_MS > LIVE_VIDEO_FRAME_TIMEOUT_MS,
    'reconnecting state needs a long gap, short gaps poll silently')
})

test('one Chrome tab shows the real page title while browsing', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: 'stream-1', jobId: 'job-1', streamOpen: true,
    currentUrl: 'https://www.youtube.com/@RisewithAlphatekx/videos',
    currentTitle: 'Alphatekxai - YouTube',
    currentAction: 'Typing "alphatekx"',
    agentState: 'agent',
  }))
  assert.match(markup, /Alphatekxai - YouTube/)
  assert.match(markup, /Typing &quot;alphatekx&quot;|Typing "alphatekx"/)
  assert.match(markup, /Take over/)
  assert.match(markup, /Stop/)
  assert.match(markup, /Redirect/)
})
