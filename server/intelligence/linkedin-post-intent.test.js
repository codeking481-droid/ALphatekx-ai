import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveLinkedInPostIntent } from './linkedin-post-intent.js'

test('composer prompt is treated as a writing brief instead of exact LinkedIn copy', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Post to LinkedIn: create a post for me about Python'),
    { kind: 'compose', topic: 'Python' },
  )
})

test('a one-week composer prompt requests generated drafts, not repeated literal prompt text', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Post to LinkedIn: post for 1 week for me'),
    { kind: 'compose' },
  )
})

test('explicit post copy after the composer prefix remains exact', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Post to LinkedIn: Python makes automation accessible.'),
    { kind: 'post', text: 'Python makes automation accessible.' },
  )
})

test('motion and animation wording cannot become a LinkedIn draft without an explicit LinkedIn post request', () => {
  assert.equal(resolveLinkedInPostIntent('Make a motion graphics video of something amazing for Christmas'), null)
  assert.equal(resolveLinkedInPostIntent('an animation', {
    pendingQuestion: {
      question: 'What format should the Christmas creation use?',
      previousUserMessage: 'Create something amazing for Christmas.',
    },
  }), null)
  assert.equal(resolveLinkedInPostIntent('How do I post on LinkedIn?'), null)
  assert.equal(resolveLinkedInPostIntent('I want to learn how to post on LinkedIn.'), null)
})

test('a LinkedIn post topic is treated as a brief and never copied as the post body', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('post about anime on LinkedIn'),
    { kind: 'compose', topic: 'anime' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Create LinkedIn posts about Biz for one week.'),
    { kind: 'compose', topic: 'Biz' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Make 7 LinkedIn drafts about Python for one week at 9am daily, and browse muse.ai.'),
    { kind: 'compose', topic: 'Python' },
  )
})

test('a short answer to a LinkedIn text question retains the original topic', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('anime', {
      pendingQuestion: {
        question: 'What text should I post?',
        previousUserMessage: 'post about anime on LinkedIn',
      },
    }),
    { kind: 'compose', topic: 'anime' },
  )
})

test('beneficiary and duration wording is never parsed as the topic (live error 2026-12-14)', () => {
  // Owner playtest: Biz drafted a post about "me one week".
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a linkedin post for me one week'),
    { kind: 'missing_topic', alreadyAsked: false },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a LinkedIn post for one week about Python'),
    { kind: 'compose', topic: 'Python' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a linkedin post for me about building Biz'),
    { kind: 'compose', topic: 'building Biz' },
  )
})

test('draft request asks for a topic, and the QuestionCard answer is a topic slot, never copy', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a linkedin post for me'),
    { kind: 'missing_topic', alreadyAsked: false },
  )
  const pendingQuestion = {
    question: 'What text should I post?',
    previousUserMessage: 'Draft a linkedin post for me',
  }
  assert.deepEqual(
    resolveLinkedInPostIntent('1. What text should I post?: About python', { pendingQuestion }),
    { kind: 'compose', topic: 'python' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('About python', { pendingQuestion }),
    { kind: 'compose', topic: 'python' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('1. What topic should the LinkedIn post be about?: Something else: Python for beginners', {
      pendingQuestion: {
        question: 'What topic should the LinkedIn post be about?',
        previousUserMessage: 'Draft a linkedin post for me',
      },
      clarificationAnswers: [{
        question_id: 'q1',
        question_text: 'What topic should the LinkedIn post be about?',
        option_clicked: 'Something else',
        answer_text: 'Python for beginners',
      }],
    }),
    { kind: 'compose', topic: 'Python for beginners' },
  )
})

test('informal Nigerian English drafting variants resolve to generation', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Abeg draft linkedin post for me'),
    { kind: 'missing_topic', alreadyAsked: false },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Oya write linkedin post about python for me abeg'),
    { kind: 'compose', topic: 'python' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Na about python abeg', {
      pendingQuestion: {
        question: 'What topic should the LinkedIn post be about?',
        previousUserMessage: 'Abeg draft linkedin post for me',
      },
    }),
    { kind: 'compose', topic: 'python' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Make am about building Biz', {
      pendingQuestion: {
        question: 'What text should I post?',
        previousUserMessage: 'Draft a linkedin post for me',
      },
    }),
    { kind: 'compose', topic: 'building Biz' },
  )
})

test('exact text is preserved only on explicit exact wording', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Post this exact text to LinkedIn: Python changed how I work.'),
    { kind: 'post', text: 'Python changed how I work.' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a LinkedIn post about Python changed how I work'),
    { kind: 'compose', topic: 'Python changed how I work' },
  )
})

test('shorter, one-week, yes, and pronoun follow-ups resolve from conversation state', () => {
  const history = [
    { role: 'user', content: 'Draft a LinkedIn post about Python' },
    { role: 'assistant', content: 'Draft ready in Approvals. [Go to Approvals](/approvals) to approve it.\n\nExact draft text:\n\nPython makes automation approachable for busy teams.' },
  ]
  const shorter = resolveLinkedInPostIntent('make it shorter', { history })
  assert.equal(shorter.kind, 'compose')
  assert.equal(shorter.topic, 'Python')
  assert.equal(shorter.revision, 'shorter')
  assert.match(shorter.sourceText, /Python makes automation/)
  assert.deepEqual(
    resolveLinkedInPostIntent('make it one week', { history }),
    { kind: 'compose', topic: 'Python', durationDays: 7 },
  )
  assert.deepEqual(resolveLinkedInPostIntent('yes', { history }), { kind: 'awaiting_approval' })
  assert.deepEqual(
    resolveLinkedInPostIntent('Draft a LinkedIn post about it', {
      history: [{ role: 'user', content: 'I am building Biz for business owners' }],
    }),
    { kind: 'compose', topic: 'Biz' },
  )
  assert.deepEqual(
    resolveLinkedInPostIntent('yes', {
      pendingQuestion: {
        question: 'Should I draft a LinkedIn post about Python?',
        previousUserMessage: 'Help me with LinkedIn',
      },
    }),
    { kind: 'compose', topic: 'Python' },
  )
})

test('EX-26 exact 30-post approval prompt routes to compose, never 1/7 clarification', () => {
  const prompt = 'Create LinkedIn posts for 1 month about building in public, 1 per day at 9am Africa/Lagos, 30 different professional posts. Show me the full 30-day plan first for approval. Do not post or schedule anything until I approve.'
  assert.deepEqual(resolveLinkedInPostIntent(prompt), { kind: 'compose', topic: 'building in public' })
  assert.equal(resolveLinkedInPostIntent('Do not post this to LinkedIn: hello'), null)
})
