// Durable multi-agent roster + manager dispatch.
//
// This layer records WHO should do WHAT, for which project/goal, under
// which approval gate, with heartbeat and proof. It never executes an
// external send/post/purchase itself and never marks work complete
// without recorded proof: a runner claims a ready assignment, heartbeats
// while working, and completes it with evidence. Consequential actions
// (send/publish/purchase/delete/deploy/message, or high/critical risk)
// stay waiting_approval until the owner decides on that exact assignment.
import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { audit } from '../observability/audit.js'

export const AGENT_CAPABILITIES = Object.freeze([
  'planning', 'project_management', 'research', 'reasoning', 'writing',
  'calculation', 'review', 'coding', 'browser', 'operations', 'marketing',
  'finance', 'support', 'data', 'design', 'tool_execution',
])
export const AGENT_PERMISSIONS = Object.freeze([
  'read', 'draft', 'internal_write', 'model:invoke', 'tool:read', 'tool:approved',
])
export const CONSEQUENTIAL_ACTION_KINDS = Object.freeze([
  'external_send', 'publish', 'purchase', 'delete', 'deploy', 'message',
])
const ACTION_KINDS = ['internal', 'read', 'draft', ...CONSEQUENTIAL_ACTION_KINDS]
const RISKS = ['low', 'medium', 'high', 'critical']
const PROOF_KINDS = ['tool_output', 'artifact', 'test_result', 'url', 'record', 'owner_confirmation']
export const HEARTBEAT_STALE_MS = 5 * 60 * 1000
const APPROVAL_WINDOW_MS = 72 * 60 * 60 * 1000

export const DEFAULT_AGENTS = Object.freeze([
  { slug: 'biz-manager', name: 'Biz Manager', kind: 'manager', role: 'Break goals into assignments, dispatch specialists, track blockers and proof.', capabilities: ['planning', 'project_management', 'review', 'reasoning'], permissions: ['read', 'draft', 'internal_write', 'model:invoke'], maxConcurrency: 3 },
  { slug: 'researcher', name: 'Research Specialist', kind: 'specialist', role: 'Research, compare options and return sourced findings.', capabilities: ['research', 'reasoning', 'calculation', 'data'], permissions: ['read', 'draft', 'model:invoke', 'tool:read'], maxConcurrency: 2 },
  { slug: 'builder', name: 'Builder', kind: 'specialist', role: 'Build and fix code, sites and internal artifacts; prove with tests or artifacts.', capabilities: ['coding', 'design', 'data'], permissions: ['read', 'draft', 'internal_write', 'tool:approved'], maxConcurrency: 1 },
  { slug: 'reviewer', name: 'Reviewer', kind: 'specialist', role: 'Independently check work against acceptance criteria before it counts as done.', capabilities: ['review', 'reasoning', 'calculation'], permissions: ['read', 'draft', 'model:invoke'], maxConcurrency: 2 },
  { slug: 'operator', name: 'Operator', kind: 'specialist', role: 'Run approved browser/tool operations exactly as assigned; consequential steps wait for owner approval.', capabilities: ['browser', 'operations', 'tool_execution', 'support'], permissions: ['read', 'draft', 'tool:read', 'tool:approved'], maxConcurrency: 1 },
  { slug: 'writer', name: 'Writer', kind: 'specialist', role: 'Draft content, messages and documents for owner review; never sends or publishes alone.', capabilities: ['writing', 'marketing', 'research'], permissions: ['read', 'draft', 'model:invoke'], maxConcurrency: 2 },
])

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status })
}
function text(value, label, max, { required = false } = {}) {
  if (value === undefined || value === null) value = ''
  if (typeof value !== 'string') throw fail(`${label} must be a string.`)
  const trimmed = value.trim()
  if (required && !trimmed) throw fail(`${label} is required.`)
  if (trimmed.length > max) throw fail(`${label} must be at most ${max} characters.`)
  return trimmed
}
function stringList(value, label, allowed, maxItems = 16) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > maxItems ||
    value.some((item) => typeof item !== 'string' || !allowed.includes(item))) {
    throw fail(`${label} must be an array containing only: ${allowed.join(', ')}.`)
  }
  return [...new Set(value)]
}
export function slugifyAgentName(name) {
  return String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
}

export function normalizeAgentInput(input = {}, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Agent input must be an object.')
  const out = {}
  if (!partial || input.name !== undefined) {
    out.name = text(input.name, 'Agent name', 120, { required: true })
    out.slug = input.slug === undefined ? slugifyAgentName(out.name) : text(input.slug, 'Agent slug', 80, { required: true })
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(out.slug)) throw fail('Agent slug must use lowercase letters, numbers and hyphens.')
  } else if (input.slug !== undefined) {
    throw fail('Agent slug cannot be changed after creation.')
  }
  if (!partial || input.kind !== undefined) {
    out.kind = input.kind ?? 'specialist'
    if (!['manager', 'specialist', 'project'].includes(out.kind)) throw fail('Agent kind must be manager, specialist or project.')
  }
  if (!partial || input.role !== undefined) out.role = text(input.role, 'Agent role', 1000)
  const capabilities = stringList(input.capabilities, 'Agent capabilities', AGENT_CAPABILITIES)
  if (!partial || capabilities !== undefined) {
    out.capabilities = capabilities ?? []
    if (!out.capabilities.length) throw fail('An agent needs at least one capability.')
  }
  const permissions = stringList(input.permissions, 'Agent permissions', AGENT_PERMISSIONS)
  if (!partial || permissions !== undefined) out.permissions = permissions ?? ['read', 'draft']
  if (!partial || input.max_concurrency !== undefined || input.maxConcurrency !== undefined) {
    out.maxConcurrency = input.max_concurrency ?? input.maxConcurrency ?? 1
    if (!Number.isInteger(out.maxConcurrency) || out.maxConcurrency < 1 || out.maxConcurrency > 10) {
      throw fail('Agent max_concurrency must be an integer between 1 and 10.')
    }
  }
  if (input.status !== undefined) {
    if (!['active', 'paused', 'archived'].includes(input.status)) throw fail('Agent status must be active, paused or archived.')
    out.status = input.status
  }
  return out
}

export function isConsequential(item = {}) {
  return item.consequential === true ||
    CONSEQUENTIAL_ACTION_KINDS.includes(item.action_kind ?? item.actionKind) ||
    ['high', 'critical'].includes(item.risk)
}

export function normalizeDispatchInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Dispatch input must be an object.')
  const goalTitle = text(input.goal_title ?? input.goalTitle, 'Goal title', 300, { required: true })
  const goalRef = text(input.goal_ref ?? input.goalRef, 'Goal reference', 200) || null
  const projectId = input.project_id ?? input.projectId ?? null
  if (projectId !== null && typeof projectId !== 'string') throw fail('Project ID is invalid.')
  const idempotencyKey = text(input.idempotency_key ?? input.idempotencyKey, 'Idempotency key', 200) || null
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) {
    throw fail('A dispatch needs between 1 and 50 work items.')
  }
  const keys = new Set()
  const items = input.items.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(`Work item ${index + 1} must be an object.`)
    const key = text(raw.key, `Work item ${index + 1} key`, 80) || `item-${index + 1}`
    if (keys.has(key)) throw fail(`Duplicate work item key "${key}".`)
    keys.add(key)
    const capability = raw.capability
    if (!AGENT_CAPABILITIES.includes(capability)) {
      throw fail(`Work item "${key}" capability must be one of: ${AGENT_CAPABILITIES.join(', ')}.`)
    }
    const actionKind = raw.action_kind ?? raw.actionKind ?? 'internal'
    if (!ACTION_KINDS.includes(actionKind)) throw fail(`Work item "${key}" action_kind is invalid.`)
    const risk = raw.risk ?? 'low'
    if (!RISKS.includes(risk)) throw fail(`Work item "${key}" risk is invalid.`)
    const dependsOnKeys = raw.depends_on ?? raw.dependsOn ?? []
    if (!Array.isArray(dependsOnKeys) || dependsOnKeys.length > 20 ||
      dependsOnKeys.some((dep) => typeof dep !== 'string' || dep === key)) {
      throw fail(`Work item "${key}" depends_on is invalid.`)
    }
    return {
      key,
      title: text(raw.title, `Work item "${key}" title`, 300, { required: true }),
      instructions: text(raw.instructions, `Work item "${key}" instructions`, 8000),
      capability,
      actionKind,
      risk,
      consequential: isConsequential({ consequential: raw.consequential, actionKind, risk }),
      dependsOnKeys: [...new Set(dependsOnKeys)],
      preferredAgentId: raw.preferred_agent_id ?? raw.preferredAgentId ?? null,
      taskId: raw.task_id ?? raw.taskId ?? null,
    }
  })
  for (const item of items) {
    for (const dep of item.dependsOnKeys) {
      if (!keys.has(dep)) throw fail(`Work item "${item.key}" depends on unknown item "${dep}".`)
    }
    if (item.preferredAgentId !== null && typeof item.preferredAgentId !== 'string') throw fail(`Work item "${item.key}" preferred_agent_id is invalid.`)
    if (item.taskId !== null && typeof item.taskId !== 'string') throw fail(`Work item "${item.key}" task_id is invalid.`)
  }
  return { goalTitle, goalRef, projectId, idempotencyKey, items: topoSortItems(items) }
}

function topoSortItems(items) {
  const byKey = new Map(items.map((item) => [item.key, item]))
  const state = new Map()
  const ordered = []
  const visit = (item, trail) => {
    if (state.get(item.key) === 'done') return
    if (state.get(item.key) === 'visiting') {
      throw fail(`Dispatch dependencies contain a cycle: ${[...trail, item.key].join(' -> ')}.`)
    }
    state.set(item.key, 'visiting')
    for (const dep of item.dependsOnKeys) visit(byKey.get(dep), [...trail, item.key])
    state.set(item.key, 'done')
    ordered.push(item)
  }
  for (const item of items) visit(item, [])
  return ordered
}

/**
 * Pure manager dispatch plan. Agents: {id,name,status,capabilities,
 * max_concurrency|maxConcurrency,current_load,project_assigned}.
 * Selection prefers agents already assigned to the project/goal, then the
 * least loaded capable active agent. Nothing is marked running or done.
 */
export function buildDispatchPlan({ agents = [], items = [] } = {}) {
  const load = new Map(agents.map((agent) => [agent.id, Number(agent.current_load) || 0]))
  const plannedByKey = new Map()
  const planned = items.map((item, position) => {
    let agent = null
    let blockedReason = null
    if (item.preferredAgentId) {
      agent = agents.find((candidate) => candidate.id === item.preferredAgentId) || null
      if (!agent) blockedReason = 'Preferred agent was not found on the roster.'
      else if (agent.status !== 'active') blockedReason = `Preferred agent "${agent.name}" is ${agent.status}.`
      else if (!(agent.capabilities || []).includes(item.capability)) {
        blockedReason = `Preferred agent "${agent.name}" does not have the ${item.capability} capability.`
      }
      if (blockedReason) agent = null
    } else {
      const candidates = agents
        .filter((candidate) => candidate.status === 'active' && (candidate.capabilities || []).includes(item.capability))
        .sort((a, b) =>
          Number(Boolean(b.project_assigned)) - Number(Boolean(a.project_assigned)) ||
          (load.get(a.id) / (a.max_concurrency || a.maxConcurrency || 1)) -
            (load.get(b.id) / (b.max_concurrency || b.maxConcurrency || 1)) ||
          load.get(a.id) - load.get(b.id) ||
          String(a.name).localeCompare(String(b.name)))
      agent = candidates[0] || null
      if (!agent) blockedReason = `No active agent has the ${item.capability} capability.`
    }
    if (agent) load.set(agent.id, load.get(agent.id) + 1)
    const approvalStatus = item.consequential ? 'pending' : 'not_required'
    const dependenciesPending = item.dependsOnKeys.length > 0
    const status = !agent ? 'blocked'
      : approvalStatus === 'pending' ? 'waiting_approval'
      : dependenciesPending ? 'blocked'
      : 'ready'
    const entry = {
      ...item,
      position,
      agentId: agent?.id || null,
      agentName: agent?.name || null,
      status,
      approvalStatus,
      blockedReason: blockedReason ||
        (status === 'blocked' ? `Waiting for dependencies: ${item.dependsOnKeys.join(', ')}.` : null),
    }
    plannedByKey.set(item.key, entry)
    return entry
  })
  const status = planned.some((item) => item.status === 'waiting_approval') ? 'waiting_approval'
    : planned.every((item) => item.status === 'blocked') ? 'blocked'
    : planned.some((item) => item.status === 'blocked') ? 'partially_blocked'
    : 'ready'
  return { status, items: planned }
}

export function effectiveAgentStatus(agent, now = new Date()) {
  if (agent.status !== 'active') return agent.status
  const running = Number(agent.running_count) || 0
  if (running) {
    const heartbeat = agent.heartbeat_at ? new Date(agent.heartbeat_at).getTime() : NaN
    if (!Number.isFinite(heartbeat) || now.getTime() - heartbeat > HEARTBEAT_STALE_MS) return 'stale'
    return 'working'
  }
  // Agent status is availability for NEW work, not the state of old
  // paused work. An expired/blocked/failed assignment blocks only
  // that exact assignment (surfaced as an attention blocker with a
  // reissue/dismiss path); it must never pin the reusable agent as
  // Blocked forever or stop a fresh research/search assignment.
  if ((Number(agent.waiting_approval_count) || 0) > 0) return 'waiting_approval'
  if ((Number(agent.ready_count) || 0) > 0) return 'ready'
  return 'idle'
}

export function validateProof(proof) {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    throw fail('Completion requires proof: {kind, summary, reference?}. Work is not marked done without evidence.')
  }
  if (!PROOF_KINDS.includes(proof.kind)) throw fail(`Proof kind must be one of: ${PROOF_KINDS.join(', ')}.`)
  const summary = text(proof.summary, 'Proof summary', 2000, { required: true })
  const reference = text(proof.reference, 'Proof reference', 2000) || null
  if (['url', 'artifact'].includes(proof.kind) && !reference) {
    throw fail(`Proof of kind "${proof.kind}" needs a reference (link or artifact id).`)
  }
  return { kind: proof.kind, summary, reference }
}

export async function ensureDefaultAgents({ userId, database = pool }) {
  for (const agent of DEFAULT_AGENTS) {
    await database.query(
      `INSERT INTO agent_roster (user_id, slug, name, kind, role, capabilities, permissions, max_concurrency)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
       ON CONFLICT (user_id, slug) DO NOTHING`,
      [userId, agent.slug, agent.name, agent.kind, agent.role,
        JSON.stringify(agent.capabilities), JSON.stringify(agent.permissions), agent.maxConcurrency],
    )
  }
}

const AGENT_SELECT = `
  SELECT r.*,
    count(a.id) FILTER (WHERE a.status = 'running')::int AS running_count,
    count(a.id) FILTER (WHERE a.status IN ('ready', 'running'))::int AS current_load,
    count(a.id) FILTER (WHERE a.status = 'ready')::int AS ready_count,
    count(a.id) FILTER (WHERE a.status = 'waiting_approval'
      AND a.approval_status = 'pending'
      AND (a.approval_expires_at IS NULL OR a.approval_expires_at > now()))::int AS waiting_approval_count,
    count(a.id) FILTER (WHERE a.status = 'waiting_approval'
      AND (a.approval_status = 'expired'
        OR (a.approval_status = 'pending' AND a.approval_expires_at <= now())))::int AS expired_approval_count,
    count(a.id) FILTER (WHERE a.status = 'blocked')::int AS blocked_count,
    count(a.id) FILTER (WHERE a.status = 'failed')::int AS failed_count,
    count(a.id) FILTER (WHERE a.status = 'completed')::int AS completed_count,
    (array_agg(a.blocked_reason ORDER BY a.updated_at DESC)
      FILTER (WHERE a.status = 'blocked' AND a.blocked_reason IS NOT NULL))[1] AS latest_blocked_reason,
    (array_agg(a.error ORDER BY a.updated_at DESC)
      FILTER (WHERE a.status = 'failed' AND a.error IS NOT NULL))[1] AS latest_error,
    max(a.completed_at) FILTER (WHERE a.status IN ('completed', 'failed')) AS last_run_at,
    (array_agg(a.status ORDER BY COALESCE(a.completed_at, a.updated_at) DESC)
      FILTER (WHERE a.status IN ('completed', 'failed')))[1] AS last_run_status
  FROM agent_roster r
  LEFT JOIN agent_assignments a ON a.agent_id = r.id AND a.user_id = r.user_id`

function presentAgent(row, projectAssignments = []) {
  const effectiveStatus = effectiveAgentStatus(row)
  const expired = Number(row.expired_approval_count) || 0
  const blocked = Number(row.blocked_count) || 0
  // Attention blocker, independent of availability above: expired or
  // blocked assignments still need the owner, but the agent itself
  // stays ready/idle for other work until they are cleared.
  const blocker = effectiveStatus === 'waiting_approval'
    ? { kind: 'approval', message: 'An assignment is waiting for your exact approval.', next: 'Approve or decline it; nothing runs until you decide.' }
    : expired
      ? {
          kind: 'approval_expired',
          message: `${expired} expired approval${expired === 1 ? '' : 's'} — that paused work did not run. This agent is still available for new work.`,
          next: 'Reissue the exact assignment for a fresh decision, or dismiss it. Expired approvals never count as pending.',
        }
      : blocked
        ? {
            kind: 'blocked',
            message: row.latest_blocked_reason || 'An assignment is blocked.',
            next: 'Resolve that assignment or dismiss it; this agent can still take new work.',
          }
        : effectiveStatus === 'stale'
          ? { kind: 'stale', message: 'A running assignment has no fresh heartbeat.', next: 'Biz will recover it without claiming completion.' }
          : null
  return {
    ...row,
    effective_status: effectiveStatus,
    pending_approvals: Number(row.waiting_approval_count) || 0,
    expired_approvals: expired,
    last_run_at: row.last_run_at || row.last_proof_at || null,
    last_run_status: row.last_run_status || (row.last_proof ? 'completed' : null),
    blocker,
    project_assignments: projectAssignments,
  }
}

export async function listAgents({ userId, database = pool, ensureDefaults = true }) {
  if (ensureDefaults) await ensureDefaultAgents({ userId, database })
  const { rows } = await database.query(
    `${AGENT_SELECT} WHERE r.user_id = $1 GROUP BY r.id ORDER BY r.kind, r.name`, [userId])
  const { rows: assignments } = await database.query(
    `SELECT pa.*, p.name AS project_name
     FROM agent_project_assignments pa
     LEFT JOIN projects p ON p.id = pa.project_id AND p.user_id = pa.user_id
     WHERE pa.user_id = $1 AND pa.status <> 'ended'
     ORDER BY pa.created_at DESC`, [userId])
  const byAgent = new Map()
  for (const assignment of assignments) {
    if (!byAgent.has(assignment.agent_id)) byAgent.set(assignment.agent_id, [])
    byAgent.get(assignment.agent_id).push(assignment)
  }
  return rows.map((row) => presentAgent(row, byAgent.get(row.id) || []))
}

export async function createAgent({ userId, input, database = pool }) {
  const agent = normalizeAgentInput(input)
  try {
    const { rows } = await database.query(
      `INSERT INTO agent_roster (user_id, slug, name, kind, role, capabilities, permissions, max_concurrency, status)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9) RETURNING *`,
      [userId, agent.slug, agent.name, agent.kind, agent.role,
        JSON.stringify(agent.capabilities), JSON.stringify(agent.permissions),
        agent.maxConcurrency, agent.status || 'active'],
    )
    return presentAgent({ running_count: 0, current_load: 0, ...rows[0] })
  } catch (error) {
    if (error.code === '23505') throw fail(`An agent with slug "${agent.slug}" already exists.`, 409)
    throw error
  }
}

export async function updateAgent({ userId, agentId, input, database = pool }) {
  const patch = normalizeAgentInput(input, { partial: true })
  const sets = []
  const values = [agentId, userId]
  const add = (column, value, cast = '') => { values.push(value); sets.push(`${column} = $${values.length}${cast}`) }
  if (patch.name !== undefined) add('name', patch.name)
  if (patch.kind !== undefined) add('kind', patch.kind)
  if (patch.role !== undefined) add('role', patch.role)
  if (patch.capabilities !== undefined) add('capabilities', JSON.stringify(patch.capabilities), '::jsonb')
  if (patch.permissions !== undefined) add('permissions', JSON.stringify(patch.permissions), '::jsonb')
  if (patch.maxConcurrency !== undefined) add('max_concurrency', patch.maxConcurrency)
  if (patch.status !== undefined) add('status', patch.status)
  if (!sets.length) throw fail('Nothing to update.')
  const { rows } = await database.query(
    `UPDATE agent_roster SET ${sets.join(', ')}, updated_at = now()
     WHERE id = $1 AND user_id = $2 RETURNING *`, values)
  if (!rows[0]) throw fail('Agent not found.', 404)
  const agents = await listAgents({ userId, database, ensureDefaults: false })
  return agents.find((agent) => agent.id === agentId) || presentAgent(rows[0])
}

export async function heartbeatAgent({ userId, agentId, database = pool }) {
  const { rows } = await database.query(
    `UPDATE agent_roster SET heartbeat_at = now(), updated_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *`, [agentId, userId])
  if (!rows[0]) throw fail('Active agent not found.', 404)
  return rows[0]
}

export async function assignAgentToProjectGoal({ userId, agentId, input = {}, database = pool }) {
  const projectId = input.project_id ?? input.projectId ?? null
  const goalTitle = text(input.goal_title ?? input.goalTitle, 'Goal title', 300)
  const goalRef = text(input.goal_ref ?? input.goalRef, 'Goal reference', 200) || null
  const responsibility = text(input.responsibility, 'Responsibility', 2000)
  if (!projectId && !goalTitle) throw fail('Assign the agent to a project, a goal, or both.')
  const agent = await database.query(
    'SELECT id FROM agent_roster WHERE id = $1 AND user_id = $2', [agentId, userId])
  if (!agent.rowCount) throw fail('Agent not found.', 404)
  if (projectId) {
    const project = await database.query(
      'SELECT id FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    if (!project.rowCount) throw fail('Project not found.', 404)
  }
  const { rows } = await database.query(
    `INSERT INTO agent_project_assignments
       (user_id, agent_id, project_id, goal_title, goal_ref, responsibility)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [userId, agentId, projectId, goalTitle, goalRef, responsibility])
  return rows[0]
}

export async function updateProjectAssignment({ userId, assignmentId, status, database = pool }) {
  if (!['active', 'paused', 'ended'].includes(status)) throw fail('Status must be active, paused or ended.')
  const { rows } = await database.query(
    `UPDATE agent_project_assignments SET status = $3, updated_at = now()
     WHERE id = $1 AND user_id = $2 RETURNING *`, [assignmentId, userId, status])
  if (!rows[0]) throw fail('Project assignment not found.', 404)
  return rows[0]
}

export async function createDispatch({ userId, input, database = pool }) {
  const dispatch = normalizeDispatchInput(input)
  if (dispatch.idempotencyKey) {
    const existing = await database.query(
      'SELECT id FROM agent_dispatches WHERE user_id = $1 AND idempotency_key = $2',
      [userId, dispatch.idempotencyKey])
    if (existing.rows[0]) return { ...(await getDispatch({ userId, dispatchId: existing.rows[0].id, database })), duplicate: true }
  }
  await ensureDefaultAgents({ userId, database })
  if (dispatch.projectId) {
    const project = await database.query(
      'SELECT id FROM projects WHERE id = $1 AND user_id = $2', [dispatch.projectId, userId])
    if (!project.rowCount) throw fail('Project not found.', 404)
  }
  for (const item of dispatch.items) {
    if (item.taskId) {
      const task = await database.query(
        'SELECT id FROM tasks WHERE id = $1 AND user_id = $2', [item.taskId, userId])
      if (!task.rowCount) throw fail(`Task for work item "${item.key}" was not found.`, 404)
    }
  }
  const { rows: agents } = await database.query(
    `${AGENT_SELECT} WHERE r.user_id = $1 GROUP BY r.id`, [userId])
  const { rows: projectAssignments } = await database.query(
    `SELECT agent_id FROM agent_project_assignments
     WHERE user_id = $1 AND status = 'active'
       AND (($2::uuid IS NOT NULL AND project_id = $2)
         OR ($3::text IS NOT NULL AND goal_ref = $3)
         OR lower(goal_title) = lower($4))`,
    [userId, dispatch.projectId, dispatch.goalRef, dispatch.goalTitle])
  const assignedIds = new Set(projectAssignments.map((row) => row.agent_id))
  const plan = buildDispatchPlan({
    agents: agents.map((agent) => ({ ...agent, project_assigned: assignedIds.has(agent.id) })),
    items: dispatch.items,
  })
  const dispatchId = randomUUID()
  const assignmentIds = new Map(plan.items.map((item) => [item.key, randomUUID()]))
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO agent_dispatches (id, user_id, project_id, goal_title, goal_ref, status, plan, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [dispatchId, userId, dispatch.projectId, dispatch.goalTitle, dispatch.goalRef, plan.status,
        JSON.stringify({ items: plan.items.map((item) => ({
          key: item.key, title: item.title, capability: item.capability,
          agent_id: item.agentId, agent_name: item.agentName, status: item.status,
          approval_status: item.approvalStatus, depends_on: item.dependsOnKeys,
          blocked_reason: item.blockedReason,
        })) }), dispatch.idempotencyKey])
    for (const item of plan.items) {
      await client.query(
        `INSERT INTO agent_assignments
           (id, user_id, dispatch_id, agent_id, project_id, task_id, goal_title, goal_ref,
            title, instructions, capability, action_kind, risk, consequential, status,
            blocked_reason, depends_on, position, approval_status, approval_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::uuid[],$18,$19,
                 CASE WHEN $19 = 'pending' THEN now() + ($20 * interval '1 millisecond') ELSE NULL END)`,
        [assignmentIds.get(item.key), userId, dispatchId, item.agentId, dispatch.projectId,
          item.taskId, dispatch.goalTitle, dispatch.goalRef, item.title, item.instructions,
          item.capability, item.actionKind, item.risk, item.consequential, item.status,
          item.blockedReason, item.dependsOnKeys.map((key) => assignmentIds.get(key)),
          item.position, item.approvalStatus, APPROVAL_WINDOW_MS])
      await recordEvent(client, {
        userId, assignmentId: assignmentIds.get(item.key), agentId: item.agentId,
        event: 'dispatched', details: { key: item.key, status: item.status, approval_status: item.approvalStatus },
      })
    }
    await audit({
      userId, event: 'agent.dispatch.created', resourceType: 'agent_dispatch', resourceId: dispatchId,
      details: { goal_title: dispatch.goalTitle, project_id: dispatch.projectId, items: plan.items.length, status: plan.status },
    }, client)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    if (error.code === '23505' && dispatch.idempotencyKey) {
      const existing = await database.query(
        'SELECT id FROM agent_dispatches WHERE user_id = $1 AND idempotency_key = $2',
        [userId, dispatch.idempotencyKey])
      if (existing.rows[0]) return { ...(await getDispatch({ userId, dispatchId: existing.rows[0].id, database })), duplicate: true }
    }
    throw error
  } finally {
    client.release()
  }
  return getDispatch({ userId, dispatchId, database })
}

export async function listDispatches({ userId, database = pool, limit = 50 }) {
  const bounded = Math.min(Math.max(Number(limit) || 50, 1), 200)
  const { rows } = await database.query(
    `SELECT d.*, p.name AS project_name,
       count(a.id)::int AS assignment_count,
       count(a.id) FILTER (WHERE a.status = 'completed')::int AS completed_count,
       count(a.id) FILTER (WHERE a.status = 'waiting_approval')::int AS waiting_approval_count
     FROM agent_dispatches d
     LEFT JOIN projects p ON p.id = d.project_id AND p.user_id = d.user_id
     LEFT JOIN agent_assignments a ON a.dispatch_id = d.id AND a.user_id = d.user_id
     WHERE d.user_id = $1 GROUP BY d.id, p.name
     ORDER BY d.created_at DESC LIMIT $2`, [userId, bounded])
  return rows
}

export async function getDispatch({ userId, dispatchId, database = pool }) {
  const { rows } = await database.query(
    `SELECT d.*, p.name AS project_name FROM agent_dispatches d
     LEFT JOIN projects p ON p.id = d.project_id AND p.user_id = d.user_id
     WHERE d.id = $1 AND d.user_id = $2`, [dispatchId, userId])
  if (!rows[0]) throw fail('Dispatch not found.', 404)
  const assignments = await listAssignments({ userId, dispatchId, database })
  return { ...rows[0], assignments }
}

export async function listAssignments({ userId, status = null, agentId = null, projectId = null, dispatchId = null, database = pool, limit = 200 }) {
  const bounded = Math.min(Math.max(Number(limit) || 200, 1), 500)
  const { rows } = await database.query(
    `SELECT a.*, r.name AS agent_name, r.slug AS agent_slug, p.name AS project_name
     FROM agent_assignments a
     LEFT JOIN agent_roster r ON r.id = a.agent_id AND r.user_id = a.user_id
     LEFT JOIN projects p ON p.id = a.project_id AND p.user_id = a.user_id
     WHERE a.user_id = $1
       AND ($2::text IS NULL OR a.status = $2)
       AND ($3::uuid IS NULL OR a.agent_id = $3)
       AND ($4::uuid IS NULL OR a.project_id = $4)
       AND ($5::uuid IS NULL OR a.dispatch_id = $5)
     ORDER BY a.created_at DESC, a.position LIMIT $6`,
    [userId, status, agentId, projectId, dispatchId, bounded])
  return rows.map(presentAssignment)
}

export function isAssignmentApprovalExpired(row, now = Date.now()) {
  return row.approval_status === 'expired' ||
    (row.approval_status === 'pending' && row.approval_expires_at &&
      new Date(row.approval_expires_at).getTime() <= now)
}

function presentAssignment(row) {
  if (!isAssignmentApprovalExpired(row)) {
    return { ...row, can_reissue: false, can_dismiss: ['ready', 'waiting_approval', 'blocked'].includes(row.status) }
  }
  const clearable = ['waiting_approval', 'blocked'].includes(row.status)
  return {
    ...row,
    approval_status: 'expired',
    status: row.status === 'waiting_approval' ? 'blocked' : row.status,
    blocked_reason: clearable
      ? 'Blocked — approval expired. Nothing ran. Reissue for a fresh decision or dismiss this assignment.'
      : row.blocked_reason,
    can_reissue: clearable,
    can_dismiss: clearable,
  }
}

async function recordEvent(database, { userId, assignmentId, agentId = null, event, details = {} }) {
  await database.query(
    `INSERT INTO agent_assignment_events (user_id, assignment_id, agent_id, event, details)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [userId, assignmentId, agentId, event, JSON.stringify(details)])
}

async function withTransaction(database, work) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function lockAssignment(client, { userId, assignmentId }) {
  const { rows } = await client.query(
    `SELECT a.*, r.status AS agent_status, r.max_concurrency, r.name AS agent_name, r.capabilities AS agent_capabilities
     FROM agent_assignments a
     LEFT JOIN agent_roster r ON r.id = a.agent_id AND r.user_id = a.user_id
     WHERE a.id = $1 AND a.user_id = $2 FOR UPDATE OF a`, [assignmentId, userId])
  if (!rows[0]) throw fail('Assignment not found.', 404)
  return rows[0]
}

async function dependenciesComplete(client, assignment) {
  if (!assignment.depends_on?.length) return true
  const { rows } = await client.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'completed')::int AS completed
     FROM agent_assignments WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    [assignment.user_id, assignment.depends_on])
  return rows[0].total === assignment.depends_on.length && rows[0].completed === rows[0].total
}

export async function decideAssignmentApproval({ userId, assignmentId, decision, database = pool }) {
  if (!['approved', 'denied'].includes(decision)) throw fail('Decision must be approved or denied.')
  return withTransaction(database, async (client) => {
    const assignment = await lockAssignment(client, { userId, assignmentId })
    const expired = isAssignmentApprovalExpired(assignment)
    if (expired && decision === 'approved') {
      throw Object.assign(new Error(
        'This assignment approval expired before a decision, so nothing ran. Reissue it for a fresh decision window, or dismiss it.'),
        { status: 410, code: 'approval_expired', canReissue: true })
    }
    if (!['pending', 'expired'].includes(assignment.approval_status) && !expired) {
      throw fail(`Assignment approval is already ${assignment.approval_status}.`, 409)
    }
    if (['completed', 'failed', 'cancelled', 'running'].includes(assignment.status)) {
      throw fail(`Assignment is ${assignment.status} and cannot be approved now.`, 409)
    }
    let status
    let blockedReason = null
    if (decision === 'denied') {
      status = 'blocked'
      blockedReason = 'Owner denied approval. Nothing was executed.'
    } else if (!assignment.agent_id) {
      status = 'blocked'
      blockedReason = assignment.blocked_reason || 'No agent is assigned.'
    } else if (await dependenciesComplete(client, assignment)) {
      status = 'ready'
    } else {
      status = 'blocked'
      blockedReason = 'Approved, waiting for dependencies to complete.'
    }
    const { rows } = await client.query(
      `UPDATE agent_assignments
       SET approval_status = $3, approval_decided_at = now(),
           approval_expires_at = CASE WHEN $3 = 'approved' THEN now() + ($5 * interval '1 millisecond') ELSE approval_expires_at END,
           status = $4, blocked_reason = $6, updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [assignmentId, userId, decision, status, APPROVAL_WINDOW_MS, blockedReason])
    await recordEvent(client, {
      userId, assignmentId, agentId: assignment.agent_id,
      event: `approval_${decision}`, details: { status },
    })
    await refreshDispatchStatus(client, assignment)
    return presentAssignment(rows[0])
  })
}

/**
 * Clear path for an expired assignment approval: reissue the exact
 * same assignment for a fresh decision window. Nothing executes on
 * reissue; the owner must still approve. Dismissal is cancelAssignment.
 */
export async function reissueAssignmentApproval({ userId, assignmentId, database = pool }) {
  return withTransaction(database, async (client) => {
    const assignment = await lockAssignment(client, { userId, assignmentId })
    if (assignment.approval_status === 'pending' && !isAssignmentApprovalExpired(assignment) &&
        assignment.status === 'waiting_approval') {
      return { ...presentAssignment(assignment), reissued: false, alreadyPending: true }
    }
    if (!isAssignmentApprovalExpired(assignment) ||
        !['waiting_approval', 'blocked'].includes(assignment.status)) {
      throw fail(
        'This assignment approval cannot be reissued — it was already decided or the assignment ended. Dispatch it again if you still want it.', 409)
    }
    const { rows } = await client.query(
      `UPDATE agent_assignments
       SET approval_status = 'pending', approval_decided_at = NULL,
           approval_expires_at = now() + ($3 * interval '1 millisecond'),
           status = 'waiting_approval', blocked_reason = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [assignmentId, userId, APPROVAL_WINDOW_MS])
    await recordEvent(client, {
      userId, assignmentId, agentId: assignment.agent_id,
      event: 'approval_reissued', details: { status: 'waiting_approval' },
    })
    await refreshDispatchStatus(client, assignment)
    return { ...presentAssignment(rows[0]), reissued: true }
  })
}

export async function claimAssignment({ userId, assignmentId, database = pool }) {
  return withTransaction(database, async (client) => {
    const assignment = await lockAssignment(client, { userId, assignmentId })
    if (assignment.status !== 'ready') {
      throw fail(`Assignment is ${assignment.status}, not ready to claim.`, 409)
    }
    if (!assignment.agent_id || assignment.agent_status !== 'active') {
      throw fail('Assignment has no active agent to claim it.', 409)
    }
    if (!(assignment.agent_capabilities || []).includes(assignment.capability)) {
      throw fail(`Agent "${assignment.agent_name}" no longer has the ${assignment.capability} capability.`, 409)
    }
    // Lock the agent row so concurrent claims cannot both pass the
    // concurrency count below.
    await client.query(
      'SELECT id FROM agent_roster WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [assignment.agent_id, userId])
    if (assignment.consequential) {
      const approvalValid = assignment.approval_status === 'approved' &&
        (!assignment.approval_expires_at || new Date(assignment.approval_expires_at).getTime() > Date.now())
      if (!approvalValid) throw fail('Consequential assignment needs a current owner approval before it can run.', 403)
    }
    if (!await dependenciesComplete(client, assignment)) {
      throw fail('Assignment dependencies are not completed yet.', 409)
    }
    const { rows: running } = await client.query(
      `SELECT count(*)::int AS total FROM agent_assignments
       WHERE user_id = $1 AND agent_id = $2 AND status = 'running'`,
      [userId, assignment.agent_id])
    if (running[0].total >= assignment.max_concurrency) {
      throw fail(`Agent "${assignment.agent_name}" is at its concurrency limit.`, 409)
    }
    const { rows } = await client.query(
      `UPDATE agent_assignments
       SET status = 'running', started_at = COALESCE(started_at, now()),
           heartbeat_at = now(), blocked_reason = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'ready' RETURNING *`,
      [assignmentId, userId])
    if (!rows[0]) throw fail('Assignment was claimed by another runner.', 409)
    await client.query(
      'UPDATE agent_roster SET heartbeat_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2',
      [assignment.agent_id, userId])
    await recordEvent(client, { userId, assignmentId, agentId: assignment.agent_id, event: 'claimed' })
    return presentAssignment(rows[0])
  })
}

export async function heartbeatAssignment({ userId, assignmentId, database = pool }) {
  return withTransaction(database, async (client) => {
    const { rows } = await client.query(
      `UPDATE agent_assignments SET heartbeat_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'running' RETURNING *`,
      [assignmentId, userId])
    if (!rows[0]) throw fail('Running assignment not found.', 404)
    if (rows[0].agent_id) {
      await client.query(
        'UPDATE agent_roster SET heartbeat_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2',
        [rows[0].agent_id, userId])
    }
    return presentAssignment(rows[0])
  })
}

export async function completeAssignment({ userId, assignmentId, proof, database = pool }) {
  const cleanProof = validateProof(proof)
  return withTransaction(database, async (client) => {
    const assignment = await lockAssignment(client, { userId, assignmentId })
    if (assignment.status !== 'running') {
      throw fail(`Assignment is ${assignment.status}; only a running assignment can complete with proof.`, 409)
    }
    const recordedProof = { ...cleanProof, recorded_at: new Date().toISOString() }
    const { rows } = await client.query(
      `UPDATE agent_assignments
       SET status = 'completed', proof = $3::jsonb, heartbeat_at = now(),
           completed_at = now(), error = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [assignmentId, userId, JSON.stringify(recordedProof)])
    if (assignment.agent_id) {
      await client.query(
        `UPDATE agent_roster
         SET heartbeat_at = now(), last_proof = $3::jsonb, last_proof_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [assignment.agent_id, userId, JSON.stringify({ ...recordedProof, assignment_id: assignmentId, title: assignment.title })])
    }
    await recordEvent(client, {
      userId, assignmentId, agentId: assignment.agent_id, event: 'completed', details: { proof: recordedProof },
    })
    // Promote dependents whose dependencies are now all proven complete.
    await client.query(
      `UPDATE agent_assignments dependent
       SET status = CASE
             WHEN dependent.approval_status = 'expired'
               OR (dependent.approval_status = 'pending'
                 AND dependent.approval_expires_at IS NOT NULL
                 AND dependent.approval_expires_at <= now()) THEN 'blocked'
             WHEN dependent.approval_status = 'pending' THEN 'waiting_approval'
             WHEN dependent.agent_id IS NULL THEN 'blocked'
             ELSE 'ready' END,
           blocked_reason = CASE
             WHEN dependent.approval_status = 'expired'
               OR (dependent.approval_status = 'pending'
                 AND dependent.approval_expires_at IS NOT NULL
                 AND dependent.approval_expires_at <= now())
               THEN 'Blocked — approval expired. Nothing ran. Reissue for a fresh decision or dismiss this assignment.'
             WHEN dependent.agent_id IS NULL THEN dependent.blocked_reason
             ELSE NULL END,
           updated_at = now()
       WHERE dependent.user_id = $1 AND dependent.status = 'blocked'
         AND dependent.approval_status <> 'denied'
         AND dependent.depends_on @> ARRAY[$2::uuid]
         AND NOT EXISTS (
           SELECT 1 FROM unnest(dependent.depends_on) AS dep(id)
           LEFT JOIN agent_assignments prerequisite
             ON prerequisite.id = dep.id AND prerequisite.user_id = dependent.user_id
           WHERE prerequisite.id IS NULL OR prerequisite.status <> 'completed'
         )`,
      [userId, assignmentId])
    await refreshDispatchStatus(client, assignment)
    return presentAssignment(rows[0])
  })
}

export async function failAssignment({ userId, assignmentId, error, database = pool }) {
  const message = text(error, 'Failure reason', 2000, { required: true })
  return transitionAssignment({
    userId, assignmentId, database, from: ['running', 'ready'], status: 'failed',
    extra: { error: message }, event: 'failed',
  })
}

export async function cancelAssignment({ userId, assignmentId, database = pool }) {
  return transitionAssignment({
    userId, assignmentId, database,
    from: ['ready', 'waiting_approval', 'blocked', 'running'], status: 'cancelled', event: 'cancelled',
  })
}

async function transitionAssignment({ userId, assignmentId, database, from, status, extra = {}, event }) {
  return withTransaction(database, async (client) => {
    const assignment = await lockAssignment(client, { userId, assignmentId })
    if (!from.includes(assignment.status)) {
      throw fail(`Assignment is ${assignment.status} and cannot become ${status}.`, 409)
    }
    const { rows } = await client.query(
      `UPDATE agent_assignments
       SET status = $3, error = COALESCE($4, error),
           blocked_reason = CASE WHEN $3 = 'cancelled' THEN NULL ELSE blocked_reason END,
           completed_at = CASE WHEN $3 IN ('failed', 'cancelled') THEN now() ELSE completed_at END,
           updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [assignmentId, userId, status, extra.error || null])
    await recordEvent(client, {
      userId, assignmentId, agentId: assignment.agent_id, event, details: extra,
    })
    await refreshDispatchStatus(client, assignment)
    return presentAssignment(rows[0])
  })
}

async function refreshDispatchStatus(client, assignment) {
  if (!assignment.dispatch_id) return
  await client.query(
    `UPDATE agent_dispatches d
     SET status = summary.status, updated_at = now()
     FROM (
       SELECT CASE
                WHEN bool_and(a.status = 'completed') THEN 'completed'
                WHEN bool_or(a.status = 'waiting_approval') THEN 'waiting_approval'
                WHEN bool_or(a.status IN ('blocked', 'failed')) THEN 'partially_blocked'
                ELSE 'ready' END AS status
       FROM agent_assignments a
       WHERE a.dispatch_id = $1 AND a.user_id = $2
     ) summary
     WHERE d.id = $1 AND d.user_id = $2`,
    [assignment.dispatch_id, assignment.user_id])
}
