import test from 'node:test'
import assert from 'node:assert/strict'
import { wantsExactOnlyReply } from './exact-only.js'

test('exact-only instructions are detected across phrasings', () => {
  for (const message of [
    'What is my code word? Reply with the exact code only.',
    'Reply with the exact code only',
    'Exact code only',
    'Just the code word please',
    'Give me only my code word',
    'Answer only with my code word',
    'What is my favourite colour? Exact answer only.',
    'Tell me my code word, nothing else',
    'Reply exact only, no extra words',
  ]) assert.equal(wantsExactOnlyReply(message), true, message)
})

test('ordinary messages are not exact-only', () => {
  for (const message of [
    'What is my code word?',
    'Tell me about the only code word policy',
    'Plan my week',
    '',
  ]) assert.equal(wantsExactOnlyReply(message), false, message)
})
