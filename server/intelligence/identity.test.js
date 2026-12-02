import test from 'node:test'
import assert from 'node:assert/strict'
import { BIZ_IDENTITY_REPLY, isBizIdentityQuestion } from './identity.js'

test('Biz identity questions receive the exact name response', () => {
  for (const message of ['what is your name', "what's your name?", 'who are you', 'Are you ChatGPT?']) {
    assert.equal(isBizIdentityQuestion(message), true)
  }
  assert.equal(isBizIdentityQuestion('What can you create for Christmas?'), false)
  assert.equal(BIZ_IDENTITY_REPLY, "I'm Biz.")
})
