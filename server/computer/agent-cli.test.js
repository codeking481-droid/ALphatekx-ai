import test from 'node:test'
import assert from 'node:assert/strict'
import { startComputerAgent } from './agent-cli.js'

test('computer agent stops clearly on headless Linux before contacting Biz', async () => {
  const errors = []
  let fetchCalls = 0
  const result = await startComputerAgent({
    args: ['--code', '123456'],
    platform: 'linux',
    env: {},
    logger: { log() {}, error: (message) => errors.push(message) },
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('must not fetch')
    },
  })

  assert.equal(result, null)
  assert.equal(fetchCalls, 0)
  assert.match(errors[0], /real desktop \(Windows\/Mac\)/)
  assert.match(errors[0], /Do NOT run on Oracle server/)
})

test('computer agent reports the selected API URL when network requests fail', async () => {
  const errors = []
  const logs = []
  const previousExitCode = process.exitCode
  try {
    const result = await startComputerAgent({
      args: ['--code', '123456'],
      platform: 'win32',
      env: {},
      logger: { log: (message) => logs.push(message), error: (message) => errors.push(message) },
      fetchImpl: async () => {
        throw new Error('fetch failed')
      },
    })

    assert.equal(result, null)
    assert.ok(logs.includes('Connecting to https://alphatekx-ai.pages.dev...'))
    assert.match(errors[0], /^Computer agent failed: Cannot reach Biz API at https:\/\/alphatekx-ai\.pages\.dev\. Check internet \/ API URL\./)
  } finally {
    process.exitCode = previousExitCode
  }
})
