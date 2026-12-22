import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLinkedIn30DayMockProof, buildPortfolio, describeSchedule, planManagerTick,
} from './manager.js'

const now = new Date('2026-12-18T08:00:00.000Z')
function fixture() {
  return buildPortfolio({
    now,
    projects: [{ id: 'p1', name: 'Biz Launch', description: '' }],
    tasks: [
      { id: 't1', project_id: 'p1', title: 'Landing page', status: 'completed', dependencies: [] },
      { id: 't2', project_id: 'p1', title: 'Launch post', status: 'blocked', dependencies: ['t1'] },
    ],
    jobs: [{
      id: 'j1', status: 'running', updated_at: now,
      input: { message: 'Research competitors', project_id: 'p1' },
      progress: { stage: 'browsing', message: 'Reading sources' },
    }],
    automations: [
      {
        id: 'a1', name: 'Daily LinkedIn draft', status: 'active', project_id: 'p1',
        timezone: 'Africa/Lagos', schedule: { kind: 'daily', hour: 9, minute: 0 },
        next_run_at: '2026-12-18T08:00:00.000Z', runs_done: 4,
        steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Draft a LinkedIn post' },
          description: 'Run through Biz and approval flow.' }],
      },
      {
        id: 'a2', name: 'Paused watch', status: 'paused', project_id: null,
        timezone: 'Africa/Lagos', schedule: { kind: 'cron', expression: '0 */6 * * *' },
        next_run_at: null, runs_done: 1,
        steps: [{ toolId: 'biz_chat_task', input: { prompt: 'Watch prices' }, description: 'Watch' }],
      },
    ],
    automationRuns: [{
      id: 'r1', automation_id: 'a1', status: 'success',
      started_at: '2026-12-17T08:00:00.000Z', completed_at: '2026-12-17T08:02:00.000Z',
      what_was_done: [{ description: 'Draft', result: { reply: 'Draft ready in Approvals.' } }],
      error: null, approval_id: null,
    }],
    workflows: [{
      id: 'w1', name: 'Morning brief graph', status: 'draft', project_id: 'p1',
      timezone: 'Africa/Lagos', schedule: { kind: 'daily', hour: 8, minute: 0 },
      next_run_at: null, approval_status: 'pending', graph_hash: 'abc',
      graph: { steps: [{ id: 's1', description: 'Read calendar', dependsOn: [] }] },
    }],
    workflowRuns: [],
    approvals: [{
      id: 'ap1', description: 'Post to LinkedIn', status: 'pending',
      created_at: now, expires_at: null,
    }],
  })
}

test('portfolio: parallel ledgers, priorities, blockers, approvals, background', () => {
  const portfolio = fixture()
  assert.equal(portfolio.summary.activeAutomations, 1)
  assert.equal(portfolio.summary.pausedAutomations, 1)
  assert.equal(portfolio.summary.pendingApprovals, 1)
  assert.equal(portfolio.summary.backgroundJobs, 1)
  assert.equal(portfolio.automations[0].projectName, 'Biz Launch')
  assert.equal(portfolio.automations[0].scheduleLabel, 'Every day 09:00 (Africa/Lagos)')
  assert.equal(portfolio.automations[0].lastResult.status, 'done')
  assert.equal(portfolio.automations[1].blocker.kind, 'paused')
  assert.equal(portfolio.workflows[0].blocker.kind, 'approval')
  assert.equal(portfolio.background[0].leaveChatSafe, true)
  assert.ok(portfolio.ledgers.length >= 4)
  assert.ok(portfolio.nextActions.length > 0)
  // Recurring automation with one good run is partial, never Done.
  assert.equal(portfolio.automations[0].ledger.verdict, 'partial')
})

test('manager tick: due work runs, failures retry, reports are important-only', () => {
  const portfolio = fixture()
  const tick = planManagerTick(portfolio, { now })
  assert.ok(tick.actions.some((a) => a.type === 'run_due' && a.id === 'a1'))
  assert.ok(tick.actions.some((a) => a.type === 'resume_background'))
  assert.ok(tick.reports.some((r) => /Approval needed/.test(r.message)))
  assert.match(tick.note, /Important only/)
  const due = tick.actions.find((a) => a.type === 'run_due')
  assert.match(due.idempotencyKey, /automation:a1:/)
})

test('LinkedIn 30-day mock proof: plan first, approval blocked, nothing posted', () => {
  const proof = buildLinkedIn30DayMockProof({ now: new Date('2026-12-18T07:00:00.000Z') })
  assert.equal(proof.mock, true)
  assert.equal(proof.posted, false)
  assert.equal(proof.queued, 0)
  assert.equal(proof.intent.count, 30)
  assert.equal(proof.intent.time, '09:00')
  assert.equal(proof.intent.timezone, 'Africa/Lagos')
  assert.equal(proof.ledger.verdict, 'blocked')
  assert.equal(proof.ledger.remaining.filter((s) => s.id.startsWith('day-')).length, 30)
  assert.match(proof.ledger.blockers[0].next, /nothing posts/)
})

test('describeSchedule covers once/daily/weekly/cron honestly', () => {
  assert.match(describeSchedule({ kind: 'once', at: '2026-12-20T09:00' }, 'Africa/Lagos'), /Once/)
  assert.match(describeSchedule({ kind: 'weekly', weekday: 1, hour: 9, minute: 30 }, 'UTC'), /Monday 09:30/)
  assert.match(describeSchedule(null), /Manual/)
})

test('approval truth: expired pending is not pending, counts separate', () => {
  const portfolio = buildPortfolio({
    now,
    approvals: [
      { id: 'live', description: 'Send', status: 'pending', created_at: now, expires_at: '2026-12-19T08:00:00Z' },
      { id: 'old', description: 'Post', status: 'pending', created_at: now, expires_at: '2026-12-17T08:00:00Z' },
      { id: 'gone', description: 'Post 2', status: 'expired', created_at: now, expires_at: '2026-12-16T08:00:00Z' },
    ],
    approvalCounts: { pending: 1, expired: 2 },
  })
  assert.equal(portfolio.summary.pendingApprovals, 1)
  assert.equal(portfolio.summary.expiredApprovals, 2)
  assert.deepEqual(portfolio.approvalsQueue.map((a) => a.id), ['live'])
  assert.deepEqual(portfolio.expiredApprovalsQueue.map((a) => a.id), ['old', 'gone'])
  const tick = planManagerTick(portfolio, { now })
  assert.ok(tick.reports.some((r) => r.klass === 'digest' && /Expired approval/.test(r.message)))
  assert.ok(!tick.reports.some((r) => r.klass === 'interrupt' && /Post/.test(r.message)))
})

test('overdue automation card says due now with last result progress', () => {
  const portfolio = fixture()
  const card = portfolio.automations[0]
  assert.equal(card.overdue, true)
  assert.equal(card.blocker.kind, 'overdue')
  assert.equal(card.progress.label, 'Due now')
  assert.equal(card.lastResult.status, 'done')
})

test('background truth: expired approval blocks stale waiting job, pending 0 expired 8', () => {
  const approvals = Array.from({ length: 8 }, (_, i) => ({
    id: `expired-${i}`, description: `Action ${i}`, status: 'pending',
    created_at: now, expires_at: '2026-12-17T08:00:00Z', agent_run_id: `run-${i}`,
  }))
  const jobs = Array.from({ length: 7 }, (_, i) => ({
    id: `job-${i}`, status: 'waiting_approval', approval_id: `expired-${i}`,
    agent_run_id: `run-${i}`, updated_at: now,
    input: { message: `Task ${i}` },
    progress: { stage: 'awaiting_approval', message: 'Waiting for approval before using the requested tool.' },
  }))
  const portfolio = buildPortfolio({
    now, jobs, approvals, approvalCounts: { pending: 0, expired: 8 },
  })
  assert.equal(portfolio.summary.pendingApprovals, 0)
  assert.equal(portfolio.summary.expiredApprovals, 8)
  assert.equal(portfolio.summary.backgroundJobs, 0)
  assert.equal(portfolio.summary.blockedBackgroundJobs, 7)
  assert.equal(portfolio.summary.waitingApprovalJobs, 0)
  assert.ok(portfolio.background.every((job) =>
    job.status === 'blocked' && job.stage === 'approval_expired' &&
    job.blocker.kind === 'approval_expired' && /Nothing ran/.test(job.progressMessage)))
  const tick = planManagerTick(portfolio, { now })
  assert.equal(tick.actions.filter((a) => a.type === 'blocked_expired_approval').length, 7)
  assert.ok(!tick.actions.some((a) => a.type === 'wait_approval' || a.type === 'resume_background'))
})

test('count consistency: stale pending is not needs-approval, summary never below queue', () => {
  const portfolio = buildPortfolio({
    now,
    approvals: [
      { id: 'live', description: 'Send', status: 'pending', created_at: now,
        expires_at: '2026-12-19T08:00:00Z', execution_status: 'pending_approval', agent_status: 'waiting_approval' },
      { id: 'stale', description: 'Old send', status: 'pending', created_at: now,
        expires_at: '2026-12-19T08:00:00Z', execution_status: 'pending_approval', agent_status: 'completed' },
      { id: 'gone', description: 'Post', status: 'expired', created_at: now,
        expires_at: '2026-12-16T08:00:00Z', execution_status: 'pending_approval', agent_status: 'blocked' },
    ],
    // A racing/under-counted totals read must not contradict the queues.
    approvalCounts: { pending: 0, expired: 0 },
  })
  assert.deepEqual(portfolio.approvalsQueue.map((a) => a.id), ['live'])
  assert.equal(portfolio.summary.pendingApprovals, 1)
  assert.equal(portfolio.summary.expiredApprovals, 1)
  // Blocked jobs and expired approvals stay separate counts.
  assert.equal(portfolio.summary.blockedBackgroundJobs, 0)
})

test('expired history from ended tasks is not counted; non-expired blocked job is not mislabelled', () => {
  const portfolio = buildPortfolio({
    now,
    approvals: [
      { id: 'history', description: 'Old', status: 'expired', created_at: now,
        expires_at: '2026-12-16T08:00:00Z', execution_status: 'cancelled', agent_status: 'completed' },
      { id: 'actionable', description: 'Post', status: 'expired', created_at: now,
        expires_at: '2026-12-16T08:00:00Z', execution_status: 'pending_approval', agent_status: 'blocked' },
    ],
    jobs: [{ id: 'job-x', status: 'blocked', updated_at: now,
      input: { message: 'Waiting on a dependency' },
      progress: { stage: 'dependency', message: 'Waiting on a dependency to finish.' } }],
  })
  assert.deepEqual(portfolio.expiredApprovalsQueue.map((a) => a.id), ['actionable'])
  assert.equal(portfolio.summary.expiredApprovals, 1)
  assert.equal(portfolio.background[0].blocker.kind, 'blocked')
  assert.doesNotMatch(portfolio.background[0].progressMessage, /approval expired/i)
})
