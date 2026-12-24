import assert from 'node:assert/strict'
import test from 'node:test'
import { deterministicSmallTalkReply } from './smalltalk.js'
import { answerDirectConversation, classifyConversation } from './conversation-intent.js'
import { createLocalConversationalResponse } from '../providers/fallback-chain.js'

const GREETINGS = [
  'how are you doing',
  'How are you doing?',
  'how are you doing bro?',
  'Hello Biz, how are you doing today?',
  'Good morning, how are you?',
  "how's it going",
  'how far',
  'how body?',
  'you dey okay?',
  'are you alright',
  "what's up bro",
  'hi',
  'good evening biz',
]

test('smalltalk: every greeting variant answers deterministically, no provider', async () => {
  for (const message of GREETINGS) {
    const classification = classifyConversation(message)
    assert.equal(classification.route, 'direct', message)
    assert.ok(classification.deterministicReply, message)
    assert.doesNotMatch(classification.deterministicReply, /unavailable/i, message)
    let calls = 0
    const result = await answerDirectConversation({
      classification,
      messages: [{ role: 'user', content: message }],
      generate: async () => { calls += 1; return { reply: 'AI service unavailable: all lanes 429' } },
    })
    assert.equal(calls, 0, message)
    assert.doesNotMatch(result.reply, /unavailable/i, message)
    // Provider fallback road agrees (signed-in local lane).
    assert.ok(createLocalConversationalResponse(message), message)
  }
})

test('smalltalk: pidgin variants answer in pidgin', () => {
  assert.match(deterministicSmallTalkReply('how far'), /I dey okay/)
  assert.match(deterministicSmallTalkReply('how body?'), /Wetin/)
})

test('smalltalk: task questions are never hijacked', () => {
  for (const message of [
    'how are you doing the LinkedIn draft?',
    'how are you going to fix this bug?',
    'hello, open YouTube and search MrBeast',
    'good morning, draft a message for Faith',
  ]) {
    assert.equal(deterministicSmallTalkReply(message), null, message)
  }
})

test('smalltalk: provider-down direct conversation still answers greeting', async () => {
  const result = await answerDirectConversation({
    classification: { route: 'direct', kind: 'question' },
    messages: [
      { role: 'system', content: 'x' },
      { role: 'user', content: 'how are you doing bro?' },
    ],
    generate: async () => ({ reply: 'AI service unavailable: Groq HTTP 429. Please retry in 1 minute.' }),
  })
  assert.match(result.reply, /doing well/)
  assert.doesNotMatch(result.reply, /unavailable/i)
})

test('smalltalk: channel/brand profile name is never a form of address', async () => {
  const { cleanPreferredName } = await import('./smalltalk.js')
  assert.equal(cleanPreferredName('YouTube Algorithm'), null)
  assert.equal(cleanPreferredName('Alpha Study'), null)
  assert.equal(cleanPreferredName('Gift Onah'), 'Gift')
  const reply = deterministicSmallTalkReply('hello how are you', { preferredName: 'YouTube Algorithm' })
  assert.doesNotMatch(reply, /YouTube/)
  assert.match(reply, /I am doing well — ready to help/)
  assert.match(
    deterministicSmallTalkReply('hello how are you', { preferredName: 'Gift Onah' }),
    /doing well, Gift/,
  )
})
