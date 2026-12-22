// Multi-project portfolio orchestration + durable autonomous manager.
//
// Biz does not run one chat at a time: projects, background jobs,
// automations, workflows and pending approvals form a portfolio of
// parallel goal ledgers. This module turns their stored rows into one
// honest control-room view (priorities, dependencies, status, blockers,
// next actions, background progress, approvals queue, resume points)
// and plans manager ticks: what is due, what retries, what resumes
// after leave-chat, and what is important enough to report. Routine
// progress stays silent; only approvals, blockers, failures and
// verified completions interrupt the owner.
//
// Pure planning over rows + one defensive DB read. It never executes a
// send/post/purchase and never approves anything itself.

import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import { decideNotification } from '../notifications/budget.js'
import {
  createGoalLedger, ledgerSummary, mapExecutionState, resumeLedger,
} from '../intelligence/goal-ledger.js'
import { parseScheduleIntent } from '../intelligence/scheduling.js'
import { reconcileExpiredApprovals } from '../jobs/expired-approvals.js'
import { plannedTaskFromRuns } from '../automations/planned-task.js'

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max)
}
function iso(value) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}
export function describeSchedule(schedule, timezone = 'UTC') {
  if (!schedule || typeof schedule !== 'object') return 'Manual / event trigger'
  const pad = (n) => String(Number(n) || 0).padStart(2, '0')
  if (schedule.kind === 'once') return `Once at ${schedule.at} (${timezone})`
  if (schedule.kind === 'daily') return `Every day ${pad(schedule.hour)}:${pad(schedule.minute)} (${timezone})`
  if (schedule.kind === 'weekly') {
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    return `Every ${days[Number(schedule.weekday)] || 'week'} ${pad(schedule.hour)}:${pad(schedule.minute)} (${timezone})`
  }
  if (schedule.kind === 'cron') return `Cron ${schedule.expression} (${timezone})`
  return `${schedule.kind || 'Scheduled'} (${timezone})`
}
function taskPrompt(steps) {
  const step = Array.isArray(steps) ? steps[0] : null
  return text(step?.input?.prompt || step?.description || '', 2000)
}
function lastRunSummary(run) {
  if (!run) return null
  const done = Array.isArray(run.what_was_done) ? run.what_was_done : []
  const first = done.find((item) => item?.result || item?.description)
  return {
    id: run.id,
    status: run.status === 'success' ? 'done' : run.status,
    startedAt: iso(run.started_at),
    completedAt: iso(run.completed_at),
    error: run.error ? text(run.error, 500) : null,
    approvalId: run.approval_id || null,
    scheduledFor: iso(run.scheduled_for),
    diagnostics: run.diagnostics && typeof run.diagnostics === 'object' ? run.diagnostics : {},
    summary: text(
      typeof first?.result === 'string' ? first.result
        : first?.result?.reply || first?.description || '', 500) || null,
  }
}

/** One automation row (+ its runs) as a control-room card + ledger. */
export function automationCard(automation, runs = [], { projectName = null, now = new Date(), approvalsById = new Map() } = {}) {
  const sorted = [...runs].sort((a, b) =>
    new Date(b.started_at || b.created_at || 0) - new Date(a.started_at || a.created_at || 0))
  const last = lastRunSummary(sorted[0])
  const running = sorted.find((run) => run.status === 'running')
  const maxRuns = Number.isInteger(automation.schedule?.maxRuns) ? automation.schedule.maxRuns : null
  const runsDone = Number(automation.runs_done ?? sorted.length) || 0
  const finished = maxRuns !== null && runsDone >= maxRuns && !running
  const overdue = automation.status === 'active' && automation.next_run_at &&
    new Date(automation.next_run_at) <= now
  const lastApproval = last?.approvalId ? approvalsById.get(last.approvalId) : null
  const lastApprovalExpired = lastApproval?.effectiveStatus === 'expired' &&
    (!lastApproval.execution_status || lastApproval.execution_status === 'pending_approval') &&
    (!lastApproval.agent_status || ['running', 'waiting_approval', 'blocked'].includes(lastApproval.agent_status))
  const blocker = overdue
    ? { kind: 'overdue', message: 'Due now — worker will run it or skip a stale slot and recompute the next run.', next: 'No action needed; refresh in a minute.' }
    : lastApprovalExpired
    ? { kind: 'approval_expired', message: 'Blocked — approval expired. Nothing ran.', next: 'Reissue the exact action or dismiss it in Approvals.', approvalId: last.approvalId }
    : automation.status === 'paused'
    ? { kind: 'paused', message: 'Paused by owner.', next: 'Resume to continue on schedule.' }
    : last?.approvalId && last.status !== 'done'
      ? { kind: 'approval', message: 'Last run is waiting for approval.', next: 'Approve or decline in Approvals.', approvalId: last.approvalId }
      : last?.status === 'failed'
        ? { kind: 'failed', message: last.error || 'Last run failed.', next: 'Run now to retry, or edit the task/schedule.' }
        : null
  const ledger = createGoalLedger({
    id: `automation:${automation.id}`,
    goal: automation.name,
    source: 'automation',
    projectId: automation.project_id || null,
    projectName,
    priority: automation.status === 'active' ? 2 : 4,
    subgoals: (Array.isArray(automation.steps) ? automation.steps : []).map((step, index) => ({
      id: `step-${index + 1}`,
      title: step.description || step.toolId || `Step ${index + 1}`,
      state: finished || last?.status === 'done' ? 'partial'
        : running ? 'current' : blocker ? 'blocked' : 'pending',
      evidence: last?.status === 'done'
        ? [{ kind: 'tool_output', id: last.id, summary: last.summary || 'Automation run completed.' }]
        : [],
      blocker,
    })),
    now,
  })
  // A recurring automation is never "done" from one run; cap at partial
  // unless its bounded series finished with a verified last run.
  if (!(finished && last?.status === 'done')) {
    for (const subgoal of ledger.subgoals) {
      if (subgoal.state === 'verified') subgoal.state = 'partial'
    }
  }
  return {
    id: automation.id,
    kind: 'automation',
    name: automation.name,
    status: finished ? 'completed' : automation.status,
    projectId: automation.project_id || null,
    projectName,
    task: taskPrompt(automation.steps),
    schedule: automation.schedule || null,
    scheduleLabel: describeSchedule(automation.schedule, automation.timezone),
    timezone: automation.timezone || 'UTC',
    nextRunAt: iso(automation.next_run_at),
    overdue: Boolean(overdue),
    runsDone,
    maxRuns,
    ...plannedTaskFromRuns({ steps: automation.steps, runs: sorted }),
    lastResult: last,
    progress: {
      percent: maxRuns ? Math.min(100, Math.round((runsDone / maxRuns) * 100)) : null,
      label: maxRuns ? `${runsDone}/${maxRuns} runs`
        : running ? 'Running now'
        : overdue ? 'Due now'
        : last?.status === 'skipped' ? 'Stale slot skipped; rescheduled'
        : last ? `Last run ${last.status}` : 'Never run — waiting for next run',
      running: Boolean(running),
    },
    blocker,
    approvals: last?.approvalId ? [{ id: last.approvalId, status: lastApproval?.effectiveStatus || 'pending' }] : [],
    ledger: ledgerSummary(ledger),
  }
}

export function workflowCard(workflow, runs = [], { projectName = null, now = new Date() } = {}) {
  const last = [...runs].sort((a, b) =>
    new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null
  const approvalStatus = workflow.version?.approvalStatus || workflow.approval_status || 'pending'
  const overdue = workflow.status === 'active' && workflow.next_run_at &&
    new Date(workflow.next_run_at) <= now
  const blocker = overdue
    ? { kind: 'overdue', message: 'Due now — worker will run it or skip a stale slot and recompute the next run.', next: 'No action needed; refresh in a minute.' }
    : approvalStatus !== 'approved'
    ? { kind: 'approval', message: 'Exact graph hash not approved yet.', next: 'Review the steps and approve the exact graph.' }
    : last?.status === 'blocked'
      ? { kind: 'approval_expired', message: 'Blocked — approval expired. Nothing ran.', next: 'Reissue the exact action or dismiss it in Approvals.' }
    : last?.status === 'awaiting_approval'
      ? { kind: 'approval', message: 'A run step is waiting for approval.', next: 'Approve or decline in Approvals.' }
      : last?.error
        ? { kind: last.status || 'failed', message: text(last.error, 500), next: 'Replay from the failed step; proven steps are skipped.' }
        : workflow.status === 'paused'
          ? { kind: 'paused', message: 'Paused by owner.', next: 'Resume to continue.' }
          : null
  const steps = workflow.preview?.steps || workflow.graph?.steps || []
  const ledger = createGoalLedger({
    id: `workflow:${workflow.id}`,
    goal: workflow.name,
    source: 'workflow',
    projectId: workflow.project_id || null,
    projectName,
    priority: workflow.status === 'active' ? 2 : 4,
    subgoals: steps.map((step) => ({
      id: String(step.id),
      title: step.description || step.id,
      dependsOn: step.dependsOn || step.depends_on || [],
      state: last?.status === 'completed' ? 'partial'
        : blocker && approvalStatus !== 'approved' ? 'awaiting_approval' : 'pending',
      blocker: approvalStatus !== 'approved' ? blocker : null,
    })),
  })
  return {
    id: workflow.id,
    kind: 'workflow',
    name: workflow.name,
    status: workflow.status,
    approvalStatus,
    graphHash: workflow.version?.graphHash || null,
    projectId: workflow.project_id || null,
    projectName,
    scheduleLabel: describeSchedule(workflow.schedule, workflow.timezone),
    timezone: workflow.timezone || 'UTC',
    nextRunAt: iso(workflow.next_run_at),
    overdue: Boolean(overdue),
    lastResult: last ? {
      id: last.id, status: last.status, startedAt: iso(last.started_at || last.created_at),
      completedAt: iso(last.completed_at), error: last.error ? text(last.error, 500) : null,
      summary: null, approvalId: null,
    } : null,
    progress: { percent: null, label: overdue ? 'Due now' : last ? `Last run ${last.status}` : 'Never run', running: last?.status === 'running' },
    blocker,
    steps: steps.map((step) => ({
      id: step.id, order: step.order, description: step.description,
      kind: step.kind, toolId: step.toolId || null,
      readOnly: step.readOnly === true, approval: step.approval,
      dependsOn: step.dependsOn || [],
    })),
    ledger: ledgerSummary(ledger),
  }
}

/**
 * Build the whole portfolio from rows. Parallel ledgers keep their own
 * verdicts; ordering is priority, then blocked/approval first, then
 * next run. Dependencies between projects/tasks are surfaced, and a
 * ledger whose dependency is not done is marked waiting, not runnable.
 */
export function buildPortfolio({
  projects = [], tasks = [], jobs = [], automations = [], automationRuns = [],
  workflows = [], workflowRuns = [], approvals = [], approvalCounts = null, ledgers = [], now = new Date(),
} = {}) {
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const runsByAutomation = groupBy(automationRuns, 'automation_id')
  const runsByWorkflow = groupBy(workflowRuns, 'workflow_id')
  const effectiveApprovalStatus = (item) => item.status === 'pending' &&
      item.expires_at && new Date(item.expires_at) <= now ? 'expired' : item.status
  const approvalsById = new Map(approvals.map((item) => [item.id, {
    ...item, effectiveStatus: effectiveApprovalStatus(item),
  }]))
  const approvalsByAgentRun = groupBy(
    approvals.filter((item) => item.agent_run_id), 'agent_run_id')
  const automationCards = automations
    .filter((item) => item.status !== 'deleted')
    .map((item) => automationCard(item, runsByAutomation.get(item.id) || [], {
      projectName: projectNames.get(item.project_id) || null, now, approvalsById,
    }))
  const workflowCards = workflows
    .filter((item) => item.status !== 'deleted')
    .map((item) => workflowCard(item, runsByWorkflow.get(item.id) || [], {
      projectName: projectNames.get(item.project_id) || null, now,
    }))

  const projectLedgers = projects.map((project) => {
    const own = tasks.filter((task) => task.project_id === project.id)
    const ledger = createGoalLedger({
      id: `project:${project.id}`,
      goal: project.name,
      source: 'project',
      projectId: project.id,
      projectName: project.name,
      priority: 3,
      subgoals: own.map((task) => ({
        id: String(task.id),
        title: task.title,
        dependsOn: (task.dependencies || []).map(String),
        state: task.status === 'completed' ? 'partial' : mapExecutionState(task.status),
        evidence: task.status === 'completed'
          ? [{ kind: 'readback', summary: `Task "${task.title}" is recorded completed.` }]
          : [],
        blocker: task.status === 'blocked'
          ? { kind: 'dependency', message: 'A dependency is not verified yet.', next: 'Finish the dependency first; Biz keeps this queued.' }
          : null,
      })),
      now,
    })
    return { project, ledger: ledgerSummary(ledger) }
  })

  const background = jobs
    .filter((job) => ['queued', 'running', 'waiting_approval', 'blocked'].includes(job.status))
    .map((job) => {
      const checkpoint = job.progress?.checkpoint || job.progress?.partial || null
      const resumed = resumeLedger(checkpoint?.goalLedger || checkpoint)
      const directApproval = job.approval_id ? approvalsById.get(job.approval_id) : null
      const runApprovals = job.agent_run_id ? (approvalsByAgentRun.get(job.agent_run_id) || []) : []
      const expiredApproval = directApproval?.effectiveStatus === 'expired' ? directApproval
        : runApprovals.find((item) => effectiveApprovalStatus(item) === 'expired')
      const hasLiveApproval = runApprovals.some((item) => effectiveApprovalStatus(item) === 'pending')
      const expiredMarker = job.progress?.blocked_reason === 'approval_expired' ||
        job.progress?.stage === 'approval_expired'
      const blockedExpired = (job.status === 'blocked' && (expiredApproval || expiredMarker)) ||
        (job.status === 'waiting_approval' && expiredApproval &&
          (directApproval || !hasLiveApproval))
      const status = blockedExpired ? 'blocked' : job.status
      const blocker = blockedExpired ? {
        kind: 'approval_expired',
        message: 'Blocked — approval expired. Nothing ran.',
        next: 'Reissue the exact action or dismiss it in Approvals.',
        approvalId: expiredApproval?.id || job.approval_id || job.progress?.approval_id || null,
      } : status === 'blocked' ? {
        kind: 'blocked',
        message: text(job.progress?.message || 'This background task is blocked.', 300),
        next: 'Open the task to resolve or dismiss it; Biz can still take new work.',
        approvalId: job.approval_id || null,
      } : status === 'waiting_approval' ? {
        kind: 'approval', message: 'Background task waiting for approval.',
        next: 'Approve or decline in Approvals.',
        approvalId: job.approval_id || null,
      } : null
      return {
        id: job.id,
        status,
        storedStatus: job.status,
        approvalId: blocker?.approvalId || job.approval_id || null,
        approvalStatus: blockedExpired ? 'expired' : status === 'waiting_approval' ? 'pending' : null,
        blocker,
        message: text(job.message || job.input?.message || job.progress?.message || 'Background task', 300),
        stage: blockedExpired ? 'approval_expired' : job.progress?.stage || status,
        progressMessage: blockedExpired
          ? 'Blocked — approval expired. Nothing ran. Reissue the exact action or dismiss it in Approvals.'
          : text(job.progress?.message || '', 300) || null,
        projectId: job.input?.project_id || job.project_id || null,
        ledger: resumed ? ledgerSummary(resumed) : null,
        resumePoint: blockedExpired
          ? { current: 'Approval expired', verdict: 'blocked' }
          : resumed
            ? { current: ledgerSummary(resumed).current?.title || null, verdict: resumed.verdict }
            : { current: job.progress?.message || null, verdict: 'partial' },
        updatedAt: iso(job.updated_at),
        leaveChatSafe: true,
      }
    })

  const effectiveApproval = effectiveApprovalStatus
  const approvalCard = (item) => ({
    id: item.id,
    description: text(item.description, 500),
    status: effectiveApproval(item),
    createdAt: iso(item.created_at),
    expiresAt: iso(item.expires_at),
    next: effectiveApproval(item) === 'expired'
      ? 'Expired — nothing ran. Reissue the exact action or dismiss it in Approvals.'
      : 'Approve or decline in Approvals; the paused work resumes from its checkpoint.',
  })
  // One pending definition everywhere (Automations, Approvals, badge):
  // live, undecided, and still decidable — a pending row whose task has
  // ended is stale, not "needs approval". Rows without lifecycle fields
  // (pure fixtures) count as decidable.
  const decidable = (item) =>
    (!item.execution_status || item.execution_status === 'pending_approval') &&
    (!item.agent_status || ['running', 'waiting_approval', 'blocked'].includes(item.agent_status))
  const approvalsQueue = approvals
    .filter((item) => effectiveApproval(item) === 'pending' && decidable(item))
    .map(approvalCard)
  // Expired counts only what can still be reissued/dismissed. An
  // expired row whose task already ended is history; counting it
  // pinned the lead agent Blocked forever with nothing to clear.
  const expiredApprovalsQueue = approvals
    .filter((item) => effectiveApproval(item) === 'expired' && decidable(item)).map(approvalCard)

  const allLedgers = [
    ...ledgers.map((ledger) => ledgerSummary(ledger)),
    ...projectLedgers.map((item) => item.ledger),
    ...automationCards.map((item) => item.ledger),
    ...workflowCards.map((item) => item.ledger),
    ...background.filter((item) => item.ledger).map((item) => item.ledger),
  ].sort(compareLedgers)

  const blockers = [
    ...automationCards.filter((c) => c.blocker).map((c) => ({ source: c.name, ...c.blocker })),
    ...workflowCards.filter((c) => c.blocker).map((c) => ({ source: c.name, ...c.blocker })),
    ...background.filter((j) => j.blocker)
      .map((j) => ({ source: j.message, ...j.blocker })),
  ]
  const nextRuns = [...automationCards, ...workflowCards]
    .filter((card) => card.status === 'active' && card.nextRunAt)
    .sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt))

  return {
    generatedAt: iso(now),
    summary: {
      projects: projects.length,
      activeAutomations: automationCards.filter((c) => c.status === 'active').length,
      pausedAutomations: automationCards.filter((c) => c.status === 'paused').length,
      activeWorkflows: workflowCards.filter((c) => c.status === 'active').length,
      pausedWorkflows: workflowCards.filter((c) => c.status === 'paused' || c.status === 'draft').length,
      backgroundJobs: background.filter((j) => j.status !== 'blocked').length,
      backgroundTotal: background.length,
      blockedBackgroundJobs: background.filter((j) => j.status === 'blocked').length,
      waitingApprovalJobs: background.filter((j) => j.status === 'waiting_approval').length,
      // Totals come from the full count query (queues are capped
      // previews), but a summary must never read lower than the queue
      // shown beside it if the two reads race.
      pendingApprovals: Math.max(approvalCounts?.pending ?? 0, approvalsQueue.length),
      expiredApprovals: Math.max(approvalCounts?.expired ?? 0, expiredApprovalsQueue.length),
      blockers: blockers.length,
      nextRunAt: nextRuns[0]?.nextRunAt || null,
      nextRunName: nextRuns[0]?.name || null,
    },
    ledgers: allLedgers,
    projects: projectLedgers.map(({ project, ledger }) => ({
      id: project.id, name: project.name, description: project.description || '',
      ledger,
      nextAction: ledger.nextAction,
    })),
    automations: automationCards,
    workflows: workflowCards,
    background,
    approvalsQueue,
    expiredApprovalsQueue,
    blockers,
    nextActions: allLedgers
      .filter((ledger) => ledger.verdict !== 'done')
      .slice(0, 10)
      .map((ledger) => ({ goal: ledger.goal, verdict: ledger.verdict, next: ledger.nextAction })),
  }
}
function groupBy(rows, key) {
  const map = new Map()
  for (const row of rows || []) {
    if (!map.has(row[key])) map.set(row[key], [])
    map.get(row[key]).push(row)
  }
  return map
}
function compareLedgers(a, b) {
  const rank = (ledger) => ledger.verdict === 'blocked' ? 0 : ledger.verdict === 'partial' ? 1 : 2
  return (a.priority - b.priority) || (rank(a) - rank(b)) ||
    String(a.goal).localeCompare(String(b.goal))
}

/**
 * One autonomous-manager tick (planning only). Due recurring work,
 * retries with backoff, leave-chat resumes and approval waits are
 * listed; reports are important-only through the notification budget.
 */
export function planManagerTick(portfolio, {
  now = new Date(), timezone = 'Africa/Lagos', sentToday = [],
} = {}) {
  const at = now instanceof Date ? now : new Date(now)
  const actions = []
  const reports = []
  for (const card of [...(portfolio.automations || []), ...(portfolio.workflows || [])]) {
    if (card.status === 'active' && card.nextRunAt && new Date(card.nextRunAt) <= at) {
      actions.push({ type: 'run_due', id: card.id, kind: card.kind, name: card.name,
        idempotencyKey: `${card.kind}:${card.id}:${card.nextRunAt}`,
        note: 'Due recurring work; consequential steps still pause for approval.' })
    }
    if (card.lastResult?.status === 'failed') {
      actions.push({ type: 'retry', id: card.id, kind: card.kind, name: card.name,
        backoffMs: 5 * 60_000, note: 'Retry once after backoff; keep last evidence, never fake the result.' })
      reports.push({ klass: 'interrupt', dedupeKey: `failed:${card.id}:${card.lastResult.id}`,
        message: `${card.name} failed: ${card.lastResult.error || 'see run history'}. Biz will retry; nothing was faked as done.` })
    }
  }
  for (const job of portfolio.background || []) {
    actions.push({
      type: job.status === 'blocked' ? 'blocked_expired_approval'
        : job.status === 'waiting_approval' ? 'wait_approval' : 'resume_background',
      id: job.id, kind: 'job', name: job.message,
      note: job.status === 'blocked'
        ? 'Approval expired; nothing ran and nothing resumes until the exact action is reissued and approved.'
        : 'Leave-chat safe: the durable job continues/resumes from its checkpoint without the chat open.',
    })
  }
  for (const approval of portfolio.expiredApprovalsQueue || []) {
    reports.push({ klass: 'digest', dedupeKey: `approval-expired:${approval.id}`,
      message: `Expired approval (nothing ran): ${approval.description}` })
  }
  for (const approval of portfolio.approvalsQueue || []) {
    reports.push({ klass: 'interrupt', dedupeKey: `approval:${approval.id}`,
      message: `Approval needed: ${approval.description}` })
  }
  for (const ledger of portfolio.ledgers || []) {
    if (ledger.verdict === 'done') {
      reports.push({ klass: 'digest', dedupeKey: `done:${ledger.id}`,
        message: `Done with evidence: ${ledger.goal}` })
    } else if (ledger.verdict === 'blocked' && ledger.blockers?.[0]?.kind !== 'approval') {
      reports.push({ klass: 'interrupt', dedupeKey: `blocked:${ledger.id}`,
        message: `Blocked: ${ledger.goal} — ${ledger.blockers?.[0]?.message || ledger.verdictReason}` })
    }
  }
  const decided = reports.map((report) => ({
    ...report,
    decision: decideNotification({
      klass: report.klass, dedupeKey: report.dedupeKey, now: at, timezone, sentToday,
      urgent: report.klass === 'interrupt',
    }),
  }))
  return {
    at: at.toISOString(),
    actions,
    reports: decided,
    silent: decided.filter((r) => r.decision.action !== 'push').length,
    push: decided.filter((r) => r.decision.action === 'push').length,
    note: 'Important only: approvals, blockers, failures and verified completions report; routine progress stays in the control room.',
  }
}

/**
 * LinkedIn 30-day plan as a mock proof ledger. Parses the owner spec,
 * builds 30 daily subgoals and stops at awaiting_approval. It creates
 * no post, no schedule row and no approval — proof only.
 */
export function buildLinkedIn30DayMockProof({
  message = 'Create LinkedIn posts for 1 month, 1 per day at 9am, show 30-day plan first',
  timezone = 'Africa/Lagos', now = new Date(),
} = {}) {
  const intent = parseScheduleIntent(message, { timezone, now })
  const count = intent?.count || 30
  const ledger = createGoalLedger({
    id: 'linkedin-30day-mock-proof',
    goal: 'LinkedIn 30-day plan (mock proof — nothing posted)',
    source: 'linkedin_mock',
    priority: 2,
    successCriteria: [
      '30 different professional-English posts, 1 per day at 09:00 Africa/Lagos',
      'Plan shown for approval first; nothing queues or posts before approval',
    ],
    constraints: ['Mock only in this proof', 'Pending LinkedIn drafts are untouched'],
    subgoals: [
      { id: 'plan', title: 'Show the 30-day plan first', state: 'partial',
        evidence: [{ kind: 'mock', summary: 'Plan preview only; no schedule row created.' }] },
      { id: 'approval', title: 'Owner approves the exact plan', state: 'awaiting_approval',
        blocker: { kind: 'approval', message: 'Waiting for owner approval of the exact 30-day plan.',
          next: 'Approve in Approvals to queue the series; until then nothing posts.' } },
      ...Array.from({ length: count }, (_, index) => ({
        id: `day-${index + 1}`,
        title: `Day ${index + 1} post at 09:00 ${timezone}`,
        dependsOn: ['approval'],
        state: 'pending',
      })),
    ],
    now,
  })
  return {
    mock: true,
    posted: false,
    queued: 0,
    intent: intent ? {
      mode: intent.mode, count: intent.count, intervalMinutes: intent.intervalMinutes,
      time: intent.time, timezone: intent.timezone, scheduledAt: intent.scheduledAt,
      sameText: intent.sameText,
    } : null,
    ledger: ledgerSummary(ledger),
  }
}

/** Defensive DB read for the control room / portfolio endpoint. */
export async function getPortfolio({ userId, database = pool, now = new Date() } = {}) {
  // Control-room truth first: expired approvals block their paused work
  // before any counts/labels are read. Derivation below still covers a
  // reconciliation hiccup, and nothing executes here.
  await reconcileExpiredApprovals({ database, now, userId }).catch((error) => {
    log('warn', 'portfolio.expired_approval_reconcile.failed', {
      userId, error: { name: error.name, code: error.code || null,
        message: text(error.message, 300) },
    })
  })
  const read = async (label, sql, values = [userId]) => {
    try {
      const { rows } = await database.query(sql, values)
      return rows
    } catch (error) {
      log('warn', 'portfolio.read.failed', {
        userId, label, error: { name: error.name, code: error.code || null,
          message: text(error.message, 300) },
      })
      return []
    }
  }
  const [projects, tasks, jobs, automations, automationRuns, workflows, workflowRuns, approvals, approvalCountRows] =
    await Promise.all([
      read('projects', 'SELECT id, name, description, created_at, updated_at FROM projects WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100'),
      read('tasks', 'SELECT id, project_id, title, status, dependencies, updated_at FROM tasks WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 300'),
      read('jobs', `SELECT id, status, progress, input, approval_id, agent_run_id, created_at, updated_at FROM jobs
        WHERE user_id = $1 AND status IN ('queued','running','waiting_approval','blocked')
        ORDER BY updated_at DESC LIMIT 50`),
      read('automations', `SELECT a.*, (SELECT count(*)::integer FROM automation_runs r WHERE r.automation_id = a.id) AS runs_done
        FROM automations a WHERE a.user_id = $1 AND a.status <> 'deleted' ORDER BY a.updated_at DESC LIMIT 100`),
      read('automation_runs', `SELECT * FROM automation_runs WHERE user_id = $1
        ORDER BY created_at DESC LIMIT 300`),
      read('workflows', `SELECT w.*, v.graph, v.graph_hash, v.approval_status FROM workflows w
        LEFT JOIN workflow_versions v ON v.id = w.current_version_id
        WHERE w.user_id = $1 AND w.status <> 'deleted' ORDER BY w.updated_at DESC LIMIT 100`),
      read('workflow_runs', `SELECT id, workflow_id, status, error, started_at, completed_at, created_at
        FROM workflow_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 300`),
      read('approvals', `SELECT a.id, a.description, a.status, a.created_at, a.expires_at,
          e.agent_run_id, e.status AS execution_status, r.status AS agent_status
        FROM approval_requests a
        LEFT JOIN tool_executions e ON e.id = a.tool_execution_id
        LEFT JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
        WHERE a.user_id = $1 AND (a.status = 'expired' OR a.status = 'pending')
        ORDER BY CASE WHEN a.status='pending' AND (a.expires_at IS NULL OR a.expires_at > now()) THEN 0 ELSE 1 END,
          a.created_at DESC LIMIT 50`),
      // Same pending definition as Approvals/badge: live and decidable.
      read('approval_counts', `SELECT
          count(*) FILTER (WHERE a.status='pending'
            AND (a.expires_at IS NULL OR a.expires_at > now())
            AND e.status = 'pending_approval'
            AND (r.status IS NULL OR r.status IN ('running','waiting_approval','blocked')))::integer AS pending,
          count(*) FILTER (WHERE (a.status='expired'
              OR (a.status='pending' AND a.expires_at <= now()))
            AND e.status = 'pending_approval'
            AND (r.status IS NULL OR r.status IN ('running','waiting_approval','blocked')))::integer AS expired
        FROM approval_requests a
        LEFT JOIN tool_executions e ON e.id = a.tool_execution_id
        LEFT JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
        WHERE a.user_id = $1`),
    ])
  const portfolio = buildPortfolio({
    projects, tasks, jobs, automations, automationRuns, workflows, workflowRuns, approvals,
    approvalCounts: approvalCountRows[0] || null, now,
  })
  return { ...portfolio, managerTick: planManagerTick(portfolio, { now }) }
}
