import { isSupremeAdminUser } from './account.js'

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role || 'user',
    emailVerified: Boolean(row.emailVerified),
    createdAt: row.createdAt,
    isAdmin: isSupremeAdminUser(row),
    banned: Boolean(row.bannedAt),
    bannedAt: row.bannedAt || null,
    banReason: row.banReason || null,
    conversationCount: Number(row.conversationCount || 0),
    messageCount: Number(row.messageCount || 0),
    jobCount: Number(row.jobCount || 0),
    lastActiveAt: row.lastActiveAt || null,
  }
}

const USER_SELECT = `
  SELECT u.id, u.name, u.email, u."emailVerified" AS "emailVerified", u.role,
         u."createdAt" AS "createdAt",
         (g.user_id IS NOT NULL) AS "hasAdminGrant",
         b.banned_at AS "bannedAt", b.reason AS "banReason",
         COALESCE(cs.conversation_count, 0) AS "conversationCount",
         COALESCE(cs.message_count, 0) AS "messageCount",
         COALESCE(js.job_count, 0) AS "jobCount",
         GREATEST(u."createdAt", cs.last_chat_at, js.last_job_at) AS "lastActiveAt"
    FROM "user" u
    LEFT JOIN admin_grants g ON g.user_id = u.id AND g.revoked_at IS NULL
    LEFT JOIN account_bans b ON b.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COUNT(*)::int AS conversation_count,
             COALESCE(SUM(message_count), 0)::int AS message_count,
             MAX(updated_at) AS last_chat_at
        FROM conversations GROUP BY user_id
    ) cs ON cs.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COUNT(*)::int AS job_count, MAX(updated_at) AS last_job_at
        FROM jobs GROUP BY user_id
    ) js ON js.user_id = u.id`

export async function listAdminUsers({ database, search = '', limit = 100 }) {
  const term = String(search || '').trim().slice(0, 120)
  const capped = Math.min(Math.max(Number(limit) || 100, 1), 200)
  const { rows } = await database.query(
    `${USER_SELECT}
      WHERE ($1 = '' OR u.email ILIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%')
      ORDER BY b.banned_at DESC NULLS LAST, u."createdAt" DESC
      LIMIT $2`,
    [term, capped],
  )
  return rows.map(publicUser)
}

async function getAdminUser(database, userId) {
  const { rows } = await database.query(`${USER_SELECT} WHERE u.id = $1`, [userId])
  return rows[0] ? publicUser(rows[0]) : null
}

export async function banUser({ database, admin, userId, reason = '' }) {
  if (!userId || userId === admin.id) {
    return { ok: false, status: 400, code: 'cannot_ban_self', error: 'You cannot ban your own supreme admin account.' }
  }
  const target = await getAdminUser(database, userId)
  if (!target) return { ok: false, status: 404, code: 'user_not_found', error: 'User account was not found.' }
  if (target.isAdmin) {
    return { ok: false, status: 403, code: 'cannot_ban_admin', error: 'Admin accounts cannot be banned.' }
  }
  const cleanReason = String(reason || '').trim().slice(0, 300) || null
  await database.query(
    `INSERT INTO account_bans (user_id, reason, banned_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET reason = EXCLUDED.reason, banned_by = EXCLUDED.banned_by, banned_at = now()`,
    [userId, cleanReason, admin.id],
  )
  // Stop queued/running Biz work immediately; data itself is preserved.
  await database.query(
    `UPDATE jobs
        SET status = 'cancelled', cancel_requested_at = COALESCE(cancel_requested_at, now()),
            completed_at = COALESCE(completed_at, now()), updated_at = now(),
            error = 'Account disabled by administrator.'
      WHERE user_id = $1 AND status IN ('queued', 'running', 'waiting_approval')`,
    [userId],
  ).catch(() => {})
  return { ok: true, user: await getAdminUser(database, userId) }
}

export async function unbanUser({ database, userId }) {
  const target = await getAdminUser(database, userId)
  if (!target) return { ok: false, status: 404, code: 'user_not_found', error: 'User account was not found.' }
  await database.query('DELETE FROM account_bans WHERE user_id = $1', [userId])
  return { ok: true, user: await getAdminUser(database, userId) }
}

export async function listAdminUserConversations({ database, userId, limit = 100 }) {
  const capped = Math.min(Math.max(Number(limit) || 100, 1), 200)
  const { rows } = await database.query(
    `SELECT id, title, last_message AS "lastMessage", message_count AS "messageCount",
            created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE user_id = $1
      ORDER BY updated_at DESC LIMIT $2`,
    [userId, capped],
  )
  return rows
}

export async function listAdminConversationMessages({ database, conversationId, limit = 500 }) {
  const capped = Math.min(Math.max(Number(limit) || 500, 1), 1000)
  const { rows } = await database.query(
    `SELECT m.id, m.role, m.content, m.created_at AS "createdAt",
            c.title, c.user_id AS "userId", u.name AS "userName", u.email AS "userEmail"
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       JOIN "user" u ON u.id = c.user_id
      WHERE m.conversation_id = $1
      ORDER BY m.created_at ASC, m.id ASC LIMIT $2`,
    [conversationId, capped],
  )
  return rows
}


function countMap(rows) {
  return Object.fromEntries(rows.map((row) => [row.status, Number(row.count || 0)]))
}

export async function getAdminOverview({ database }) {
  const [users, chats, jobs, guestJobs, approvals, campaigns, recentJobs, recentUsers] = await Promise.all([
    database.query(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE b.user_id IS NOT NULL)::int AS banned,
      COUNT(*) FILTER (WHERE u."createdAt" >= now() - interval '7 days')::int AS "new7d",
      COUNT(*) FILTER (WHERE u."emailVerified")::int AS verified
      FROM "user" u LEFT JOIN account_bans b ON b.user_id = u.id`),
    database.query(`SELECT (SELECT COUNT(*)::int FROM conversations) AS conversations,
      (SELECT COUNT(*)::int FROM messages) AS messages,
      (SELECT COUNT(*)::int FROM conversations WHERE updated_at >= now() - interval '24 hours') AS "active24h"`),
    database.query(`SELECT status, COUNT(*)::int AS count FROM jobs GROUP BY status`),
    database.query(`SELECT status, COUNT(*)::int AS count FROM guest_jobs WHERE expires_at > now() GROUP BY status`).catch(() => ({ rows: [] })),
    database.query(`SELECT COUNT(*)::int AS pending FROM approval_requests WHERE status = 'pending'`).catch(() => ({ rows: [{ pending: 0 }] })),
    database.query(`SELECT status, COUNT(*)::int AS count FROM ad_campaigns GROUP BY status`).catch(() => ({ rows: [] })),
    database.query(`SELECT j.id, j.status, j.attempts, j.created_at AS "createdAt", j.updated_at AS "updatedAt",
        LEFT(COALESCE(j.input->>'message', 'Biz task'), 180) AS title,
        LEFT(COALESCE(j.progress->>'message', ''), 180) AS progress,
        LEFT(COALESCE(j.error->>'message', ''), 180) AS error,
        u.name AS "userName", u.email AS "userEmail"
      FROM jobs j JOIN "user" u ON u.id = j.user_id
      ORDER BY j.updated_at DESC LIMIT 12`),
    database.query(`SELECT u.name, u.email, u."createdAt" AS "createdAt", (b.user_id IS NOT NULL) AS banned
      FROM "user" u LEFT JOIN account_bans b ON b.user_id = u.id
      ORDER BY u."createdAt" DESC LIMIT 5`),
  ])
  const jobCounts = countMap(jobs.rows)
  return {
    generatedAt: new Date().toISOString(),
    users: users.rows[0] || { total: 0, banned: 0, new7d: 0, verified: 0 },
    chats: chats.rows[0] || { conversations: 0, messages: 0, active24h: 0 },
    jobs: {
      ...jobCounts,
      active: Number(jobCounts.queued || 0) + Number(jobCounts.running || 0) + Number(jobCounts.waiting_approval || 0),
      total: Object.values(jobCounts).reduce((sum, value) => sum + value, 0),
    },
    guestJobs: countMap(guestJobs.rows),
    approvals: { pending: Number(approvals.rows[0]?.pending || 0) },
    campaigns: countMap(campaigns.rows),
    recentJobs: recentJobs.rows,
    recentUsers: recentUsers.rows,
  }
}

export async function cancelAdminJob({ database, jobId }) {
  const { rows } = await database.query(
    `UPDATE jobs
        SET status = CASE WHEN status = 'running' THEN status ELSE 'cancelled' END,
            cancel_requested_at = COALESCE(cancel_requested_at, now()),
            completed_at = CASE WHEN status = 'running' THEN completed_at ELSE COALESCE(completed_at, now()) END,
            progress = progress || '{"stage":"cancelling","message":"Stopped by supreme admin."}'::jsonb,
            updated_at = now()
      WHERE id = $1 AND status IN ('queued', 'running', 'waiting_approval')
      RETURNING id, status, cancel_requested_at AS "cancelRequestedAt"`,
    [jobId],
  )
  if (rows[0]) return { ok: true, job: rows[0] }
  const existing = await database.query('SELECT id, status FROM jobs WHERE id = $1', [jobId])
  if (!existing.rows[0]) return { ok: false, status: 404, code: 'job_not_found', error: 'Task was not found.' }
  return { ok: true, job: existing.rows[0], alreadyFinished: true }
}

export async function deleteAdminConversation({ database, conversationId }) {
  const { rows } = await database.query(
    'DELETE FROM conversations WHERE id = $1 RETURNING id, user_id AS "userId", title',
    [conversationId],
  )
  if (!rows[0]) return { ok: false, status: 404, code: 'conversation_not_found', error: 'Chat was not found.' }
  return { ok: true, conversation: rows[0] }
}
