import assert from 'node:assert/strict'
import test from 'node:test'
import { rankCodingEvidence, renderCodingExplanation } from './coding-explanation.js'

const intent = { projectName: 'alphatekx-ai', queries: [{ query: 'browser|task|rout', regex: true }, { query: 'browser' }] }
const outputs = [{ scanned_files: 589, results: [
  { path: 'server/computer/browser-recipes.js', line: 1, snippet: '// browser recipes' },
  { path: 'server/computer/browser-report.js', line: 1, snippet: '// browser report' },
  { path: 'server/db/migrations/032_browser_recipes.sql', line: 1, snippet: 'create table browser_recipes' },
  { path: 'server/intelligence/task-output-references.js', line: 1, snippet: '// references' },
  { path: 'server/intelligence/orchestrator.js', line: 317, snippet: 'const browserIntent = parseBrowser(intentMessage)' },
  { path: 'server/intelligence/browser-intent.js', line: 40, snippet: 'export function parseNaturalBrowserRequest(message) {' },
  { path: 'server/intelligence/shared-browser-engine.js', line: 20, snippet: 'export function sharedBrowserIntent(message) {' },
  { path: 'server/tools/biz-browser.js', line: 300, snippet: 'registerTool({ id: "biz_browser_browse" })' },
  { path: 'server/computer/deterministic-browser-steps.js', line: 30, snippet: 'export function parseDeterministicStep(goal) {' },
]}]
const reads = {
  'server/intelligence/shared-browser-engine.js': { content: "import { parseNaturalBrowserRequest } from './browser-intent.js'\nimport { registerBizBrowserTool } from '../tools/biz-browser.js'" },
}

test('tangential files filtered, flow ordered with roles', () => {
  const kept = rankCodingEvidence(outputs, intent)
  const paths = kept.map((f) => f.path)
  assert.ok(!paths.some((p) => /recipes|report|migrations|task-output/.test(p)))
  assert.equal(paths[0], 'server/intelligence/orchestrator.js')
  assert.ok(paths.indexOf('server/intelligence/browser-intent.js') < paths.indexOf('server/intelligence/shared-browser-engine.js'))
  assert.ok(paths.indexOf('server/tools/biz-browser.js') < paths.indexOf('server/computer/deterministic-browser-steps.js'))
})

test('explanation answers with flow, citations, connections — not a dump', () => {
  const reply = renderCodingExplanation({ intent, outputs, reads })
  assert.match(reply, /How browser task rout flows:/)
  assert.match(reply, /Entry \/ orchestration/)
  assert.match(reply, /server\/intelligence\/browser-intent\.js:40/)
  assert.match(reply, /shared-browser-engine\.js imports server\/intelligence\/browser-intent\.js/)
  assert.match(reply, /No code was changed/)
  assert.ok(!/032_browser_recipes/.test(reply))
})
