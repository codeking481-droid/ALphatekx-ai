import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const topBar = await readFile(new URL('./TopBar.jsx', import.meta.url), 'utf8')
const brand = await readFile(new URL('../Brand.jsx', import.meta.url), 'utf8')
const guest = await readFile(new URL('../../pages/GuestChat.jsx', import.meta.url), 'utf8')

test('sidebar opener is the owner-approved colourful hamburger', () => {
  assert.match(topBar, /ColourfulHamburger/)
  assert.match(topBar, /Open menu/)
  assert.doesNotMatch(topBar, /<Brand \/>/)
  // lime top, yellow middle, magenta bottom, dark rounded square
  assert.match(brand, /#a3e635/)
  assert.match(brand, /#facc15/)
  assert.match(brand, /#ec4899/)
  assert.match(brand, /rx="13" fill="#0b100d"/)
})

test('guest chat persists session and resumes polling on return', () => {
  assert.match(guest, /biz-guest-session-v1/)
  assert.match(guest, /pending: \{ jobId: submitted\.job_id, assistantId \}/)
  assert.match(guest, /pollGuestJob\(pending\.jobId, pending\.assistantId\)/)
  assert.match(guest, /you can leave this page/)
})

test('Muse-style header: centre avatar, no top clutter', () => {
  assert.match(topBar, /biz-top-avatar/)
  assert.match(topBar, /variant="hero"/)
  assert.doesNotMatch(topBar, />\s*New chat/)
  assert.doesNotMatch(topBar, /Bell/)
  assert.doesNotMatch(topBar, /accountInitials/)
  assert.doesNotMatch(topBar, />Biz</)
})
