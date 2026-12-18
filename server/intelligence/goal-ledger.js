// Unified explicit goal ledger (host-owned observe-plan-act-verify).
//
// One durable, serializable record for every unit of Biz work — a chat
// job, a project, an automation, a workflow, a LinkedIn series — so the
// host (not the model) always knows: the goal contract, subgoals,
// what is completed / current / remaining, typed evidence, blockers,
// classified recovery, and exactly one of three verdicts:
//
//   done     every required subgoal verified with typed evidence
//   partial  some verified work kept, more remains (never fake Done)
//   blocked  approval / input / dependency / exhausted recovery stops it
//
// Mock, dry-run and attempt records are evidence of *not* executing and
// can never promote a subgoal to verified. The ledger is plain JSON so
// it rides inside jobs.progress.checkpoint and resumes after a worker
// kill, a leave-chat gap, or an approval pause without re-doing proven
// steps. Pure functions only: no I/O, no model calls, no execution, so
// this layer can never weaken approvals or invent a result.

import { createHash } from 'node:crypto'
import { classifyFailure } from '../observability/never-dead-end.js'

export const GOAL_LEDGER_VERSION = 1
export const LEDGER_VERDICTS = Object.freeze(['done', 'partial', 'blocked'])
export const SUBGOAL_STATES = Object.freeze([
  'pending', 'current', 'verified', 'partial', 'blocked',
  'awaiting_approval', 'awaiting_input', 'failed', 'cancelled',
])
const RISK_LEVELS = ['low', 'medium', 'high', 'critical']
const STRONG_EVIDENCE = new Set(['readback', 'artifact', 'url', 'tool_output', 'verified_page', 'file'])
const MOCK_EVIDENCE = new Set(['mock', 'dry_run', 'dry-run', 'simulated'])

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max)
}
function list(value, max = 50) {
  return Array.isArray(value) ? value.slice(0, max) : []
}
function nowIso(now) {
  const date = now instanceof Date ? now : now ? new Date(now) : new Date()
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}
export function stableHash(value) {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')
}

/** One planned action, declared before it runs. */
export function createActionEnvelope({
  id, kind = 'tool', toolId = null, description = '',
  expectedPostcondition = '', risk = 'low', requiresApproval = false,
  idempotencyKey = null, snapshotRef = null, groundedArgs = null,
} = {}) {
  const actionId = text(id, 120) || `action-${stableHash({ kind, toolId, description }).slice(0, 12)}`
  return {
    id: actionId,
    kind: text(kind, 40) || 'tool',
    toolId: toolId ? text(toolId, 160) : null,
    description: text(description, 500),
    // What the host will observe after acting to call it verified.
    expectedPostcondition: text(expectedPostcondition, 500) ||
      'Typed evidence (readback, artifact, URL, or tool output id) proves the step.',
    risk: RISK_LEVELS.includes(risk) ? risk : 'low',
    requiresApproval: requiresApproval === true || ['high', 'critical'].includes(risk),
    // Same key on retry/resume: a consequential step is never repeated
    // blindly; the executor/approval layer dedupes on this key.
    idempotencyKey: text(idempotencyKey, 200) ||
      `${actionId}:${stableHash({ toolId, description, groundedArgs }).slice(0, 16)}`,
    // Snapshot-ref grounding: the observed element/page/state the action
    // was planned against, so a stale ref is detected, not clicked blind.
    snapshotRef: snapshotRef ? text(snapshotRef, 300) : null,
    groundedArgs: groundedArgs && typeof groundedArgs === 'object' ? groundedArgs : null,
  }
}

function normalizeSubgoal(raw, index) {
  const id = text(raw?.id, 120) || `subgoal-${index + 1}`
  const state = SUBGOAL_STATES.includes(raw?.state) ? raw.state
    : SUBGOAL_STATES.includes(raw?.status) ? raw.status : 'pending'
  return {
    id,
    title: text(raw?.title || raw?.description || id, 500),
    required: raw?.required !== false,
    state,
    dependsOn: list(raw?.dependsOn || raw?.dependencies, 20).map((d) => text(d, 120)).filter(Boolean),
    action: raw?.action ? createActionEnvelope({ id, ...raw.action }) : null,
    evidence: list(raw?.evidence, 20).map(normalizeEvidence),
    blocker: raw?.blocker ? normalizeBlocker(raw.blocker) : null,
    attempts: Number.isInteger(raw?.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
    recovery: raw?.recovery || null,
    updatedAt: raw?.updatedAt || null,
  }
}

export function normalizeEvidence(item) {
  if (!item || typeof item !== 'object') {
    return { kind: 'note', strength: 'none', valid: false, summary: text(item, 300) }
  }
  const kind = text(item.kind || item.type || 'note', 60).toLowerCase()
  if (MOCK_EVIDENCE.has(kind) || item.mocked === true || item.dryRun === true) {
    return { kind: 'mock', strength: 'contradiction', valid: false,
      summary: text(item.summary || 'Mock/dry-run only — nothing was executed.', 300) }
  }
  const summary = text(item.summary || item.value || item.text || item.url ||
    item.name || item.id || item.executionId || '', 300)
  const hasProof = Boolean(summary || item.sha256 || item.hash || item.url ||
    item.id || item.executionId || item.fileId)
  const strong = STRONG_EVIDENCE.has(kind) && hasProof
  return {
    kind,
    strength: strong ? 'strong' : 'none',
    valid: strong,
    summary,
    ...(item.url ? { url: text(item.url, 500) } : {}),
    ...(item.sha256 || item.hash ? { sha256: text(item.sha256 || item.hash, 80) } : {}),
    ...(item.id || item.executionId ? { id: text(item.id || item.executionId, 160) } : {}),
    at: item.at || null,
  }
}

export function normalizeBlocker(blocker) {
  if (!blocker) return null
  if (typeof blocker === 'string') {
    return { kind: 'blocked', message: text(blocker, 500), next: 'Resolve the blocker, then resume from the checkpoint.' }
  }
  return {
    kind: text(blocker.kind || blocker.category || 'blocked', 60),
    message: text(blocker.message || blocker.reason || 'Blocked.', 500),
    next: text(blocker.next || 'Resolve the blocker, then resume from the checkpoint.', 500),
    ...(blocker.approvalId ? { approvalId: text(blocker.approvalId, 160) } : {}),
  }
}

/**
 * Create a ledger from a goal contract. `subgoals` may come from a plan
 * graph, project tasks, automation steps, or a plain list of strings.
 */
export function createGoalLedger({
  id = null, goal, objective = null, subgoals = [], projectId = null,
  projectName = null, priority = 3, dependsOn = [], source = 'chat',
  successCriteria = [], constraints = [], now = null,
} = {}) {
  const goalText = text(goal || objective?.goal, 1000)
  if (!goalText) throw new TypeError('A goal ledger needs a goal.')
  const stamp = nowIso(now)
  const normalized = list(subgoals, 100).map((item, index) =>
    normalizeSubgoal(typeof item === 'string' ? { title: item } : item, index))
  const ledger = {
    version: GOAL_LEDGER_VERSION,
    id: text(id, 160) || `goal-${stableHash({ goalText, stamp }).slice(0, 16)}`,
    goal: goalText,
    source: text(source, 60),
    projectId: projectId ? text(projectId, 160) : null,
    projectName: projectName ? text(projectName, 200) : null,
    // 1 = highest. Portfolio ordering only; never overrides approvals.
    priority: Number.isInteger(priority) && priority >= 1 && priority <= 5 ? priority : 3,
    dependsOn: list(dependsOn, 20).map((d) => text(d, 160)).filter(Boolean),
    contract: {
      successCriteria: list(successCriteria.length ? successCriteria : objective?.successCriteria, 12)
        .map((item) => text(item, 500)).filter(Boolean),
      constraints: list(constraints.length ? constraints : objective?.scopeConstraints, 12)
        .map((item) => text(item, 500)).filter(Boolean),
      risk: RISK_LEVELS.includes(objective?.riskClassification) ? objective.riskClassification : 'low',
      requiresExternalAction: objective?.requiresExternalAction === true,
    },
    subgoals: normalized,
    observations: [],
    replans: 0,
    progressMarks: [],
    createdAt: stamp,
    updatedAt: stamp,
  }
  return refreshLedger(ledger, { now: stamp })
}

/** Build a ledger from the existing ObjectiveSpec + PlanGraph + report. */
export function ledgerFromPlan({ objective = null, planGraph = null, executionReport = null, ...rest } = {}) {
  const states = new Map((executionReport?.tasks || []).map((s) => [s.taskId, s]))
  const subgoals = list(planGraph?.tasks, 100).map((task) => {
    const state = states.get(task.id)
    const toolInput = task.requiredInputs?.find((input) => input.kind === 'tool_output')
    return {
      id: task.id,
      title: task.description,
      dependsOn: task.dependencies || [],
      state: mapExecutionState(state?.status),
      attempts: state?.attempts || 0,
      evidence: state?.evidence || [],
      blocker: state?.error && ['blocked', 'failed', 'awaiting_approval', 'awaiting_input'].includes(state.status)
        ? { kind: state.status, message: state.error,
            next: state.status === 'awaiting_approval'
              ? 'Approve or decline in Approvals; Biz resumes from this checkpoint.'
              : 'Biz replans around this step or asks for the one missing detail.' }
        : null,
      action: createActionEnvelope({
        id: task.id,
        kind: task.type || 'analysis',
        toolId: toolInput?.toolId || null,
        description: task.description,
        expectedPostcondition: (task.completionConditions || task.acceptanceCriteria || []).join('; '),
        risk: task.riskClassification || 'low',
        requiresApproval: state?.status === 'awaiting_approval',
        groundedArgs: task.toolInput || null,
      }),
    }
  })
  return createGoalLedger({
    goal: rest.goal || objective?.goal || 'Complete the requested work.',
    objective,
    subgoals: subgoals.length ? subgoals : (objective?.deliverables || []).map((title) => ({ title })),
    ...rest,
  })
}

export function mapExecutionState(status) {
  return {
    verified: 'verified', completed: 'verified', success: 'verified',
    executed: 'partial', incomplete: 'partial', partial: 'partial',
    awaiting_approval: 'awaiting_approval', awaiting_input: 'awaiting_input',
    blocked: 'blocked', failed: 'failed', uncertain: 'blocked',
    interrupted: 'blocked', cancelled: 'cancelled', running: 'current',
    authorized: 'current', proposed: 'pending', pending: 'pending',
    queued: 'pending', mocked: 'partial', skipped_proven: 'verified',
  }[status] || 'pending'
}

/** Record an observation (observe step) without claiming progress. */
export function recordObservation(ledger, observation, { now = null } = {}) {
  const next = clone(ledger)
  next.observations = [...list(next.observations, 49), {
    summary: text(observation?.summary || observation, 500),
    snapshotRef: observation?.snapshotRef ? text(observation.snapshotRef, 300) : null,
    at: nowIso(now),
  }]
  return refreshLedger(next, { now })
}

/**
 * Apply one step result (act + verify). A subgoal becomes verified only
 * with strong typed evidence; a claimed success without it is partial.
 */
export function applyStepResult(ledger, subgoalId, result = {}, { now = null } = {}) {
  const next = clone(ledger)
  const subgoal = next.subgoals.find((item) => item.id === subgoalId)
  if (!subgoal) throw new Error(`Unknown subgoal "${subgoalId}".`)
  const stamp = nowIso(now)
  subgoal.attempts += 1
  subgoal.updatedAt = stamp
  const evidence = list(result.evidence, 20).map((item) => ({ ...normalizeEvidence(item), at: item?.at || stamp }))
  subgoal.evidence = [...subgoal.evidence, ...evidence].slice(-20)
  const strong = subgoal.evidence.some((item) => item.valid && item.strength === 'strong')
  const mocked = evidence.some((item) => item.kind === 'mock')

  if (result.status === 'awaiting_approval' || result.approvalId) {
    subgoal.state = 'awaiting_approval'
    subgoal.blocker = normalizeBlocker({
      kind: 'approval',
      message: result.message || 'Waiting for owner approval before this step runs.',
      next: 'Approve or decline in Approvals; Biz resumes from this checkpoint.',
      approvalId: result.approvalId || null,
    })
  } else if (result.status === 'awaiting_input' || result.missing?.length) {
    subgoal.state = 'awaiting_input'
    subgoal.blocker = normalizeBlocker({
      kind: 'missing_information',
      message: result.message || `Missing: ${(result.missing || []).join(', ')}.`,
      next: 'Give Biz the one missing detail, or Biz uses another road that does not need it.',
    })
  } else if (result.error || result.status === 'failed' || result.status === 'blocked') {
    const recovery = classifyRecovery(result.error || result.message || 'Step failed.', {
      attempts: subgoal.attempts,
    })
    subgoal.recovery = recovery
    subgoal.state = recovery.exhausted ? 'blocked' : 'failed'
    subgoal.blocker = normalizeBlocker({
      kind: recovery.category,
      message: text(result.error?.message || result.error || result.message || 'Step failed.', 500),
      next: recovery.next,
    })
  } else if (strong && !mocked) {
    subgoal.state = 'verified'
    subgoal.blocker = null
    subgoal.recovery = null
  } else {
    // Claimed/observed progress without proof: honest partial.
    subgoal.state = 'partial'
    subgoal.blocker = normalizeBlocker({
      kind: mocked ? 'mock_only' : 'unverified',
      message: mocked
        ? 'Only a mock/dry-run ran; nothing real was sent, posted, or bought.'
        : 'Work happened but no typed evidence proves it yet.',
      next: mocked
        ? 'Approve the real action to execute it for real.'
        : 'Biz re-reads the result for proof, or reports Partial with what is kept.',
    })
  }
  return refreshLedger(next, { now: stamp })
}

/** Classified recovery: category + strategy + whether to stop retrying. */
export function classifyRecovery(error, { attempts = 1, maxAttempts = 3 } = {}) {
  const classified = classifyFailure(
    error instanceof Error ? error : Object.assign(new Error(text(error, 500) || 'Step failed.'), {}),
  )
  const strategies = {
    uncertain: 'verify-before-retry',
    missing_information: 'infer-or-ask-one',
    approval: 'wait-for-approval',
    auth: 'reconnect-plus-alternative',
    quota: 'switch-lane-or-cooldown',
    timeout: 'resume-from-checkpoint',
    network: 'retry-then-fallback',
    transient: 'retry-then-fallback',
    terminal: 'adjust-request',
    internal: 'retry-then-fallback',
  }
  const exhausted = !classified.autoRetry && classified.category !== 'approval' &&
    classified.category !== 'missing_information'
    ? attempts >= 1 && ['uncertain', 'auth', 'terminal'].includes(classified.category)
    : attempts >= maxAttempts
  return {
    category: classified.category,
    strategy: strategies[classified.category] || 'retry-then-fallback',
    retryable: classified.retryable,
    autoRetry: classified.autoRetry && attempts < maxAttempts,
    exhausted,
    backoffMs: classified.autoRetry ? Math.min(60_000, 2 ** Math.max(0, attempts - 1) * 5_000) : null,
    next: classified.next,
  }
}

/**
 * No-progress detection: repeated marks with the same verified set mean
 * the plan is spinning. The host replans instead of looping forever.
 */
export function markProgress(ledger, { now = null } = {}) {
  const next = clone(ledger)
  const signature = progressSignature(next)
  next.progressMarks = [...list(next.progressMarks, 19), { signature, at: nowIso(now) }]
  return refreshLedger(next, { now })
}
export function progressSignature(ledger) {
  return stableHash((ledger.subgoals || []).map((s) => `${s.id}:${s.state}`).sort()).slice(0, 16)
}
export function detectNoProgress(ledger, { window = 3 } = {}) {
  const marks = list(ledger?.progressMarks, 50)
  if (marks.length < window) return { stalled: false, repeats: marks.length }
  const tail = marks.slice(-window)
  const stalled = tail.every((mark) => mark.signature === tail[0].signature) &&
    computeVerdict(ledger).verdict !== 'done'
  return {
    stalled,
    repeats: stalled ? window : 0,
    action: stalled ? 'replan' : 'continue',
    reason: stalled
      ? `No verified progress across ${window} checks; replan around the stuck step instead of repeating it.`
      : 'Verified progress is still moving.',
  }
}

/** Replan: keep verified evidence, replace only the unfinished tail. */
export function replanLedger(ledger, { reason = '', subgoals = [], now = null } = {}) {
  const next = clone(ledger)
  const kept = next.subgoals.filter((item) => item.state === 'verified')
  const keptIds = new Set(kept.map((item) => item.id))
  const replacement = list(subgoals, 100)
    .map((item, index) => normalizeSubgoal(typeof item === 'string' ? { title: item } : item, index))
    .filter((item) => !keptIds.has(item.id))
  next.subgoals = [...kept, ...replacement]
  next.replans = (next.replans || 0) + 1
  next.progressMarks = []
  next.observations = [...list(next.observations, 49), {
    summary: text(`Replanned (${next.replans}): ${reason || 'no-progress or blocker'}`, 500),
    snapshotRef: null, at: nowIso(now),
  }]
  return refreshLedger(next, { now })
}

/** The three verdicts. Done is evidence-gated; blocked names the stop. */
export function computeVerdict(ledger) {
  const subgoals = list(ledger?.subgoals, 100)
  const required = subgoals.filter((item) => item.required !== false)
  const verified = required.filter((item) => item.state === 'verified' &&
    item.evidence.some((evidence) => evidence.valid && evidence.strength === 'strong'))
  const unverifiedClaim = required.filter((item) => item.state === 'verified' && !verified.includes(item))
  const blockers = subgoals
    .filter((item) => ['blocked', 'awaiting_approval', 'awaiting_input'].includes(item.state) && item.blocker)
    .map((item) => ({ subgoalId: item.id, title: item.title, ...item.blocker }))
  const failed = required.filter((item) => item.state === 'failed')
  if (required.length && verified.length === required.length && !unverifiedClaim.length) {
    return { verdict: 'done', reason: 'Every required subgoal is verified with typed evidence.', blockers: [] }
  }
  if (blockers.length || (failed.length && verified.length === 0 && required.every(
    (item) => ['failed', 'blocked', 'cancelled'].includes(item.state)))) {
    return {
      verdict: 'blocked',
      reason: blockers[0]?.message || 'Every remaining step failed; recovery is exhausted for this plan.',
      blockers,
    }
  }
  return {
    verdict: 'partial',
    reason: verified.length
      ? `${verified.length}/${required.length} required subgoals verified; the rest remain.`
      : 'No subgoal is verified yet; nothing is claimed as done.',
    blockers,
  }
}

/** completed / current / remaining view for UI, reports and resume. */
export function ledgerSummary(ledger) {
  const subgoals = list(ledger?.subgoals, 100)
  const completed = subgoals.filter((item) => item.state === 'verified')
  const current = subgoals.find((item) => item.state === 'current') ||
    subgoals.find((item) => item.state === 'partial') ||
    subgoals.find((item) => item.state === 'pending' &&
      item.dependsOn.every((id) => subgoals.find((s) => s.id === id)?.state === 'verified')) || null
  const remaining = subgoals.filter((item) => item.state !== 'verified' && item.id !== current?.id)
  const { verdict, reason } = computeVerdict(ledger)
  const blockers = subgoals
    .filter((item) => item.blocker && item.state !== 'verified')
    .map((item) => ({ subgoalId: item.id, title: item.title, ...item.blocker }))
  return {
    id: ledger.id,
    goal: ledger.goal,
    projectId: ledger.projectId || null,
    projectName: ledger.projectName || null,
    priority: ledger.priority,
    dependsOn: ledger.dependsOn || [],
    verdict,
    verdictReason: reason,
    completed: completed.map(pickSubgoal),
    current: current ? pickSubgoal(current) : null,
    remaining: remaining.map(pickSubgoal),
    blockers,
    evidence: subgoals.flatMap((item) => item.evidence
      .filter((evidence) => evidence.valid)
      .map((evidence) => ({ subgoalId: item.id, ...evidence }))),
    progress: {
      verified: completed.length,
      total: subgoals.length,
      percent: subgoals.length ? Math.round((completed.length / subgoals.length) * 100) : 0,
    },
    nextAction: nextActionFor(ledger, current, blockers),
    replans: ledger.replans || 0,
    updatedAt: ledger.updatedAt,
  }
}
function pickSubgoal(item) {
  return {
    id: item.id, title: item.title, state: item.state,
    dependsOn: item.dependsOn, attempts: item.attempts,
    blocker: item.blocker, action: item.action,
  }
}
function nextActionFor(ledger, current, blockers) {
  if (computeVerdict(ledger).verdict === 'done') return 'Nothing left; report Done with evidence.'
  if (blockers.length) return blockers[0].next
  if (current) return `Continue: ${current.title}`
  return 'Replan: no runnable subgoal remains.'
}

/** Checkpoint for jobs.progress / durable storage; resume validates it. */
export function checkpointLedger(ledger, { now = null } = {}) {
  const refreshed = refreshLedger(clone(ledger), { now })
  return {
    kind: 'goal_ledger_checkpoint',
    version: GOAL_LEDGER_VERSION,
    ledger: refreshed,
    summary: ledgerSummary(refreshed),
    hash: stableHash(refreshed),
    at: nowIso(now),
  }
}
export function resumeLedger(checkpoint) {
  const ledger = checkpoint?.kind === 'goal_ledger_checkpoint' ? checkpoint.ledger : checkpoint
  if (!ledger || typeof ledger !== 'object' || !ledger.goal || !Array.isArray(ledger.subgoals)) {
    return null
  }
  if (checkpoint?.hash && checkpoint.hash !== stableHash(ledger)) return null
  // Verified steps stay verified (never re-run); a step left "current"
  // by a killed worker returns to pending so it is retried honestly.
  const revived = clone(ledger)
  revived.subgoals = revived.subgoals.map((item) => ({
    ...normalizeSubgoal(item, 0),
    state: item.state === 'current' ? 'pending' : item.state,
  }))
  return refreshLedger(revived)
}

function refreshLedger(ledger, { now = null } = {}) {
  ledger.updatedAt = nowIso(now || ledger.updatedAt)
  const summary = ledgerSummary(ledger)
  ledger.verdict = summary.verdict
  ledger.verdictReason = summary.verdictReason
  ledger.progress = summary.progress
  ledger.blockers = summary.blockers
  ledger.nextAction = summary.nextAction
  ledger.currentSubgoalId = summary.current?.id || null
  return ledger
}
function clone(value) {
  return JSON.parse(JSON.stringify(value))
}
