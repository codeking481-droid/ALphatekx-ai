import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  buildDispatchPlan, claimAssignment, completeAssignment, createDispatch,
  decideAssignmentApproval, effectiveAgentStatus, isConsequential, reissueAssignmentApproval,
  normalizeAgentInput, normalizeDispatchInput, validateProof, DEFAULT_AGENTS,
} from './roster.js'

const agents = [
  { id: 'manager', name: 'Biz Manager', status: 'active', capabilities: ['planning', 'review'], max_concurrency: 3, current_load: 0 },
  { id: 'researcher', name: 'Research Specialist', status: 'active', capabilities: ['research'], max_concurrency: 2, current_load: 1 },
  { id: 'researcher-2', name: 'Second Researcher', status: 'active', capabilities: ['research'], max_concurrency: 2, current_load: 0, project_assigned: true },
  { id: 'operator', name: 'Operator', status: 'active', capabilities: ['operations', 'tool_execution'], max_concurrency: 1, current_load: 0 },
  { id: 'paused', name: 'Paused Writer', status: 'paused', capabilities: ['writing'], max_concurrency: 1, current_load: 0 },
]

test('default roster is named specialists plus a manager, with no standing external-send permission', () => {
  assert.ok(DEFAULT_AGENTS.length >= 6)
  assert.ok(DEFAULT_AGENTS.some((agent) => agent.kind === 'manager'))
  assert.ok(DEFAULT_AGENTS.every((agent) => agent.name && agent.capabilities.length))
  assert.ok(DEFAULT_AGENTS.every((agent) =>
    !agent.permissions.some((permission) => /send|publish|purchase|delete|deploy/.test(permission))))
  assert.throws(
    () => normalizeAgentInput({ name: 'Sender', capabilities: ['writing'], permissions: ['external_send'] }),
    /Agent permissions/,
  )
})

test('consequential action kinds and high risk always require approval', () => {
  assert.equal(isConsequential({ actionKind: 'publish', risk: 'low' }), true)
  assert.equal(isConsequential({ actionKind: 'draft', risk: 'high' }), true)
  assert.equal(isConsequential({ actionKind: 'draft', risk: 'low' }), false)
  const dispatch = normalizeDispatchInput({
    goal_title: 'Launch',
    items: [{ key: 'post', title: 'Post it', capability: 'operations', action_kind: 'publish', consequential: false }],
  })
  assert.equal(dispatch.items[0].consequential, true)
})

test('dispatch planner prefers project-assigned least-loaded agents and gates consequential work', () => {
  const { items } = normalizeDispatchInput({
    goal_title: 'Ship the launch',
    items: [
      { key: 'send', title: 'Send announcement', capability: 'operations', action_kind: 'external_send', depends_on: ['research'] },
      { key: 'research', title: 'Research options', capability: 'research' },
      { key: 'review', title: 'Review findings', capability: 'review', depends_on: ['research'] },
      { key: 'money', title: 'Reconcile money', capability: 'finance' },
      { key: 'write', title: 'Write draft', capability: 'writing' },
    ],
  })
  const plan = buildDispatchPlan({ agents, items })
  const byKey = Object.fromEntries(plan.items.map((item) => [item.key, item]))
  assert.equal(byKey.research.agentId, 'researcher-2')
  assert.equal(byKey.research.status, 'ready')
  assert.equal(byKey.send.status, 'waiting_approval')
  assert.equal(byKey.send.approvalStatus, 'pending')
  assert.equal(byKey.review.status, 'blocked')
  assert.match(byKey.review.blockedReason, /dependencies/)
  assert.equal(byKey.money.agentId, null)
  assert.equal(byKey.money.status, 'blocked')
  assert.match(byKey.money.blockedReason, /No active agent/)
  assert.equal(byKey.write.agentId, null, 'paused agents are never dispatched')
  assert.equal(plan.status, 'waiting_approval')
  assert.ok(plan.items.every((item) => item.status !== 'running' && item.status !== 'completed'))
})

test('dispatch input rejects cycles, unknown dependencies and duplicate keys', () => {
  assert.throws(() => normalizeDispatchInput({
    goal_title: 'Loop',
    items: [
      { key: 'a', title: 'A', capability: 'research', depends_on: ['b'] },
      { key: 'b', title: 'B', capability: 'research', depends_on: ['a'] },
    ],
  }), /cycle/)
  assert.throws(() => normalizeDispatchInput({
    goal_title: 'Missing',
    items: [{ key: 'a', title: 'A', capability: 'research', depends_on: ['nope'] }],
  }), /unknown item/)
})

test('effective status is honest: idle without work, stale without heartbeat, working with fresh heartbeat', () => {
  const now = new Date('2026-12-22T12:00:00Z')
  assert.equal(effectiveAgentStatus({ status: 'active', running_count: 0, heartbeat_at: null }, now), 'idle')
  assert.equal(effectiveAgentStatus({ status: 'active', running_count: 1, heartbeat_at: null }, now), 'stale')
  assert.equal(effectiveAgentStatus({ status: 'active', running_count: 1, heartbeat_at: '2026-12-22T11:59:00Z' }, now), 'working')
  assert.equal(effectiveAgentStatus({ status: 'paused', running_count: 1, heartbeat_at: '2026-12-22T11:59:00Z' }, now), 'paused')
  // Expired/blocked/failed assignments block only that paused work;
  // the reusable agent stays available for new assignments.
  assert.equal(effectiveAgentStatus({ status: 'active', ready_count: 2, blocked_count: 1 }, now), 'ready')
  assert.equal(effectiveAgentStatus({ status: 'active', ready_count: 2, expired_approval_count: 8 }, now), 'ready')
  assert.equal(effectiveAgentStatus({ status: 'active', expired_approval_count: 8, failed_count: 3 }, now), 'idle')
  assert.equal(effectiveAgentStatus({ status: 'active', ready_count: 2, waiting_approval_count: 1, blocked_count: 1 }, now), 'waiting_approval')
  assert.equal(effectiveAgentStatus({ status: 'active', ready_count: 1 }, now), 'ready')
})

test('completion proof is mandatory and references are required for urls/artifacts', () => {
  assert.throws(() => validateProof(null), /requires proof/)
  assert.throws(() => validateProof({ kind: 'url', summary: 'Posted' }), /needs a reference/)
  assert.deepEqual(
    validateProof({ kind: 'test_result', summary: '42 tests passed' }),
    { kind: 'test_result', summary: '42 tests passed', reference: null },
  )
})

function fakeDatabase(handler) {
  return {
    query: handler,
    async connect() {
      return { query: handler, release() {} }
    },
  }
}

test('createDispatch persists plan, assignments, approval gate and events in one transaction', async () => {
  const inserted = []
  const queries = []
  const database = fakeDatabase(async (sql, values = []) => {
    queries.push(sql)
    if (sql.includes('INSERT INTO agent_roster')) return { rowCount: 1, rows: [] }
    if (sql.includes('FROM agent_roster r')) return { rows: agents }
    if (sql.includes('SELECT agent_id FROM agent_project_assignments')) return { rows: [{ agent_id: 'researcher-2' }] }
    if (sql.includes('INSERT INTO agent_assignments')) {
      inserted.push(values)
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes('SELECT d.*, p.name')) {
      return { rows: [{ id: values[0], goal_title: 'Ship', status: 'waiting_approval' }] }
    }
    if (sql.includes('FROM agent_assignments a')) {
      return {
        rows: inserted.map((values) => ({
          id: values[0], agent_id: values[3], title: values[8], status: values[14],
          approval_status: values[18], depends_on: values[16],
        })),
      }
    }
    return { rowCount: 1, rows: [] }
  })
  const dispatch = await createDispatch({
    userId: 'user-1',
    database,
    input: {
      goal_title: 'Ship',
      items: [
        { key: 'research', title: 'Research', capability: 'research' },
        { key: 'send', title: 'Send it', capability: 'operations', action_kind: 'message', depends_on: ['research'] },
      ],
    },
  })
  assert.equal(dispatch.status, 'waiting_approval')
  assert.equal(inserted.length, 2)
  assert.equal(inserted[0][14], 'ready')
  assert.equal(inserted[1][14], 'waiting_approval')
  assert.equal(inserted[1][13], true, 'message is consequential even without the flag')
  assert.deepEqual(inserted[1][16], [inserted[0][0]], 'dependency is stored as the real assignment id')
  assert.ok(queries.some((sql) => sql === 'BEGIN'))
  assert.ok(queries.some((sql) => sql === 'COMMIT'))
  assert.equal(queries.filter((sql) => sql.includes('INSERT INTO agent_assignment_events')).length, 2)
})

test('claim refuses consequential work without current owner approval', async () => {
  const database = fakeDatabase(async (sql) => {
    if (sql.includes('FOR UPDATE OF a')) {
      return {
        rows: [{
          id: 'assignment-1', user_id: 'user-1', agent_id: 'operator', status: 'ready',
          consequential: true, approval_status: 'pending', approval_expires_at: null,
          depends_on: [], agent_status: 'active', max_concurrency: 1, agent_name: 'Operator',
          capability: 'operations', agent_capabilities: ['operations'],
        }],
      }
    }
    return { rowCount: 1, rows: [] }
  })
  await assert.rejects(
    claimAssignment({ userId: 'user-1', assignmentId: 'assignment-1', database }),
    (error) => error.status === 403 && /owner approval/.test(error.message),
  )
})

test('approval records the decision and keeps dependents blocked until prerequisites complete', async () => {
  const updates = []
  const database = fakeDatabase(async (sql, values = []) => {
    if (sql.includes('FOR UPDATE OF a')) {
      return {
        rows: [{
          id: 'assignment-1', user_id: 'user-1', agent_id: 'operator', status: 'waiting_approval',
          approval_status: 'pending', approval_expires_at: new Date(Date.now() + 60_000),
          depends_on: ['assignment-0'], blocked_reason: null,
        }],
      }
    }
    if (sql.includes('count(*) FILTER')) return { rows: [{ total: 1, completed: 0 }] }
    if (sql.includes('UPDATE agent_assignments')) {
      updates.push(values)
      return { rows: [{ id: 'assignment-1', status: values[3], approval_status: values[2] }] }
    }
    return { rowCount: 1, rows: [] }
  })
  const result = await decideAssignmentApproval({
    userId: 'user-1', assignmentId: 'assignment-1', decision: 'approved', database,
  })
  assert.equal(result.approval_status, 'approved')
  assert.equal(result.status, 'blocked')
  assert.match(updates[0][5], /waiting for dependencies/)
})

test('completion stores proof as the agent last proof and promotes proven dependents', async () => {
  const queries = []
  let rosterProof
  const database = fakeDatabase(async (sql, values = []) => {
    queries.push(sql)
    if (sql.includes('FOR UPDATE OF a')) {
      return {
        rows: [{
          id: 'assignment-1', user_id: 'user-1', agent_id: 'builder', status: 'running',
          title: 'Build it', dispatch_id: 'dispatch-1', depends_on: [],
        }],
      }
    }
    if (sql.includes('UPDATE agent_assignments\n       SET status = \'completed\'')) {
      return { rows: [{ id: 'assignment-1', status: 'completed', proof: JSON.parse(values[2]) }] }
    }
    if (sql.includes('last_proof = $3::jsonb')) {
      rosterProof = JSON.parse(values[2])
      return { rowCount: 1, rows: [] }
    }
    return { rowCount: 1, rows: [] }
  })
  await assert.rejects(
    completeAssignment({ userId: 'user-1', assignmentId: 'assignment-1', proof: null, database }),
    /requires proof/,
  )
  const result = await completeAssignment({
    userId: 'user-1', assignmentId: 'assignment-1', database,
    proof: { kind: 'test_result', summary: 'Roster tests passed' },
  })
  assert.equal(result.status, 'completed')
  assert.equal(rosterProof.summary, 'Roster tests passed')
  assert.equal(rosterProof.assignment_id, 'assignment-1')
  assert.ok(queries.some((sql) => sql.includes('dependent.depends_on @>')))
})

test('roster APIs are signed-in only and guest routes are untouched', async () => {
  const app = await readFile(new URL('../http/app.js', import.meta.url), 'utf8')
  for (const route of [
    "app.get('/api/agents', requireUser",
    "app.post('/api/agent-dispatches', requireUser",
    "app.get('/api/agent-assignments', requireUser",
    "app.post('/api/agent-assignments/:assignmentId/approval', requireUser",
    "app.post('/api/agent-assignments/:assignmentId/complete', requireUser",
    "'reissue', ({ userId, assignmentId }) => reissueAssignmentApproval",
  ]) assert.ok(app.includes(route), route)
  assert.ok(!app.includes('/api/guest/agents'))
})

test('expired sibling approvals do not block a fresh research/search assignment', () => {
  const { items } = normalizeDispatchInput({
    goal_title: 'Search',
    items: [{ key: 'search', title: 'Search the web', capability: 'research' }],
  })
  const plan = buildDispatchPlan({
    agents: [{ id: 'researcher', name: 'Research Specialist', status: 'active',
      capabilities: ['research'], max_concurrency: 2, current_load: 0,
      expired_approval_count: 8, blocked_count: 2, failed_count: 1 }],
    items,
  })
  assert.equal(plan.items[0].agentId, 'researcher')
  assert.equal(plan.items[0].status, 'ready')
  assert.equal(plan.items[0].blockedReason, null)
})

test('expired assignment: approve requires reissue; reissue and dismiss clear it', async () => {
  const expiredRow = {
    id: 'assignment-1', user_id: 'user-1', agent_id: 'operator', status: 'waiting_approval',
    approval_status: 'pending', approval_expires_at: new Date(Date.now() - 60_000),
    depends_on: [], blocked_reason: null, dispatch_id: null,
  }
  const makeDb = (updates) => fakeDatabase(async (sql, values = []) => {
    if (sql.includes('FOR UPDATE OF a')) return { rows: [{ ...expiredRow }] }
    if (sql.includes('UPDATE agent_assignments')) {
      updates.push({ sql, values })
      return { rows: [{ ...expiredRow, status: values[3] || 'waiting_approval',
        approval_status: sql.includes("approval_status = 'pending'") ? 'pending' : values[2],
        approval_expires_at: new Date(Date.now() + 60_000) }] }
    }
    return { rowCount: 1, rows: [] }
  })
  await assert.rejects(
    decideAssignmentApproval({ userId: 'user-1', assignmentId: 'assignment-1', decision: 'approved', database: makeDb([]) }),
    (error) => error.status === 410 && error.code === 'approval_expired' && error.canReissue === true,
  )
  const reissueUpdates = []
  const reissued = await reissueAssignmentApproval({
    userId: 'user-1', assignmentId: 'assignment-1', database: makeDb(reissueUpdates),
  })
  assert.equal(reissued.reissued, true)
  assert.equal(reissued.approval_status, 'pending')
  assert.equal(reissued.status, 'waiting_approval')
  assert.ok(reissueUpdates.some(({ sql }) => sql.includes("approval_status = 'pending'")))
  // Deny on an expired assignment is the dismiss/clear path.
  const denied = await decideAssignmentApproval({
    userId: 'user-1', assignmentId: 'assignment-1', decision: 'denied', database: makeDb([]),
  })
  assert.equal(denied.approval_status, 'denied')
})
