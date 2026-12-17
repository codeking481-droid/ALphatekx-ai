import test from 'node:test'
import assert from 'node:assert/strict'
import { bootstrapClaimState, claimFirstAdmin } from './admin-bootstrap.js'
import { isAdminUser } from './account.js'

const SECRET = 'x'.repeat(40)
const verified = { id: 'user-1', email: 'owner@example.com', emailVerified: true }

function fakeDb({ grantRows = [{ user_id: 'user-1', created_at: new Date() }] } = {}) {
  const queries = []
  return {
    queries,
    query: async (sql, params) => {
      queries.push({ sql, params })
      if (sql.includes('INSERT INTO admin_grants')) return { rows: grantRows }
      return { rows: [] }
    },
  }
}
function fakeAudit() {
  const entries = []
  return { entries, log: async (entry) => { entries.push(entry) } }
}

test('no default admin: bare role grants nothing, env email and grant do', () => {
  assert.equal(isAdminUser({ ...verified, role: 'admin' }, {}), true) // grandfathered while ADMIN_EMAILS empty (no owner lockout)
  assert.equal(isAdminUser({ ...verified, role: 'admin' }, { ADMIN_EMAILS: 'someone@example.com' }), false) // strict once configured
  assert.equal(isAdminUser(verified, { ADMIN_EMAILS: 'Owner@Example.com' }), true)
  assert.equal(isAdminUser({ ...verified, hasAdminGrant: true }, {}), true)
  assert.equal(isAdminUser({ ...verified, emailVerified: false, hasAdminGrant: true }, {}), false)
  assert.equal(isAdminUser(null, { ADMIN_EMAILS: 'owner@example.com' }), false)
})

test('claim is disabled without an env secret, with a short secret, or when ADMIN_EMAILS is set', async () => {
  assert.deepEqual(bootstrapClaimState({}), { enabled: false, reason: 'no_env_secret' })
  assert.equal(bootstrapClaimState({ ADMIN_BOOTSTRAP_SECRET: 'short' }).enabled, false)
  assert.equal(bootstrapClaimState({ ADMIN_BOOTSTRAP_SECRET: SECRET, ADMIN_EMAILS: 'a@b.c' }).enabled, false)
  const audit = fakeAudit()
  const result = await claimFirstAdmin({ user: verified, secret: SECRET, database: fakeDb(), env: {}, auditLog: audit.log })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'admin_claim_disabled')
  assert.equal(audit.entries[0].details.outcome, 'disabled')
})

test('unverified user and wrong secret are refused and audit-logged without the secret', async () => {
  const audit = fakeAudit()
  const env = { ADMIN_BOOTSTRAP_SECRET: SECRET }
  const unverified = await claimFirstAdmin({
    user: { ...verified, emailVerified: false }, secret: SECRET, database: fakeDb(), env, auditLog: audit.log,
  })
  assert.equal(unverified.code, 'email_verification_required')
  const wrong = await claimFirstAdmin({ user: verified, secret: 'wrong-secret-value', database: fakeDb(), env, auditLog: audit.log })
  assert.equal(wrong.code, 'admin_claim_refused')
  assert.equal(JSON.stringify(audit.entries).includes(SECRET), false)
  assert.equal(JSON.stringify(audit.entries).includes('wrong-secret-value'), false)
})

test('correct secret grants first admin once; second claim is closed', async () => {
  const audit = fakeAudit()
  const env = { ADMIN_BOOTSTRAP_SECRET: SECRET }
  const granted = await claimFirstAdmin({ user: verified, secret: SECRET, database: fakeDb(), env, auditLog: audit.log })
  assert.equal(granted.ok, true)
  assert.equal(granted.status, 201)
  const closed = await claimFirstAdmin({
    user: { id: 'user-2', email: 'two@example.com', emailVerified: true },
    secret: SECRET,
    database: fakeDb({ grantRows: [] }),
    env,
    auditLog: audit.log,
  })
  assert.equal(closed.ok, false)
  assert.equal(closed.code, 'admin_already_exists')
  assert.deepEqual(audit.entries.map((entry) => entry.details.outcome), ['granted', 'refused_admin_exists'])
})

test('audit failure revokes the grant instead of keeping an unaudited admin', async () => {
  const database = fakeDb()
  const result = await claimFirstAdmin({
    user: verified,
    secret: SECRET,
    database,
    env: { ADMIN_BOOTSTRAP_SECRET: SECRET },
    auditLog: async () => { throw new Error('audit down') },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'admin_claim_audit_failed')
  assert.ok(database.queries.some(({ sql }) => sql.includes('SET revoked_at')))
})
