import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createApiToken, createRequireApiToken, hashApiToken, listApiTokens,
  revokeApiToken, verifyApiToken,
} from './api-tokens.js'

function fakeDb() {
  const rows = []
  return {
    rows,
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO api_tokens')) {
        const row = {
          id: '11111111-1111-4111-8111-111111111111',
          user_id: params[0], name: params[1], token_hash: params[2],
          token_suffix: params[3], scopes: JSON.parse(params[4]),
          expires_at: params[5], revoked_at: null, last_used_at: null,
          created_at: new Date().toISOString(),
        }
        rows.push(row)
        return { rows: [row], rowCount: 1 }
      }
      if (sql.includes('WHERE token_hash')) {
        return { rows: rows.filter((row) => row.token_hash === params[0]) }
      }
      if (sql.startsWith('UPDATE api_tokens SET last_used_at')) return { rows: [], rowCount: 1 }
      if (sql.startsWith('UPDATE api_tokens SET revoked_at')) {
        const row = rows.find((item) => item.id === params[0] && item.user_id === params[1])
        if (row) row.revoked_at = row.revoked_at || new Date().toISOString()
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 }
      }
      if (sql.includes('FROM api_tokens WHERE user_id')) {
        return { rows: rows.filter((row) => row.user_id === params[0]) }
      }
      throw new Error(`unexpected sql: ${sql}`)
    },
  }
}

test('api tokens: shown once, hash-only stored, suffix listing', async () => {
  const database = fakeDb()
  const created = await createApiToken({ userId: 'u1', name: 'Agent Zero', database })
  assert.match(created.token, /^biz_/)
  assert.equal(database.rows[0].token_hash, hashApiToken(created.token))
  assert.notEqual(database.rows[0].token_hash, created.token)
  const listed = await listApiTokens({ userId: 'u1', database })
  assert.equal(listed[0].tokenSuffix, created.token.slice(-4))
  assert.equal('token' in listed[0], false)
  assert.equal('token_hash' in listed[0], false)
})

test('api tokens: verify scope, revoke and expiry reject', async () => {
  const database = fakeDb()
  const created = await createApiToken({ userId: 'u1', name: 'Agent', database })
  const verified = await verifyApiToken({ token: created.token, database })
  assert.equal(verified.userId, 'u1')
  assert.equal(await verifyApiToken({ token: created.token, scope: 'admin', database }), null)
  assert.equal(await verifyApiToken({ token: 'biz_wrongwrongwrongwrong', database }), null)
  await revokeApiToken({ userId: 'u1', tokenId: created.id, database })
  assert.equal(await verifyApiToken({ token: created.token, database }), null)
  const expiring = await createApiToken({
    userId: 'u1', name: 'Short', database,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  assert.equal(await verifyApiToken({
    token: expiring.token, database, now: new Date(Date.now() + 120_000),
  }), null)
})

test('requireApiToken: Bearer only, sets user/token', async () => {
  const database = fakeDb()
  const created = await createApiToken({ userId: 'u1', name: 'Agent', database })
  const middleware = createRequireApiToken('agent:message', { database })
  const run = (headers) => new Promise((resolve) => {
    const req = { headers }
    const res = {
      statusCode: null, body: null,
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body; resolve({ req, res: this }); return this },
    }
    middleware(req, res, () => resolve({ req, res }))
  })
  assert.equal((await run({})).res.statusCode, 401)
  const ok = await run({ authorization: `Bearer ${created.token}` })
  assert.equal(ok.req.user.id, 'u1')
  assert.equal(ok.req.apiToken.tokenId, created.id)
})
