import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import WebSocket, { WebSocketServer } from 'ws'
import { createLocalComputerAgent } from './local-agent.js'
import { createComputerAuthorization, getComputerSigningPublicKey } from './authorization.js'

const signingSecret = 'local-agent-authorization-test-secret-with-at-least-32-characters'
const agentId = 'c0ffee00-0000-4000-8000-000000000001'

test('local computer agent requires its private pairing token and runs only one safe approved command at a time', async () => {
  const calls = []
  const agent = createLocalComputerAgent({
    token: 'private-test-token-with-at-least-32-characters',
    publicKey: getComputerSigningPublicKey(signingSecret),
    driver: {
      async execute(action, input) {
        calls.push({ action, input })
        return { success: true }
      },
    },
    port: 0,
    allowedOrigins: ['http://localhost:5173'],
    WebSocketServerClass: WebSocketServer,
  })
  await once(agent.server, 'listening')
  const client = new WebSocket(`ws://127.0.0.1:${agent.server.address().port}`, {
    origin: 'http://localhost:5173',
  })
  try {
    await once(client, 'open')
    client.send(JSON.stringify({
      type: 'command',
      id: 'command-before-auth',
      action: 'computer_open_app',
      input: { app_name: 'Notepad' },
    }))
    const unauthenticated = await receiveJson(client)
    assert.match(unauthenticated.error, /Pair this browser/)
    assert.equal(calls.length, 0)

    client.send(JSON.stringify({ type: 'authenticate', token: 'wrong-token', agent_id: agentId }))
    const rejected = await receiveJson(client)
    assert.deepEqual(rejected, { type: 'authenticated', ok: false })
    await once(client, 'close')
    client.terminate()

    const paired = new WebSocket(`ws://127.0.0.1:${agent.server.address().port}`, {
      origin: 'http://localhost:5173',
    })
    await once(paired, 'open')
    paired.send(JSON.stringify({
      type: 'authenticate',
      token: 'private-test-token-with-at-least-32-characters',
      agent_id: agentId,
    }))
    const authenticated = await receiveJson(paired)
    assert.equal(authenticated.type, 'authenticated')
    assert.equal(authenticated.ok, true)
    assert.match(authenticated.agent_nonce, /^[a-zA-Z0-9_-]{32,100}$/)

    paired.send(JSON.stringify({
      type: 'command',
      id: 'blocked-app',
      action: 'computer_open_app',
      input: { app_name: 'PowerShell' },
    }))
    assert.match((await receiveJson(paired)).error, /blocked for safety/)
    assert.equal(calls.length, 0)

    paired.send(JSON.stringify({
      type: 'command',
      id: 'missing-ticket',
      action: 'computer_open_app',
      input: { app_name: 'Notepad' },
    }))
    assert.match((await receiveJson(paired)).error, /one-time approval/)
    assert.equal(calls.length, 0)

    paired.send(JSON.stringify({
      type: 'command',
      id: 'safe-app',
      action: 'computer_open_app',
      input: { app_name: 'Notepad' },
      authorization: createComputerAuthorization({
        userId: 'user-1',
        agentId,
        agentNonce: authenticated.agent_nonce,
        commandId: 'safe-app',
        toolId: 'computer_open_app',
        input: { app_name: 'Notepad' },
        approvalId: 'approval-1',
        expiresAt: Date.now() + 30_000,
      }, signingSecret),
    }))
    assert.deepEqual(await receiveJson(paired), {
      type: 'result',
      id: 'safe-app',
      ok: true,
      result: { success: true },
    })
    assert.equal(calls.length, 1)

    paired.send(JSON.stringify({
      type: 'command',
      id: 'safe-app',
      action: 'computer_open_app',
      input: { app_name: 'Notepad' },
      authorization: createComputerAuthorization({
        userId: 'user-1',
        agentId,
        agentNonce: authenticated.agent_nonce,
        commandId: 'safe-app',
        toolId: 'computer_open_app',
        input: { app_name: 'Notepad' },
        approvalId: 'approval-1',
        expiresAt: Date.now() + 30_000,
      }, signingSecret),
    }))
    assert.match((await receiveJson(paired)).error, /Duplicate/)
    assert.equal(calls.length, 1)
    paired.close()
    await once(paired, 'close')
  } finally {
    if (client.readyState !== WebSocket.CLOSED) client.terminate()
    await agent.close()
  }
})

test('local computer agent rejects untrusted browser origins', async () => {
  const agent = createLocalComputerAgent({
    token: 'private-test-token-with-at-least-32-characters',
    driver: { execute: async () => ({}) },
    port: 0,
    allowedOrigins: ['https://alphatekx-ai.pages.dev'],
  })
  await once(agent.server, 'listening')
  const client = new WebSocket(`ws://127.0.0.1:${agent.server.address().port}`, {
    origin: 'https://untrusted.example',
  })
  try {
    const [error] = await once(client, 'error')
    assert.match(error.message, /403|Unexpected server response/)
  } finally {
    client.terminate()
    await agent.close()
  }
})

function receiveJson(socket) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      cleanup()
      try {
        resolve(JSON.parse(data.toString()))
      } catch (error) {
        reject(error)
      }
    }
    const onError = (error) => {
      cleanup()
      reject(error)
    }
    const cleanup = () => {
      socket.off('message', onMessage)
      socket.off('error', onError)
    }
    socket.once('message', onMessage)
    socket.once('error', onError)
  })
}
