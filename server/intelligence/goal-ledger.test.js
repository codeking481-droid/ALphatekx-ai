import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyStepResult, checkpointLedger, classifyRecovery, createActionEnvelope,
  createGoalLedger, detectNoProgress, ledgerFromPlan, ledgerSummary,
  markProgress, replanLedger, resumeLedger,
} from './goal-ledger.js'

test('three verdicts: done needs typed evidence, mock is partial, approval is blocked', () => {
  let ledger = createGoalLedger({
    goal: 'Send the report',
    subgoals: [
      { id: 'draft', title: 'Draft report' },
      { id: 'send', title: 'Send report', dependsOn: ['draft'] },
    ],
  })
  assert.equal(ledger.verdict, 'partial')
  ledger = applyStepResult(ledger, 'draft', {
    status: 'verified',
    evidence: [{ kind: 'artifact', id: 'file-1', summary: 'report.pdf' }],
  })
  assert.equal(ledgerSummary(ledger).completed.length, 1)
  assert.equal(ledgerSummary(ledger).current.id, 'send')
  // Mock send can never become Done.
  ledger = applyStepResult(ledger, 'send', {
    status: 'verified',
    evidence: [{ kind: 'mock', summary: 'dry-run only' }],
  })
  assert.equal(ledger.verdict, 'partial')
  assert.match(ledgerSummary(ledger).blockers[0].message, /mock/i)
  // Approval pause is an explicit blocked verdict with a next step.
  ledger = applyStepResult(ledger, 'send', { status: 'awaiting_approval', approvalId: 'ap-1' })
  assert.equal(ledger.verdict, 'blocked')
  assert.match(ledger.nextAction, /Approvals/)
  // Real tool evidence completes it.
  ledger = applyStepResult(ledger, 'send', {
    status: 'verified',
    evidence: [{ kind: 'tool_output', id: 'msg-9', summary: 'sent, id msg-9' }],
  })
  assert.equal(ledger.verdict, 'done')
  assert.equal(ledgerSummary(ledger).remaining.length, 0)
})

test('claimed success without evidence stays partial, never fake Done', () => {
  let ledger = createGoalLedger({ goal: 'Post update', subgoals: [{ id: 'post', title: 'Post' }] })
  ledger = applyStepResult(ledger, 'post', { status: 'verified', evidence: [] })
  assert.equal(ledger.verdict, 'partial')
  assert.equal(ledger.subgoals[0].state, 'partial')
})

test('checkpoint/resume keeps verified steps and revives current as pending', () => {
  let ledger = createGoalLedger({
    goal: 'Two steps',
    subgoals: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B', state: 'current' },
    ],
  })
  ledger = applyStepResult(ledger, 'a', {
    evidence: [{ kind: 'readback', summary: 'observed value 42' }],
  })
  const checkpoint = checkpointLedger(ledger)
  const resumed = resumeLedger(JSON.parse(JSON.stringify(checkpoint)))
  assert.equal(resumed.subgoals[0].state, 'verified')
  assert.equal(resumed.subgoals[1].state, 'pending')
  assert.equal(resumeLedger({ ...checkpoint, hash: 'tampered' }), null)
  assert.equal(resumeLedger(null), null)
})

test('no-progress detection triggers replan that keeps verified evidence', () => {
  let ledger = createGoalLedger({
    goal: 'Stuck job',
    subgoals: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
  })
  ledger = applyStepResult(ledger, 'a', {
    evidence: [{ kind: 'url', url: 'https://example.com/a', summary: 'page verified' }],
  })
  for (let i = 0; i < 3; i += 1) ledger = markProgress(ledger)
  const check = detectNoProgress(ledger)
  assert.equal(check.stalled, true)
  assert.equal(check.action, 'replan')
  ledger = replanLedger(ledger, {
    reason: check.reason,
    subgoals: [{ id: 'b2', title: 'B via another road' }],
  })
  assert.equal(ledger.replans, 1)
  assert.deepEqual(ledger.subgoals.map((s) => s.id), ['a', 'b2'])
  assert.equal(ledger.subgoals[0].state, 'verified')
})

test('action envelope carries postcondition, risk and stable idempotency', () => {
  const envelope = createActionEnvelope({
    id: 'pay', toolId: 'pay_invoice', description: 'Pay invoice',
    expectedPostcondition: 'Receipt id read back', risk: 'high',
    snapshotRef: 'page#pay-button-3', groundedArgs: { invoice: 'INV-1' },
  })
  assert.equal(envelope.requiresApproval, true)
  assert.equal(envelope.snapshotRef, 'page#pay-button-3')
  assert.match(envelope.idempotencyKey, /^pay:/)
  const again = createActionEnvelope({
    id: 'pay', toolId: 'pay_invoice', description: 'Pay invoice',
    groundedArgs: { invoice: 'INV-1' },
  })
  assert.equal(again.idempotencyKey, envelope.idempotencyKey)
})

test('classified recovery: uncertain never auto-retries, quota switches lane', () => {
  const uncertain = classifyRecovery(new Error('timeout after send, outcome uncertain'))
  assert.equal(uncertain.category, 'uncertain')
  assert.equal(uncertain.autoRetry, false)
  assert.equal(uncertain.strategy, 'verify-before-retry')
  const quota = classifyRecovery(Object.assign(new Error('rate limit'), { upstreamStatus: 429 }))
  assert.equal(quota.strategy, 'switch-lane-or-cooldown')
  assert.equal(quota.autoRetry, true)
})

test('ledgerFromPlan maps execution report states and evidence', () => {
  const ledger = ledgerFromPlan({
    objective: { goal: 'Research then write', successCriteria: ['Written'], scopeConstraints: [] },
    planGraph: {
      tasks: [
        { id: 't1', description: 'Research', type: 'research', dependencies: [],
          requiredInputs: [], completionConditions: ['Sources read'] },
        { id: 't2', description: 'Write', type: 'drafting', dependencies: ['t1'],
          requiredInputs: [], completionConditions: ['Draft saved'] },
      ],
    },
    executionReport: {
      tasks: [
        { taskId: 't1', status: 'verified', attempts: 1,
          evidence: [{ kind: 'url', url: 'https://example.com', summary: 'source' }] },
        { taskId: 't2', status: 'awaiting_approval', attempts: 0, evidence: [], error: 'Needs approval' },
      ],
    },
  })
  assert.equal(ledger.verdict, 'blocked')
  assert.equal(ledgerSummary(ledger).completed[0].id, 't1')
  assert.equal(ledger.subgoals[1].action.expectedPostcondition, 'Draft saved')
})
