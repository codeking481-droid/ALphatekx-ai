import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveLinkedInPostIntent } from './linkedin-post-intent.js'

test('composer prompt is treated as a writing brief instead of exact LinkedIn copy', () => {
  assert.deepEqual(
    resolveLinkedInPostIntent('Post to LinkedIn: create a post for me about Python'),
    { kind: 'compose' },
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
