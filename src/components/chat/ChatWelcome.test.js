import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// ChatWelcome.jsx cannot be imported by `node --test` (unknown .jsx
// extension, JSX syntax), so extract the self-contained exported
// greetingForTimezone function and exercise the real source directly.
const source = readFileSync(new URL('./ChatWelcome.jsx', import.meta.url), 'utf8')
const match = source.match(/export function greetingForTimezone[\s\S]*?\n}\n/)
assert.ok(match, 'greetingForTimezone must be exported from ChatWelcome.jsx')
const defaultZone = source.match(/export const DEFAULT_GREETING_TIME_ZONE = "[^"]+"/)
assert.ok(defaultZone, 'DEFAULT_GREETING_TIME_ZONE must be exported from ChatWelcome.jsx')
const greetingForTimezone = new Function(
  `${defaultZone[0].replace('export const', 'const')}\n${match[0].replace('export function', 'function')}\nreturn greetingForTimezone`,
)()

test('greeting follows Africa/Lagos wall clock by default', () => {
  // 06:30Z = 07:30 in Lagos (UTC+1)
  assert.equal(greetingForTimezone(new Date('2026-12-15T06:30:00Z')), 'Good morning')
  // 11:30Z = 12:30 in Lagos, even though it is still morning in New York
  assert.equal(greetingForTimezone(new Date('2026-12-15T11:30:00Z')), 'Good afternoon')
  assert.equal(
    greetingForTimezone(new Date('2026-12-15T11:30:00Z'), 'America/New_York'),
    'Good morning',
  )
  // 17:30Z = 18:30 in Lagos
  assert.equal(greetingForTimezone(new Date('2026-12-15T17:30:00Z')), 'Good evening')
  // 23:30Z = 00:30 next day in Lagos
  assert.equal(greetingForTimezone(new Date('2026-12-15T23:30:00Z')), 'Good morning')
})

test('explicit timezone is honoured and boundaries are 12:00 / 18:00', () => {
  // 11:00Z = 12:00 Lagos exactly -> afternoon; 10:59Z = 11:59 -> morning
  assert.equal(greetingForTimezone(new Date('2026-12-15T10:59:00Z'), 'Africa/Lagos'), 'Good morning')
  assert.equal(greetingForTimezone(new Date('2026-12-15T11:00:00Z'), 'Africa/Lagos'), 'Good afternoon')
  assert.equal(greetingForTimezone(new Date('2026-12-15T16:59:00Z'), 'Africa/Lagos'), 'Good afternoon')
  assert.equal(greetingForTimezone(new Date('2026-12-15T17:00:00Z'), 'Africa/Lagos'), 'Good evening')
})

test('invalid timezone falls back to Africa/Lagos, never the device zone', () => {
  const date = new Date('2026-12-15T11:30:00Z') // 12:30 Lagos
  assert.equal(greetingForTimezone(date, 'Not/AZone'), 'Good afternoon')
  assert.equal(greetingForTimezone(date, ''), 'Good afternoon')
  assert.equal(greetingForTimezone(date, null), 'Good afternoon')
})

test('owner exam regression: 11:29 Lagos is morning; greeting is live + server-anchored', () => {
  // 2026-12-17 11:29 WAT = 10:29Z; screenshot said "Good evening".
  assert.equal(greetingForTimezone(new Date('2026-12-17T10:29:00Z')), 'Good morning')
  assert.equal(greetingForTimezone(new Date('2026-12-17T10:29:00Z'), 'Africa/Lagos'), 'Good morning')
  // Stale-page class killed in source: timer + resume recompute + server anchor.
  assert.match(source, /\/api\/time/)
  assert.match(source, /visibilitychange/)
  assert.match(source, /pageshow/)
  assert.match(source, /setInterval/)
})

test('evening in Lagos greets evening even if device timezone is wrong', () => {
  // Owner screenshot 20:47 Lagos (19:47Z) said "Good morning".
  assert.equal(greetingForTimezone(new Date('2026-12-16T19:47:00Z')), 'Good evening')
  assert.equal(greetingForTimezone(new Date('2026-12-16T19:47:00Z'), 'Africa/Lagos'), 'Good evening')
})

test('home cards: LinkedIn post replaces video, generic name never greeted', () => {
  assert.match(source, /label: "Create a LinkedIn post"/)
  assert.match(source, /Draft a LinkedIn post for me in professional English/)
  assert.doesNotMatch(source, /Create a video/)
  assert.match(source, /GENERIC_PROFILE_WORDS/)
  const start = source.indexOf('const GENERIC_PROFILE_WORDS')
  const end = source.indexOf('export default function ChatWelcome')
  assert.ok(start >= 0 && end > start)
  const firstNameOf = new Function(`${source.slice(start, end).replace('export function', 'function')}\nreturn firstNameOf`)()
  assert.equal(firstNameOf('Good Example'), '')
  assert.equal(firstNameOf('Ada Lovelace'), 'Ada')
})
