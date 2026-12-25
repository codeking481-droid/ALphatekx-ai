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

import { cancelAdminJob, deleteAdminConversation, getAdminOverview } from './admin-users.js'

test('admin overview returns counts and recent tasks without secrets', async () => {
  const database = { async query(sql) {
    if (sql.includes('FROM "user" u LEFT JOIN account_bans')) return { rows: [{ total: 3, banned: 1, new7d: 2, verified: 3 }] }
    if (sql.includes('FROM conversations) AS conversations')) return { rows: [{ conversations: 4, messages: 9, active24h: 2 }] }
    if (sql.includes('FROM jobs GROUP BY status')) return { rows: [{ status: 'running', count: 1 }, { status: 'completed', count: 5 }] }
    if (sql.includes('FROM jobs j JOIN')) return { rows: [{ id: 'j1', status: 'running', title: 'Build', userEmail: 'u@example.com' }] }
    if (sql.includes('ORDER BY u."createdAt" DESC LIMIT 5')) return { rows: [] }
    return { rows: [] }
  } }
  const overview = await getAdminOverview({ database })
  assert.equal(overview.users.total, 3)
  assert.equal(overview.jobs.active, 1)
  assert.equal(overview.recentJobs[0].title, 'Build')
  assert.doesNotMatch(JSON.stringify(overview), /token|password|secret/i)
})

test('admin can stop active job and delete a chat, finished job is honest', async () => {
  const calls = []
  const database = { async query(sql, params) {
    calls.push(sql)
    if (sql.includes('UPDATE jobs')) return { rows: params[0] === 'active' ? [{ id: 'active', status: 'cancelled' }] : [] }
    if (sql.includes('SELECT id, status FROM jobs')) return { rows: [{ id: params[0], status: 'completed' }] }
    if (sql.includes('DELETE FROM conversations')) return { rows: [{ id: params[0], userId: 'u1', title: 'Chat' }] }
    return { rows: [] }
  } }
  assert.equal((await cancelAdminJob({ database, jobId: 'active' })).ok, true)
  assert.equal((await cancelAdminJob({ database, jobId: 'done' })).alreadyFinished, true)
  assert.equal((await deleteAdminConversation({ database, conversationId: 'c1' })).ok, true)
})
