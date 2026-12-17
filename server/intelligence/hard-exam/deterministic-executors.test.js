import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HARD_EXAM_TASKS } from './registry.js'
import { evaluateExam } from './runner.js'
import {
  DETERMINISTIC_EXAM_SPECS,
  deterministicExecutors,
  runDuplicateWebhookCheck,
  runTargetedTests,
} from './deterministic-executors.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function testNamesIn(source) {
  const names = []
  const pattern = /\btest\(\s*(['"])((?:\\.|(?!\1).)*)\1/g
  for (const match of source.matchAll(pattern)) {
    names.push(match[2].replace(/\\(.)/g, '$1'))
  }
  return names
}

test('deterministic specs cover exactly the registry deterministic tasks', () => {
  assert.deepEqual(
    Object.keys(DETERMINISTIC_EXAM_SPECS).sort(),
    HARD_EXAM_TASKS.filter((t) => t.deterministicExecutable).map((t) => t.id).sort(),
  )
  for (const [taskId, spec] of Object.entries(DETERMINISTIC_EXAM_SPECS)) {
    assert.ok(spec.scope.length > 20, `${taskId} scope must state its limits`)
    assert.ok(spec.checks.length > 0 || spec.direct, `${taskId} needs a check`)
    for (const entry of spec.checks) {
      assert.match(entry.file, /^(?:server|src)\/.*\.test\.js$/, `${taskId} proof must be a server test file`)
      assert.ok(Number.isInteger(entry.min) && entry.min >= 1, taskId)
    }
  }
})

test('every check pattern matches at least min real test names in its file', async () => {
  // Guards against pattern rot: node --test exits 0 when a pattern
  // matches nothing, so a renamed test must fail here, not silently
  // keep scoring.
  const cache = new Map()
  for (const [taskId, spec] of Object.entries(DETERMINISTIC_EXAM_SPECS)) {
    for (const entry of spec.checks) {
      if (!cache.has(entry.file)) {
        cache.set(entry.file, testNamesIn(await readFile(path.join(REPO_ROOT, entry.file), 'utf8')))
      }
      const names = cache.get(entry.file)
      assert.ok(names.length > 0, `${entry.file} has no extractable test names`)
      const matched = names.filter((name) => new RegExp(entry.pattern).test(name))
      assert.ok(matched.length >= entry.min,
        `${taskId} ${entry.file} /${entry.pattern}/ matched ${matched.length} < ${entry.min}: ${matched.join(' | ')}`)
    }
  }
})

test('executor attempts are source=deterministic with test-file proof', async () => {
  const executors = deterministicExecutors({
    runCheck: async () => ({ ok: true, passed: 2, notes: 'ok' }),
    runDirect: async () => ({ ok: true, passed: 1, notes: 'ok' }),
  })
  const attempt = await executors['EX-17']()
  assert.equal(attempt.status, 'pass')
  assert.equal(attempt.source, 'deterministic')
  assert.deepEqual(attempt.proof, [{ kind: 'test', ref: 'server/tools/executor.test.js' }])
  assert.match(attempt.notes, /deterministic:/)
  const direct = await executors['EX-18']()
  assert.equal(direct.status, 'pass')
  assert.equal(direct.source, 'deterministic')
  assert.match(direct.proof[0].ref, /deterministic-executors\.test\.js$/)
})

test('a failing or under-matching check fails the attempt, never passes', async () => {
  const failing = deterministicExecutors({
    runCheck: async () => ({ ok: false, passed: 0, notes: '0/1 passed' }),
    runDirect: async () => ({ ok: false, passed: 0, notes: 'duplicate created' }),
  })
  for (const taskId of ['EX-17', 'EX-18']) {
    const attempt = await failing[taskId]()
    assert.equal(attempt.status, 'fail', taskId)
    assert.equal(attempt.source, 'deterministic', taskId)
    assert.ok(attempt.proof.length > 0, taskId)
  }
})

test('runTargetedTests counts real TAP passes and rejects zero-match patterns', async () => {
  const hit = await runTargetedTests({
    file: 'server/mcp/tool-search.test.js', pattern: '100 tools: subset loads the correct tool', min: 1,
  })
  assert.equal(hit.ok, true, hit.notes)
  assert.equal(hit.passed, 1)
  const miss = await runTargetedTests({
    file: 'server/mcp/tool-search.test.js', pattern: 'ZZZ-no-such-test-name', min: 1,
  })
  assert.equal(miss.ok, false)
  assert.equal(miss.passed, 0)
})

test('EX-18 direct check: duplicate webhook delivery creates exactly one run', async () => {
  const result = await runDuplicateWebhookCheck()
  assert.equal(result.ok, true, result.notes)
})

test('deterministic pass^3 scores a live-account task without releasing it', async () => {
  const executors = deterministicExecutors({
    runCheck: async () => ({ ok: true, passed: 1, notes: 'ok' }),
    runDirect: async () => ({ ok: true, passed: 1, notes: 'ok' }),
  })
  const attempts = []
  for (let repeat = 1; repeat <= 3; repeat += 1) {
    attempts.push({ ...(await executors['EX-26']()), taskId: 'EX-26', repeat })
  }
  const report = evaluateExam({ attempts })
  const task = report.tasks.find((t) => t.id === 'EX-26')
  assert.equal(task.status, 'pass')
  assert.equal(task.releasePass, false)
  assert.deepEqual(task.sources, ['deterministic'])
  assert.equal(report.sourceBreakdown.deterministic.tasksPassed, 1)
  assert.equal(report.releaseReady, false)
})
