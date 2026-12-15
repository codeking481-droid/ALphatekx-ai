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
