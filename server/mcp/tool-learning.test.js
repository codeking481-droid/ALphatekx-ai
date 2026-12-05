import test from 'node:test'
import assert from 'node:assert/strict'
import { getMcpToolPreferences, rememberMcpToolOutcome } from './tool-learning.js'

test('successful MCP choices are remembered per user and exposed for later matching', async () => {
  const records = []
  const database = {
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO memory_records')) {
        records.push({ userId: values[0], content: values[1] })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('FROM memory_records')) {
        return { rows: records.filter((record) => record.userId === values[0]).map(({ content }) => ({ content })) }
      }
      throw new Error(`Unexpected learning query: ${sql}`)
    },
  }
  const tool = { id: 'mcp:video:generate', mcpServerName: 'Video MCP' }
  await rememberMcpToolOutcome({ userId: 'user-a', tool, success: true, database })
  await rememberMcpToolOutcome({ userId: 'user-a', tool, success: false, database })
  assert.equal(records.length, 2)
  assert.deepEqual(await getMcpToolPreferences({ userId: 'user-a', database }), new Map([[tool.id, 1]]))
  assert.deepEqual(await getMcpToolPreferences({ userId: 'user-b', database }), new Map())
})
