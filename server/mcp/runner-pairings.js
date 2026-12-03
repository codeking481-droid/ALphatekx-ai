import { createHash, randomBytes, randomInt, timingSafeEqual, randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'

const CODE_TTL_MINUTES = 5
const RUNNER_TTL_DAYS = 365

export async function createMcpRunnerPairing({
  userId,
  database = pool,
  makeCode = () => String(randomInt(0, 100_000_000)).padStart(8, '0'),
}) {
  const code = makeCode()
  if (!/^\d{8}$/.test(code)) throw new TypeError('MCP runner pairing code must contain eight digits.')
  const id = randomUUID()
  await database.query(
    `UPDATE mcp_stdio_runner_pairings SET status = 'expired'
     WHERE user_id = $1 AND status = 'pending'`,
    [userId],
  )
  const result = await database.query(
    `INSERT INTO mcp_stdio_runner_pairings (id, user_id, code_hash, status, expires_at)
     VALUES ($1, $2, $3, 'pending', now() + ($4 * interval '1 minute'))
     RETURNING expires_at`,
    [id, userId, hash(code), CODE_TTL_MINUTES],
  )
  return {
    id,
    code,
    status: 'pending',
    expiresAt: result.rows[0].expires_at,
  }
}

export async function claimMcpRunnerPairing({
  code,
  runnerName = 'Laptop',
  database = pool,
  makeToken = () => randomBytes(32).toString('base64url'),
}) {
  if (typeof code !== 'string' || !/^\d{8}$/.test(code)) {
    throw Object.assign(new Error('MCP runner pairing code must contain eight digits.'), { status: 400 })
  }
  const name = typeof runnerName === 'string' && runnerName.trim()
    ? runnerName.trim().slice(0, 80)
    : 'Laptop'
  const token = makeToken()
  if (typeof token !== 'string' || token.length < 32 || token.length > 200) {
    throw new TypeError('MCP runner pairing token generator returned an invalid token.')
  }
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const candidate = await client.query(
      `SELECT id, user_id
       FROM mcp_stdio_runner_pairings
       WHERE code_hash = $1 AND status = 'pending' AND expires_at > now()
       FOR UPDATE`,
      [hash(code)],
    )
    const pending = candidate.rows[0]
    if (!pending) {
      throw Object.assign(new Error('MCP runner pairing code is invalid or expired. Create a new code in Settings.'), {
        status: 410,
      })
    }
    await client.query(
      `UPDATE mcp_stdio_runner_pairings SET status = 'revoked'
       WHERE user_id = $1 AND status = 'paired'`,
      [pending.user_id],
    )
    const claimed = await client.query(
      `UPDATE mcp_stdio_runner_pairings
       SET status = 'paired', token_hash = $2, runner_name = $3,
           expires_at = now() + ($4 * interval '1 day'), last_seen_at = now()
       WHERE id = $1 AND status = 'pending'
       RETURNING id, user_id, runner_name, expires_at`,
      [pending.id, hash(token), name, RUNNER_TTL_DAYS],
    )
    const pairing = claimed.rows[0]
    if (!pairing) throw new Error('MCP runner pairing could not be completed.')
    await client.query('COMMIT')
    return {
      pairingId: pairing.id,
      userId: pairing.user_id,
      token,
      runnerName: pairing.runner_name,
      expiresAt: pairing.expires_at,
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function authorizeMcpRunner({ pairingId, token, database = pool }) {
  if (typeof pairingId !== 'string' || !/^[a-f0-9-]{36}$/i.test(pairingId) ||
    typeof token !== 'string' || token.length < 32 || token.length > 200) return null
  const { rows } = await database.query(
    `SELECT id, user_id, token_hash, runner_name, expires_at
     FROM mcp_stdio_runner_pairings
     WHERE id = $1 AND status = 'paired' AND expires_at > now()`,
    [pairingId],
  )
  const pairing = rows[0]
  if (!pairing || !safeHashEquals(pairing.token_hash, hash(token))) return null
  await database.query(
    `UPDATE mcp_stdio_runner_pairings SET last_seen_at = now()
     WHERE id = $1 AND status = 'paired'`,
    [pairing.id],
  )
  return {
    pairingId: pairing.id,
    userId: pairing.user_id,
    runnerName: pairing.runner_name,
    expiresAt: pairing.expires_at,
  }
}

export async function getMcpRunnerPairing({ userId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id,
            CASE WHEN status IN ('pending', 'paired') AND expires_at <= now()
              THEN 'expired' ELSE status END AS status,
            runner_name, expires_at, last_seen_at
     FROM mcp_stdio_runner_pairings
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId],
  )
  const pairing = rows[0]
  if (!pairing) return { status: 'not_paired', connected: false }
  return {
    id: pairing.id,
    status: pairing.status,
    runnerName: pairing.runner_name,
    expiresAt: pairing.expires_at,
    lastSeenAt: pairing.last_seen_at,
  }
}

export async function revokeMcpRunnerPairing({ userId, pairingId, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE mcp_stdio_runner_pairings SET status = 'revoked'
     WHERE id = $1 AND user_id = $2 AND status <> 'revoked'`,
    [pairingId, userId],
  )
  return rowCount > 0
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function safeHashEquals(left, right) {
  if (typeof left !== 'string' || !/^[a-f0-9]{64}$/i.test(left)) return false
  const leftBuffer = Buffer.from(left, 'hex')
  const rightBuffer = Buffer.from(right, 'hex')
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}
