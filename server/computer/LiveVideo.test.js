import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { api } from '../../src/api/client.js'
import LiveVideo, { BizBrowserPreview, fetchBizBrowserFrame } from '../../src/components/chat/LiveVideo.js'

test('LiveVideo renders a canvas stream surface instead of a static image by default', () => {
  const markup = renderToStaticMarkup(React.createElement(LiveVideo, {
    streamId: 'stream-1',
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
    steps: ['Opened browser'],
  }))

  assert.match(markup, /<canvas[^>]*aria-label="Biz Computer live video"/)
  assert.doesNotMatch(markup, /<img\b/)
  assert.match(markup, /Watching Biz Computer/)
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

test('BizBrowserPreview renders live video for an open stream', () => {
  const markup = renderToStaticMarkup(React.createElement(BizBrowserPreview, {
    streamId: 'stream-1',
    streamOpen: true,
    fallbackScreenshot: 'data:image/jpeg;base64,abc',
  }))

  assert.match(markup, /<canvas[^>]*aria-label="Biz Computer live video"/)
  assert.doesNotMatch(markup, /aria-label="Biz Computer screenshot"/)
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

test('LiveVideo polling fetches private JPEG frames without caching', async () => {
  let request
  const expectedFrame = new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
  const frame = await api.computer.liveFrame('stream-1', async (...args) => {
    request = args
    return { status: 200, ok: true, blob: async () => expectedFrame }
  })

  assert.equal(request[0], '/api/computer/live/stream-1/frame')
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

test('LiveVideo polling treats not-yet-started and expired frames as absent', async () => {
  const notStarted = await api.computer.liveFrame('stream-1', async () => ({
    status: 204,
    ok: false,
  }))
  const expired = await api.computer.liveFrame('stream-1', async () => ({
    status: 404,
    ok: false,
  }))

  assert.equal(notStarted, null)
  assert.equal(expired, null)
})
