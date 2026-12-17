import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import { classifyJobNotification, dispatchNotification } from './dispatch.js'

const require = createRequire(import.meta.url)
const webPush = require('web-push')

const allowedPushHosts = [
  (hostname) => hostname === 'fcm.googleapis.com',
  (hostname) => hostname === 'push.apple.com' || hostname.endsWith('.push.apple.com'),
  (hostname) => hostname === 'push.services.mozilla.com' || hostname.endsWith('.push.services.mozilla.com'),
  (hostname) => hostname.endsWith('.notify.windows.com'),
]

export function getWebPushConfiguration() {
  const { publicKey, privateKey, subject } = config.webPush
  const configured = Boolean(publicKey && privateKey && subject)
  return {
    configured,
    ...(configured ? { publicKey } : {}),
  }
}

export function validatePushSubscription(subscription) {
  if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription) ||
    typeof subscription.endpoint !== 'string' || subscription.endpoint.length > 4096 ||
    !subscription.keys || typeof subscription.keys !== 'object' ||
    typeof subscription.keys.p256dh !== 'string' || typeof subscription.keys.auth !== 'string' ||
    subscription.keys.p256dh.length > 256 || subscription.keys.auth.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(subscription.keys.p256dh) ||
    !/^[A-Za-z0-9_-]+$/.test(subscription.keys.auth)) {
    return false
  }

  try {
    const url = new URL(subscription.endpoint)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      !url.search && !url.hash && allowedPushHosts.some((matches) => matches(url.hostname.toLowerCase()))
  } catch {
    return false
  }
}

export async function saveWebPushSubscription({ userId, subscription, database = pool }) {
  if (!getWebPushConfiguration().configured) {
    throw Object.assign(new Error('Web Push is not configured on the Biz server.'), { status: 503 })
  }
  if (!validatePushSubscription(subscription)) {
    throw Object.assign(new Error('The browser push subscription is invalid or uses an unsupported push service.'), { status: 400 })
  }

  const endpointHash = hashEndpoint(subscription.endpoint)
  const sealed = encryptCredential(JSON.stringify(subscription))
  await database.query(
    `INSERT INTO web_push_subscriptions (endpoint_hash, user_id, encrypted_subscription, credential_key_version)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint_hash) DO UPDATE SET user_id = EXCLUDED.user_id,
       encrypted_subscription = EXCLUDED.encrypted_subscription,
       credential_key_version = EXCLUDED.credential_key_version, updated_at = now()`,
    [endpointHash, userId, sealed.value, sealed.version],
  )
  return { subscribed: true }
}

export async function removeWebPushSubscription({ userId, endpoint, database = pool }) {
  if (typeof endpoint !== 'string' || endpoint.length > 4096) {
    throw Object.assign(new Error('The browser push endpoint is invalid.'), { status: 400 })
  }
  const { rowCount } = await database.query(
    'DELETE FROM web_push_subscriptions WHERE endpoint_hash = $1 AND user_id = $2',
    [hashEndpoint(endpoint), userId],
  )
  return { removed: rowCount > 0 }
}

export async function hasWebPushSubscription({ userId, database = pool }) {
  const { rows } = await database.query(
    'SELECT EXISTS (SELECT 1 FROM web_push_subscriptions WHERE user_id = $1) AS subscribed',
    [userId],
  )
  return rows[0]?.subscribed === true
}

export async function sendUserPushNotification({
  userId,
  notification,
  database = pool,
  client = webPush,
  vapid = config.webPush,
}) {
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) {
    return { configured: false, sent: 0, removed: 0, failed: 0 }
  }

  const { rows } = await database.query(
    `SELECT endpoint_hash, encrypted_subscription, credential_key_version
     FROM web_push_subscriptions WHERE user_id = $1`,
    [userId],
  )
  if (!rows.length) return { configured: true, sent: 0, removed: 0, failed: 0 }

  client.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey)
  const payload = JSON.stringify({
    title: String(notification.title || 'Biz update').slice(0, 80),
    body: String(notification.body || 'Open Biz to see the update.').slice(0, 180),
    url: safeNotificationUrl(notification.url),
    tag: `biz-job-${String(notification.jobId || 'update').slice(0, 80)}`,
  })
  const counts = { configured: true, sent: 0, removed: 0, failed: 0 }

  await Promise.all(rows.map(async (row) => {
    let subscription
    try {
      subscription = JSON.parse(decryptCredential({
        value: row.encrypted_subscription,
        version: row.credential_key_version,
      }))
      if (!validatePushSubscription(subscription) || hashEndpoint(subscription.endpoint) !== row.endpoint_hash) {
        counts.failed += 1
        return
      }
      await client.sendNotification(subscription, payload, { TTL: 60 * 60 })
      counts.sent += 1
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await database.query(
          'DELETE FROM web_push_subscriptions WHERE endpoint_hash = $1 AND user_id = $2',
          [row.endpoint_hash, userId],
        )
        counts.removed += 1
      } else {
        counts.failed += 1
      }
    }
  }))

  return counts
}

export async function notifyJobPush({
  userId,
  jobId,
  database = pool,
  send = sendUserPushNotification,
  dispatch = dispatchNotification,
  now = new Date(),
}) {
  const { rows } = await database.query(
    `SELECT status, conversation_id, input->>'timezone' AS timezone
     FROM jobs
     WHERE id = $1 AND user_id = $2
       AND status IN ('completed', 'failed', 'cancelled', 'waiting_approval')`,
    [jobId, userId],
  )
  const job = rows[0]
  if (!job) {
    return {
      configured: getWebPushConfiguration().configured,
      sent: 0, removed: 0, failed: 0, action: 'store_only',
    }
  }

  const notifications = {
    completed: { title: 'Biz finished a task', body: 'Your requested task is complete. Open Biz to see the result.' },
    failed: { title: 'Biz needs your attention', body: 'A task could not be completed. Open Biz to see what happened.' },
    cancelled: { title: 'Biz task cancelled', body: 'The task was cancelled. Open Biz for details.' },
    waiting_approval: { title: 'Biz needs your approval', body: 'An action is waiting for your approval in Approvals.' },
  }
  const conversationId = typeof job.conversation_id === 'string' &&
    /^[a-f0-9-]{36}$/i.test(job.conversation_id)
    ? job.conversation_id
    : null
  // Budget wiring: routine completions batch into the digest, approval /
  // failure interrupt immediately (approval is urgent, bypassing quiet
  // hours), cancellations stay quiet in-app. Dedupe is per job+status so
  // a worker retry cannot double-ping.
  const { klass, urgent } = classifyJobNotification(job.status)
  return dispatch({
    userId,
    klass,
    urgent,
    dedupeKey: `job:${jobId}:${job.status}`,
    ...notifications[job.status],
    url: conversationId ? `/c/${conversationId}` : '/',
    jobId,
    payload: { jobId, status: job.status },
    timezone: validTimezone(job.timezone) || 'UTC',
    now,
    database,
    sendPush: send,
  })
}

function validTimezone(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return null
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return value
  } catch {
    return null
  }
}

function hashEndpoint(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex')
}

function safeNotificationUrl(value) {
  return typeof value === 'string' && /^\/(?!\/)/.test(value) ? value : '/'
}
