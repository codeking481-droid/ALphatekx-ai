import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8')

test('app breathing-room foundation: gutters, gaps, scroll room, safe-area composer', () => {
  const css = read('./index.css')
  assert.match(css, /--biz-gutter: clamp\(16px/)
  assert.match(css, /--biz-composer-bottom: calc\(0\.85rem \+ env\(safe-area-inset-bottom\)\)/)
  assert.match(css, /\.biz-welcome \{[^}]*gap: clamp\(7px, 1\.6dvh, 16px\)/s)
  assert.match(css, /\.biz-cards \{[^}]*gap: clamp\(10px, 2\.8vw, 18px\)/s)
  assert.match(css, /\.biz-scroll-room \{ padding-bottom: clamp\(48px/)
  // Short phones: sidebar fits every item instead of cutting one mid-row.
  assert.match(css, /@media \(max-height: 680px\)/)
  assert.match(css, /\.biz-sidebar-item \{ min-height: 37px !important/)
  const chat = read('./pages/Chat.jsx')
  assert.match(chat, /biz-scroll-room max-w-3xl px-4/)
  assert.match(chat, /pb-\[var\(--biz-composer-bottom\)\]/)
  const guest = read('./pages/GuestChat.jsx')
  assert.match(guest, /biz-scroll-room space-y-7/)
  assert.match(guest, /pb-\[var\(--biz-composer-bottom\)\]/)
})

test('jump pill is in flow above composer, never an overlay over text', () => {
  const css = read('./index.css')
  assert.match(css, /\.biz-jump-pill \{ position: static;/)
  assert.match(css, /scroll-padding-bottom: 24px/)
  for (const page of ['./pages/Chat.jsx', './pages/GuestChat.jsx']) {
    const source = read(page)
    assert.match(source, /biz-jump-pill/)
    assert.doesNotMatch(source, /bottom-4 left-1\/2/)
  }
})
