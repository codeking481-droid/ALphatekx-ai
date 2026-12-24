import test from 'node:test'
import assert from 'node:assert/strict'
import { banUser, unbanUser } from './admin-users.js'

function db(users) {
  const calls = []
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params })
      if (sql.includes('FROM "user" u')) return { rows: users.filter((u) => u.id === params[0]) }
      return { rows: [] }
    },
  }
}
const admin = { id: 'owner', email: 'owner@example.com', emailVerified: true }
const user = { id: 'u1', name: 'User', email: 'u@example.com', emailVerified: true, role: 'user', createdAt: new Date(), hasAdminGrant: false, bannedAt: null, banReason: null }

test('supreme admin can ban a normal user and queued work is cancelled', async () => {
  const database = db([user])
  const result = await banUser({ database, admin, userId: 'u1', reason: 'Abuse' })
  assert.equal(result.ok, true)
  assert.ok(database.calls.some((c) => c.sql.includes('INSERT INTO account_bans')))
  assert.ok(database.calls.some((c) => c.sql.includes("UPDATE jobs")))
})

test('admin cannot ban self or another admin', async () => {
  assert.equal((await banUser({ database: db([user]), admin, userId: 'owner' })).code, 'cannot_ban_self')
  const otherAdmin = { ...user, id: 'a2', email: 'alphatekxcompany@gmail.com' }
  assert.equal((await banUser({ database: db([otherAdmin]), admin, userId: 'a2' })).code, 'cannot_ban_admin')
})

test('unban removes the ban row', async () => {
  const database = db([{ ...user, bannedAt: new Date(), banReason: 'Abuse' }])
  const result = await unbanUser({ database, userId: 'u1' })
  assert.equal(result.ok, true)
  assert.ok(database.calls.some((c) => c.sql.includes('DELETE FROM account_bans')))
})
