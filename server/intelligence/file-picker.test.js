import assert from 'node:assert/strict'
import test from 'node:test'
import { focusTokens, rankRelevantFiles } from './file-picker.js'

const entries = [
  { path: 'server/intelligence/orchestrator.js', kind: 'file' },
  { path: 'server/intelligence/browser-intent.js', kind: 'file' },
  { path: 'server/intelligence/browser-intent.test.js', kind: 'file' },
  { path: 'server/tools/coder.js', kind: 'file' },
  { path: 'docs/browser-routing.md', kind: 'file' },
  { path: 'src/App.jsx', kind: 'file' },
  { path: 'server', kind: 'directory' },
]

test('focusTokens drops stopwords and stems', () => {
  assert.deepEqual(focusTokens('Find where browser tasks are routed'), ['browser', 'task', 'rout'])
})

test('ranks name matches above docs and pairs tests', () => {
  const picked = rankRelevantFiles(entries, 'where are browser tasks routed')
  assert.equal(picked[0].path, 'server/intelligence/browser-intent.js')
  assert.ok(picked.some((p) => p.path === 'server/intelligence/browser-intent.test.js'))
  const doc = picked.find((p) => p.path === 'docs/browser-routing.md')
  assert.ok(!doc || doc.score < picked[0].score)
  assert.ok(picked.every((p) => p.reasons.length > 0))
})

test('caps at the limit and returns nothing without focus tokens', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ path: `src/browser-${i}.js`, kind: 'file' }))
  assert.equal(rankRelevantFiles(many, 'browser').length, 12)
  assert.deepEqual(rankRelevantFiles(entries, 'please look at the code'), [])
  assert.deepEqual(rankRelevantFiles(null, 'browser'), [])
})

test('test files rank up when the task asks for tests', () => {
  const picked = rankRelevantFiles(entries, 'browser intent tests')
  assert.ok(picked.some((p) => p.path.endsWith('.test.js')))
})
