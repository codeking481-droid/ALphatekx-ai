import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

const memoryDuplicates = new Map()
const DUPLICATE_WINDOW_MS = 5 * 60_000

export function calendarCreateFingerprint({ title, start, attendees }) {
  return createHash('sha256')
    .update(JSON.stringify({
      title: String(title || '').trim().replace(/\s+/g, ' ').toLowerCase(),
      start: new Date(start).toISOString(),
      attendees: (Array.isArray(attendees) ? attendees : [])
        .map((email) => String(email).trim().toLowerCase())
        .sort(),
    }))
    .digest('hex')
}

export async function blockRecentCalendarDuplicate({
  userId,
  title,
  start,
  attendees = [],
  now = new Date(),
  database = pool,
} = {}) {
  const fingerprint = calendarCreateFingerprint({ title, start, attendees })
  const cutoff = new Date(now.getTime() - DUPLICATE_WINDOW_MS)
  if (database?.query) {
    await database.query(
      `DELETE FROM calendar_create_duplicates WHERE created_at < $1`,
      [cutoff],
    )
    const claimed = await database.query(
      `INSERT INTO calendar_create_duplicates (user_id, fingerprint, created_at, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (user_id, fingerprint) DO UPDATE
         SET created_at = EXCLUDED.created_at, status = 'pending'
         WHERE calendar_create_duplicates.created_at < $4
       RETURNING status`,
      [userId, fingerprint, now, cutoff],
    )
    if (claimed.rows[0]) return { duplicate: false, fingerprint }
    const { rows } = await database.query(
      `SELECT status FROM calendar_create_duplicates
       WHERE user_id = $1 AND fingerprint = $2`,
      [userId, fingerprint],
    )
    return rows[0]
      ? { duplicate: true, status: rows[0].status, fingerprint }
      : { duplicate: false, fingerprint }
  }

  const key = `${userId}:${fingerprint}`
  const previous = memoryDuplicates.get(key)
  if (previous && previous.createdAt >= cutoff) {
    return { duplicate: true, status: previous.status, fingerprint }
  }
  memoryDuplicates.set(key, { createdAt: now, status: 'pending' })
  return { duplicate: false, fingerprint }
}

export async function recordCalendarCreate({ userId, fingerprint, database = pool, now = new Date() }) {
  if (!fingerprint) return
  if (database?.query) {
    await database.query(
      `INSERT INTO calendar_create_duplicates (user_id, fingerprint, created_at, status)
       VALUES ($1, $2, $3, 'completed')
       ON CONFLICT (user_id, fingerprint) DO UPDATE
         SET created_at = EXCLUDED.created_at, status = 'completed'`,
      [userId, fingerprint, now],
    )
  } else {
    memoryDuplicates.set(`${userId}:${fingerprint}`, { createdAt: now, status: 'completed' })
  }
}
