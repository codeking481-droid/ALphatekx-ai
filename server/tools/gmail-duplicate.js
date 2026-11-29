import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

const memoryDuplicates = new Map()

export function gmailSendFingerprint({ to, subject, body }) {
  return createHash('sha256')
    .update(JSON.stringify({
      to: String(to || '').trim().toLowerCase(),
      subject: String(subject || '').trim().replace(/\s+/g, ' '),
      body: String(body || '').trim().replace(/\s+/g, ' '),
    }))
    .digest('hex')
}

export async function blockRecentGmailDuplicate({
  userId,
  to,
  subject,
  body,
  now = new Date(),
  database = pool,
} = {}) {
  const fingerprint = gmailSendFingerprint({ to, subject, body })
  if (database?.query) {
    const cutoff = new Date(now.getTime() - 5 * 60_000)
    await database.query(
      `DELETE FROM gmail_sent_duplicates
       WHERE sent_at < $1`,
      [cutoff],
    )
    const { rows } = await database.query(
      `SELECT sent_at FROM gmail_sent_duplicates
       WHERE user_id=$1 AND fingerprint=$2`,
      [userId, fingerprint],
    )
    if (rows[0]) {
      const sentAt = new Date(rows[0].sent_at)
      if (sentAt >= cutoff) return { duplicate: true, fingerprint }
    }
    return { duplicate: false, fingerprint }
  }
  const key = `${userId}:${fingerprint}`
  const previous = memoryDuplicates.get(key)
  if (previous && previous >= new Date(now.getTime() - 5 * 60_000)) {
    return { duplicate: true, fingerprint }
  }
  memoryDuplicates.set(key, now)
  return { duplicate: false, fingerprint }
}

export async function recordGmailSend({ userId, fingerprint, database = pool, now = new Date() }) {
  if (!fingerprint) return
  if (database?.query) {
    await database.query(
      `INSERT INTO gmail_sent_duplicates (user_id, fingerprint, sent_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (user_id, fingerprint) DO UPDATE SET sent_at=EXCLUDED.sent_at`,
      [userId, fingerprint, now],
    )
  } else {
    memoryDuplicates.set(`${userId}:${fingerprint}`, now)
  }
}
