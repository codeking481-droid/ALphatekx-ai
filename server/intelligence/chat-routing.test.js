import test from 'node:test'
import assert from 'node:assert/strict'
import { requiresDurableChatJob } from './chat-routing.js'

test('safe questions, searches, and creative requests use direct chat', () => {
  for (const message of [
    'what is your name',
    'How do I post on LinkedIn?',
    'I want to learn how to post on LinkedIn.',
    'search the web for current solar panel research',
    'create a motion graphics video of something amazing for Christmas',
    'make a file from the uploaded spreadsheet',
    'use my animation skill',
  ]) {
    assert.equal(requiresDurableChatJob({ message }), false, message)
  }
})

test('external actions and desktop control remain on the durable job path', () => {
  for (const message of [
    'create LinkedIn post about Christmas',
    'Post to LinkedIn: Here is my exact post.',
    'send an email to Alex',
    'delete the old project',
    'deploy the app',
    'push this code to GitHub',
    'create a daily LinkedIn post for one week',
    'automate posting every Monday',
  ]) {
    assert.equal(requiresDurableChatJob({ message }), true, message)
  }
  assert.equal(requiresDurableChatJob({
    message: 'click the blue button on my laptop',
    computerMode: 'laptop',
  }), true)
})

test('EX-26 do-not-post-until-approve series still runs as a durable job', () => {
  assert.equal(requiresDurableChatJob({
    message: 'Create LinkedIn posts for 1 month about building in public, 1 per day at 9am Africa/Lagos, 30 different professional posts. Show me the full 30-day plan first for approval. Do not post or schedule anything until I approve.',
  }), true)
  assert.equal(requiresDurableChatJob({
    message: 'Draft one LinkedIn post about Python. Do not post it.',
  }), false)
})
