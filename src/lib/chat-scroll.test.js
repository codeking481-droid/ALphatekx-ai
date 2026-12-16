import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  distanceFromBottom,
  isNearBottom,
  isScrollUpGesture,
  nextPinnedState,
  shouldShowJump,
} from './chat-scroll.js'

const at = (scrollTop, scrollHeight = 2000, clientHeight = 700) => ({ scrollTop, scrollHeight, clientHeight })

test('near bottom is measured from the scroll metrics', () => {
  assert.equal(distanceFromBottom(at(1300)), 0)
  assert.equal(isNearBottom(at(1250)), true)
  assert.equal(isNearBottom(at(1000)), false)
})

test('scrolling up while browsing unpins and is never yanked back', () => {
  // User was pinned at the bottom, then scrolled up 500px to watch.
  let pinned = nextPinnedState({ pinned: true, metrics: at(800), lastScrollTop: 1300 })
  assert.equal(pinned, false)
  // Progress polls grow content below; scrollTop does not move.
  for (let tick = 1; tick <= 8; tick += 1) {
    pinned = nextPinnedState({ pinned, metrics: at(800, 2000 + tick * 28), lastScrollTop: 800 })
    assert.equal(pinned, false, `tick ${tick} must not re-pin`)
  }
  assert.equal(shouldShowJump({ pinned, metrics: at(800, 2224) }), true)
})

test('pinned follow survives content growth and re-pins at the bottom', () => {
  // Content grew below while pinned: distance grows, position unchanged.
  assert.equal(nextPinnedState({ pinned: true, metrics: at(1300, 2400), lastScrollTop: 1300 }), true)
  // User scrolls back down to the bottom: re-pin, jump affordance hides.
  const pinned = nextPinnedState({ pinned: false, metrics: at(1680, 2400), lastScrollTop: 800 })
  assert.equal(pinned, true)
  assert.equal(shouldShowJump({ pinned, metrics: at(1680, 2400) }), false)
})

test('scroll-up gestures are recognised for cancelling programmatic scroll', () => {
  assert.equal(isScrollUpGesture({ deltaY: -120 }), true)
  assert.equal(isScrollUpGesture({ deltaY: 120 }), false)
  assert.equal(isScrollUpGesture({ touchDeltaY: 40 }), true)
  assert.equal(isScrollUpGesture({ touchDeltaY: 2 }), false)
})

test('chat only auto-scrolls while pinned and offers jump-to-live', async () => {
  const chat = await readFile(new URL('../pages/Chat.jsx', import.meta.url), 'utf8')
  assert.match(chat, /nextPinnedState/)
  assert.match(chat, /if \(!pinnedRef\.current\)/)
  assert.match(chat, /Jump to live/)
  assert.doesNotMatch(chat, /behavior: replyTyping \? "auto" : messages\.length > 1 \? "smooth"/)
})

test('guest chat only auto-scrolls while pinned', async () => {
  const guest = await readFile(new URL('../pages/GuestChat.jsx', import.meta.url), 'utf8')
  assert.match(guest, /nextPinnedState/)
  assert.doesNotMatch(guest, /scrollIntoView\(\{ behavior: 'smooth'/)
})

test('live Chrome view has fixed aspect, reserved caption, no canvas reflow', async () => {
  const live = await readFile(new URL('../components/chat/LiveVideo.js', import.meta.url), 'utf8')
  assert.match(live, /biz-live-frame/)
  assert.match(live, /biz-live-caption/)
  assert.match(live, /canvas\.width !== bitmap\.width/)
  assert.doesNotMatch(live, /min-h-40/)
  const css = await readFile(new URL('../index.css', import.meta.url), 'utf8')
  assert.match(css, /\.biz-live-frame \{[^}]*aspect-ratio: 4 \/ 3/)
  assert.match(css, /overflow-anchor: none/)
})
