import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  EXAM_PACK_TASK_IDS,
  EXAM_PACK_TASKS,
  buildAttestationRecord,
  examPackMinProofs,
  maskHash,
  redactExamNotes,
  summarizeAttestation,
} from './exam-pack.js'
import { HARD_EXAM_TASKS } from '../../server/intelligence/hard-exam/registry.js'
import { evaluateExam } from '../../server/intelligence/hard-exam/runner.js'

const hash = (seed) => seed.repeat(64).slice(0, 64)

test('pack is exactly the 23 owner-live tasks (deterministic proof never releases them)', () => {
  // EX-01..10 now have deterministic executors too, but deterministic
  // passes never satisfy release for live-account tasks — the owner
  assert.deepEqual(EXAM_PACK_TASK_IDS, [
    'EX-01', 'EX-02', 'EX-03', 'EX-04', 'EX-05', 'EX-06', 'EX-07',
    'EX-08', 'EX-09', 'EX-10', 'EX-25', 'EX-27', 'EX-32', 'EX-33',
    'EX-34', 'EX-36', 'EX-37', 'EX-38', 'EX-39', 'EX-44',
    'EX-48', 'EX-49', 'EX-50',
  ])
  assert.ok(EXAM_PACK_TASK_IDS.every((id) =>
    HARD_EXAM_TASKS.find((task) => task.id === id)?.requiresLiveAccount))
  assert.deepEqual(EXAM_PACK_TASKS.map((task) => task.id), EXAM_PACK_TASK_IDS)
  assert.equal(EXAM_PACK_TASKS.length, 23)
})

test('every pack task has copy prompts, screenshot checklist, pass and fail criteria', () => {
  for (const task of EXAM_PACK_TASKS) {
    assert.ok(task.title && task.setup, task.id)
    assert.ok(task.prompts.length >= 1 && task.prompts.every((p) => p.trim()), task.id)
    assert.ok(task.screenshots.length >= 1, task.id)
    assert.ok(task.pass.length >= 1 && task.fail.length >= 1, task.id)
  }
  // The MrBeast sequence stays exact and in one chat.
  assert.equal(EXAM_PACK_TASKS[0].prompts[0], 'open youtube search mr beast')
  assert.equal(EXAM_PACK_TASKS[1].prompts[0], 'You tried')
  assert.equal(EXAM_PACK_TASKS[2].prompts[0], 'open youtube search alphatekx')
  // No-send guards are written into the risky prompts.
  assert.match(EXAM_PACK_TASKS.find((t) => t.id === 'EX-08').prompts[0], /Do not buy/)
  assert.match(EXAM_PACK_TASKS.find((t) => t.id === 'EX-25').prompts[0], /Stop at approval/)
})

test('docs/owner-exam-pack.md carries every task and prompt (no drift)', async () => {
  const doc = await readFile(new URL('../../docs/owner-exam-pack.md', import.meta.url), 'utf8')
  for (const task of EXAM_PACK_TASKS) {
    assert.ok(doc.includes(task.id), task.id)
    for (const prompt of task.prompts) assert.ok(doc.includes(prompt), `${task.id}: ${prompt}`)
  }
  assert.match(doc, /NOT release-qualifying/)
})

test('attestation record: hashes only, no raw ids, runner accepts pass^3 streak', () => {
  const records = [1, 2, 3].map((repeat) => buildAttestationRecord({
    taskId: 'EX-01',
    status: 'pass',
    build: 'a181bec',
    accountHash: hash('a'),
    jobHash: hash(String(repeat)),
    proofHash: hash('b'.charCodeAt(0) + repeat > 122 ? 'c' : String.fromCharCode(98 + repeat)),
    proof: [
      { kind: 'screenshot', ref: `/home/owner/pictures/EX01-shot${repeat}.png` },
      { kind: 'screenshot', ref: `/home/owner/pictures/EX01-reply${repeat}.png` },
    ],
    checklistConfirmed: 2,
    at: `2026-12-17T0${repeat}:00:00.000Z`,
  }))
  for (const record of records) {
    assert.equal(record.source, 'owner-live')
    assert.match(record.attestation.jobId, /^job-sha256:[a-f0-9]{64}$/)
    assert.ok(!record.proof[0].ref.includes('/'), 'proof ref is basename only')
    const summary = summarizeAttestation(record)
    assert.ok(!summary.includes(record.attestation.accountHash), 'summary truncates hashes')
    assert.ok(summary.includes(maskHash(record.attestation.accountHash)))
  }
  const report = evaluateExam({ attempts: records })
  const ex01 = report.tasks.find((task) => task.id === 'EX-01')
  assert.equal(ex01.status, 'pass')
  assert.equal(ex01.releasePass, true)
  // Same screenshot three times is one attempt, not pass^3.
  const copies = [1, 2, 3].map(() => buildAttestationRecord({
    taskId: 'EX-03', status: 'pass', build: 'a181bec',
    accountHash: hash('a'), jobHash: hash('d'), proofHash: hash('e'),
    proof: [
      { kind: 'screenshot', ref: 'same.png' },
      { kind: 'screenshot', ref: 'same-reply.png' },
    ],
    checklistConfirmed: 2,
  }))
  assert.equal(evaluateExam({ attempts: copies }).tasks.find((t) => t.id === 'EX-03').releasePass, false)
})

test('attestation refuses fake success, raw ids, and unclassed fails', () => {
  const base = {
    taskId: 'EX-01', status: 'pass', build: 'a181bec',
    accountHash: hash('a'), jobHash: hash('1'), proofHash: hash('b'),
    proof: [
      { kind: 'screenshot', ref: 'shot.png' },
      { kind: 'screenshot', ref: 'reply.png' },
    ],
    checklistConfirmed: 2,
  }
  assert.throws(() => buildAttestationRecord({ ...base, proof: [] }), /fake|proof/)
  assert.throws(() => buildAttestationRecord({ ...base, accountHash: 'owner@example.com' }), /hash/)
  assert.throws(() => buildAttestationRecord({ ...base, jobHash: 'raw-job-id-123' }), /hash/)
  assert.throws(() => buildAttestationRecord({ ...base, taskId: 'EX-11' }), /Unknown/)
  assert.throws(() => buildAttestationRecord({ ...base, status: 'fail' }), /failureClass/)
  const fail = buildAttestationRecord({ ...base, status: 'fail', failureClass: 'routing' })
  assert.equal(fail.failureClass, 'routing')
})

test('attestation gates: min distinct proofs, checklist, build pin, no fake proof hash, redacted notes', () => {
  const base = {
    taskId: 'EX-25', status: 'pass', build: 'abc1234',
    accountHash: hash('a'), jobHash: hash('1'), proofHash: hash('b'),
    proof: [
      { kind: 'screenshot', ref: 'report.png' },
      { kind: 'screenshot', ref: 'image.png' },
      { kind: 'screenshot', ref: 'approval.png' },
    ],
    checklistConfirmed: 3,
  }
  assert.equal(examPackMinProofs(EXAM_PACK_TASKS.find((t) => t.id === 'EX-25')), 3)
  assert.equal(examPackMinProofs(EXAM_PACK_TASKS.find((t) => t.id === 'EX-50')), 4)
  // Too few proofs, duplicate refs, unconfirmed checklist: refused.
  assert.throws(() => buildAttestationRecord({ ...base, proof: base.proof.slice(0, 2) }), /distinct proof/)
  assert.throws(() => buildAttestationRecord({
    ...base,
    proof: [base.proof[0], base.proof[0], base.proof[1]],
  }), /distinct proof/)
  assert.throws(() => buildAttestationRecord({ ...base, checklistConfirmed: 2 }), /checklist/)
  assert.throws(() => buildAttestationRecord({ ...base, proofHash: null }), /proofHash/)
  // Build pin must match exactly.
  assert.equal(buildAttestationRecord({ ...base, pinBuild: 'abc1234' }).attestation.build, 'abc1234')
  assert.throws(() => buildAttestationRecord({ ...base, pinBuild: 'def5678' }), /pinned build/)
  // Fail/not-run without proof: honest null proofHash, never fabricated.
  const fail = buildAttestationRecord({
    ...base, status: 'fail', failureClass: 'routing', proof: [], proofHash: null, checklistConfirmed: 0,
  })
  assert.equal(fail.attestation.proofHash, null)
  assert.deepEqual(fail.proof, [])
  const notRun = buildAttestationRecord({
    ...base, status: 'not-run', proof: [], proofHash: null, checklistConfirmed: 0,
  })
  assert.equal(notRun.attestation.proofHash, null)
  // Notes redaction: email, bearer, token assignment, long token.
  const redacted = redactExamNotes(
    'mail owner@example.com Bearer abcdefghij token=supersecretvalue ' + 'x'.repeat(48))
  assert.doesNotMatch(redacted, /owner@example\.com|abcdefghij|supersecretvalue/)
  assert.match(redacted, /redacted/)
  const withNotes = buildAttestationRecord({ ...base, notes: 'sent to owner@example.com' })
  assert.doesNotMatch(withNotes.notes, /owner@example\.com/)
})

test('pack framing: priority 23, other 21 live tasks still need owner pass^3', async () => {
  const source = await readFile(new URL('./exam-pack.js', import.meta.url), 'utf8')
  assert.match(source, /PRIORITY 23/)
  assert.match(source, /other 21 live tasks/)
  const liveTasks = HARD_EXAM_TASKS.filter((task) => task.requiresLiveAccount)
  assert.equal(liveTasks.length, 44)
  assert.equal(liveTasks.length - EXAM_PACK_TASK_IDS.length, 21)
})
