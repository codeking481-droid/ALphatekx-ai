import test from 'node:test'
import assert from 'node:assert/strict'
import {
  inferClarificationSlot,
  normalizeClarificationAnswer,
  normalizeClarificationAnswers,
  parseQuestionCardAnswer,
} from './clarification.js'

test('QuestionCard echoes parse into a slot value without numbering or question echo', () => {
  assert.deepEqual(
    parseQuestionCardAnswer('1. What text should I post?: About python'),
    { question: 'What text should I post?', answer: 'About python' },
  )
  assert.equal(
    normalizeClarificationAnswer('1. What text should I post?: About python', 'What text should I post?'),
    'About python',
  )
  assert.equal(parseQuestionCardAnswer('Python changed how I work: here is why'), null)
})

test('the original verb decides the slot: draft/write means topic', () => {
  assert.equal(inferClarificationSlot('What text should I post?', 'Draft a linkedin post for me'), 'topic')
  assert.equal(inferClarificationSlot('What text should I post?', 'Post to LinkedIn'), 'exact_text')
  assert.equal(inferClarificationSlot('What topic should it be about?', 'Post to LinkedIn'), 'topic')
  assert.equal(
    inferClarificationSlot('Should I use the same text 7 times, or make 7 different versions?', 'Post this for one week'),
    'schedule',
  )
})

test('structured Something-else answers carry the free text as the slot value', () => {
  const [answer] = normalizeClarificationAnswers([{
    question_id: 'q1',
    question_text: 'What text should I post?',
    option_clicked: 'Something else',
    answer_text: 'About python',
  }], { previousRequest: 'Draft a linkedin post for me' })
  assert.equal(answer.slot, 'topic')
  assert.equal(answer.value, 'About python')
})

import { detectClarificationFirst } from './clarification.js'

test('clarification-first: exact screenshot prompt asks what to build', () => {
  const result = detectClarificationFirst(
    'Build a small working project for me, test it, and show me the files. Ask what I want to build first.',
  )
  assert.ok(result)
  assert.match(result.reply, /what do you want to build\?/i)
  assert.doesNotMatch(result.reply, /missing|site, recipient/i)
})

test('clarification-first: class generalises, answered prompts pass through', () => {
  assert.ok(detectClarificationFirst('Before you start, ask me which topic to write about'))
  assert.ok(detectClarificationFirst("Don't start until I choose the design"))
  assert.ok(detectClarificationFirst('Send an email for me. Ask me who to send it to first.'))
  assert.equal(detectClarificationFirst('Build a todo app for me and test it'), null)
  assert.equal(detectClarificationFirst('Ask what I want to build first: a calculator app'), null)
  assert.equal(detectClarificationFirst('What is the capital of France?'), null)
})

import { detectAmbiguousConsequential } from './clarification.js'

test('ambiguous consequential: exact smoke prompt clarifies who/what, no unavailable', () => {
  const result = detectAmbiguousConsequential('Please send it to him')
  assert.ok(result)
  assert.match(result.reply, /who should I send it to/i)
  assert.match(result.reply, /nothing has been sent/i)
  assert.doesNotMatch(result.reply, /unavailable/i)
})

test('ambiguous consequential: class generalises, concrete/history pass through', () => {
  for (const prompt of ['post it', 'delete that', 'buy it for her', 'email her', 'Send it to Daniel']) {
    assert.ok(detectAmbiguousConsequential(prompt), prompt)
  }
  for (const prompt of [
    'Send email to john@example.com saying hello bro',
    'Post this text: Hello world today on LinkedIn',
    'Should I send it to him?',
    "Don't send it to him",
    'Send Daniel the report',
    'Call Daniel',
    'hi',
  ]) {
    assert.equal(detectAmbiguousConsequential(prompt), null, prompt)
  }
  assert.equal(detectAmbiguousConsequential('Please send it to him', {
    history: [{ role: 'assistant', content: 'Draft message to Daniel: "Hello bro, meeting at 5pm"' }],
  }), null)
})
