import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import LiveVideo from '../../src/components/chat/LiveVideo.js'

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
