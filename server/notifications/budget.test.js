import test from 'node:test'
import assert from 'node:assert/strict'
import { decideNotification } from './budget.js'

const noon = new Date('2026-12-17T11:00:00Z') // 12:00 Lagos

test('budget: push within cap, demote over cap, dedupe, quiet hours, silent', () => {
  assert.equal(decideNotification({ klass: 'interrupt', now: noon, timezone: 'Africa/Lagos' }).action, 'push')
  const sent = Array.from({ length: 6 }, (_, i) => ({ klass: 'interrupt', action: 'push', at: noon, dedupeKey: `k${i}` }))
  assert.equal(decideNotification({ klass: 'interrupt', now: noon, timezone: 'Africa/Lagos', sentToday: sent }).action, 'digest')
  assert.equal(decideNotification({
    klass: 'interrupt', now: noon, timezone: 'Africa/Lagos', dedupeKey: 'k0', sentToday: sent,
  }).action, 'store_only')
  const night = new Date('2026-12-17T22:30:00Z') // 23:30 Lagos
  assert.equal(decideNotification({ klass: 'digest', now: night, timezone: 'Africa/Lagos' }).action, 'store_only')
  assert.equal(decideNotification({ klass: 'interrupt', now: night, timezone: 'Africa/Lagos', urgent: true }).action, 'push')
  assert.equal(decideNotification({ klass: 'silent', now: noon }).action, 'store_only')
})
