import test from 'node:test'
import assert from 'node:assert/strict'
import { generateBizCoreResponse } from './biz-core.js'

test('shared Biz response core returns the provider reply and records the selected provider', async () => {
  const calls = []
  const provider = {
    id: 'biz-core-test',
    model: 'biz-core-model',
    capabilities: { textGeneration: true },
    async generate(request) {
      calls.push(request)
      return { text: '  A direct, useful answer.  ', model: this.model }
    },
  }
  const registry = {
    list: () => [{ ...provider, available: true }],
    get: (id) => id === provider.id ? provider : null,
  }

  const completion = await generateBizCoreResponse({
    registry,
    provider,
    messages: [{ role: 'user', content: 'Answer directly.' }],
    userId: 'user-1',
    requestId: 'request-1',
    database: { async query() { return { rows: [] } } },
  })

  assert.equal(completion.reply, 'A direct, useful answer.')
  assert.equal(completion.provider.id, provider.id)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].messages[0].content, 'Answer directly.')
})
