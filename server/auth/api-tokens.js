// Scoped API tokens (AgentZero external-API pattern, Biz-safe):
// biz_-prefixed, shown once, SHA-256 hash only stored, revocable,
// expiring, scope-checked. A token gets exactly the owner's Biz via
// the normal chat-job/approval/quota roads — nothing more.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { pool } from '../db/pool.js'

export const API_TOKEN_SCOPES = ['agent:message']

export function hashApiToken(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

export function generateApiToken() {
  return `biz_${randomBytes(32).toString('base64url')}`
}

function publicToken(row) {
  return {
    id: row.id,
    name: row.name,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    tokenSuffix: row.token_suffix,
    lastUsedAt: row.last_used_at || null,
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    createdAt: row.created_at || null,
  }
}

export async function createApiToken({ userId, name, scopes = ['agent:message'], expiresAt = null, database = pool }) {
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 100) : ''
  if (!cleanName) throw Object.assign(new Error('Give the API token a name.'), { status: 400 })
  const cleanScopes = [...new Set((Array.isArray(scopes) ? scopes : [])
    .filter((scope) => API_TOKEN_SCOPES.includes(scope)))]
  if (!cleanScopes.length) throw Object.assign(new Error('Choose at least one valid scope.'), { status: 400 })
  let expiry = null
  if (expiresAt) {
    expiry = new Date(expiresAt)
    if (!Number.isFinite(expiry.getTime()) || expiry <= new Date()) {
      throw Object.assign(new Error('The expiry must be a future date.'), { status: 400 })
    }
  }
  const token = generateApiToken()
  const { rows } = await database.query(
    `INSERT INTO api_tokens (user_id, name, token_hash, token_suffix, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id, name, scopes, token_suffix, last_used_at, expires_at, revoked_at, created_at`,
    [userId, cleanName, hashApiToken(token), token.slice(-4), JSON.stringify(cleanScopes), expiry],
  )
  // Plaintext returned exactly once; never stored or logged.
  return { ...publicToken(rows[0]), token }
}

export async function listApiTokens({ userId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, name, scopes, token_suffix, last_used_at, expires_at, revoked_at, created_at
     FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId],
  )
  return rows.map(publicToken)
}

export async function revokeApiToken({ userId, tokenId, database = pool }) {
  const { rows } = await database.query(
    `UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, now())
     WHERE id = $1 AND user_id = $2
     RETURNING id, name, scopes, token_suffix, last_used_at, expires_at, revoked_at, created_at`,
    [tokenId, userId],
  )
  return rows[0] ? publicToken(rows[0]) : null
}

export async function verifyApiToken({ token, scope = 'agent:message', database = pool, now = new Date() }) {
  if (typeof token !== 'string' || !token.startsWith('biz_') || token.length < 20) return null
  const hash = hashApiToken(token)
  const { rows } = await database.query(
    `SELECT id, user_id, name, scopes, token_hash, expires_at, revoked_at
     FROM api_tokens WHERE token_hash = $1`,
    [hash],
  )
  const row = rows[0]
  if (!row) return null
  const expected = Buffer.from(row.token_hash)
  const actual = Buffer.from(hash)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  if (row.revoked_at) return null
  if (row.expires_at && new Date(row.expires_at) <= now) return null
  const scopes = Array.isArray(row.scopes) ? row.scopes : []
  if (scope && !scopes.includes(scope)) return null
  await database.query(
    'UPDATE api_tokens SET last_used_at = now() WHERE id = $1',
    [row.id],
  ).catch(() => {})
  return { tokenId: row.id, userId: row.user_id, name: row.name, scopes }
}

export function createRequireApiToken(scope = 'agent:message', { database = pool, verify = verifyApiToken } = {}) {
  return async function requireApiToken(req, res, next) {
    try {
      const header = typeof req.headers?.authorization === 'string' ? req.headers.authorization : ''
      const match = /^Bearer\s+(.+)$/i.exec(header.trim())
      if (!match) {
        return res.status(401).json({ error: 'API token required.', code: 'api_token_required' })
      }
      const verified = await verify({ token: match[1].trim(), scope, database })
      if (!verified) {
        return res.status(401).json({ error: 'API token is invalid, expired, revoked, or missing the required scope.', code: 'api_token_invalid' })
      }
      req.user = { id: verified.userId }
      req.apiToken = verified
      next()
    } catch (error) {
      next(error)
    }
  }
}
