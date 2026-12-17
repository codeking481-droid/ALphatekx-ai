#!/usr/bin/env node
// Deterministic canary: runs without network/DB before every deploy.
// Fails the deploy if a known owner regression class returns.
import assert from 'node:assert/strict'
import { parseNaturalBrowserRequest } from '../server/intelligence/browser-intent.js'
import { decideRoute, planMultiTool, verifyArtifact } from '../server/mcp/mastery.js'
import { failureEnvelope, shouldAutoRetry } from '../server/observability/never-dead-end.js'
import { terminalJobResponse } from '../src/lib/job-result.js'

const EXACT = 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count and the title of the most viewed video you can see. Then open Wikipedia, search Nigeria, open the page, scroll to Economy, and tell me one fact from that section. Then open GitHub, search alphatekx-ai, open the first matching repository, and tell me its main language. Show me each page in your browser as you go, and give me the three answers with the page titles. Do not log in, do not buy anything, do not submit any form.'

const intent = parseNaturalBrowserRequest(EXACT)
assert.deepEqual(intent.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'], 'exact hard prompt decomposition')
assert.equal(decideRoute(EXACT, []).route, 'browser', 'MCP cannot hijack browser-only')
assert.deepEqual(planMultiTool(EXACT, []).steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])

const gmail = [{ id: 'gmail_search', name: 'Gmail search', connector: 'mcp', mcpServerName: 'gmail', readOnly: true,
  description: 'Search Gmail inbox email', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }]
assert.equal(decideRoute('Check my Gmail inbox for invoices', gmail).route, 'connector', 'account data -> connector')

for (const generic of ['The task failed', 'Could not complete', 'Something went wrong.', '']) {
  const env = failureEnvelope(new Error(generic))
  assert.match(env.message, /Reason:/)
  assert.match(env.message, /Next step:/)
  assert.doesNotMatch(env.message, /^The task failed/)
}
const failedJob = terminalJobResponse({ status: 'failed', error: { message: 'The Read Video Session action is missing required information' }, result: {} })
assert.doesNotMatch(failedJob, /^The task failed/)
assert.match(failedJob, /Retry/)
assert.equal(shouldAutoRetry(new Error('timeout after send'), { attempt: 1 }), false)
assert.equal(verifyArtifact({ reply: 'Done' }).fakeSuccess, true)
console.log('CANARY PASS: exact hard prompt, connector-vs-browser, never-dead-end, fake-done guard')
