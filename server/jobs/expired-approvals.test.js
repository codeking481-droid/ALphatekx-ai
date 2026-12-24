import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileExpiredApprovals } from './expired-approvals.js'

test('expired approvals block paused work and execute nothing', async () => {
  const queries = []
  const database = {
    async connect() {
      return {
        async query(sql, values) {
          queries.push({ sql, values })
          if (/UPDATE approval_requests/.test(sql)) return { rowCount: 8, rows: [] }
          if (/UPDATE jobs/.test(sql)) return { rowCount: 7, rows: [] }
          if (/UPDATE agent_runs/.test(sql)) return { rowCount: 7, rows: [] }
          if (/UPDATE workflow_step_runs/.test(sql)) return { rowCount: 1, rows: [] }
          if (/UPDATE workflow_runs/.test(sql)) return { rowCount: 1, rows: [] }
          return { rowCount: 0, rows: [] }
        },
        release() {},
      }
    },
  }
  const result = await reconcileExpiredApprovals({
    database, now: new Date('2026-12-18T09:00:00Z'), userId: 'owner',
  })
  assert.deepEqual(result, {
    approvalsExpired: 8, jobsBlocked: 7, agentRunsBlocked: 7,
    deniedJobsCancelled: 7, deniedAgentRunsCancelled: 7,
    workflowStepsBlocked: 1, workflowRunsBlocked: 1, executed: 0,
  })
  const sql = queries.map((q) => q.sql).join('\n')
  assert.match(sql, /SET status = 'blocked'/)
  assert.match(sql, /approval_expired/)
  assert.match(sql, /Nothing ran/)
  assert.match(sql, /a\.status = 'denied'/)
  assert.match(sql, /SET status = 'cancelled'/)
  assert.match(sql, /Rejected\. Nothing ran\./)
  assert.doesNotMatch(sql, /tool_executions SET status = '(queued|running|completed)'/)
  assert.ok(queries.every((q) => !q.values || q.values[1] === 'owner'))
})
