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

test('bulk conversation delete is owner-scoped, idempotent, cancels queued work and keeps running chats', async () => {
  const { deleteConversations } = await import('./repository.js')
  const calls = []
  const client = {
    async query(sql, values) {
      calls.push({ sql, values })
      if (sql.includes('SELECT id FROM conversations')) return { rows: [{ id: 'conv-1' }, { id: 'conv-2' }], rowCount: 2 }
      if (sql.includes('SELECT id, conversation_id')) return { rows: [
        { id: 'job-1', conversation_id: 'conv-1', agent_run_id: 'run-1', approval_id: 'approval-1', status: 'waiting_approval' },
        { id: 'job-2', conversation_id: 'conv-2', agent_run_id: 'run-2', approval_id: null, status: 'running' },
      ], rowCount: 2 }
      if (sql.includes('UPDATE approval_requests')) return { rows: [], rowCount: 1 }
      if (sql.includes("UPDATE jobs SET status = 'cancelled'")) return { rows: [], rowCount: 1 }
      if (sql.includes('SELECT a.storage_key')) return { rows: [], rowCount: 0 }
      if (sql.includes('DELETE FROM conversations')) return { rows: [{ id: 'conv-1' }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    },
    release() {},
  }
  const result = await deleteConversations({
    userId: 'owner-1',
    conversationIds: ['conv-1', 'conv-1', 'conv-2', 'someone-elses'],
    database: { connect: async () => client },
  })
  assert.deepEqual(result.deletedIds, ['conv-1'])
  assert.deepEqual(result.missingIds, ['someone-elses'])
  assert.equal(result.skipped[0].id, 'conv-2')
  assert.equal(result.cancelledJobs, 1)
  assert.equal(result.expiredApprovals, 1)
  assert.ok(calls.every(({ sql }) => !sql.includes('DELETE FROM conversations') || sql.includes('user_id = $1')))
  assert.ok(calls.some(({ sql }) => sql.includes('cancel_requested_at') && sql.includes("status = 'running'")))
})
