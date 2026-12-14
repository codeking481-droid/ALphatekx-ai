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
    { kind: 'compose' },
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
