import { createHash, randomBytes } from 'node:crypto'

// Better Auth's OAuth proxy hands the finished Google profile back to
// the front door that started sign-in by putting the whole encrypted
// payload (profile + tokens) in the redirect Location URL. That header
// is several KB, which nginx rejects ("upstream sent too big header"
// -> Cloudflare 502) and which can also blow request-line limits on the
// way back in. Instead, stash the already-encrypted payload server
// side for a few minutes and pass only a short one-time code in the
// URL; the completion request swaps the code back for the payload
// before Better Auth sees it. The payload stays encrypted at rest and
// the code is stored only as a hash, single-use, short-lived.

export const HANDOFF_PREFIX = 'handoff:'
const HANDOFF_TTL_MS = 5 * 60_000

function hashCode(code) {
  return createHash('sha256').update(code).digest('hex')
}

export function createMemoryHandoffStore({ now = Date.now } = {}) {
  const entries = new Map()
  return {
    async put(payload) {
      const code = randomBytes(24).toString('base64url')
      entries.set(hashCode(code), { payload, expiresAt: now() + HANDOFF_TTL_MS })
      return code
    },
    async take(code) {
      const key = hashCode(String(code || ''))
      const entry = entries.get(key)
      entries.delete(key)
      if (!entry || entry.expiresAt <= now()) return null
      return entry.payload
    },
  }
}

export function createDbHandoffStore(pool) {
  return {
    async put(payload) {
      const code = randomBytes(24).toString('base64url')
      await pool.query('DELETE FROM oauth_proxy_handoffs WHERE expires_at <= now()')
      await pool.query(
        'INSERT INTO oauth_proxy_handoffs (code_hash, payload, expires_at) VALUES ($1, $2, now() + ($3 || \' milliseconds\')::interval)',
        [hashCode(code), payload, String(HANDOFF_TTL_MS)],
      )
      return code
    },
    async take(code) {
      const { rows } = await pool.query(
        'DELETE FROM oauth_proxy_handoffs WHERE code_hash = $1 AND expires_at > now() RETURNING payload',
        [hashCode(String(code || ''))],
      )
      return rows[0]?.payload || null
    },
  }
}

let defaultStore = null
export async function getDefaultHandoffStore() {
  if (!defaultStore) {
    const { pool } = await import('../db/pool.js')
    defaultStore = createDbHandoffStore(pool)
  }
  return defaultStore
}
