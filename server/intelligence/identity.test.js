import test from 'node:test'
import assert from 'node:assert/strict'
import { BIZ_BRAND_REPLY, BIZ_IDENTITY_REPLY, isBizBrandQuestion, isBizIdentityQuestion } from './identity.js'

test('Biz identity questions receive the exact name response', () => {
  for (const message of ['what is your name', "what's your name?", 'who are you', 'Are you ChatGPT?']) {
    assert.equal(isBizIdentityQuestion(message), true)
  }
  assert.equal(isBizIdentityQuestion('What can you create for Christmas?'), false)
  assert.equal(BIZ_IDENTITY_REPLY, "I'm Biz.")
})

test('own-brand questions answer from identity fact, never context request', () => {
  for (const m of ['What is AlphaTekx?', 'alphatekx', 'Who built you?', 'tell me about alphatekx-ai']) {
    assert.equal(isBizBrandQuestion(m), true, m)
  }
  assert.equal(isBizBrandQuestion('search exact alphatekx'), false)
  assert.match(BIZ_BRAND_REPLY, /maker and owner brand/)
})
