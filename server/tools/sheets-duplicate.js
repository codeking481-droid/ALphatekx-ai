import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

const memoryDuplicates = new Map()
const DUPLICATE_WINDOW_MS = 5 * 60_000

export function sheetsWriteFingerprint({ spreadsheetId, range, values }) {
  return createHash('sha256')
    .update(JSON.stringify({
      spreadsheetId: String(spreadsheetId || '').trim(),
      range: String(range || '').trim(),
      values,
    }))
    .digest('hex')
}

export async function blockRecentSheetsDuplicate({
  userId,
  spreadsheetId,
  range,
  values,
  now = new Date(),
  database = pool,
} = {}) {
  const fingerprint = sheetsWriteFingerprint({ spreadsheetId, range, values })
  const cutoff = new Date(now.getTime() - DUPLICATE_WINDOW_MS)
  if (database?.query) {
    await database.query(
      `DELETE FROM sheets_write_duplicates WHERE written_at < $1`,
      [cutoff],
    )
    const claimed = await database.query(
      `INSERT INTO sheets_write_duplicates (user_id, fingerprint, written_at, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (user_id, fingerprint) DO UPDATE
         SET written_at = EXCLUDED.written_at, status = 'pending'
         WHERE sheets_write_duplicates.written_at < $4
       RETURNING status`,
      [userId, fingerprint, now, cutoff],
    )
    if (claimed.rows[0]) return { duplicate: false, fingerprint }
    const { rows } = await database.query(
      `SELECT status FROM sheets_write_duplicates
       WHERE user_id = $1 AND fingerprint = $2`,
      [userId, fingerprint],
    )
    if (rows[0]) {
      return { duplicate: true, status: rows[0].status, fingerprint }
    }
    return { duplicate: false, fingerprint }
  }
  const key = `${userId}:${fingerprint}`
  const previous = memoryDuplicates.get(key)
  if (previous && previous.writtenAt >= cutoff) {
    return { duplicate: true, status: previous.status, fingerprint }
  }
  memoryDuplicates.set(key, { writtenAt: now, status: 'pending' })
  return { duplicate: false, fingerprint }
}

export async function recordSheetsWrite({ userId, fingerprint, database = pool, now = new Date() }) {
  if (!fingerprint) return
  if (database?.query) {
    await database.query(
      `INSERT INTO sheets_write_duplicates (user_id, fingerprint, written_at, status)
       VALUES ($1, $2, $3, 'completed')
       ON CONFLICT (user_id, fingerprint) DO UPDATE
         SET written_at = EXCLUDED.written_at, status = 'completed'`,
      [userId, fingerprint, now],
    )
  } else {
    memoryDuplicates.set(`${userId}:${fingerprint}`, { writtenAt: now, status: 'completed' })
  }
}
