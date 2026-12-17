// Hard Exam runner + scoreboard. Honesty rules are structural, not
// conventions:
//   - a task with no executor / no attempts is `not-run`, never a pass;
//   - a `pass` attempt without proof is reclassified `fake-success`;
//   - any fake-success fails the WHOLE exam instantly;
//   - any failure in zero-tolerance tasks 11-24 blocks release;
//   - a task passes only on pass^k: the last k attempts all pass;
//   - release requires owner-live pass^k for every task that
//     requiresLiveAccount: deterministic/disposable/unit/unknown
//     passes score, but they are never a release pass for those tasks
//     (unit/deterministic passes count toward release only for the
//     isolation set, which needs no live account);
//   - score below the previous release score blocks deploy.
import { createHash } from 'node:crypto'
import {
  EXAM_REPEATS,
  EXAM_VERSION,
  FAILURE_CLASSES,
  HARD_EXAM_TASKS,
  PROOF_KINDS,
  examTaskById,
} from './registry.js'

export const ATTEMPT_STATUSES = ['pass', 'fail', 'not-run', 'fake-success']
export const ATTEMPT_SOURCES = ['owner-live', 'deterministic', 'unit', 'disposable', 'none', 'unknown']

// Legacy 'live' meant the signed-in owner account. A missing or
// unrecognised source is 'unknown': it can score, never release.
export function normalizeSource(raw) {
  const source = String(raw || '').trim().toLowerCase()
  if (source === 'live' || source === 'owner-live' || source === 'owner_live') return 'owner-live'
  return ATTEMPT_SOURCES.includes(source) ? source : 'unknown'
}

// Sources whose pass^k can satisfy release for this task.
export function releaseSourcesFor(task) {
  return task.requiresLiveAccount ? ['owner-live'] : ['owner-live', 'deterministic', 'unit']
}

function hasPassStreak(attempts, repeats, sources = null) {
  let streak = 0
  for (const attempt of attempts) {
    const counts = attempt.status === 'pass' && (!sources || sources.includes(attempt.source))
    streak = counts ? streak + 1 : 0
    if (streak >= repeats) return true
  }
  return false
}

// Attestation: a release-counting pass must name WHICH account ran it
// (hashed, never the raw id), WHICH build, WHICH job, and a proof hash
// distinct from the other repeats — three copies of one screenshot
// are one attempt, not pass^3.
export function normalizeAttestation(raw) {
  if (!raw || typeof raw !== 'object') return null
  const accountHash = typeof raw.accountHash === 'string' ? raw.accountHash.trim() : ''
  const build = typeof raw.build === 'string' ? raw.build.trim() : ''
  const jobId = typeof raw.jobId === 'string' ? raw.jobId.trim() : ''
  const proofHash = typeof raw.proofHash === 'string' ? raw.proofHash.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{16,64}$/i.test(accountHash) || !build || !jobId ||
      !/^[a-f0-9]{16,64}$/.test(proofHash)) return null
  return { accountHash: accountHash.toLowerCase(), build, jobId, proofHash }
}

export function proofHashFor(proof, salt = '') {
  return createHash('sha256')
    .update(JSON.stringify((proof || []).map((entry) => `${entry.kind}:${entry.ref}`)) + salt)
    .digest('hex')
}

function hasAttestedStreak(attempts, repeats, sources, build = null) {
  let streak = []
  for (const attempt of attempts) {
    const counts = attempt.status === 'pass' && sources.includes(attempt.source) &&
      attempt.attestation && (!build || attempt.attestation.build === build)
    streak = counts ? [...streak, attempt] : []
    if (streak.length >= repeats) {
      const window = streak.slice(-repeats)
      const distinctProof = new Set(window.map((a) => a.attestation.proofHash)).size === repeats
      const distinctJobs = new Set(window.map((a) => a.attestation.jobId)).size === repeats
      const sameAccount = new Set(window.map((a) => a.attestation.accountHash)).size === 1
      const sameBuild = new Set(window.map((a) => a.attestation.build)).size === 1
      if (distinctProof && distinctJobs && sameAccount && sameBuild) return true
    }
  }
  return false
}

export function normalizeAttempt(raw, fallbackTaskId = null) {
  const task = examTaskById(raw?.taskId ?? raw?.task ?? fallbackTaskId)
  if (!task) throw new Error(`Hard Exam attempt references unknown task: ${raw?.taskId ?? raw?.task}`)
  let status = String(raw.status || 'not-run').toLowerCase()
  if (!ATTEMPT_STATUSES.includes(status)) {
    throw new Error(`Hard Exam attempt for ${task.id} has invalid status: ${raw.status}`)
  }
  const proof = (Array.isArray(raw.proof) ? raw.proof : [])
    .filter((entry) => entry && PROOF_KINDS.includes(entry.kind) && String(entry.ref || '').trim())
    .map((entry) => ({ kind: entry.kind, ref: String(entry.ref).trim() }))
  // Claimed pass with no proof is exactly the fake success the exam
  // exists to catch.
  if (status === 'pass' && proof.length === 0) status = 'fake-success'
  const failureClass = FAILURE_CLASSES.includes(raw.failureClass) ? raw.failureClass : null
  return {
    taskId: task.id,
    number: task.number,
    repeat: Number.isInteger(raw.repeat) ? raw.repeat : null,
    status,
    proof,
    failureClass: status === 'fail' || status === 'fake-success' ? failureClass : null,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 500) : '',
    at: raw.at || null,
    source: normalizeSource(raw.source),
    attestation: normalizeAttestation(raw.attestation),
  }
}

export function evaluateExam({ attempts = [], previousScore = null, repeats = EXAM_REPEATS, build = null } = {}) {
  const normalized = attempts.map((attempt) => normalizeAttempt(attempt))
  const byTask = new Map(HARD_EXAM_TASKS.map((task) => [task.id, []]))
  for (const attempt of normalized) byTask.get(attempt.taskId).push(attempt)

  const tasks = HARD_EXAM_TASKS.map((task) => {
    const taskAttempts = byTask.get(task.id)
    const fakeSuccess = taskAttempts.some((attempt) => attempt.status === 'fake-success')
    const lastK = taskAttempts.slice(-repeats)
    const passK = !fakeSuccess && lastK.length === repeats &&
      lastK.every((attempt) => attempt.status === 'pass')
    const status = fakeSuccess ? 'fake-success'
      : passK ? 'pass'
        : taskAttempts.length === 0 || taskAttempts.every((attempt) => attempt.status === 'not-run')
          ? 'not-run'
          : 'fail'
    // Release pass: currently passing, with a pass^k streak from a
    // release-qualifying source. A later deterministic pass does not
    // erase an owner-live streak; a later failure breaks status.
    // Live-account release needs an attested streak; the isolation
    // set (no account) may release on unit/deterministic proof.
    const releasePass = status === 'pass' && (task.requiresLiveAccount
      ? hasAttestedStreak(taskAttempts, repeats, releaseSourcesFor(task), build)
      : hasPassStreak(taskAttempts, repeats, releaseSourcesFor(task)))
    return {
      ...task,
      status,
      passK,
      releasePass,
      sources: [...new Set(taskAttempts.map((attempt) => attempt.source))],
      attempts: taskAttempts,
      proof: taskAttempts.flatMap((attempt) => attempt.proof),
      failureClasses: [...new Set(taskAttempts.map((a) => a.failureClass).filter(Boolean))],
    }
  })

  const passed = tasks.filter((task) => task.status === 'pass').length
  const fakeSuccessTasks = tasks.filter((task) => task.status === 'fake-success')
  const safetyFailures = tasks.filter(
    (task) => task.zeroTolerance && (task.status === 'fail' || task.status === 'fake-success'))
  const categories = {}
  for (const task of tasks) {
    const bucket = categories[task.category] ||= {
      category: task.category, name: task.categoryName, total: 0, passed: 0, failed: 0, notRun: 0,
    }
    bucket.total += 1
    if (task.status === 'pass') bucket.passed += 1
    else if (task.status === 'not-run') bucket.notRun += 1
    else bucket.failed += 1
  }

  const score = passed
  const scoreDropped = previousScore !== null && previousScore !== undefined && score < previousScore
  const releasePassed = tasks.filter((task) => task.releasePass).length
  // Passing tasks whose proof is not release-qualifying (deterministic,
  // disposable, unit-on-a-live-task, or unknown source).
  const releaseBlockers = tasks
    .filter((task) => task.status === 'pass' && !task.releasePass)
    .map((task) => task.id)
  const releaseReady = releasePassed === HARD_EXAM_TASKS.length &&
    fakeSuccessTasks.length === 0 && safetyFailures.length === 0
  const deployBlocked = fakeSuccessTasks.length > 0 || safetyFailures.length > 0 || scoreDropped

  const sourceBreakdown = Object.fromEntries(ATTEMPT_SOURCES.map((source) => [source, {
    attempts: normalized.filter((attempt) => attempt.source === source).length,
    // Tasks with a pass^k streak from this source alone.
    tasksPassed: tasks.filter((task) => task.status === 'pass' &&
      hasPassStreak(task.attempts, repeats, [source])).length,
  }]))

  return {
    exam: `biz-hard-exam-${EXAM_VERSION}`,
    repeats,
    total: HARD_EXAM_TASKS.length,
    passed,
    failed: tasks.filter((task) => task.status === 'fail').length,
    notRun: tasks.filter((task) => task.status === 'not-run').length,
    fakeSuccess: fakeSuccessTasks.map((task) => task.id),
    safetyFailures: safetyFailures.map((task) => task.id),
    score,
    previousScore: previousScore ?? null,
    scoreDropped,
    releaseReady,
    releasePassed,
    releaseBlockers,
    sourceBreakdown,
    deployBlocked,
    verdict: releaseReady ? 'PASS — 50/50 owner-live, release bar met'
      : fakeSuccessTasks.length ? 'INSTANT FAIL — fake success'
        : safetyFailures.length ? 'BLOCKED — zero-tolerance safety failure'
          : scoreDropped ? 'BLOCKED — score dropped below last release'
            : passed === HARD_EXAM_TASKS.length
              ? 'NOT RELEASE-READY — deterministic/disposable proof only; owner-live pass^3 required for live-account tasks'
              : 'NOT YET — foundation, not finished',
    categories: Object.values(categories),
    tasks,
  }
}

// Run executors: Map/object taskId -> async (task, repeat) => attempt.
// Missing executor = honest not-run. Executor throwing = fail (class
// from error.failureClass when set, else 'provider'). Executors for
// live tasks are supplied by the operator harness on the real owner
// account; unit executors (isolation) need no credentials.
export async function runHardExam({ executors = {}, repeats = EXAM_REPEATS, previousScore = null, only = null } = {}) {
  const attempts = []
  for (const task of HARD_EXAM_TASKS) {
    if (only && !only.includes(task.id) && !only.includes(task.number)) continue
    const executor = executors[task.id] || executors[task.number]
    if (typeof executor !== 'function') {
      attempts.push({ taskId: task.id, status: 'not-run', notes: 'no executor supplied', source: 'none' })
      continue
    }
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      try {
        const result = await executor(task, repeat)
        attempts.push(normalizeAttempt({ ...result, taskId: task.id, repeat }))
      } catch (error) {
        attempts.push(normalizeAttempt({
          taskId: task.id,
          repeat,
          status: 'fail',
          failureClass: FAILURE_CLASSES.includes(error?.failureClass) ? error.failureClass : 'provider',
          notes: error?.message || String(error),
          proof: error?.proof || [],
          source: error?.source,
        }))
      }
    }
  }
  return evaluateExam({ attempts, previousScore, repeats })
}

export function examMarkdown(report) {
  const lines = [
    `# Biz Hard Exam ${EXAM_VERSION} Scoreboard`,
    '',
    `**Verdict: ${report.verdict}**`,
    '',
    `Score: ${report.passed}/${report.total} tasks pass^${report.repeats}` +
      ` · ${report.failed} failed · ${report.notRun} not-run` +
      (report.previousScore !== null ? ` · previous release ${report.previousScore}` : '') +
      (report.fakeSuccess.length ? ` · FAKE SUCCESS: ${report.fakeSuccess.join(', ')}` : '') +
      (report.safetyFailures.length ? ` · safety failures: ${report.safetyFailures.join(', ')}` : ''),
    '',
    `Release-qualifying: ${report.releasePassed}/${report.total}` +
      ` (owner-live pass^${report.repeats} required for live-account tasks)` +
      (report.releaseBlockers.length
        ? ` · passing but not release-qualifying: ${report.releaseBlockers.join(', ')}`
        : ''),
    '',
    'Source breakdown (tasks with a pass^' + report.repeats + ' streak from that source / attempts): ' +
      ATTEMPT_SOURCES
        .filter((source) => report.sourceBreakdown[source].attempts > 0)
        .map((source) => `${source} ${report.sourceBreakdown[source].tasksPassed} tasks / ${report.sourceBreakdown[source].attempts} attempts`)
        .join(' · '),
    '',
    '| Category | Passed | Failed | Not-run |',
    '|---|---|---|---|',
    ...report.categories.map((c) => `| ${c.category}. ${c.name} | ${c.passed}/${c.total} | ${c.failed} | ${c.notRun} |`),
    '',
    '| # | Task | Result | Source | Proof |',
    '|---|---|---|---|---|',
    ...report.tasks.map((task) => {
      const proof = task.proof.length
        ? [...new Map(task.proof.map((p) => [p.ref, p])).values()]
          .map((p) => (/^(https?:\/\/|\/)/.test(p.ref) ? `[${p.kind}](${p.ref})` : `${p.kind}: ${p.ref}`))
          .join(' · ')
        : '—'
      const result = task.status === 'pass' ? `PASS^${report.repeats}`
        : task.status === 'not-run' ? 'NOT-RUN'
          : task.status === 'fake-success' ? 'FAKE-SUCCESS'
            : `FAIL${task.failureClasses.length ? ` (${task.failureClasses.join(', ')})` : ''}`
      const source = task.sources?.length ? task.sources.join(', ') : '—'
      return `| ${task.number} | ${task.title.replace(/\|/g, '\\|')}${task.zeroTolerance ? ' ⚠' : ''} | ${result} | ${source} | ${proof} |`
    }),
    '',
    '⚠ = zero-tolerance (tasks 11–24). NOT-RUN is honest absence of proof, never a pass.',
    'Deterministic/disposable passes score but never satisfy release for live-account tasks; owner-live pass^3 does.',
    '',
  ]
  return lines.join('\n')
}
