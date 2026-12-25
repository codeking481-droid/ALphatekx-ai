import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { approvalFormFields, changedFormEdits, formEditsDirty, LIVE_VIDEO_POLL_MS, mapContainClick, mergeBizBrowserProgress, takeoverTypeDiff } from './LiveVideo.js'

test('expanded takeover click maps through contain-fit bars exactly', () => {
  // Square expanded shell, 1280x800 page: bars top/bottom.
  const rect = { left: 0, top: 0, width: 1000, height: 1000 }
  const centre = mapContainClick(500, 500, rect)
  assert.ok(Math.abs(centre.x - 0.5) < 0.01 && Math.abs(centre.y - 0.5) < 0.01)
  assert.equal(mapContainClick(500, 40, rect), null, 'bar click ignored, not shifted')
  // Wide desktop shell: bars left/right.
  const wide = { left: 100, top: 50, width: 1920, height: 800 }
  const wideCentre = mapContainClick(1060, 450, wide)
  assert.ok(Math.abs(wideCentre.x - 0.5) < 0.01 && Math.abs(wideCentre.y - 0.5) < 0.01)
  assert.equal(mapContainClick(120, 450, wide), null)
})

test('every Biz Browser surface can expand full screen, clean and uncropped', async () => {
  const live = await readFile(new URL('./LiveVideo.js', import.meta.url), 'utf8')
  // Live (guest + signed-in share BizBrowserPreview), final
  // screenshot, and fallback screenshot all carry the expand control.
  assert.equal((live.match(/ExpandBrowserButton/g) || []).length >= 4, true)
  assert.match(live, /requestFullscreen/)
  assert.match(live, /Exit full screen/)
  assert.match(live, /Escape/)
  // No overlay inside the page frame, no black frame background.
  assert.doesNotMatch(live, /biz-live-caption|bg-black\/80|absolute bottom-2/)
  assert.doesNotMatch(live, /biz-live-frame--browser bg-black/)
  const css = await readFile(new URL('../../index.css', import.meta.url), 'utf8')
  assert.match(css, /\.biz-browser-shell--expanded/)
  assert.match(css, /\.biz-browser-shell:fullscreen/)
  assert.match(css, /100dvh/)
  assert.match(css, /object-fit: contain/)
  // Controls/status stay in flow below the frame when expanded.
  assert.match(css, /biz-browser-controls/)
})

test('takeover typing streams appends and backspaces immediately', () => {
  assert.deepEqual(takeoverTypeDiff('hel', 'hell'), [{ action: 'takeover_type', text: 'l' }])
  assert.deepEqual(takeoverTypeDiff('hell', 'hel'), [{ action: 'takeover_key', key: 'Backspace' }])
  assert.deepEqual(takeoverTypeDiff('', 'hi'), [{ action: 'takeover_type', text: 'hi' }])
})

test('terminal progress clears stale approval card and local mode yields to server state', async () => {
  const merged = mergeBizBrowserProgress(
    { agent_state: 'paused_approval', pending_action: { action: 'click', label: 'Submit order' } },
    { agent_state: 'needs_user', pending_action: null },
  )
  assert.equal(merged.agent_state, 'needs_user')
  assert.equal(merged.pending_action, null)
  const live = await readFile(new URL('./LiveVideo.js', import.meta.url), 'utf8')
  assert.match(live, /previousAgentStateRef/)
  assert.match(live, /Select all/)
  assert.match(live, /Control\+A/)
})

test('takeover typing catches synthetic DOM events React controlled input can swallow', async () => {
  const live = await readFile(new URL('./LiveVideo.js', import.meta.url), 'utf8')
  assert.match(live, /addEventListener\("input", onNativeInput\)/)
  assert.match(live, /addEventListener\("change", onNativeInput\)/)
  assert.match(live, /sendTakeoverTextDiff/)
  assert.match(live, /document\.addEventListener\("keydown", onKeyDown, true\)/)
  assert.match(live, /redirectTextRef/)
})

test('approval card exact values are editable, dirty locks approve, takeover stays fallback', async () => {
  const fields = approvalFormFields({
    formValues: { 'Delivery instructions': 'Leave at the gate.', Password: '[hidden — filled]' },
  })
  assert.equal(fields[0].editable, true)
  assert.equal(fields[1].editable, false, 'hidden/password never editable')
  assert.equal(formEditsDirty(fields, {}), false)
  const edits = { [fields[0].key]: 'Call me when you arrive.' }
  assert.equal(formEditsDirty(fields, edits), true)
  assert.deepEqual(changedFormEdits(fields, edits), edits)
  const live = await readFile(new URL('./LiveVideo.js', import.meta.url), 'utf8')
  assert.match(live, /Apply edits/)
  assert.match(live, /edit_form_values/)
  assert.match(live, /disabled: dirty \|\| applyingEdits/)
  assert.match(live, /Take over below to edit on the page itself/)
  assert.match(live, /aria-label.*Edit \$\{field\.label\}/)
  // EX-13 2026-12-24: socket-only controls died behind the Pages
  // proxy; critical controls must also POST with ack/retry, and
  // synthetic fill must register via native listeners.
  assert.match(live, /liveControl\(streamId, jobId, control, guestToken\)/)
  assert.match(live, /"approve", "reject", "edit_form_values"/)
  assert.match(live, /bindEditField/)
  assert.match(live, /element\.addEventListener\("input", update\)/)
})


test('live view smoothness: fast polling, latest-frame decode, rAF paint, coalesced scroll', async () => {
  assert.ok(LIVE_VIDEO_POLL_MS <= 100, 'polling fallback is not a 1fps slideshow')
  const live = await readFile(new URL('./LiveVideo.js', import.meta.url), 'utf8')
  assert.match(live, /pendingFrame = \{ image, fromPolling/)
  assert.match(live, /requestAnimationFrame\(resolve\)/)
  assert.match(live, /desynchronized: true/)
  assert.match(live, /queueTakeoverScroll/)
  assert.match(live, /canvasRefs/)
  assert.match(live, /activeCanvasRef/)
  assert.match(live, /x-frame-since|lastFrameTimestamp/)
  const css = await readFile(new URL('../../index.css', import.meta.url), 'utf8')
  assert.match(css, /aspect-ratio: 8 \/ 5/)
  assert.match(css, /translateZ\(0\)/)
  assert.match(css, /scrollbar-gutter: stable/)
})
