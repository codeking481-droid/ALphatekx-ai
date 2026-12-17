import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  getWebPushConfiguration,
  hasWebPushSubscription,
  notifyJobPush,
  removeWebPushSubscription,
  saveWebPushSubscription,
  sendUserPushNotification,
  validatePushSubscription,
} from './web-push.js'
import { encryptCredential, decryptCredential } from '../integrations/credential-vault.js'
import { config } from '../config.js'

const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/subscription-token',
  keys: { p256dh: 'AQIDBA', auth: 'AQID' },
}

test('push subscriptions accept supported HTTPS push services and reject untrusted endpoints', () => {
  assert.equal(validatePushSubscription(subscription), true)
  assert.equal(validatePushSubscription({
    ...subscription,
    endpoint: 'http://fcm.googleapis.com/fcm/send/subscription-token',
  }), false)
  assert.equal(validatePushSubscription({
    ...subscription,
    endpoint: 'https://127.0.0.1/admin',
  }), false)
  assert.equal(validatePushSubscription({
    ...subscription,
    endpoint: 'https://fcm.googleapis.com/fcm/send/token?url=https://example.com',
  }), false)
})

test('subscription storage encrypts endpoint and keys and only deletes for its owner', async () => {
  const previous = config.webPush
  config.webPush = { publicKey: 'public', privateKey: 'private', subject: 'mailto:admin@example.com' }
  const calls = []
  const database = {
    async query(sql, values) {
      calls.push({ sql, values })
      if (sql.includes('DELETE FROM')) return { rowCount: values[1] === 'owner-1' ? 1 : 0 }
      if (sql.includes('SELECT EXISTS')) return { rows: [{ subscribed: true }] }
      return { rowCount: 1, rows: [] }
    },
  }
  try {
    assert.deepEqual(await saveWebPushSubscription({ userId: 'owner-1', subscription, database }), { subscribed: true })
    const insert = calls[0]
    assert.match(insert.sql, /ON CONFLICT \(endpoint_hash\) DO UPDATE/)
    assert.notEqual(insert.values[0], subscription.endpoint)
    assert.equal(Buffer.isBuffer(insert.values[2]), true)
    assert.equal(insert.values[2].includes(Buffer.from(subscription.endpoint)), false)
    assert.deepEqual(
      JSON.parse(decryptCredential({ value: insert.values[2], version: insert.values[3] })),
      subscription,
    )
    assert.equal(await hasWebPushSubscription({ userId: 'owner-1', database }), true)
    assert.deepEqual(
      await removeWebPushSubscription({ userId: 'owner-1', endpoint: subscription.endpoint, database }),
      { removed: true },
    )
    assert.deepEqual(
      await removeWebPushSubscription({ userId: 'owner-2', endpoint: subscription.endpoint, database }),
      { removed: false },
    )
  } finally {
    config.webPush = previous
  }
})

test('push send uses encrypted subscriptions and removes expired endpoints', async () => {
  const endpointHash = createHash('sha256').update(subscription.endpoint).digest('hex')
  const encrypted = encryptCredential(JSON.stringify(subscription))
  const calls = []
  const client = {
    setVapidDetails: (...args) => calls.push({ type: 'vapid', args }),
    async sendNotification(value, payload, options) {
      calls.push({ type: 'send', value, payload: JSON.parse(payload), options })
      throw Object.assign(new Error('Subscription expired'), { statusCode: 410 })
    },
  }
  const database = {
    async query(sql, values) {
      calls.push({ type: 'query', sql, values })
      if (sql.includes('SELECT endpoint_hash')) {
        return { rows: [{
          endpoint_hash: endpointHash,
          encrypted_subscription: encrypted.value,
          credential_key_version: encrypted.version,
        }] }
      }
      return { rowCount: 1, rows: [] }
    },
  }

  const result = await sendUserPushNotification({
    userId: 'user-1',
    notification: { title: 'Biz finished', body: 'Open Biz', jobId: 'job-42', url: '/c/123' },
    database,
    client,
    vapid: { publicKey: 'public', privateKey: 'private', subject: 'mailto:admin@example.com' },
  })

  assert.deepEqual(result, { configured: true, sent: 0, removed: 1, failed: 0 })
  assert.deepEqual(calls.find(({ type }) => type === 'vapid').args, [
    'mailto:admin@example.com',
    'public',
    'private',
  ])
  assert.equal(calls.find(({ type }) => type === 'send').options.TTL, 3600)
  assert.ok(calls.some(({ sql }) => sql?.startsWith('DELETE FROM web_push_subscriptions')))
})

test('job notifications go through the budget: routine batches, approval interrupts', async () => {
  const dispatches = []
  const dispatch = async (request) => {
    dispatches.push(request)
    return { action: request.klass === 'interrupt' ? 'push' : 'digest', sent: 0, removed: 0, failed: 0 }
  }
  const makeDb = (status) => ({
    async query(sql, values) {
      assert.match(sql, /FROM jobs/)
      assert.deepEqual(values, ['job-1', 'user-1'])
      return {
        rows: [{
          status,
          conversation_id: 'a0b1c2d3-e4f5-6789-abcd-ef0123456789',
          timezone: 'Africa/Lagos',
        }],
      }
    },
  })
  const completed = await notifyJobPush({
    userId: 'user-1', jobId: 'job-1', database: makeDb('completed'), dispatch,
  })
  assert.equal(completed.action, 'digest')
  assert.equal(dispatches[0].klass, 'digest')
  assert.equal(dispatches[0].urgent, false)
  assert.equal(dispatches[0].dedupeKey, 'job:job-1:completed')
  assert.equal(dispatches[0].url, '/c/a0b1c2d3-e4f5-6789-abcd-ef0123456789')
  assert.equal(dispatches[0].timezone, 'Africa/Lagos')
  assert.doesNotMatch(dispatches[0].body, /private|result contents/i)

  const approval = await notifyJobPush({
    userId: 'user-1', jobId: 'job-1', database: makeDb('waiting_approval'), dispatch,
  })
  assert.equal(approval.action, 'push')
  assert.equal(dispatches[1].klass, 'interrupt')
  assert.equal(dispatches[1].urgent, true)

  const cancelled = await notifyJobPush({
    userId: 'user-1', jobId: 'job-1', database: makeDb('cancelled'), dispatch,
  })
  assert.equal(dispatches[2].klass, 'silent')
  assert.equal(cancelled.action, 'digest') // fake dispatch echoes non-interrupt as digest
})

test('push configuration does not expose a public key until a complete VAPID pair is configured', () => {
  const previous = config.webPush
  config.webPush = { publicKey: 'public', privateKey: '', subject: 'mailto:admin@example.com' }
  try {
    assert.deepEqual(getWebPushConfiguration(), { configured: false })
  } finally {
    config.webPush = previous
  }
})
