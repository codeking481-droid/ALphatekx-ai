import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { config } from '../config.js'
import { pool } from '../db/pool.js'
import { decryptLinkedInToken, encryptLinkedInToken, getLinkedInEncryptionKey } from './crypto.js'
import { createScheduleOccurrences } from '../intelligence/scheduling.js'

const LINKEDIN_AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization'
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken'
const LINKEDIN_USERINFO_URL = 'https://api.linkedin.com/v2/userinfo'
const LINKEDIN_API_ORIGIN = 'https://api.linkedin.com'
const LINKEDIN_SCOPES = ['openid', 'profile', 'email', 'w_member_social']

export function getLinkedInConfig(env = process.env) {
  return {
    clientId: env.LINKEDIN_CLIENT_ID?.trim(),
    clientSecret: env.LINKEDIN_CLIENT_SECRET?.trim(),
    redirectUri: env.LINKEDIN_REDIRECT_URI?.trim() || `${config.webOrigin}/api/linkedin/callback`,
    apiVersion: env.LINKEDIN_API_VERSION?.trim() || '202611',
    encryptionKey: env.LINKEDIN_TOKEN_ENCRYPTION_KEY,
  }
}

export function isLinkedInConfigured(env = process.env) {
  const settings = getLinkedInConfig(env)
  try {
    getLinkedInEncryptionKey(settings.encryptionKey)
    return Boolean(
      settings.clientId &&
      settings.clientSecret &&
      /^https:\/\/.+/.test(settings.redirectUri) &&
      /^\d{6}$/.test(settings.apiVersion),
    )
  } catch {
    return false
  }
}

export async function getLinkedInStatus({ userId, database = pool, env = process.env }) {
  const { rows } = await database.query(
    'SELECT name, expires_at FROM linkedin_connections WHERE user_id = $1',
    [userId],
  )
  return {
    configured: isLinkedInConfigured(env),
    connected: Boolean(rows[0]),
    name: rows[0]?.name || null,
    expiresAt: rows[0]?.expires_at || null,
  }
}

export async function beginLinkedInConnect({ userId, database = pool, env = process.env }) {
  const settings = requireLinkedInConfig(env)
  await database.query('DELETE FROM linkedin_oauth_states WHERE expires_at <= now()')
  const state = randomBytes(32).toString('base64url')
  const stateHash = createHash('sha256').update(state).digest('hex')
  await database.query(
    `INSERT INTO linkedin_oauth_states (state_hash, user_id, expires_at)
     VALUES ($1, $2, now() + interval '10 minutes')`,
    [stateHash, userId],
  )
  const authorization = new URL(LINKEDIN_AUTH_URL)
  authorization.search = new URLSearchParams({
    response_type: 'code',
    client_id: settings.clientId,
    redirect_uri: settings.redirectUri,
    state,
    scope: LINKEDIN_SCOPES.join(' '),
  }).toString()
  return authorization.toString()
}

export async function completeLinkedInConnect({
  userId,
  state,
  code,
  providerError,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const settings = requireLinkedInConfig(env)
  if (!state || typeof state !== 'string' || state.length > 200) {
    throw httpError('LinkedIn authorization state is missing or invalid.', 401)
  }
  const stateHash = createHash('sha256').update(state).digest('hex')
  const consumed = await database.query(
    `DELETE FROM linkedin_oauth_states
     WHERE state_hash = $1 AND user_id = $2 AND expires_at > now()
     RETURNING user_id`,
    [stateHash, userId],
  )
  if (!consumed.rowCount) throw httpError('LinkedIn authorization state expired or did not match this account.', 401)
  if (providerError) return { denied: true }
  if (!code || typeof code !== 'string' || code.length > 4096) {
    throw httpError('LinkedIn did not return an authorization code.', 400)
  }

  const tokenResponse = await fetchImpl(LINKEDIN_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: settings.redirectUri,
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
    }),
    signal: AbortSignal.timeout(20_000),
  })
  const token = await readLinkedInJson(tokenResponse, 'token exchange')
  if (typeof token.access_token !== 'string' || !token.access_token ||
    !Number.isFinite(token.expires_in) || token.expires_in <= 0) {
    throw httpError('LinkedIn returned an invalid access token response.', 502)
  }

  const profileResponse = await fetchImpl(LINKEDIN_USERINFO_URL, {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(20_000),
  })
  const profile = await readLinkedInJson(profileResponse, 'profile lookup')
  if (typeof profile.sub !== 'string' || !profile.sub || typeof profile.name !== 'string' || !profile.name.trim()) {
    throw httpError('LinkedIn returned an invalid profile response.', 502)
  }

  const encryptedToken = encryptLinkedInToken(JSON.stringify({
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === 'string' ? token.refresh_token : null,
    scope: typeof token.scope === 'string' ? token.scope : LINKEDIN_SCOPES.join(' '),
  }), settings.encryptionKey)
  const expiresAt = new Date(Date.now() + token.expires_in * 1000)
  await database.query(
    `INSERT INTO linkedin_connections (user_id, linkedin_id, name, token_encrypted, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET linkedin_id = EXCLUDED.linkedin_id, name = EXCLUDED.name,
       token_encrypted = EXCLUDED.token_encrypted, expires_at = EXCLUDED.expires_at, updated_at = now()`,
    [userId, profile.sub, profile.name.trim().slice(0, 200), encryptedToken, expiresAt],
  )
  return { denied: false }
}

export async function disconnectLinkedIn({ userId, database = pool }) {
  await database.query('DELETE FROM linkedin_connections WHERE user_id = $1', [userId])
}

export async function createLinkedInPost({
  userId,
  text,
  schedule = null,
  approved,
  approvalId,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const postText = validateText(text, 'Post text', 3000)
  const postSchedule = schedule === null ? null : validatePostSchedule(schedule)
  const payload = { text: postText, ...(postSchedule ? { schedule: postSchedule } : {}) }
  if (approved !== true) {
    return {
      preview: true,
      text: postText,
      approvalId: await createLinkedInApproval({
        userId,
        action: 'post',
        payload,
        database,
      }),
    }
  }
  await consumeLinkedInApproval({
    userId,
    action: 'post',
    payload,
    approvalId,
    database,
  })
  return publishLinkedInPost({ userId, text: postText, schedule: postSchedule, database, env, fetchImpl })
}

export async function publishLinkedInPost({ userId, text, schedule = null, executionId = null, database = pool, env = process.env, fetchImpl = fetch }) {
  const postText = validateText(text, 'Post text', 3000)
  if (schedule) return scheduleLinkedInPosts({ userId, text: postText, schedule, executionId, database, env })
  const { connection, token } = await getConnection({ userId, database, env })
  const response = await linkedinRequest({
    url: `${LINKEDIN_API_ORIGIN}/rest/posts`,
    method: 'POST',
    token: token.accessToken,
    apiVersion: getLinkedInConfig(env).apiVersion,
    body: {
      author: `urn:li:person:${connection.linkedin_id}`,
      commentary: postText,
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    },
    fetchImpl,
  })
  const postId = response.headers.get('x-restli-id')
  return {
    preview: false,
    posted: true,
    postId,
    postUrl: typeof postId === 'string' && postId.startsWith('urn:li:')
      ? `https://www.linkedin.com/feed/update/${encodeURI(postId)}/`
      : null,
  }
}

export async function scheduleLinkedInPosts({ userId, text, schedule, executionId = null, database = pool, env = process.env }) {
  const normalized = validatePostSchedule(schedule)
  const scheduledFor = normalized.mode === 'scheduled'
    ? [normalized.scheduledAt]
    : createScheduleOccurrences(normalized)
  const postTexts = normalized.mode === 'scheduled' || normalized.sameText
    ? scheduledFor.map(() => text)
    : normalized.texts
  const now = Date.now()
  if (scheduledFor.some((timestamp) => {
    const time = new Date(timestamp).getTime()
    return !Number.isFinite(time) || time < now + 60_000 || time > now + 366 * 24 * 60 * 60_000
  })) {
    throw httpError('Scheduled LinkedIn posts must be at least one minute and no more than one year in the future.', 400)
  }
  await getConnection({ userId, database, env })

  const batchId = randomUUID()
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const created = []
    for (let index = 0; index < scheduledFor.length; index += 1) {
      const { rows } = await client.query(
        `INSERT INTO scheduled_linkedin_posts
           (user_id, source_execution_id, batch_id, post_text, scheduled_for, timezone)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, scheduled_for`,
        [userId, executionId, batchId, validateText(postTexts[index], 'Post text', 3000), scheduledFor[index], normalized.timezone],
      )
      created.push(rows[0])
    }
    await client.query('COMMIT')
    return {
      preview: false,
      scheduled: true,
      batchId,
      count: created.length,
      scheduledPosts: created.map((post) => ({ id: post.id, scheduledFor: post.scheduled_for })),
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function listScheduledLinkedInPosts({ userId, database = pool, limit = 100 }) {
  const { rows } = await database.query(
    `SELECT id, batch_id, post_text, scheduled_for, timezone, status, post_id, error_message, attempts
     FROM scheduled_linkedin_posts
     WHERE user_id = $1
     ORDER BY scheduled_for ASC
     LIMIT $2`,
    [userId, Math.max(1, Math.min(200, limit))],
  )
  return rows.map((row) => ({
    id: row.id, batchId: row.batch_id, text: row.post_text,
    scheduledFor: row.scheduled_for, timezone: row.timezone,
    status: row.status, postId: row.post_id,
    error: row.error_message, attempts: row.attempts,
    cancellable: row.status === 'pending',
  }))
}

// Cancel one pending post, or a whole batch. Publishing/published
// posts are never silently cancelled — reported honestly.
export async function cancelScheduledLinkedInPosts({ userId, postId = null, batchId = null, database = pool }) {
  if (!postId && !batchId) throw httpError('Provide a scheduled post ID or batch ID to cancel.', 400)
  const { rows } = await database.query(
    `UPDATE scheduled_linkedin_posts
     SET status = 'cancelled', updated_at = now()
     WHERE user_id = $1 AND status = 'pending'
       AND ($2::uuid IS NULL OR id = $2)
       AND ($3::uuid IS NULL OR batch_id = $3)
     RETURNING id, batch_id, scheduled_for`,
    [userId, postId, batchId],
  )
  if (!rows.length) {
    throw httpError('No pending scheduled post matched — it may already be publishing, published, or cancelled. Nothing was changed.', 409)
  }
  return {
    cancelled: rows.length,
    posts: rows.map((row) => ({ id: row.id, batchId: row.batch_id, scheduledFor: row.scheduled_for })),
  }
}

export function validatePostSchedule(schedule) {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule) ||
    !['scheduled', 'recurring'].includes(schedule.mode) ||
    typeof schedule.timezone !== 'string' || schedule.timezone.length > 100) {
    throw httpError('The LinkedIn posting schedule is invalid.', 400)
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: schedule.timezone })
  } catch {
    throw httpError('The LinkedIn posting timezone is invalid.', 400)
  }
  if (typeof schedule.scheduledAt !== 'string' || !Number.isFinite(Date.parse(schedule.scheduledAt))) {
    throw httpError('A valid scheduled time is required.', 400)
  }
  const normalized = {
    mode: schedule.mode,
    scheduledAt: new Date(schedule.scheduledAt).toISOString(),
    timezone: schedule.timezone,
  }
  if (schedule.mode === 'scheduled') return normalized
  if (!Number.isInteger(schedule.count) || schedule.count < 2 || schedule.count > 30 ||
    !Number.isInteger(schedule.intervalMinutes) || schedule.intervalMinutes < 1440 ||
    schedule.intervalMinutes > 43_200 || schedule.intervalMinutes % 1440 !== 0 ||
    typeof schedule.sameText !== 'boolean') {
    throw httpError('The recurring LinkedIn schedule must specify 2-30 daily posts and a text reuse choice.', 400)
  }
  if (schedule.texts !== undefined && (!Array.isArray(schedule.texts) || schedule.texts.length !== schedule.count)) {
    throw httpError('Provide exactly one post text for each scheduled date.', 400)
  }
  if (!schedule.sameText && !Array.isArray(schedule.texts)) {
    throw httpError('Different scheduled posts require one text for each date.', 400)
  }
  const texts = schedule.texts?.map((value) => validateText(value, 'Post text', 3000))
  if (schedule.sameText === false && texts) {
    const uniqueTexts = new Set(texts.map((text) => text.trim().replace(/\s+/g, ' ').toLowerCase()))
    if (uniqueTexts.size !== schedule.count) {
      throw httpError(`${schedule.count} texts must all be different, you have duplicates`, 400)
    }
  }
  return {
    ...normalized,
    count: schedule.count,
    intervalMinutes: schedule.intervalMinutes,
    sameText: schedule.sameText,
    ...(texts ? { texts } : {}),
  }
}

export async function getLinkedInComments({
  userId,
  postId,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const postUrn = validateUrn(postId, /^(?:urn:li:(?:activity|share|ugcPost):)[A-Za-z0-9._:-]+$/, 'Post ID')
  const { token } = await getConnection({ userId, database, env })
  const response = await linkedinRequest({
    url: `${LINKEDIN_API_ORIGIN}/rest/socialActions/${encodeURIComponent(postUrn)}/comments`,
    token: token.accessToken,
    apiVersion: getLinkedInConfig(env).apiVersion,
    fetchImpl,
  })
  let data
  try {
    data = await response.json()
  } catch {
    throw httpError('LinkedIn returned an invalid comments response.', 502)
  }
  if (!Array.isArray(data.elements)) throw httpError('LinkedIn returned an invalid comments response.', 502)
  return {
    items: data.elements.slice(0, 100).map((comment) => ({
      id: comment.commentUrn || comment.id || null,
      author: comment.actor || null,
      text: typeof comment.message?.text === 'string' ? comment.message.text : '',
      createdAt: comment.created?.time || null,
    })),
  }
}

export async function replyToLinkedInComment({
  userId,
  commentId,
  text,
  approved,
  approvalId,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const commentUrn = validateUrn(
    commentId,
    /^urn:li:comment:\((urn:li:(?:activity|share|ugcPost):[A-Za-z0-9._:-]+),[A-Za-z0-9._:-]+\)$/,
    'Comment ID',
  )
  const replyText = validateText(text, 'Reply text', 3000)
  if (approved !== true) {
    return {
      preview: true,
      commentId: commentUrn,
      text: replyText,
      approvalId: await createLinkedInApproval({
        userId,
        action: 'reply',
        payload: { commentId: commentUrn, text: replyText },
        database,
      }),
    }
  }
  await consumeLinkedInApproval({
    userId,
    action: 'reply',
    payload: { commentId: commentUrn, text: replyText },
    approvalId,
    database,
  })
  return publishLinkedInReply({ userId, commentId: commentUrn, text: replyText, database, env, fetchImpl })
}

export async function publishLinkedInReply({
  userId,
  commentId,
  text,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const commentUrn = validateUrn(
    commentId,
    /^urn:li:comment:\((urn:li:(?:activity|share|ugcPost):[A-Za-z0-9._:-]+),[A-Za-z0-9._:-]+\)$/,
    'Comment ID',
  )
  const replyText = validateText(text, 'Reply text', 3000)
  const { connection, token } = await getConnection({ userId, database, env })
  const objectUrn = commentUrn.match(/^urn:li:comment:\((urn:li:(?:activity|share|ugcPost):[A-Za-z0-9._:-]+),/)[1]
  const response = await linkedinRequest({
    url: `${LINKEDIN_API_ORIGIN}/rest/socialActions/${encodeURIComponent(commentUrn)}/comments`,
    method: 'POST',
    token: token.accessToken,
    apiVersion: getLinkedInConfig(env).apiVersion,
    body: {
      actor: `urn:li:person:${connection.linkedin_id}`,
      object: objectUrn,
      parentComment: commentUrn,
      message: { text: replyText },
    },
    fetchImpl,
  })
  return { preview: false, posted: true, commentId: response.headers.get('x-restli-id') }
}

export async function searchLinkedInPeople({
  userId,
  query,
  database = pool,
  env = process.env,
  fetchImpl = fetch,
}) {
  const search = validateText(query, 'Search query', 200)
  const { token } = await getConnection({ userId, database, env })
  const url = new URL(`${LINKEDIN_API_ORIGIN}/v2/people`)
  url.searchParams.set('keywords', search)
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token.accessToken}` },
    signal: AbortSignal.timeout(20_000),
  })
  const data = await readLinkedInJson(response, 'people search')
  if (!Array.isArray(data.elements)) throw httpError('LinkedIn returned an invalid people search response.', 502)
  return {
    items: data.elements.slice(0, 10).map((person) => ({
      id: typeof person.id === 'string' ? person.id : null,
      firstName: localizedName(person.firstName),
      lastName: localizedName(person.lastName),
      headline: typeof person.headline === 'string' ? person.headline : null,
    })),
  }
}

async function getConnection({ userId, database, env }) {
  const settings = requireLinkedInConfig(env)
  const { rows } = await database.query(
    `SELECT linkedin_id, token_encrypted, expires_at
     FROM linkedin_connections WHERE user_id = $1`,
    [userId],
  )
  const connection = rows[0]
  if (!connection) throw httpError('Connect a LinkedIn account before using this feature.', 409)
  if (new Date(connection.expires_at).getTime() <= Date.now()) {
    throw httpError('The LinkedIn access token expired. Disconnect and reconnect your account.', 401)
  }
  let token
  try {
    token = JSON.parse(decryptLinkedInToken(connection.token_encrypted, settings.encryptionKey))
  } catch {
    throw httpError('The LinkedIn credential cannot be decrypted. Check LINKEDIN_TOKEN_ENCRYPTION_KEY.', 503)
  }
  if (typeof token.accessToken !== 'string' || !token.accessToken) {
    throw httpError('The stored LinkedIn credential is invalid. Reconnect your account.', 503)
  }
  return { connection, token, settings }
}

async function createLinkedInApproval({ userId, action, payload, database }) {
  const approvalId = randomBytes(32).toString('base64url')
  const approvalHash = createHash('sha256').update(approvalId).digest('hex')
  const payloadHash = createHash('sha256').update(JSON.stringify([action, payload])).digest('hex')
  await database.query('DELETE FROM linkedin_action_approvals WHERE expires_at <= now()')
  await database.query(
    `INSERT INTO linkedin_action_approvals (approval_hash, user_id, action, payload_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
    [approvalHash, userId, action, payloadHash],
  )
  return approvalId
}

async function consumeLinkedInApproval({ userId, action, payload, approvalId, database }) {
  if (typeof approvalId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(approvalId)) {
    throw httpError('A valid preview approval is required before publishing.', 403)
  }
  const approvalHash = createHash('sha256').update(approvalId).digest('hex')
  const payloadHash = createHash('sha256').update(JSON.stringify([action, payload])).digest('hex')
  const consumed = await database.query(
    `DELETE FROM linkedin_action_approvals
     WHERE approval_hash = $1 AND user_id = $2 AND action = $3
       AND payload_hash = $4 AND expires_at > now()
     RETURNING user_id`,
    [approvalHash, userId, action, payloadHash],
  )
  if (!consumed.rowCount) throw httpError('The preview approval is missing, expired, already used, or no longer matches this action.', 409)
}

async function linkedinRequest({ url, method = 'GET', token, apiVersion, body, fetchImpl }) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'LinkedIn-Version': apiVersion,
      'X-Restli-Protocol-Version': '2.0.0',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) {
    const status = response.status === 401 || response.status === 403 ? response.status : 502
    throw httpError(
      status === 403
        ? 'LinkedIn denied this request. Confirm the app has the required product access and permissions.'
        : status === 401
          ? 'LinkedIn rejected the access token. Reconnect your account.'
          : `LinkedIn request failed (HTTP ${response.status}).`,
      status,
    )
  }
  return response
}

async function readLinkedInJson(response, action) {
  let data
  try {
    data = await response.json()
  } catch {
    throw httpError(`LinkedIn returned an invalid response during ${action}.`, 502)
  }
  if (!response.ok) {
    throw httpError(`LinkedIn ${action} failed (HTTP ${response.status}).`, response.status === 400 ? 400 : 502)
  }
  return data
}

function requireLinkedInConfig(env) {
  const settings = getLinkedInConfig(env)
  if (!settings.clientId || !settings.clientSecret) {
    throw httpError('LinkedIn is not configured on the server.', 503)
  }
  if (!/^https:\/\/.+/.test(settings.redirectUri)) {
    throw httpError('LINKEDIN_REDIRECT_URI must be an HTTPS URL.', 503)
  }
  if (!/^\d{6}$/.test(settings.apiVersion)) {
    throw httpError('LINKEDIN_API_VERSION must use YYYYMM format.', 503)
  }
  getLinkedInEncryptionKey(settings.encryptionKey)
  return settings
}

function validateText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw httpError(`${label} must contain 1 to ${maxLength} characters.`, 400)
  }
  return value.trim()
}

function validateUrn(value, pattern, label) {
  if (typeof value !== 'string' || value.length > 500 || !pattern.test(value)) {
    throw httpError(`${label} is invalid.`, 400)
  }
  return value
}

function localizedName(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return null
  const preferred = value.preferredLocale
  if (preferred && typeof value.localized?.[`${preferred.language}_${preferred.country}`] === 'string') {
    return value.localized[`${preferred.language}_${preferred.country}`]
  }
  return Object.values(value.localized || {}).find((name) => typeof name === 'string') || null
}

function httpError(message, status) {
  return Object.assign(new Error(message), { status })
}
