import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyConversation, conversationSystemPrompt, selectConversationHistory } from './conversation-intent.js'

test('everyday app question is direct conversation, not browser clarification', () => {
  const result = classifyConversation('Is there anything in WhatsApp you can turn on so that the person you are chatting when the person chat you, you won\'t be seeing the person notifications, what is it called, or you will not be seeing the person messages.')
  assert.equal(result.route, 'direct')
  assert.equal(result.kind, 'question')
})

test('lessons, pidgin and followups answer directly', () => {
  assert.equal(classifyConversation('Teach me Hooke law for JAMB, I no understand').kind, 'teach')
  assert.equal(classifyConversation('Abeg explain wetin be photosynthesis').route, 'direct')
  assert.equal(classifyConversation('Give me an example', { history: [{ role: 'assistant', content: 'Hooke law...' }] }).kind, 'lesson_followup')
  assert.equal(classifyConversation('Should I mute or archive this chat?').route, 'direct')
})

test('explicit browsing and current facts still browse', () => {
  for (const message of [
    'Open YouTube and tell me MrBeast subscriber count',
    'Search YouTube for alphatekx',
    'What is the latest Guardian news today?',
    'Check the price of AirPods Pro on Konga',
    'Use your browser only and open Wikipedia',
  ]) assert.equal(classifyConversation(message).route, 'browse', message)
})

test('actions remain action route', () => {
  assert.equal(classifyConversation('Send an email to Alex').route, 'action')
  assert.equal(classifyConversation('Generate an image of a red car').route, 'action')
})

test('lesson prompt uses picture then exact statement', () => {
  const prompt = conversationSystemPrompt({ classification: classifyConversation('Teach me Pascal principle for JAMB') })
  assert.match(prompt, /picture\/hand analogy/)
  assert.match(prompt, /exact WAEC\/JAMB-ready statement/)
  assert.match(prompt, /Do NOT ask which site/)
})

import { answerDirectConversation, plainMathsText } from './conversation-intent.js'
test('lesson followups and explicit Pidgin stay direct, no skill/action route', () => {
  const history = [{ role: 'assistant', content: 'JAMB physics lesson: Hooke law formula F = kx' }]
  for (const m of ['Why?', 'Show working', 'Solve am', 'Explain in Pidgin', 'Use Pidgin please'])
    assert.equal(classifyConversation(m, { history }).route, 'direct', m)
  assert.equal(classifyConversation('Explain in Pidgin').pidgin, true)
  assert.match(conversationSystemPrompt({ classification: classifyConversation('Explain in Pidgin') }), /WHOLE answer/)
})
test('plain maths strips raw LaTeX', () => {
  assert.equal(plainMathsText('$\\frac{3}{4} \\times \\sqrt{x^{2}}$'), '3/4 × √(x^2)')
})
test('provider failure retries internally and never returns AI unavailable', async () => {
  let calls = 0
  const result = await answerDirectConversation({
    classification: classifyConversation('Explain in Pidgin'),
    messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'Explain in Pidgin' }],
    generate: async () => (++calls < 3
      ? { reply: 'AI service unavailable' }
      : { reply: 'Na so e be: make we take am small small, you go sabi am.' }),
  })
  assert.equal(calls, 3); assert.doesNotMatch(result.reply, /AI service unavailable/)
})

test('quiz answers mark directly, never skill/browser clarification', () => {
  const history = [
    { role: 'user', content: 'Teach me Hooke law for JAMB and quiz me' },
    { role: 'assistant', content: 'Picture: pull a spring. Check question: if k = 20 N/m and x = 0.5 m, what is F?\nA) 5 N\nB) 10 N\nC) 20 N' },
  ]
  for (const answer of ['B', '10 N', 'My answer is 10 newtons', 'Is that correct? B']) {
    const result = classifyConversation(answer, { history })
    assert.equal(result.route, 'direct', answer)
    assert.equal(result.kind, 'quiz_answer', answer)
  }
  assert.match(conversationSystemPrompt({ classification: classifyConversation('B', { history }) }), /Mark it now/)
  // A clarification answer to a non-lesson task is not hijacked.
  assert.notEqual(classifyConversation('About python', { history: [
    { role: 'user', content: 'Draft a LinkedIn post' },
    { role: 'assistant', content: 'What topic should I use?' },
  ] }).kind, 'quiz_answer')
})

test('shorthand routing: subs/search browse, MDN map explain direct', () => {
  assert.equal(classifyConversation('MrBeast subs').route, 'browse')
  assert.equal(classifyConversation('search exact alphatekx').route, 'browse')
  assert.equal(classifyConversation('MDN map explain').route, 'direct')
  assert.equal(classifyConversation('explain MDN map').kind, 'teach')
  assert.equal(classifyConversation('open MDN map syntax').route, 'browse')
})

test('topic switch after a lesson answers only the current question', () => {
  const history = [
    { role: 'user', content: 'Teach me Hooke law for JAMB in Pidgin' },
    { role: 'assistant', content: 'JAMB physics lesson: pull a spring. Hooke law says extension is proportional to force, F = kx. Check question: what is F?' },
  ]
  for (const message of [
    'How do I mute WhatsApp notifications for one person?',
    'Is there anything in WhatsApp you can turn on so you will not be seeing the person notifications or messages, what is it called?',
    'Explain photosynthesis for JAMB',
    'New question: how do I archive a chat?',
  ]) {
    const result = classifyConversation(message, { history })
    assert.equal(result.route, 'direct', message)
    assert.equal(result.topicSwitch, true, message)
    assert.notEqual(result.kind, 'lesson_followup', message)
    assert.deepEqual(selectConversationHistory(message, history, result), [], message)
  }
  // Genuine follow-ups and related questions keep their context.
  for (const message of ['Give me an example', 'Why does the spring stretch?', 'How is Hooke law different from Pascal principle?']) {
    const result = classifyConversation(message, { history })
    assert.notEqual(result.topicSwitch, true, message)
    assert.ok(selectConversationHistory(message, history, result).length > 0, message)
  }
  assert.match(conversationSystemPrompt({ classification: classifyConversation('How do I mute WhatsApp notifications?', { history }) }), /ONLY the user's latest message/)
  assert.match(conversationSystemPrompt({ classification: classifyConversation('How do I mute WhatsApp notifications?', { history }) }), /never repeat.*previous lesson/)
})

test('exact generic repeat answers from cache', async () => {
  let calls = 0
  const messages = [{ role: 'system', content: 'x' }, { role: 'user', content: 'How do I mute a WhatsApp chat please?' }]
  const generate = async () => { calls += 1; return { reply: 'Open the chat, tap the name, then tap Mute notifications and choose Always.' } }
  const first = await answerDirectConversation({ classification: classifyConversation(messages[1].content), messages, generate })
  const second = await answerDirectConversation({ classification: classifyConversation(messages[1].content), messages, generate })
  assert.equal(calls, 1)
  assert.equal(second.cached, true)
  assert.equal(second.reply, first.reply)
})

test('docs explain stays direct, verify-live docs browses', () => {
  assert.equal(classifyConversation('Explain MDN Map vs Array.prototype.map').route, 'direct')
  assert.notEqual(classifyConversation('Explain MDN Map, verify live on MDN').route, 'direct')
  assert.notEqual(classifyConversation('Explain MDN Map with official source').route, 'direct')
})

test('lesson quiz never spoils its own answer', async () => {
  const { stripQuizAnswerSpoiler } = await import('./conversation-intent.js')
  const classification = classifyConversation('Teach me Hooke law for JAMB and quiz me')
  const reply = 'Picture: pull a spring.\nCheck question: k=200 N/m, x=0.05 m, what is F?\nA) 5 N\nB) 10 N\nC) 20 N\nAnswer: B) 10 N because F=kx.'
  const clean = stripQuizAnswerSpoiler(reply, classification)
  assert.match(clean, /C\) 20 N$/)
  assert.doesNotMatch(clean, /Answer:|because/)
  assert.match(conversationSystemPrompt({ classification }), /never give, hint at, or explain the quiz answer/)
  // Marking a learner answer still gives the correct answer.
  assert.equal(stripQuizAnswerSpoiler('Correct. Answer: B.', { kind: 'quiz_answer', lesson: true }), 'Correct. Answer: B.')
})

test('judgment: ambiguous message asks exactly one question, no drafts', async () => {
  const classification = classifyConversation('Draft a message for Faith')
  assert.equal(classification.kind, 'clarify')
  let calls = 0
  const result = await answerDirectConversation({
    classification, messages: [{ role: 'user', content: 'Draft a message for Faith' }],
    generate: async () => { calls += 1; return { reply: 'Option 1...' } },
  })
  assert.equal(calls, 0)
  assert.equal(result.reply, 'What is the message for?')
  assert.equal((result.reply.match(/\?/g) || []).length, 1)
  // Clear purpose acts directly instead of clarifying.
  assert.notEqual(classifyConversation('Draft a birthday message for Faith').kind, 'clarify')
})

test('judgment: exact 2-line birthday has real line break', async () => {
  const classification = classifyConversation('Write a 2-line birthday message for my sister Faith')
  assert.equal(classification.kind, 'writing_exact_lines')
  assert.equal(classification.exactLines, 2)
  const result = await answerDirectConversation({
    classification, messages: [{ role: 'user', content: 'x' }],
    generate: async () => { throw new Error('must not call provider') },
  })
  const lines = result.reply.split('\n').filter(Boolean)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /Faith/)
})

test('judgment: timezone and greeting preference recall', async () => {
  const classification = classifyConversation('What is my timezone and greeting preference', { timezone: 'Africa/Lagos' })
  assert.equal(classification.kind, 'preference_recall')
  const result = await answerDirectConversation({
    classification, messages: [{ role: 'user', content: 'x' }],
    generate: async () => { throw new Error('must not call provider') },
  })
  assert.match(result.reply, /Africa\/Lagos/)
  assert.match(result.reply, /greetings and schedules/)
  assert.match(classifyConversation('What timezone should you use for my greetings and schedules?').deterministicReply, /Africa\/Lagos/)
})

test('judgment: greet me uses owner timezone clock, never asks timezone', async () => {
  // 2026-12-22 20:43 Africa/Lagos = 19:43 UTC.
  const evening = classifyConversation('Greet me appropriately for my current timezone and time.', {
    timezone: 'Africa/Lagos', now: Date.UTC(2026, 11, 22, 19, 43),
  })
  assert.equal(evening.kind, 'greeting')
  assert.match(evening.deterministicReply, /^Good evening!/)
  assert.match(evening.deterministicReply, /Africa\/Lagos/)
  const morning = classifyConversation('Greet me appropriately for my current timezone and time.', {
    now: Date.UTC(2026, 11, 22, 6, 0),
  })
  assert.match(morning.deterministicReply, /^Good morning!/)
  const result = await answerDirectConversation({
    classification: evening, messages: [{ role: 'user', content: 'x' }],
    generate: async () => { throw new Error('must not call provider') },
  })
  assert.match(result.reply, /^Good evening!/)
  // Writing a greeting for someone else is not greeting the owner.
  assert.notEqual(classifyConversation('Write a greeting message for Faith').kind, 'greeting')
})

test('judgment: generic exact lines enforced from model reply', async () => {
  const classification = classifyConversation('Write a 2-line note about courage')
  assert.equal(classification.exactLines, 2)
  const result = await answerDirectConversation({
    classification, messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'Write a 2-line note about courage' }],
    generate: async () => ({ reply: 'Courage is acting while afraid. It grows each time you choose the brave step.' }),
  })
  assert.equal(result.reply.split('\n').filter(Boolean).length, 2)
})
