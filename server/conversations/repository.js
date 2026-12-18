import { unlink } from 'node:fs/promises'
import path from 'node:path'
import { pool } from '../db/pool.js'
import { config } from '../config.js'

export async function listConversations({ userId, search = '', cursor = null, limit = 30, database = pool }) {
  const parsedLimit = Math.min(Math.max(Number(limit) || 30, 1), 100)
  const values = [userId]
  const clauses = ['user_id = $1']
  if (search) {
    values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`)
    clauses.push(`(title ILIKE $${values.length} ESCAPE '\\' OR last_message ILIKE $${values.length} ESCAPE '\\')`)
  }
  if (cursor) {
    values.push(cursor.updatedAt, cursor.id)
    clauses.push(`(updated_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`)
  }
  values.push(parsedLimit + 1)
  const { rows } = await database.query(
    `SELECT id, title, last_message, message_count, project_id, created_at, updated_at
     FROM conversations WHERE ${clauses.join(' AND ')}
     ORDER BY updated_at DESC, id DESC LIMIT $${values.length}`,
    values,
  )
  const hasMore = rows.length > parsedLimit
  const items = rows.slice(0, parsedLimit).map(toClientConversation)
  const last = items.at(-1)
  return {
    items,
    next_cursor: hasMore && last ? Buffer.from(JSON.stringify({ updatedAt: last.updated_date, id: last.id })).toString('base64url') : null,
  }
}

export async function getConversation({ userId, conversationId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, title, last_message, message_count, project_id, created_at, updated_at
     FROM conversations WHERE id = $1 AND user_id = $2`,
    [conversationId, userId],
  )
  return rows[0] ? toClientConversation(rows[0]) : null
}

export async function getMessages({ userId, conversationId, limit = 200, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, role, content, metadata, created_at
     FROM (
       SELECT m.id, m.role, m.content, m.metadata, m.created_at,
         CASE WHEN m.metadata->>'turnSequence' ~ '^[0-9]+$'
           THEN (m.metadata->>'turnSequence')::bigint ELSE NULL END AS turn_sequence,
         m.ctid AS row_position
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.id = $1 AND c.user_id = $2 AND m.role IN ('user', 'assistant')
       ORDER BY turn_sequence DESC NULLS LAST, m.created_at DESC, m.ctid DESC
       LIMIT $3
     ) recent
     ORDER BY turn_sequence ASC NULLS FIRST, created_at ASC, row_position ASC`,
    [conversationId, userId, Math.min(Math.max(Number(limit) || 200, 1), 500)],
  )
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    ...(Object.hasOwn(row.metadata || {}, 'skill') ? { skill: row.metadata.skill } : {}),
    ...(Array.isArray(row.metadata?.clarificationAnswers) ? { clarificationAnswers: row.metadata.clarificationAnswers } : {}),
    ...(typeof row.metadata?.approvalId === 'string' ? { approvalId: row.metadata.approvalId } : {}),
    ...(typeof row.metadata?.screenshot === 'string' ? { screenshot: row.metadata.screenshot } : {}),
    ...(row.metadata?.presentation && typeof row.metadata.presentation === 'object'
      ? { presentation: row.metadata.presentation } : {}),
    ...(row.metadata?.activeTask && typeof row.metadata.activeTask === 'object'
      ? { activeTask: row.metadata.activeTask }
      : {}),
    attachments: row.metadata?.attachments || [],
    created_date: row.created_at,
  }))
}

export async function deleteConversation({ userId, conversationId, database = pool }) {
  const client = await database.connect()
  let storageKeys = []
  try {
    await client.query('BEGIN')
    const attachments = await client.query(
      `SELECT a.storage_key FROM attachments a
       JOIN conversations c ON c.id = a.conversation_id
       WHERE c.id = $1 AND c.user_id = $2`,
      [conversationId, userId],
    )
    storageKeys = attachments.rows.map(({ storage_key }) => storage_key)
    const result = await client.query('DELETE FROM conversations WHERE id = $1 AND user_id = $2', [conversationId, userId])
    await client.query('COMMIT')
    if (!result.rowCount) return false
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  await Promise.all(storageKeys.map(async (storageKey) => {
    if (!/^[a-f0-9-]{36}$/i.test(storageKey)) throw new Error('Stored attachment key is invalid.')
    await unlink(path.join(config.uploadDir, storageKey)).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }))
  return true
}

export async function deleteConversations({ userId, conversationIds, database = pool }) {
  const ids = [...new Set((conversationIds || []).filter((id) => typeof id === 'string' && id))]
  if (!ids.length) return { deletedIds: [], missingIds: [], skipped: [], cancelledJobs: 0, expiredApprovals: 0 }
  const client = await database.connect()
  let storageKeys = []
  let result
  try {
    await client.query('BEGIN')
    const owned = await client.query(
      'SELECT id FROM conversations WHERE user_id = $1 AND id = ANY($2::uuid[]) FOR UPDATE',
      [userId, ids],
    )
    const ownedIds = owned.rows.map((row) => row.id)
    const missingIds = ids.filter((id) => !ownedIds.includes(id))
    if (!ownedIds.length) {
      await client.query('COMMIT')
      return { deletedIds: [], missingIds, skipped: [], cancelledJobs: 0, expiredApprovals: 0 }
    }

    const jobs = await client.query(
      `SELECT id, conversation_id, agent_run_id, approval_id, status
       FROM jobs WHERE user_id = $1 AND conversation_id = ANY($2::uuid[]) FOR UPDATE`,
      [userId, ownedIds],
    )
    const runningConversationIds = [...new Set(jobs.rows.filter((job) => job.status === 'running').map((job) => job.conversation_id))]
    const deletableIds = ownedIds.filter((id) => !runningConversationIds.includes(id))
    const skipped = runningConversationIds.map((id) => ({ id, reason: 'running', message: 'Biz is still working in this chat, so it was kept and cancellation was requested.' }))

    if (runningConversationIds.length) {
      await client.query(
        `UPDATE jobs SET cancel_requested_at = COALESCE(cancel_requested_at, now()),
           progress = '{"stage":"cancelling","message":"Cancellation requested because this chat was selected for deletion."}'::jsonb,
           updated_at = now()
         WHERE user_id = $1 AND conversation_id = ANY($2::uuid[]) AND status = 'running'`,
        [userId, runningConversationIds],
      )
    }

    let cancelledJobs = 0
    let expiredApprovals = 0
    if (deletableIds.length) {
      const cancellableJobs = jobs.rows.filter((job) => deletableIds.includes(job.conversation_id) && ['queued', 'waiting_approval', 'blocked'].includes(job.status))
      const agentRunIds = [...new Set(cancellableJobs.map((job) => job.agent_run_id).filter(Boolean))]
      const approvalIds = [...new Set(cancellableJobs.map((job) => job.approval_id).filter(Boolean))]

      if (approvalIds.length || agentRunIds.length) {
        const expired = await client.query(
          `UPDATE approval_requests SET status = 'expired', decided_at = COALESCE(decided_at, now())
           WHERE user_id = $1 AND status = 'pending'
             AND (id = ANY($2::uuid[]) OR tool_execution_id IN (
               SELECT id FROM tool_executions WHERE user_id = $1 AND agent_run_id = ANY($3::uuid[])
             ))`,
          [userId, approvalIds, agentRunIds],
        )
        expiredApprovals = expired.rowCount || 0
      }
      if (agentRunIds.length) {
        await client.query(
          `UPDATE tool_executions SET status = 'cancelled', completed_at = now()
           WHERE user_id = $1 AND agent_run_id = ANY($2::uuid[])
             AND status IN ('pending_approval', 'queued')`,
          [userId, agentRunIds],
        )
        await client.query(
          `UPDATE agent_runs SET status = 'cancelled', completed_at = now()
           WHERE user_id = $1 AND id = ANY($2::uuid[])
             AND status IN ('queued', 'waiting_approval', 'blocked')`,
          [userId, agentRunIds],
        )
      }
      const cancelled = await client.query(
        `UPDATE jobs SET status = 'cancelled', cancel_requested_at = COALESCE(cancel_requested_at, now()),
           progress = jsonb_build_object('stage', 'cancelled', 'message', 'Chat deleted; this task was cancelled and nothing further ran.', 'partial', progress),
           lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
           completed_at = now(), updated_at = now()
         WHERE user_id = $1 AND conversation_id = ANY($2::uuid[])
           AND status IN ('queued', 'waiting_approval', 'blocked')`,
        [userId, deletableIds],
      )
      cancelledJobs = cancelled.rowCount || 0

      const attachments = await client.query(
        `SELECT a.storage_key FROM attachments a
         JOIN conversations c ON c.id = a.conversation_id
         WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])`,
        [userId, deletableIds],
      )
      storageKeys = attachments.rows.map(({ storage_key }) => storage_key)
      const deleted = await client.query(
        'DELETE FROM conversations WHERE user_id = $1 AND id = ANY($2::uuid[]) RETURNING id',
        [userId, deletableIds],
      )
      result = { deletedIds: deleted.rows.map((row) => row.id), missingIds, skipped, cancelledJobs, expiredApprovals }
    } else {
      result = { deletedIds: [], missingIds, skipped, cancelledJobs, expiredApprovals }
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  await Promise.all(storageKeys.filter((key) => /^[a-f0-9-]{36}$/i.test(key)).map((storageKey) =>
    unlink(path.join(config.uploadDir, storageKey)).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })))
  return result
}

function toClientConversation(row) {
  return {
    id: row.id,
    title: row.title,
    last_message: row.last_message,
    message_count: row.message_count,
    ...(row.project_id ? { project_id: row.project_id } : {}),
    created_date: row.created_at,
    updated_date: row.updated_at,
  }
}
