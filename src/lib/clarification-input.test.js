import test from 'node:test'
import assert from 'node:assert/strict'
import { getClarificationInputPlaceholder } from './clarification-input.js'

test('identifier and email questions use direct inputs instead of generic choices', () => {
  assert.equal(getClarificationInputPlaceholder('What is the spreadsheet ID or link?'), 'Paste ID/link here')
  assert.equal(getClarificationInputPlaceholder("What is John's email address?"), 'Enter email address')
  assert.equal(getClarificationInputPlaceholder('What timezone should I use?'), 'Enter IANA timezone (e.g. Africa/Lagos)')
  assert.equal(getClarificationInputPlaceholder('Which visual style do you prefer?'), null)
})
