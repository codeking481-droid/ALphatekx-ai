import { pool } from '../db/pool.js'
import { audit } from '../observability/audit.js'
import { log } from '../observability/logger.js'
import { topologicalOrder, validatePlanGraph } from '../intelligence/plan-graph.js'

export async function createProject({ userId, name, description = '', database = pool }) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 160) {
    throw Object.assign(new Error('Project name must be between 1 and 160 characters.'), { status: 400 })
  }
  if (typeof description !== 'string' || description.length > 8000) {
    throw Object.assign(new Error('Project description must be a string of up to 8000 characters.'), { status: 400 })
  }
  const { rows } = await database.query(
    `INSERT INTO projects (user_id, name, description) VALUES ($1, $2, $3)
     RETURNING id, name, description, created_at, updated_at`,
    [userId, name.trim(), description.trim()],
  )
  return rows[0]
}

export async function listProjects(userId, database = pool) {
  const { rows } = await database.query(
    `SELECT p.id, p.name, p.description, p.created_at, p.updated_at
     FROM projects p WHERE p.user_id = $1 ORDER BY p.updated_at DESC`,
    [userId],
  )
  const [taskCounts, jobCounts] = await Promise.all([
    readOptionalRows({
      database,
      userId,
      collection: 'task_counts',
      sql: `SELECT project_id, count(*)::int AS task_count,
                   count(*) FILTER (WHERE status = 'completed')::int AS completed_task_count
            FROM tasks WHERE user_id = $1 AND project_id IS NOT NULL GROUP BY project_id`,
      values: [userId],
    }),
    readOptionalRows({
      database,
      userId,
      collection: 'job_counts',
      sql: `SELECT p.id AS project_id, count(DISTINCT j.id)::int AS job_count
            FROM projects p
            LEFT JOIN conversations c ON c.user_id = p.user_id AND c.project_id = p.id
            LEFT JOIN jobs j ON j.user_id = p.user_id
              AND (j.input->>'project_id' = p.id::text OR j.conversation_id = c.id)
            WHERE p.user_id = $1 GROUP BY p.id`,
      values: [userId],
    }),
  ])
  const tasksByProject = new Map(taskCounts.map((item) => [item.project_id, item]))
  const jobsByProject = new Map(jobCounts.map((item) => [item.project_id, item.job_count]))
  return rows.map((project) => ({
    ...project,
    task_count: tasksByProject.get(project.id)?.task_count || 0,
    completed_task_count: tasksByProject.get(project.id)?.completed_task_count || 0,
    job_count: jobsByProject.get(project.id) || 0,
  }))
}

export async function getProjectDetails({ userId, projectId, database = pool }) {
  const project = await database.query(
    'SELECT id, name, description, created_at, updated_at FROM projects WHERE id = $1 AND user_id = $2',
    [projectId, userId],
  )
  if (!project.rows[0]) return null
  const [tasks, jobs, memories, skills] = await Promise.all([
    readOptionalRows({
      database, userId, projectId, collection: 'tasks',
      sql:
      `SELECT id, project_id, title, description, status, dependencies, position, created_at, updated_at
       FROM tasks WHERE user_id = $1 AND project_id = $2 ORDER BY position, created_at`,
      values: [userId, projectId],
    }),
    readOptionalRows({
      database, userId, projectId, collection: 'jobs',
      sql:
      `SELECT j.id, j.status, j.progress, j.created_at, j.updated_at
       FROM jobs j
       LEFT JOIN conversations c ON c.id = j.conversation_id AND c.user_id = j.user_id
       WHERE j.user_id = $1 AND (j.input->>'project_id' = $2 OR c.project_id = $2)
       ORDER BY j.created_at DESC LIMIT 50`,
      values: [userId, projectId],
    }),
    readOptionalRows({
      database, userId, projectId, collection: 'memories',
      sql:
      `SELECT id, kind, content, created_at, updated_at
       FROM memory_records WHERE user_id = $1 AND project_id = $2 AND status = 'approved'
       ORDER BY updated_at DESC LIMIT 50`,
      values: [userId, projectId],
    }),
    readOptionalRows({
      database, userId, projectId, collection: 'skills',
      sql:
      `SELECT DISTINCT m.metadata->'skill'->>'name' AS name
       FROM conversations c
       JOIN messages m ON m.conversation_id = c.id AND m.user_id = c.user_id
       WHERE c.user_id = $1 AND c.project_id = $2 AND m.role = 'assistant'
         AND m.metadata->'skill'->>'name' IS NOT NULL
       ORDER BY name`,
      values: [userId, projectId],
    }),
  ])
  return {
    ...project.rows[0],
    tasks,
    jobs,
    memories,
    skillsUsed: skills.map(({ name }) => name),
  }
}

async function readOptionalRows({ database, userId, projectId = null, collection, sql, values }) {
  try {
    const { rows } = await database.query(sql, values)
    return rows
  } catch (error) {
    log('warn', 'project.optional_collection.failed', {
      userId,
      projectId,
      collection,
      error: {
        name: error.name,
        code: error.code || null,
        message: typeof error.message === 'string' ? error.message.slice(0, 300) : 'Query failed.',
      },
    })
    return []
  }
}

export async function findProjectByName({ userId, name, database = pool }) {
  const { rows } = await database.query(
    'SELECT id, name FROM projects WHERE user_id = $1 ORDER BY length(name) DESC, updated_at DESC',
    [userId],
  )
  const requested = normalizeProjectName(name)
  if (!requested) return null
  const exact = rows.find((project) => normalizeProjectName(project.name) === requested)
  if (exact) return exact
  const prefixMatches = rows.filter((project) => {
    const normalized = normalizeProjectName(project.name)
    return normalized.length >= 3 &&
      (normalized.startsWith(requested) || requested.startsWith(normalized))
  })
  return prefixMatches.length === 1 ? prefixMatches[0] : null
}

export async function findProjectMention({ userId, message, database = pool }) {
  if (typeof message !== 'string' || !message.trim()) return null
  const { rows } = await database.query(
    'SELECT id, name FROM projects WHERE user_id = $1 ORDER BY length(name) DESC, updated_at DESC',
    [userId],
  )
  const text = normalizeProjectName(message)
  const matches = rows.filter(({ name }) => {
    const normalizedName = normalizeProjectName(name)
    if (!normalizedName) return false
    return text === normalizedName ||
      text.includes(normalizedName) ||
      text.includes(normalizedName.replace(/\s+/g, ''))
  })
  if (!matches.length) return null
  const longest = Math.max(...matches.map(({ name }) => name.length))
  const strongest = matches.filter(({ name }) => name.length === longest)
  return strongest.length === 1 ? strongest[0] : null
}

export function parseCreateProjectRequest(message) {
  if (typeof message !== 'string') return null
  const match = /^\s*(?:please\s+)?(?:create|start|set up|make)\s+(?:a\s+)?(?:new\s+)?project(?:\s+(?:called|named))?\s+(.+?)\s*[.!?]*\s*$/i.exec(message)
  const name = match?.[1]?.trim().replace(/^["'](.+)["']$/, '$1').replace(/[.!?]+$/, '').trim()
  return name || null
}

function normalizeProjectName(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function deleteProject({ userId, projectId, database = pool }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const project = await client.query(
      'SELECT id, name FROM projects WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [projectId, userId],
    )
    if (!project.rowCount) {
      await client.query('ROLLBACK')
      return false
    }
    const tasks = await client.query(
      'SELECT id FROM tasks WHERE user_id = $1 AND project_id = $2',
      [userId, projectId],
    )
    if (tasks.rowCount) {
      await client.query(
        `UPDATE tasks AS dependent
         SET dependencies = ARRAY(
           SELECT dependency FROM unnest(dependent.dependencies) AS items(dependency)
           WHERE NOT (dependency = ANY($1::uuid[]))
         ), updated_at = now()
         WHERE dependent.user_id = $2 AND dependent.project_id IS DISTINCT FROM $3
           AND dependent.dependencies && $1::uuid[]`,
        [tasks.rows.map(({ id }) => id), userId, projectId],
      )
    }
    await client.query('DELETE FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    await audit({
      userId,
      event: 'project.deleted',
      resourceType: 'project',
      resourceId: projectId,
      details: { name: project.rows[0].name, task_count: tasks.rowCount },
    }, client)
    await client.query('COMMIT')
    return true
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function createProjectTask({ userId, projectId = null, title, description = '', dependencies = [], database = pool }) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 240) {
    throw Object.assign(new Error('Task title must be between 1 and 240 characters.'), { status: 400 })
  }
  if (typeof description !== 'string' || description.length > 8000) {
    throw Object.assign(new Error('Task description must be a string of up to 8000 characters.'), { status: 400 })
  }
  if (!Array.isArray(dependencies) || dependencies.length > 50 ||
    dependencies.some((id) => typeof id !== 'string') ||
    new Set(dependencies).size !== dependencies.length) {
    throw Object.assign(new Error('Task dependencies are invalid.'), { status: 400 })
  }
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    if (projectId) {
      const project = await client.query('SELECT id FROM projects WHERE id = $1 AND user_id = $2 FOR UPDATE', [projectId, userId])
      if (!project.rowCount) throw new Error('Project not found.')
    }
    if (dependencies.length) {
      const owned = await client.query(
        'SELECT id FROM tasks WHERE user_id = $1 AND id = ANY($2::uuid[])',
        [userId, dependencies],
      )
      if (owned.rowCount !== new Set(dependencies).size) throw new Error('A task dependency was not found.')
    }
    const { rows } = await client.query(
      `INSERT INTO tasks (user_id, project_id, title, description, dependencies)
       VALUES ($1, $2, $3, $4, $5::uuid[]) RETURNING id, project_id, title, description, status, dependencies`,
      [userId, projectId, title.trim(), description.trim(), dependencies],
    )
    await client.query('COMMIT')
    return rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function persistTaskPlan({
  userId,
  projectId = null,
  conversationId,
  plan,
  executionReport = null,
  objectiveId = null,
  planId = null,
  database,
}) {
  if (typeof database?.query !== 'function' || typeof database.release !== 'function') {
    throw new TypeError('Planned tasks must be persisted with a transaction-scoped database client.')
  }
  const graph = validatePlanGraph(plan)
  const executionStates = new Map((executionReport?.tasks || []).map((state) => [state.taskId, state]))
  if (executionReport && (executionStates.size !== graph.tasks.length ||
    graph.tasks.some((task) => !executionStates.has(task.id)))) {
    throw new Error('Execution report does not match the persisted PlanGraph.')
  }
  if (projectId) {
    const project = await database.query('SELECT 1 FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    if (!project.rowCount) throw Object.assign(new Error('Project not found.'), { status: 404 })
  }
  const createdIds = new Map()
  for (const task of topologicalOrder(graph)) {
    const dependencies = task.dependencies.map((id) => createdIds.get(id))
    if (dependencies.some((id) => !id)) throw new Error(`Plan task "${task.id}" has an unresolved dependency.`)
    const metadata = {
      source: 'chat_orchestration',
      conversationId,
      taskId: task.id,
      type: task.type,
      requiredInputs: task.requiredInputs,
      expectedOutput: task.expectedOutput,
      acceptanceCriteria: task.acceptanceCriteria,
      riskClassification: task.riskClassification,
      requiredCapability: task.requiredCapability,
      specialistRole: task.specialistRole,
      maxAttempts: task.maxAttempts,
      completionConditions: task.completionConditions,
      objectiveId,
      planId,
      execution: executionStates.has(task.id) ? {
        status: executionStates.get(task.id).status,
        attempts: executionStates.get(task.id).attempts,
        evidence: executionStates.get(task.id).evidence,
        verification: executionStates.get(task.id).verification || null,
        error: executionStates.get(task.id).error || null,
      } : null,
    }
    const executionState = executionStates.get(task.id)
    const taskStatus = executionState
      ? persistedTaskStatus(executionState.status)
      : 'pending'
    const { rows } = await database.query(
      `INSERT INTO tasks (user_id, project_id, title, description, status, dependencies, metadata)
       VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7::jsonb) RETURNING id`,
      [
        userId,
        projectId,
        task.description.slice(0, 240),
        task.description,
        taskStatus,
        dependencies,
        JSON.stringify(metadata),
      ],
    )
    createdIds.set(task.id, rows[0].id)
  }
  return graph.tasks.map((task) => createdIds.get(task.id))
}

function persistedTaskStatus(status) {
  if (status === 'verified') return 'completed'
  if (status === 'blocked') return 'blocked'
  if (status === 'interrupted' || status === 'cancelled') return 'cancelled'
  if (status === 'failed' || status === 'uncertain' || status === 'incomplete') return 'failed'
  if (status === 'awaiting_approval' || status === 'authorized' || status === 'executed') return 'running'
  return 'pending'
}
