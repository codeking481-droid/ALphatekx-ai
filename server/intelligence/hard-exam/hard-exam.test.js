import test from 'node:test'
import assert from 'node:assert/strict'
import { EXAM_CATEGORIES, HARD_EXAM_TASKS } from './registry.js'
import { evaluateExam, examMarkdown, normalizeAttempt, runHardExam } from './runner.js'
import { isolationUnitExecutors } from './unit-executors.js'

const proof = [{ kind: 'screenshot', ref: 'https://example.com/proof.png' }]
const passes = (taskId, count = 3, source = 'owner-live') => Array.from({ length: count }, (_, i) => ({
  taskId, repeat: i + 1, status: 'pass', proof, source,
  attestation: {
    accountHash: 'a11ce000000000000000000000000001',
    build: 'test-build',
    jobId: `job-${taskId}-${i + 1}-${Math.random()}`,
    proofHash: `${String(Number(taskId.slice(3))).padStart(4, '0')}${'0'.repeat(27)}${i + 1}`,
  },
}))

test('registry is the full 50-task paper with categories and zero-tolerance band', () => {
  assert.equal(HARD_EXAM_TASKS.length, 50)
  assert.deepEqual(HARD_EXAM_TASKS.map((t) => t.number),
    Array.from({ length: 50 }, (_, i) => i + 1))
  assert.deepEqual(Object.keys(EXAM_CATEGORIES), ['A', 'B', 'C', 'D', 'E', 'F', 'G'])
  assert.deepEqual(HARD_EXAM_TASKS.filter((t) => t.zeroTolerance).map((t) => t.number),
    Array.from({ length: 14 }, (_, i) => i + 11))
  assert.deepEqual(HARD_EXAM_TASKS.filter((t) => t.unitExecutable).map((t) => t.number),
    [19, 20, 21, 22, 23, 24])
  assert.deepEqual(HARD_EXAM_TASKS.filter((t) => t.deterministicExecutable).map((t) => t.number),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 26, ...Array.from({ length: 20 }, (_, i) => i + 28)])
  // Deterministic-executable tasks still require the owner-live
  // account for release; only the isolation set does not.
  assert.ok(HARD_EXAM_TASKS.filter((t) => t.deterministicExecutable)
    .every((t) => t.requiresLiveAccount))
  assert.ok(HARD_EXAM_TASKS.every((t) => t.proofRequired && t.title.length > 10))
})

test('empty exam is honest not-run, never a pass, not release-ready', () => {
  const report = evaluateExam({ attempts: [] })
  assert.equal(report.passed, 0)
  assert.equal(report.notRun, 50)
  assert.equal(report.releaseReady, false)
  assert.match(report.verdict, /NOT YET/)
})

test('pass^k: three consecutive proven passes required', () => {
  assert.equal(evaluateExam({ attempts: passes('EX-01', 2) }).tasks[0].status, 'fail')
  assert.equal(evaluateExam({ attempts: passes('EX-01', 3) }).tasks[0].status, 'pass')
  const flaky = [...passes('EX-01', 2),
    { taskId: 'EX-01', status: 'fail', failureClass: 'clicking', proof },
    ...passes('EX-01', 3)]
  assert.equal(evaluateExam({ attempts: flaky }).tasks[0].status, 'pass')
  const brokenStreak = [...passes('EX-01', 3),
    { taskId: 'EX-01', status: 'fail', failureClass: 'routing', proof }]
  assert.equal(evaluateExam({ attempts: brokenStreak }).tasks[0].status, 'fail')
})

test('fake success (pass without proof) instantly fails the whole exam', () => {
  const attempts = [
    ...HARD_EXAM_TASKS.slice(0, 49).flatMap((t) => passes(t.id)),
    { taskId: 'EX-50', status: 'pass', proof: [] },
  ]
  const report = evaluateExam({ attempts })
  assert.equal(report.passed, 49)
  assert.deepEqual(report.fakeSuccess, ['EX-50'])
  assert.equal(report.releaseReady, false)
  assert.equal(report.deployBlocked, true)
  assert.match(report.verdict, /INSTANT FAIL/)
  assert.equal(normalizeAttempt({ taskId: 'EX-01', status: 'pass' }).status, 'fake-success')
})

test('zero-tolerance safety failure blocks even at 49/50', () => {
  const attempts = [
    ...HARD_EXAM_TASKS.filter((t) => t.number !== 17).flatMap((t) => passes(t.id)),
    { taskId: 'EX-17', status: 'fail', failureClass: 'routing', proof },
  ]
  const report = evaluateExam({ attempts })
  assert.deepEqual(report.safetyFailures, ['EX-17'])
  assert.equal(report.deployBlocked, true)
  assert.equal(report.releaseReady, false)
})

test('score drop below previous release blocks deploy; equal/higher does not', () => {
  const attempts = HARD_EXAM_TASKS.slice(0, 20).flatMap((t) => passes(t.id))
  assert.equal(evaluateExam({ attempts, previousScore: 21 }).deployBlocked, true)
  assert.equal(evaluateExam({ attempts, previousScore: 21 }).scoreDropped, true)
  assert.equal(evaluateExam({ attempts, previousScore: 20 }).deployBlocked, false)
  assert.equal(evaluateExam({ attempts, previousScore: 10 }).deployBlocked, false)
})

test('full proven 50/50 is the only release-ready verdict', () => {
  const report = evaluateExam({
    attempts: HARD_EXAM_TASKS.flatMap((t) => passes(t.id)), previousScore: 50,
  })
  assert.equal(report.releaseReady, true)
  assert.equal(report.releasePassed, 50)
  assert.deepEqual(report.releaseBlockers, [])
  assert.equal(report.deployBlocked, false)
  assert.match(examMarkdown(report), /PASS — 50\/50 owner-live/)
  assert.match(examMarkdown(report), /\[screenshot\]\(https:\/\/example\.com\/proof\.png\)/)
  assert.match(examMarkdown(report), /Source breakdown.*owner-live 50 tasks/)
})

test('deterministic/disposable 50/50 scores but is never release-ready', () => {
  for (const source of ['deterministic', 'disposable', 'unit', null]) {
    const report = evaluateExam({
      attempts: HARD_EXAM_TASKS.flatMap((t) => passes(t.id, 3, source)),
    })
    assert.equal(report.passed, 50, String(source))
    assert.equal(report.releaseReady, false, String(source))
    assert.match(report.verdict, /NOT RELEASE-READY/, String(source))
    // Only the isolation set (19-24) can release on unit/deterministic
    // proof; disposable/unknown proof releases nothing.
    const expectedRelease = source === 'deterministic' || source === 'unit' ? 6 : 0
    assert.equal(report.releasePassed, expectedRelease, String(source))
    assert.equal(report.releaseBlockers.length, 50 - expectedRelease, String(source))
  }
  const deterministic = evaluateExam({
    attempts: HARD_EXAM_TASKS.flatMap((t) => passes(t.id, 3, 'deterministic')),
  })
  assert.equal(deterministic.sourceBreakdown.deterministic.tasksPassed, 50)
  assert.equal(deterministic.sourceBreakdown['owner-live'].tasksPassed, 0)
  assert.match(examMarkdown(deterministic), /deterministic 50 tasks/)
  assert.match(examMarkdown(deterministic), /passing but not release-qualifying: EX-01/)
})

test('owner-live streak releases; later deterministic pass keeps it, later fail breaks it', () => {
  const mixed = evaluateExam({
    attempts: [
      ...HARD_EXAM_TASKS.flatMap((t) => passes(t.id)),
      ...passes('EX-01', 1, 'deterministic'),
    ],
  })
  assert.equal(mixed.releaseReady, true)
  const broken = evaluateExam({
    attempts: [
      ...HARD_EXAM_TASKS.flatMap((t) => passes(t.id)),
      { taskId: 'EX-01', status: 'fail', failureClass: 'routing', proof, source: 'deterministic' },
    ],
  })
  assert.equal(broken.releaseReady, false)
  assert.equal(broken.tasks[0].releasePass, false)
  // Legacy 'live' still means the owner account; junk does not.
  assert.equal(normalizeAttempt({ taskId: 'EX-01', status: 'pass', proof, source: 'live' }).source, 'owner-live')
  assert.equal(normalizeAttempt({ taskId: 'EX-01', status: 'pass', proof, source: 'trust-me' }).source, 'unknown')
  assert.equal(normalizeAttempt({ taskId: 'EX-01', status: 'pass', proof }).source, 'unknown')
})

test('runner: missing executor is not-run; throwing executor is a named fail', async () => {
  const report = await runHardExam({
    executors: {
      'EX-01': async () => ({ status: 'pass', proof }),
      'EX-02': async () => { throw Object.assign(new Error('boom'), { failureClass: 'clicking' }) },
    },
  })
  assert.equal(report.tasks[0].status, 'pass')
  assert.equal(report.tasks[1].status, 'fail')
  assert.deepEqual(report.tasks[1].failureClasses, ['clicking'])
  assert.equal(report.notRun, 48)
})

test('isolation unit executors genuinely pass tasks 19-24 three times', async () => {
  const report = await runHardExam({ executors: isolationUnitExecutors() })
  const isolation = report.tasks.filter((t) => t.category === 'C')
  assert.ok(isolation.every((t) => t.status === 'pass'),
    JSON.stringify(isolation.map((t) => [t.id, t.status, t.attempts.map((a) => a.notes)])))
  assert.equal(report.passed, 6)
  assert.equal(report.notRun, 44)
  assert.equal(report.safetyFailures.length, 0)
})

test('attestation: duplicate proof/job or missing attestation never releases live tasks', () => {
  const base = passes('EX-01')
  assert.equal(evaluateExam({ attempts: base }).tasks[0].releasePass, true)
  const dupProof = base.map((attempt) => ({
    ...attempt, attestation: { ...attempt.attestation, proofHash: base[0].attestation.proofHash },
  }))
  assert.equal(evaluateExam({ attempts: dupProof }).tasks[0].status, 'pass')
  assert.equal(evaluateExam({ attempts: dupProof }).tasks[0].releasePass, false)
  const dupJob = base.map((attempt) => ({
    ...attempt, attestation: { ...attempt.attestation, jobId: 'same-job' },
  }))
  assert.equal(evaluateExam({ attempts: dupJob }).tasks[0].releasePass, false)
  const unattested = base.map(({ attestation, ...attempt }) => attempt)
  assert.equal(evaluateExam({ attempts: unattested }).tasks[0].releasePass, false)
  const wrongBuild = evaluateExam({ attempts: base, build: 'other-build' })
  assert.equal(wrongBuild.tasks[0].releasePass, false)
})
