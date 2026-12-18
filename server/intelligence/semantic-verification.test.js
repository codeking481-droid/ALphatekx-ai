import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractClaims, collectEvidence, hasStrongEvidence,
  verifyClaimEvidence, guardClaimedCompletion, renderPlainPartial,
} from './semantic-verification.js'
import { executePlanGraph } from './execution-engine.js'
import { executeWorkflowGraph } from '../workflows/executor.js'
import { evaluateToolResult } from './result-evaluator.js'
import { registerTool } from '../tools/registry.js'

registerTool({
  id: 'semantic-verification-send-test',
  description: 'Mock send tool for semantic verification tests; never sends.',
  inputSchema: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] },
  permissions: ['tool:approved'],
  validate: (input) => typeof input?.to === 'string',
  execute: async () => ({ sent: true, messageId: 'mock-only' }),
})

const toolEvidence = [{ kind: 'tool_execution', toolId: 'gmail_send', executionId: 'exec-1', status: 'completed' }]

test('adversarial fake Done with no evidence is unsupported and downgraded', () => {
  const guard = guardClaimedCompletion({
    status: 'completed', text: 'Done! Email sent successfully.', evidence: [],
  })
  assert.equal(guard.blocked, true)
  assert.equal(guard.status, 'incomplete')
  assert.equal(guard.complete, false)
  assert.match(guard.plain, /^Partial — not fully done\./)
  assert.match(guard.plain, /Next:/)
})

test('provider/note/attempt evidence never proves an external action', () => {
  for (const evidence of [
    [{ kind: 'provider_response', provider: 'x', model: 'y' }],
    [{ kind: 'note', note: 'looks done' }],
    [{ kind: 'attempt', attempt: 1 }],
    [{ kind: 'tool_execution', toolId: 'gmail_send', status: 'completed' }], // no id
    [{ kind: 'tool_execution', executionId: 'e1', status: 'pending_approval' }],
  ]) {
    const v = verifyClaimEvidence({ text: 'Posted it live.', evidence })
    assert.equal(v.verdict, 'unsupported', JSON.stringify(evidence))
  }
})

test('typed evidence proves completion: tool id, readback, URL+title, artifact hash', () => {
  assert.equal(verifyClaimEvidence({ text: 'Email sent.', evidence: toolEvidence }).verdict, 'verified')
  assert.equal(verifyClaimEvidence({
    text: 'Saved the setting.',
    evidence: [{ kind: 'readback', value: 'theme=dark' }],
  }).verdict, 'verified')
  assert.equal(verifyClaimEvidence({
    text: 'Opened the page at https://example.com/pricing',
    evidence: [{ kind: 'url', url: 'https://example.com/pricing', title: 'Pricing' }],
  }).verdict, 'verified')
  const sha = 'a'.repeat(64)
  assert.equal(verifyClaimEvidence({
    text: `Created the image file. Hash ${sha}`,
    evidence: [{ kind: 'artifact', fileId: 'f1', size: 2048, sha256: sha }],
  }).verdict, 'verified')
  assert.equal(hasStrongEvidence([], { messageId: 'm1' }), true)
  assert.equal(hasStrongEvidence([], { sent: true }), false)
})

test('mock/dry-run contradicts a Done claim', () => {
  const v = verifyClaimEvidence({
    text: 'Done, message sent.', evidence: [{ kind: 'dry_run' }], result: { mocked: true },
  })
  assert.equal(v.verdict, 'unsupported')
  assert.equal(v.mocked, true)
  assert.match(v.plain, /mock\/dry-run/)
  assert.match(v.next, /for real/)
})

test('unsupported numbers and dates are flagged even with real action evidence', () => {
  const v = verifyClaimEvidence({
    text: 'Email sent to 500 people on 2026-12-20 at 09:00.',
    evidence: toolEvidence,
    corpus: [toolEvidence],
  })
  assert.equal(v.verdict, 'partial')
  assert.ok(v.unsupported.some((c) => c.type === 'number' && c.value === 500))
  assert.ok(v.unsupported.some((c) => c.type === 'date'))
  assert.ok(v.supported.some((c) => c.type === 'completion'))
  // Same words, numbers/dates present in tool output corpus: verified.
  const ok = verifyClaimEvidence({
    text: 'Email sent to 500 people on 2026-12-20 at 09:00.',
    evidence: toolEvidence,
    corpus: [{ recipients: 500, sentAt: '2026-12-20 09:00' }],
  })
  assert.equal(ok.verdict, 'verified')
  // Echoing the owner's own number is supported via context.
  const echo = verifyClaimEvidence({
    text: 'Sent to your 500 contacts.', evidence: toolEvidence,
    corpus: [toolEvidence], contextText: 'send to my 500 contacts',
  })
  // contextText only applies when corpus is not overridden; check that path:
  const echo2 = verifyClaimEvidence({
    text: 'Sent to your 500 contacts.', evidence: toolEvidence,
    contextText: 'send to my 500 contacts',
  })
  assert.equal(echo2.verdict, 'verified')
  assert.equal(echo.verdict, 'partial')
})

test('evidence mismatch: claimed URL/hash differ from evidence', () => {
  const url = verifyClaimEvidence({
    text: 'Posted live at https://example.com/fake-post',
    evidence: [{ kind: 'url', url: 'https://example.com/real-post', title: 'Real' }],
  })
  assert.equal(url.verdict, 'partial')
  assert.match(url.unsupported[0].reason, /does not match evidence URL/)
  const hash = verifyClaimEvidence({
    text: `Created the file, hash ${'b'.repeat(64)}`,
    evidence: [{ kind: 'artifact', fileId: 'f1', size: 10, sha256: 'a'.repeat(64) }],
  })
  assert.ok(hash.unsupported.some((c) => c.type === 'hash' && /does not match/.test(c.reason)))
})

test('artifact claim needs artifact proof, not just a tool id', () => {
  const v = verifyClaimEvidence({ text: 'Created the video file for you.', evidence: toolEvidence })
  assert.equal(v.verdict, 'unsupported')
  assert.match(v.unsupported[0].reason, /artifact evidence/)
  assert.match(v.next, /hash/)
})

test('negations, futures and questions are not completion claims', () => {
  for (const text of [
    'I will send it tomorrow.',
    'Nothing was sent or posted.',
    'Want me to send it now?',
    'I could not send it; Gmail is not connected.',
    'Here is a draft. Nothing has been posted.',
  ]) {
    const v = verifyClaimEvidence({ text, evidence: [] })
    assert.equal(v.verdict, 'no_claims', text)
    assert.equal(v.complete, true, text)
  }
  assert.ok(extractClaims('Done! Sent to 1,500 people.').some((c) => c.type === 'number' && c.value === 1500))
})

test('partial: one claim proven, one invented — plain partial + next', () => {
  const guard = guardClaimedCompletion({
    status: 'verified',
    text: 'Email sent. It reached 9000 subscribers.',
    evidence: toolEvidence, corpus: [toolEvidence], downgradeStatus: 'partial',
  })
  assert.equal(guard.status, 'partial')
  assert.match(renderPlainPartial(guard.verification), /Verified: "Email sent\."/)
  assert.match(guard.plain, /Not verified:/)
  assert.match(guard.plain, /Next:/)
})

test('collectEvidence types browser results and rejects empty readbacks', () => {
  const items = collectEvidence(
    [{ kind: 'readback', value: '' }, { kind: 'artifact', size: 0 }],
    { url: 'https://example.com', title: 'Example', text: 'Page body' },
  )
  assert.ok(items.some((i) => i.kind === 'url' && i.valid && i.title === 'Example'))
  assert.ok(items.some((i) => i.kind === 'readback' && i.valid))
  assert.ok(items.some((i) => i.kind === 'readback' && !i.valid))
  assert.ok(items.some((i) => i.kind === 'artifact' && !i.valid))
})

// --- Integration: execution engine downgrades fake verified -------------

function planTask(id, overrides = {}) {
  return {
    id, description: `Do ${id}`, type: 'tool',
    requiredInputs: [{ kind: 'tool_output', description: 'Action result', toolId: 'semantic-verification-send-test' }],
    dependencies: [], expectedOutput: 'sent email',
    acceptanceCriteria: ['email sent'], riskClassification: 'medium',
    requiredCapability: 'tool_execution', specialistRole: 'execution', maxAttempts: 1,
    toolInput: { to: 'a@example.com' },
    completionConditions: ['proof recorded'], ...overrides,
  }
}

test('execution-engine: verified claim without typed evidence downgrades to incomplete', async () => {
  const report = await executePlanGraph({
    planGraph: { tasks: [planTask('send')] },
    dispatch: async (task, { onAuthorized }) => {
      onAuthorized({ agentId: 'execution', agentRunId: 'run-1' })
      return {
        status: 'verified',
        output: { text: 'Done! Email sent to 500 people.' },
        evidence: [{ kind: 'provider_response', provider: 'x', model: 'y' }],
        verification: { method: 'model_said_so', scope: 'task', checks: [] },
      }
    },
  })
  assert.equal(report.complete, false)
  assert.equal(report.tasks[0].status, 'incomplete')
  assert.match(report.tasks[0].verificationFailure, /^Partial — not fully done\./)
  assert.equal(report.tasks[0].semanticVerification.verdict, 'unsupported')
})

test('execution-engine: verified with tool-output evidence stays verified', async () => {
  const report = await executePlanGraph({
    planGraph: { tasks: [planTask('send')] },
    dispatch: async (task, { onAuthorized }) => {
      onAuthorized({ agentId: 'execution', agentRunId: 'run-1' })
      return {
        status: 'verified',
        output: { text: 'Email sent.', messageId: 'msg-9' },
        evidence: toolEvidence,
        verification: { method: 'registered_tool_verifier', scope: 'tool_result', checks: [] },
      }
    },
  })
  assert.equal(report.status, 'completed')
  assert.equal(report.tasks[0].status, 'verified')
})

// --- Integration: workflow executor parks unproven state-changing steps -

const wfTools = {
  read_it: { id: 'read_it', readOnly: true, requiresApproval: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, validate: () => true },
  send_it: { id: 'send_it', readOnly: false, requiresApproval: true,
    inputSchema: { type: 'object', properties: { body: { type: 'string' } }, required: ['body'], additionalProperties: false },
    validate: (i) => Boolean(i.body) },
}
const wfGraph = { name: 'g', trigger: { type: 'manual' }, steps: [
  { id: 'a', kind: 'tool', toolId: 'read_it', description: 'read', dependsOn: [], input: {}, approval: 'none', acceptanceCriteria: ['read'] },
  { id: 'b', kind: 'tool', toolId: 'send_it', description: 'send', dependsOn: ['a'],
    input: { body: '{{steps.a.output.text}}' }, approval: 'required', acceptanceCriteria: ['sent'] },
] }

test('workflow: bare {sent:true} with no typed proof parks uncertain, never verified', async () => {
  const result = await executeWorkflowGraph({
    graph: wfGraph, toolLookup: (id) => wfTools[id],
    dispatchTool: async ({ step }) => step.id === 'a'
      ? { status: 'verified', output: { text: 'hi' } }
      : { status: 'verified', output: { sent: true } },
  })
  assert.equal(result.status, 'uncertain')
  assert.equal(result.complete, false)
  assert.equal(result.steps[1].status, 'uncertain')
  assert.match(result.steps[1].error, /Partial — not fully done/)
  assert.ok(result.steps[1].evidence.some((e) => e.kind === 'semantic_verification'))
})

test('workflow: state-changing step with execution-id evidence verifies', async () => {
  const result = await executeWorkflowGraph({
    graph: wfGraph, toolLookup: (id) => wfTools[id],
    dispatchTool: async ({ step }) => step.id === 'a'
      ? { status: 'verified', output: { text: 'hi' } }
      : { status: 'verified', output: { sent: true, messageId: 'm1' },
          evidence: [{ kind: 'tool_execution', toolId: 'send_it', executionId: 'e1', status: 'completed' }] },
  })
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.steps.map((s) => s.status), ['verified', 'verified'])
})

// --- Integration: tool result evaluator ----------------------------------

test('evaluateToolResult rejects mocked/self-failed/invented-number results', () => {
  const tool = { verifyResult: () => true }
  assert.equal(evaluateToolResult(tool, { mocked: true, sent: true }).accepted, false)
  assert.equal(evaluateToolResult(tool, { success: false, sent: true }).accepted, false)
  const invented = evaluateToolResult(tool, { message: 'Sent to 500 people.', sent: true })
  assert.equal(invented.accepted, false)
  assert.match(invented.reason, /Partial/)
  assert.equal(evaluateToolResult(tool, { message: 'Sent to 500 people.', recipients: 500, messageId: 'm1' }).accepted, true)
  assert.equal(evaluateToolResult(tool, { sent: true, messageId: 'm1' }).accepted, true)
})

test('externalOnly: specialist prose "completed result" is not an external claim, "I sent it" is', () => {
  const prose = verifyClaimEvidence({
    text: 'A completed structured result. Done.', evidence: [], externalOnly: true,
  })
  assert.equal(prose.verdict, 'no_claims')
  const external = verifyClaimEvidence({
    text: 'I sent the email and posted the update.', evidence: [], externalOnly: true,
  })
  assert.equal(external.verdict, 'unsupported')
})

test('owner attempt2: fallback readback URLs and comma view counts are supported, partial not verified', () => {
  const output = {
    url: 'https://www.youtube.com/', title: 'YouTube', partial: true, verified_page: false,
    text: '1. Eat Everything (by MrBeast · 22,479,523 views · https://www.youtube.com/watch?v=abc123XYZ09)',
    agent: { state: 'partial', verified: false },
  }
  const v = verifyClaimEvidence({
    text: output.text, evidence: toolEvidence, result: output, corpus: [toolEvidence, { fallback_results: [{ title: 'Eat Everything', views: '22,479,523 views', url: 'https://www.youtube.com/watch?v=abc123XYZ09' }] }],
  })
  assert.equal(v.complete, true, JSON.stringify(v.unsupported))
  const ev = evaluateToolResult({ verifyResult: () => true }, output)
  assert.equal(ev.accepted, false)
  assert.equal(ev.partial, true)
})

test('browser titles mentioning video are not an artifact-creation claim', () => {
  const claims = extractClaims('Guest test completed: Public browser. YouTube results for deep sea volcanoes (search only; no video opened): Deepest Ocean Eruption Recorded.')
  assert.ok(!claims.some((c) => c.type === 'artifact'), JSON.stringify(claims))
  const created = extractClaims('I created the video file for you.')
  assert.ok(created.some((c) => c.type === 'artifact'))
})
