import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createComputerAuthorization,
  getComputerSigningPublicKey,
  verifyComputerAuthorization,
} from './authorization.js'

const secret = 'computer-authorization-test-secret-with-at-least-32-characters'
const publicKey = getComputerSigningPublicKey(secret)
const input = { app_name: 'Notepad' }
const action = {
  userId: 'user-1',
  agentId: 'c0ffee00-0000-4000-8000-000000000001',
  agentNonce: 'local-agent-session-nonce-that-is-long-enough',
  commandId: 'e0ffee00-0000-4000-8000-000000000001',
  toolId: 'computer_open_app',
  input,
  approvalId: 'a0ffee00-0000-4000-8000-000000000001',
  expiresAt: Date.now() + 30_000,
}

test('computer action tickets authorize the exact approval, input, and current local-agent session', () => {
  const authorization = createComputerAuthorization(action, secret)
  const verification = {
    authorization,
    publicKey,
    agentId: action.agentId,
    agentNonce: action.agentNonce,
    commandId: action.commandId,
    toolId: action.toolId,
    input,
  }
  assert.equal(verifyComputerAuthorization(verification), true)
  assert.equal(verifyComputerAuthorization({ ...verification, input: { app_name: 'Chrome' } }), false)
  assert.equal(verifyComputerAuthorization({ ...verification, agentNonce: 'different-agent-session-nonce-long-enough' }), false)
  assert.equal(verifyComputerAuthorization({ ...verification, now: action.expiresAt }), false)
})

test('write action tickets cannot be generated without the server signing secret', () => {
  assert.throws(() => getComputerSigningPublicKey('short'), /BETTER_AUTH_SECRET/)
})
