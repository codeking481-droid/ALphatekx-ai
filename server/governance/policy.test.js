import test from 'node:test'
import assert from 'node:assert/strict'
import { cautiousExecPolicy, classifyFailure, decideExecution } from './policy.js'

test('smart approvals allow reads, ask attended consequential work, deny unattended execution', () => {
  assert.equal(decideExecution({
    tool: { id: 'web_search', permissions: ['tool:read'] },
    approvalRequired: true,
  }).decision, 'allow')
  assert.equal(decideExecution({
    tool: { id: 'gmail_send', permissions: ['tool:approved'] },
    approvalRequired: true,
    executionContext: { source: 'chat', attended: true, mode: 'smart' },
  }).decision, 'ask')
  const unattended = decideExecution({
    tool: { id: 'gmail_send', permissions: ['tool:approved'] },
    approvalRequired: true,
    executionContext: { source: 'automation', attended: false },
  })
  assert.equal(unattended.decision, 'deny_now_queue_approval')
  assert.equal(unattended.context.mode, 'unattended-deny')
})

test('remembered grants never cover browser, computer, LinkedIn, or MCP', () => {
  for (const id of ['biz_browser', 'computer_click', 'linkedin_post', 'mcp__mail__send']) {
    assert.equal(decideExecution({
      tool: { id, permissions: ['tool:approved'] },
      approvalRequired: true,
      rememberedGrant: true,
    }).decision, 'ask')
  }
})

test('cautious exec is allowlist, ask-on-miss attended, fallback-deny unattended', () => {
  assert.equal(cautiousExecPolicy({ command: 'npm test', allowlisted: true }).decision, 'allow')
  assert.equal(cautiousExecPolicy({ command: 'rm -rf /' }).decision, 'ask')
  assert.equal(cautiousExecPolicy({
    command: 'rm -rf /',
    executionContext: { source: 'cron', attended: false },
  }).decision, 'deny')
  assert.equal(classifyFailure(new Error('provider 429 rate limit')), 'provider_rate_limit')
})

test('confirmation policy objects map from modes and carry waiting state', async () => {
  const { alwaysConfirm, confirmRisky, neverConfirm, normalizeConfirmationPolicy } = await import('./policy.js')
  assert.deepEqual(normalizeConfirmationPolicy(null, { mode: 'manual' }), { kind: 'always' })
  assert.deepEqual(normalizeConfirmationPolicy(null, { mode: 'smart' }),
    { kind: 'confirm_risky', threshold: 0.5, confirm_unknown: true })
  assert.deepEqual(confirmRisky({ threshold: 70 }), { kind: 'confirm_risky', threshold: 0.7, confirm_unknown: true })

  const tool = { id: 'gmail_send', permissions: ['tool:approved'] }
  const attended = { source: 'chat', attended: true, mode: 'smart' }
  // Default smart + unknown risk = today's ask, now with explicit state.
  const ask = decideExecution({ tool, approvalRequired: true, executionContext: attended })
  assert.equal(ask.decision, 'ask')
  assert.equal(ask.state, 'waiting_for_confirmation')
  assert.equal(ask.riskScore, null)
  // Known low risk under ConfirmRisky threshold runs; high risk asks.
  assert.equal(decideExecution({ tool, approvalRequired: true, executionContext: attended, riskScore: 0.2 }).decision, 'allow')
  assert.equal(decideExecution({ tool, approvalRequired: true, executionContext: attended, riskScore: 90 }).state, 'waiting_for_confirmation')
  assert.equal(decideExecution({
    tool, approvalRequired: true, executionContext: attended,
    confirmationPolicy: confirmRisky({ confirmUnknown: false }),
  }).decision, 'allow')
  // AlwaysConfirm asks even for reads; NeverConfirm waives ordinary
  // attended asks but never MCP/browser/LinkedIn/computer or unattended.
  assert.equal(decideExecution({
    tool: { id: 'web_search', permissions: ['tool:read'] }, approvalRequired: false,
    executionContext: attended, confirmationPolicy: alwaysConfirm(),
  }).decision, 'ask')
  assert.equal(decideExecution({
    tool, approvalRequired: true, executionContext: attended, confirmationPolicy: neverConfirm(),
  }).decision, 'allow')
  for (const id of ['mcp__mail__send', 'biz_browser_click', 'linkedin_post', 'computer_click']) {
    assert.equal(decideExecution({
      tool: { id, permissions: ['tool:approved'] }, approvalRequired: true,
      executionContext: attended, confirmationPolicy: neverConfirm(),
    }).decision, 'ask', id)
  }
  const unattended = decideExecution({
    tool, approvalRequired: true, confirmationPolicy: neverConfirm(), riskScore: 0,
    executionContext: { source: 'automation', attended: false },
  })
  assert.equal(unattended.decision, 'deny_now_queue_approval')
  assert.equal(unattended.state, 'waiting_for_confirmation')
})
