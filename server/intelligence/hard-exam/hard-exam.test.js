import test from 'node:test'
import assert from 'node:assert/strict'
import { EXAM_CATEGORIES, HARD_EXAM_TASKS } from './registry.js'
import { evaluateExam, examMarkdown, normalizeAttempt, runHardExam } from './runner.js'
import { isolationUnitExecutors } from './unit-executors.js'

const proof = [{ kind: 'screenshot', ref: 'https://example.com/proof.png' }]
const passes = (taskId, count = 3) => Array.from({ length: count }, (_, i) => ({
  taskId, repeat: i + 1, status: 'pass', proof,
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
  assert.equal(report.deployBlocked, false)
  assert.match(examMarkdown(report), /PASS — 50\/50/)
  assert.match(examMarkdown(report), /\[screenshot\]\(https:\/\/example\.com\/proof\.png\)/)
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
