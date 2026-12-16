import test from 'node:test'
import assert from 'node:assert/strict'
import { searchTools, deferredToolSubset } from './tool-search.js'

const tools = [
  { id: 'gmail_send', name: 'Send email', description: 'Send an email via Gmail', readOnly: false },
  { id: 'gmail_read', name: 'Read email', description: 'Search Gmail messages', readOnly: true },
  { id: 'sheets_append', name: 'Append row', description: 'Append rows to a spreadsheet', readOnly: false },
  { id: 'time_now', name: 'Current time', description: 'Return current time', readOnly: true },
]

test('tool search ranks identity matches and defers the rest', () => {
  const matches = searchTools('send email', tools)
  assert.equal(matches[0].id, 'gmail_send')
  const { loaded, deferred } = deferredToolSubset('append spreadsheet row', tools, { limit: 1 })
  assert.deepEqual(loaded.map((t) => t.id), ['sheets_append'])
  assert.equal(deferred.length, 3)
  assert.ok(deferred.every((t) => t.deferred))
  assert.deepEqual(searchTools('', tools), [])
})
