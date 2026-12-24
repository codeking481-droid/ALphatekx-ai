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
  }
}

const USER_SELECT = `
  SELECT u.id, u.name, u.email, u."emailVerified" AS "emailVerified", u.role,
         u."createdAt" AS "createdAt",
         (g.user_id IS NOT NULL) AS "hasAdminGrant",
         b.banned_at AS "bannedAt", b.reason AS "banReason"
    FROM "user" u
    LEFT JOIN admin_grants g ON g.user_id = u.id AND g.revoked_at IS NULL
    LEFT JOIN account_bans b ON b.user_id = u.id`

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
