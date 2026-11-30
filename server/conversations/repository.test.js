import test from 'node:test'
import assert from 'node:assert/strict'
import { getMessages } from './repository.js'

test('conversation history selects the latest messages with stable turn ordering', async () => {
  let query
  const items = await getMessages({
    userId: 'user-1',
    conversationId: 'conversation-1',
    limit: 20,
    database: {
      async query(sql, values) {
        query = { sql, values }
        return { rows: [] }
      },
    },
  })

  test('conversation history exposes persisted approval IDs for inline approval cards', async () => {
    const approvalId = 'approval-123'
    const items = await getMessages({
      userId: 'user-1',
      conversationId: 'conversation-1',
      database: {
        async query() {
          return {
            rows: [{
              id: 'assistant-1',
              role: 'assistant',
              content: 'Draft ready for approval.',
              metadata: { approvalId },
              created_at: new Date('2026-01-01T00:00:00Z'),
            }],
          }
        },
      },
    })

    assert.equal(items[0].approvalId, approvalId)
  })

  test('conversation history restores a persisted Biz Browser screenshot', async () => {
    const screenshot = 'data:image/jpeg;base64,/9j/2Q=='
    const items = await getMessages({
      userId: 'user-1',
      conversationId: 'conversation-1',
      database: {
        async query() {
          return {
            rows: [{
              id: 'assistant-2',
              role: 'assistant',
              content: 'Dreamina page summary.',
              metadata: { screenshot },
              created_at: new Date('2026-01-01T00:00:00Z'),
            }],
          }
        },
      },
    })

    assert.equal(items[0].screenshot, screenshot)
  })

  assert.deepEqual(items, [])
  assert.equal(query.values[2], 20)
  assert.match(query.sql, /turnSequence/)
  assert.match(query.sql, /ORDER BY turn_sequence DESC NULLS LAST/)
  assert.match(query.sql, /LIMIT \$3/)
  assert.match(query.sql, /ORDER BY turn_sequence ASC NULLS FIRST/)
})
