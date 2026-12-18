import assert from 'node:assert/strict'
import test from 'node:test'
import { inferProjectName, parseCodingExploration } from './coder-intent.js'

test('owner exact prompt routes to read-only coding exploration', () => {
  const intent = parseCodingExploration(
    'Look at my ALphatekx-ai repository, find where browser tasks are routed, and explain the files involved. Do not change code.',
  )
  assert.equal(intent.projectName, 'alphatekx-ai')
  assert.equal(intent.readOnly, true)
  assert.ok(intent.queries.some((q) => q.query.includes('browser')))
  assert.ok(intent.queries.some((q) => q.query.includes('rout')))
})

test('project inference generalises beyond the owner repo', () => {
  assert.equal(inferProjectName('inspect my codelearn project'), 'codelearn')
  assert.equal(inferProjectName('look at codeking481-droid/ALphatekx-ai'), 'alphatekx-ai')
  assert.equal(inferProjectName('explain how Biz handles approvals in the codebase'), 'alphatekx-ai')
  assert.equal(parseCodingExploration('Where is auth handled in my repository?').projectName, 'alphatekx-ai')
  assert.equal(parseCodingExploration('Search the code for gmail_send in my mywebsite project').projectName, 'mywebsite')
})

test('non-coding requests are not captured', () => {
  assert.equal(parseCodingExploration('Open YouTube and search mr beast'), null)
  assert.equal(parseCodingExploration('Build me a website for my bakery'), null)
  assert.equal(parseCodingExploration('Generate an image of a red car'), null)
  assert.equal(parseCodingExploration('What is the capital of Nigeria?'), null)
})
