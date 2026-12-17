#!/usr/bin/env node
// MCP mastery benchmark: plain-sentence tasks across a 121-tool
// catalog (Zapier/n8n-style multi-step, Skydive/Grok-Bot-style
// browsing) — deterministic, no network, no execution.
import assert from 'node:assert/strict'
import { decideRoute, inferArguments, planMultiTool, preflightTools } from '../server/mcp/mastery.js'

const base = [
  ['gmail_search', 'Gmail search inbox email', true], ['gmail_send', 'Gmail send email', false],
  ['calendar_list', 'Calendar list events meetings', true], ['calendar_create', 'Calendar create event meeting', false],
  ['sheets_read', 'Sheets read spreadsheet rows', true], ['sheets_append', 'Sheets append spreadsheet rows', false],
  ['drive_search', 'Drive search files documents', true], ['image_gen', 'Generate image picture prompt', false],
  ['github_search', 'GitHub search repositories code', true], ['notion_search', 'Notion search pages', true],
  ['slack_post', 'Slack post message channel', false], ['web_search', 'Web search public internet', true],
  ['biz_browser_browse', 'Biz Browser browse public websites', true],
].map(([id, description, readOnly]) => ({
  id, name: id.replace(/_/g, ' '), connector: id.startsWith('biz_') || id === 'web_search' ? 'builtin' : 'mcp',
  mcpServerName: `${id.split('_')[0]}-mcp`, readOnly, requiresApproval: !readOnly, description,
  inputSchema: { type: 'object', properties: { query: { type: 'string' }, topic: { type: 'string' } }, required: [] },
}))
const catalog = [...base]
for (let i = catalog.length; i < 121; i += 1) {
  catalog.push({ id: `filler_tool_${i}`, name: `Filler ${i}`, connector: 'mcp', mcpServerName: 'filler',
    readOnly: true, description: `Unrelated capability number ${i}`,
    inputSchema: { type: 'object', properties: {}, required: [] } })
}

const cases = [
  ['Check my Gmail inbox for invoices', 'connector', 'gmail_search'],
  ['What meetings do I have on my calendar tomorrow?', 'connector', 'calendar_list'],
  ['Read my spreadsheet sales rows', 'connector', 'sheets_read'],
  ['Find the contract in my Drive files', 'connector', 'drive_search'],
  ['Draw a picture of a Lagos skyline', 'connector', 'image_gen'],
  ['Search GitHub repositories for alphatekx', 'connector', 'github_search'],
  ['Use your browser only. Start on YouTube, search alphatekx. Then open Wikipedia, search Nigeria. Then open GitHub, search alphatekx-ai.', 'browser', 'biz_browser_browse'],
]
let passed = 0
for (const [prompt, route, toolId] of cases) {
  const decision = decideRoute(prompt, catalog)
  const plan = planMultiTool(prompt, catalog)
  const ok = decision.route === route && plan.steps.some((s) => s.toolId === toolId)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${prompt.slice(0, 60)} -> ${decision.route}`)
  if (ok) passed += 1
}
// Health/credit preflight + argument inference
const { blocked } = preflightTools(catalog, { 'image-mcp': { status: 'ok', credit: 0 } })
assert.ok(blocked.some((b) => b.id === 'image_gen'))
const inferred = inferArguments(
  { id: 'gmail_send', name: 'Gmail send', description: 'send email', inputSchema: '{ to: valid email, subject: string, body: string }' },
  'Email ada@example.com about "Invoice"')
assert.equal(inferred.args.to, 'ada@example.com')
console.log(`MCP MASTERY BENCHMARK: ${passed}/${cases.length} plain-sentence routes correct over ${catalog.length} tools`)
if (passed !== cases.length) process.exit(1)
