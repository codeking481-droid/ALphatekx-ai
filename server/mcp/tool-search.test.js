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

import { selectToolSubset } from './tool-search.js'

test('100 tools: subset loads the correct tool, defers the rest, approval preserved', () => {
  const catalog = [
    ...Array.from({ length: 99 }, (_, i) => ({
      id: `mcp_filler_${i}`,
      name: `Filler ${i}`,
      connector: 'mcp',
      description: `Unrelated capability number ${i} for gardening logistics`,
      readOnly: true,
      requiresApproval: false,
      needsApproval: false,
    })),
    {
      id: 'mcp_invoice_reconcile',
      name: 'Reconcile invoices',
      connector: 'mcp',
      mcpServerName: 'Billing',
      description: 'Reconcile invoice payments against bank records',
      readOnly: false,
      requiresApproval: true,
      needsApproval: true,
    },
  ]
  const { loaded, deferred, subsetApplied } = selectToolSubset(
    'reconcile invoice payments', catalog,
  )
  assert.equal(subsetApplied, true)
  assert.ok(loaded.length <= 16, `loaded ${loaded.length}`)
  assert.ok(deferred.length >= 84)
  const target = loaded.find((tool) => tool.id === 'mcp_invoice_reconcile')
  assert.ok(target, 'correct tool is in the subset')
  // Same object, approval classification untouched by selection.
  assert.equal(target, catalog.at(-1))
  assert.equal(target.requiresApproval, true)
  assert.equal(target.needsApproval, true)
  assert.equal(target.readOnly, false)
})

test('subset: synonyms find outcome tools; small catalogs pass through whole', () => {
  const small = selectToolSubset('email my client', tools)
  assert.equal(small.subsetApplied, false)
  assert.equal(small.loaded.length, tools.length)
  assert.deepEqual(small.deferred, [])

  const catalog = [
    ...Array.from({ length: 40 }, (_, i) => ({
      id: `mcp_other_${i}`, name: `Other ${i}`, connector: 'mcp',
      description: 'Cooking recipes and travel guides', readOnly: true,
      requiresApproval: false, needsApproval: false,
    })),
    {
      id: 'calendar_create', name: 'Create Google Calendar event', connector: 'google-calendar',
      description: 'Create a Google Calendar event only after explicit approval',
      readOnly: false, requiresApproval: true, needsApproval: true,
    },
  ]
  const { loaded } = selectToolSubset('schedule a meeting tomorrow', catalog)
  assert.ok(loaded.some((tool) => tool.id === 'calendar_create'))
})

test('subset: pinned tools always load; no-match large catalog loads read-only core only', () => {
  const catalog = [
    ...Array.from({ length: 40 }, (_, i) => ({
      id: `mcp_zebra_${i}`, name: `Zebra ${i}`, connector: 'mcp',
      description: 'Quantum zebra juggling', readOnly: false,
      requiresApproval: true, needsApproval: true,
    })),
    {
      id: 'web_search', name: 'Web Search', connector: 'builtin',
      description: 'Public web search', readOnly: true,
      requiresApproval: false, needsApproval: false,
    },
  ]
  const pinned = selectToolSubset('zebra juggling', catalog, { alwaysInclude: ['mcp_zebra_39'] })
  assert.ok(pinned.loaded.some((tool) => tool.id === 'mcp_zebra_39'))
  const noMatch = selectToolSubset('flibberty gibbet nonsense', catalog)
  assert.deepEqual(noMatch.loaded.map((tool) => tool.id), ['web_search'])
  assert.ok(noMatch.loaded.every((tool) => tool.readOnly && !tool.requiresApproval))
})
