import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateSpecialistResult } from './result-evaluator.js'

const task = {
  expectedOutput: 'A work-week plan with deep work blocks and checkpoints.',
  acceptanceCriteria: ['Plan covers the week', 'Review checkpoints included'],
  dependencies: [],
}
const evidence = [{ kind: 'provider_response', provider: 'groq', model: 'openai/gpt-oss-120b' }]

test('specialist result verifies deterministically when independent review is unavailable (live error 2026-12-14)', () => {
  // AI_REVIEW_PROVIDERS unset on the VM made every specialist task
  // "incomplete" and dead-ended planning prompts despite real outputs.
  const evaluation = evaluateSpecialistResult({
    task,
    output: 'Monday: deep work 9-11am. Friday: weekly review checkpoint.',
    dependencyOutputs: {},
    evidence,
    independentReview: null,
    specialistProvider: 'groq',
  })
  assert.equal(evaluation.status, 'verified')
  assert.equal(evaluation.accepted, true)
  assert.equal(evaluation.method, 'deterministic_specialist_checks')
})

test('a present but rejecting independent review still blocks verification', () => {
  const evaluation = evaluateSpecialistResult({
    task,
    output: 'Some output.',
    dependencyOutputs: {},
    evidence,
    independentReview: {
      provider: 'gemini',
      accepted: false,
      deliverablesPresent: false,
      dependencyOutputsValid: true,
      checkedAcceptanceCriteria: task.acceptanceCriteria,
      issues: ['Missing checkpoints.'],
    },
    specialistProvider: 'groq',
  })
  assert.equal(evaluation.status, 'incomplete')
  assert.equal(evaluation.accepted, false)
})

test('empty specialist output still fails even without independent review', () => {
  const evaluation = evaluateSpecialistResult({
    task,
    output: '   ',
    dependencyOutputs: {},
    evidence,
    independentReview: null,
    specialistProvider: 'groq',
  })
  assert.equal(evaluation.status, 'failed')
})
