import test from 'node:test'
import assert from 'node:assert/strict'
import { assignmentOutcome, assignmentPrompt, processReadyAssignments } from './assignment-runner.js'

test('outcome: pending nested approval and incomplete execution never complete', () => {
  assert.equal(assignmentOutcome({ pending_approval_id: 'a1', reply: 'x' }).ok, false)
  assert.equal(assignmentOutcome({ execution: { complete: false, status: 'partial' }, reply: 'x' }).ok, false)
  assert.equal(assignmentOutcome({ reply: '  ' }).ok, false)
  const ok = assignmentOutcome({ reply: 'Done with evidence', conversation_id: 'c1', execution: { complete: true } })
  assert.equal(ok.ok, true)
  assert.equal(ok.proof.reference, 'conversation:c1')
})

test('prompt forbids bypassing approval', () => {
  assert.match(assignmentPrompt({ title: 'Draft', goal_title: 'Launch', instructions: 'Write it' }), /never bypass approval/)
})

function fakeDb() {
  const assignment = {
    id: 'assignment-1', user_id: 'user-1', agent_id: 'researcher', status: 'ready',
    title: 'Research', instructions: 'Compare options', goal_title: 'Launch',
    capability: 'research', consequential: false, approval_status: 'not_required',
    depends_on: [], dispatch_id: 'dispatch-1', project_id: null,
    agent_status: 'active', max_concurrency: 2, agent_name: 'Researcher',
    agent_capabilities: ['research'],
  }
  const queries = []
  const handler = async (sql, values = []) => {
    queries.push(sql)
    if (sql.includes("SET status = 'ready'") && sql.includes("status = 'running'")) return { rows: [] }
    if (sql.includes('SELECT id, user_id FROM agent_assignments')) {
      assert.match(sql, /status = 'ready'/)
      assert.match(sql, /approval_status <> 'denied'/)
      return { rows: [{ id: assignment.id, user_id: assignment.user_id }] }
    }
    if (sql.includes('FOR UPDATE OF a')) return { rows: [{ ...assignment }] }
    if (sql.includes("count(*)::int AS total FROM agent_assignments")) return { rows: [{ total: 0 }] }
    if (sql.includes("SET status = 'running'")) {
      assignment.status = 'running'
      return { rows: [{ ...assignment }] }
    }
    if (sql.includes("SET status = 'completed'")) {
      assignment.status = 'completed'
      assignment.proof = JSON.parse(values[2])
      return { rows: [{ ...assignment }] }
    }
    if (sql.includes('UPDATE agent_assignments')) return { rows: [{ ...assignment, status: values[2] }] }
    return { rowCount: 1, rows: [] }
  }
  return {
    assignment, queries,
    query: handler,
    async connect() { return { query: handler, release() {} } },
  }
}

test('runner claims ready work, executes unattended and completes only with proof', async () => {
  const database = fakeDb()
  const results = await processReadyAssignments({
    database,
    registry: {},
    execute: async () => ({ reply: 'Compared 3 options with sources.', conversation_id: 'c9', execution: { complete: true } }),
  })
  assert.deepEqual(results, [{ assignmentId: 'assignment-1', status: 'completed' }])
  assert.equal(database.assignment.status, 'completed')
  assert.match(database.assignment.proof.summary, /Compared 3 options/)
})

test('runner fails honestly when nested approval is pending', async () => {
  const database = fakeDb()
  const results = await processReadyAssignments({
    database,
    registry: {},
    execute: async () => ({ reply: 'Waiting', pending_approval_id: 'approval-1' }),
  })
  assert.equal(results[0].status, 'failed')
  assert.match(results[0].reason, /waiting for owner approval/)
})
