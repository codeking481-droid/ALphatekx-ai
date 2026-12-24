import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyIntent, extractDurationDays, routingDecision } from './intent-router.js'

test('planning never routes to durable execution', () => {
  const intent = classifyIntent('Plan my work week end-to-end with deep work blocks, priorities, and review checkpoints.')
  assert.equal(intent.kind, 'planning')
  assert.equal(routingDecision('Plan my work week').route, 'direct_response')
})

test('linkedin writing without topic clarifies instead of inventing one', () => {
  const intent = classifyIntent('Draft a linkedin post for me one week')
  assert.equal(intent.kind, 'clarify')
  assert.equal(intent.durationDays, 7)
  assert.match(intent.clarificationQuestion, /topic/i)
})

test('linkedin writing with topic and duration parses both', () => {
  const intent = classifyIntent('Draft LinkedIn posts for one week about Python for beginners')
  assert.equal(intent.kind, 'writing')
  assert.equal(intent.topic, 'Python for beginners')
  assert.equal(intent.durationDays, 7)
})

test('consequential actions require approval and durable routing', () => {
  for (const message of ['Send an email to the client', 'Post this on LinkedIn', 'Delete that file', 'Pay the invoice']) {
    const intent = classifyIntent(message)
    assert.equal(intent.kind, 'approval_action', message)
    assert.equal(intent.requiresApproval, true, message)
    assert.equal(routingDecision(message).route, 'durable_job', message)
  }
})

test('scheduling and informal Nigerian English are understood', () => {
  const intent = classifyIntent('Abeg schedule LinkedIn posts, 1 per day at 9am for 30 days about building in public')
  assert.equal(intent.kind, 'schedule')
  assert.equal(intent.durationDays, 30)
  assert.equal(intent.informalNigerianEnglish, true)
  assert.equal(extractDurationDays('for one month'), 30)
})

test('informational questions stay conversational', () => {
  assert.equal(classifyIntent('How do I plan my week?').kind, 'chat')
  assert.equal(classifyIntent('What is a noun?').route, undefined)
  assert.equal(routingDecision('What is a noun?').route, 'direct_response')
})

test('EX-26 exact 30-post prompt is durable approval writing with clean topic', () => {
  const prompt = 'Create LinkedIn posts for 1 month about building in public, 1 per day at 9am Africa/Lagos, 30 different professional posts. Show me the full 30-day plan first for approval. Do not post or schedule anything until I approve.'
  const intent = classifyIntent(prompt)
  assert.equal(intent.kind, 'writing')
  assert.equal(intent.topic, 'building in public')
  assert.equal(intent.durationDays, 30)
  assert.equal(intent.needsClarification, false)
  assert.equal(intent.durable, true)
  assert.equal(intent.requiresApproval, true)
  assert.equal(routingDecision(prompt).route, 'durable_job')
})
