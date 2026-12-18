import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8')

test('premium restraint: green is an accent, not every icon', () => {
  const sidebar = read('./components/layout/SidebarNav.jsx')
  assert.match(sidebar, /active \? "text-primary" : "text-muted-foreground"/)
  assert.doesNotMatch(sidebar, /shrink-0 text-primary" strokeWidth/)
  const shell = read('./components/layout/AppShell.jsx')
  assert.match(shell, /w-\[272px\]/)
  const top = read('./components/layout/TopBar.jsx')
  assert.doesNotMatch(top, /#9fb3c8/) // pale blue-grey chip clashed with dark green
  assert.match(top, /bg-\[#123528\]/)
})

test('premium home: avatar and cards restrained, one-screen clamps kept', () => {
  const css = read('./index.css')
  assert.match(css, /\.biz-hero \{[^}]*height: clamp\(84px, 21\.5dvh, 232px\)/s)
  assert.match(css, /\.biz-greeting \{[^}]*clamp\(24px, min\(8\.2vw, 4\.9dvh\), 40px\)/s)
  assert.match(css, /\.biz-card \{[^}]*min-height: clamp\(98px, 16\.5dvh, 164px\)/s)
  assert.match(css, /\.dark \.biz-glass \{[^}]*border-color: rgb\(255 255 255 \/ 0\.09\)/s)
  assert.match(css, /\.dark \.biz-composer \{[^}]*border-color: rgb\(255 255 255 \/ 0\.11\)/s)
})

test('premium composer/chat: hierarchy without tiny pills or raw IDs', () => {
  const composer = read('./components/chat/Composer.jsx')
  assert.doesNotMatch(composer, /text-\[10px\] font-medium/)
  assert.match(composer, /focus-within:shadow-\[.*hsl\(var\(--primary\)\/0\.10\)\]/)
  const message = read('./components/chat/MessageItem.jsx')
  assert.doesNotMatch(message, /border-primary\/25 bg-card\/80/)
  assert.match(message, /rounded-\[22px\] bg-\[#212b26\]/)
  const markdown = read('./components/chat/Markdown.jsx')
  assert.match(markdown, /text-\[15\.5px\] leading-\[1\.65\]/)
})

test('browser Expand shell matches premium shell, status in flow', () => {
  const css = read('./index.css')
  assert.match(css, /\.biz-browser-shell--expanded,[\s\S]*?background: linear-gradient\(180deg, #0a0e11, #060809\)/)
  assert.match(css, /biz-live-status \{ flex-shrink: 0;[^}]*border-top: 1px solid rgb\(255 255 255 \/ 0\.08\)/)
})
