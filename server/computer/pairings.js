import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { config } from '../config.js'

const PAIRING_TTL_MINUTES = 5
const TOKEN_PREFIX = 'biz-computer-pair-v1'

export async function createComputerPairing({
  userId,
  database = pool,
  secret = config.authSecret,
  makeCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0'),
}) {
  const id = randomUUID()
  const agentId = randomUUID()
  const code = makeCode()
  if (!/^\d{6}$/.test(code)) throw new TypeError('Computer pairing code must contain six digits.')
  const token = derivePairingToken({ id, code, secret })
  await database.query(
    `UPDATE computer_agent_pairings SET status = 'expired'
     WHERE user_id = $1 AND status IN ('pending', 'authorized')`,
    [userId],
  )
  const { rows } = await database.query(
    `INSERT INTO computer_agent_pairings
       (id, user_id, agent_id, code_hash, token_hash, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', now() + ($6 * interval '1 minute'))
     RETURNING expires_at`,
    [id, userId, agentId, hash(code), hash(token), PAIRING_TTL_MINUTES],
  )
  return {
    id,
    agent_id: agentId,
    code,
    token,
    status: 'pending',
    expires_at: rows[0].expires_at,
  }
}

export async function authorizeComputerPairing({
  code,
  laptopName = 'Laptop',
  database = pool,
  secret = config.authSecret,
}) {
  const normalizedCode = validateCode(code)
  const codeHash = hash(normalizedCode)
  const name = normalizeLaptopName(laptopName)
  const { rows } = await database.query(
    `UPDATE computer_agent_pairings
     SET status = 'authorized', laptop_name = $2
     WHERE code_hash = $1 AND status = 'pending' AND expires_at > now()
     RETURNING id, agent_id, status, laptop_name, token_hash`,
    [codeHash, name],
  )
  if (rows[0]) return authorizedPairingResponse(rows[0], normalizedCode, secret)

  const existing = await database.query(
    `SELECT id, agent_id, status, laptop_name, token_hash, expires_at
     FROM computer_agent_pairings WHERE code_hash = $1
     ORDER BY created_at DESC LIMIT 1`,
    [codeHash],
  )
  const pairing = existing.rows[0]
  if (pairing?.status === 'authorized' && new Date(pairing.expires_at) > new Date()) {
    return authorizedPairingResponse(pairing, normalizedCode, secret)
  }
  if (pairing?.status === 'paired') {
    return { status: pairing.status, laptop_name: pairing.laptop_name }
  }

  function authorizedPairingResponse(pairing, code, secret) {
    const token = derivePairingToken({ id: pairing.id, code, secret })
    if (hash(token) !== pairing.token_hash) {
      throw Object.assign(new Error('The pairing could not be verified. Create a new code in Biz Settings.'), {
        status: 409,
      })
    }
    return {
      pairing_id: pairing.id,
      agent_id: pairing.agent_id,
      status: pairing.status,
      laptop_name: pairing.laptop_name,
      token,
    }
  }
  throw Object.assign(new Error('This pairing code is invalid or has expired. Create a new code in Biz Settings.'), {
    status: 410,
  })
}

export async function claimComputerPairing({
  code,
  laptopName = 'Laptop',
  database = pool,
  secret = config.authSecret,
}) {
  const normalizedCode = validateCode(code)
  const codeHash = hash(normalizedCode)
  const name = normalizeLaptopName(laptopName)
  let { rows } = await database.query(
    `UPDATE computer_agent_pairings
     SET status = 'paired', laptop_name = $2, last_seen_at = now()
     WHERE code_hash = $1 AND status = 'authorized' AND expires_at > now()
     RETURNING id, agent_id, token_hash, laptop_name`,
    [codeHash, name],
  )
  if (!rows[0]) {
    const existing = await database.query(
      `SELECT id, agent_id, token_hash, laptop_name, status, expires_at
       FROM computer_agent_pairings WHERE code_hash = $1
       ORDER BY created_at DESC LIMIT 1`,
      [codeHash],
    )
    const pairing = existing.rows[0]
    if (pairing?.status === 'paired' && new Date(pairing.expires_at) > new Date()) {
      rows = [pairing]
    }
  }
  const pairing = rows[0]
  if (!pairing) {
    throw Object.assign(new Error('Approve this laptop from the Biz pairing page first, then retry the command.'), {
      status: 409,
    })
  }
  const token = derivePairingToken({ id: pairing.id, code: normalizedCode, secret })
  if (hash(token) !== pairing.token_hash) {
    throw Object.assign(new Error('The pairing could not be verified. Create a new code in Biz Settings.'), {
      status: 409,
    })
  }
  return {
    pairing_id: pairing.id,
    agent_id: pairing.agent_id,
    laptop_name: pairing.laptop_name,
    token,
  }
}

export async function getComputerPairing({ userId, pairingId, database = pool }) {
  const { rows } = await database.query(
    `SELECT p.id, p.agent_id,
            CASE WHEN p.status IN ('pending', 'authorized') AND p.expires_at <= now()
              THEN 'expired' ELSE p.status END AS status,
            p.laptop_name, p.expires_at, p.last_seen_at,
            EXISTS (
              SELECT 1 FROM computer_agent_sessions s
              WHERE s.user_id = p.user_id AND s.agent_id = p.agent_id
                AND s.last_seen_at > now() - interval '20 seconds'
            ) AS connected
     FROM computer_agent_pairings p
     WHERE p.id = $1 AND p.user_id = $2`,
    [pairingId, userId],
  )
  return rows[0] || null
}

export async function revokeComputerPairing({ userId, pairingId, database = pool }) {
  const { rows } = await database.query(
    `UPDATE computer_agent_pairings SET status = 'revoked'
     WHERE id = $1 AND user_id = $2 AND status <> 'revoked'
     RETURNING agent_id`,
    [pairingId, userId],
  )
  if (!rows[0]) return false
  await database.query(
    'DELETE FROM computer_agent_sessions WHERE user_id = $1 AND agent_id = $2',
    [userId, rows[0].agent_id],
  )
  return true
}

function derivePairingToken({ id, code, secret }) {
  return createHmac('sha256', secret)
    .update(`${TOKEN_PREFIX}:${id}:${code}`)
    .digest('base64url')
}

function validateCode(code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw Object.assign(new Error('Pairing code must contain six digits.'), { status: 400 })
  }
  return code
}

function normalizeLaptopName(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Laptop'
  return name.trim().slice(0, 80)
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}
