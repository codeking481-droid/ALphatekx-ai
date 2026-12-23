import { createHash, randomBytes } from 'node:crypto'
import { google } from 'googleapis'
import { pool } from '../db/pool.js'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'

export const GOOGLE_OAUTH_SCOPES = Object.freeze({
  gmail: [
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/gmail.readonly',
  ],
  sheets: ['https://www.googleapis.com/auth/spreadsheets'],
  calendar: [
    'https://www.googleapis.com/auth/calendar',
    'https://www.googleapis.com/auth/calendar.events',
  ],
})

const SERVICE_LABELS = Object.freeze({
  gmail: 'Gmail',
  sheets: 'Sheets',
  calendar: 'Calendar',
})

// Truthful configured check: presence alone let Connections enable the
// Connect button with a malformed/wrong-path redirect URI, which only
// failed after the click (or at Google with redirect_uri_mismatch).
// The status endpoint and the start route must agree, so both use the
// same validation. This still cannot prove the URI is registered in
// Google Cloud Console — only a real connect attempt proves that.
export function googleOAuthConfig(env = process.env) {
  const clientId = typeof env.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : ''
  const clientSecret = typeof env.GOOGLE_CLIENT_SECRET === 'string' ? env.GOOGLE_CLIENT_SECRET.trim() : ''
  const redirectRaw = typeof env.GOOGLE_REDIRECT_URI === 'string' ? env.GOOGLE_REDIRECT_URI.trim() : ''
  if (!clientId || !clientSecret || !redirectRaw) return null
  let redirectUri
  try {
    redirectUri = new URL(redirectRaw)
  } catch {
    return null
  }
  if (!['https:', 'http:'].includes(redirectUri.protocol) ||
    (redirectUri.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(redirectUri.hostname)) ||
    redirectUri.username || redirectUri.password || redirectUri.search || redirectUri.hash ||
    redirectUri.pathname !== '/api/oauth/google/callback') {
    return null
  }
  return { clientId, clientSecret, redirectUri: redirectUri.toString() }
}

export function isGoogleOAuthConfigured(env = process.env) {
  return googleOAuthConfig(env) !== null
}

export async function beginGoogleOAuth({
  userId,
  service,
  database = pool,
  env = process.env,
  googleClient = google,
  now = Date.now,
}) {
  validateGoogleService(service)
  const client = createOAuthClient({ env, googleClient })
  const state = randomBytes(32).toString('base64url')
  const stateHash = hashState(state)
  const expiresAt = new Date(now() + 10 * 60 * 1000)

  await database.query('DELETE FROM google_oauth_states WHERE expires_at <= $1', [new Date(now())])
  await database.query(
    `INSERT INTO google_oauth_states (state_hash, user_id, service, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [stateHash, userId, service, expiresAt],
  )

  return client.generateAuthUrl({
    access_type: 'offline',
    include_granted_scopes: true,
    prompt: 'consent',
    scope: GOOGLE_OAUTH_SCOPES[service],
    state,
  })
}

export async function completeGoogleOAuth({
  state,
  code,
  providerError,
  database = pool,
  env = process.env,
  googleClient = google,
  now = Date.now,
}) {
  if (typeof state !== 'string' || state.length < 20 || state.length > 200) {
    throw httpError('Google authorization expired or invalid. Please try connecting again.', 400)
  }
  const { rows } = await database.query(
    `DELETE FROM google_oauth_states
     WHERE state_hash = $1 AND expires_at > $2
     RETURNING user_id, service`,
    [hashState(state), new Date(now())],
  )
  const oauthState = rows[0]
  if (!oauthState) {
    throw httpError('Google authorization expired or invalid. Please try connecting again.', 400)
  }
  if (providerError) return { service: oauthState.service, denied: true }
  if (typeof code !== 'string' || !code || code.length > 4096) {
    throw httpError('Google authorization did not return a valid code. Please try connecting again.', 400)
  }

  const client = createOAuthClient({ env, googleClient })
  let tokens
  try {
    ({ tokens } = await client.getToken(code))
  } catch {
    throw httpError('Google authorization failed. Please try connecting again.', 400)
  }

  const accessToken = tokens?.access_token
  const expiryTime = Number(tokens?.expiry_date) ||
    (Number(tokens?.expires_in) > 0 ? now() + Number(tokens.expires_in) * 1000 : 0)
  if (typeof accessToken !== 'string' || !accessToken || expiryTime <= now()) {
    throw httpError('Google did not return a usable access token. Please try connecting again.', 400)
  }

  let refreshToken = tokens.refresh_token
  if (typeof refreshToken !== 'string' || !refreshToken) {
    const existing = await database.query(
      `SELECT refresh_token_encrypted
       FROM oauth_tokens WHERE user_id = $1 AND service = $2`,
      [oauthState.user_id, oauthState.service],
    )
    if (existing.rows[0]) {
      refreshToken = decryptCredential({
        value: existing.rows[0].refresh_token_encrypted,
        version: 'v1',
      })
    }
  }
  if (typeof refreshToken !== 'string' || !refreshToken) {
    throw httpError('Google did not provide offline access. Remove Biz from your Google Account and connect again.', 400)
  }

  const grantedScopes = typeof tokens.scope === 'string'
    ? tokens.scope.split(/\s+/).filter(Boolean)
    : GOOGLE_OAUTH_SCOPES[oauthState.service]
  if (!GOOGLE_OAUTH_SCOPES[oauthState.service].every((scope) => grantedScopes.includes(scope))) {
    throw httpError('Google did not grant all requested permissions. Please connect again and allow the requested access.', 400)
  }

  await storeOAuthTokens({
    userId: oauthState.user_id,
    service: oauthState.service,
    accessToken,
    refreshToken,
    expiresAt: new Date(expiryTime),
    scope: grantedScopes.join(' '),
    database,
  })
  return { service: oauthState.service, connected: true }
}

export async function listGoogleOAuthStatus({ userId, database = pool, env = process.env }) {
  const { rows } = await database.query(
    `SELECT service, status
     FROM oauth_tokens WHERE user_id = $1`,
    [userId],
  )
  const saved = new Map(rows.map((row) => [row.service, row.status]))
  const services = Object.fromEntries(Object.keys(GOOGLE_OAUTH_SCOPES).map((service) => {
    const status = saved.get(service) || 'not_connected'
    return [service, { status, connected: status === 'connected' }]
  }))
  return { configured: isGoogleOAuthConfigured(env), services }
}

export async function disconnectGoogleOAuth({
  userId,
  service,
  database = pool,
  googleClient = google,
}) {
  validateGoogleService(service)
  const { rows } = await database.query(
    `SELECT access_token_encrypted, refresh_token_encrypted
     FROM oauth_tokens WHERE user_id = $1 AND service = $2`,
    [userId, service],
  )
  if (!rows[0]) return { connected: false }

  const refreshToken = decryptCredential({ value: rows[0].refresh_token_encrypted, version: 'v1' })
  const oauthClient = new googleClient.auth.OAuth2()
  try {
    await oauthClient.revokeToken(refreshToken)
  } catch {
    throw httpError(`Google could not revoke the ${SERVICE_LABELS[service]} authorization. Check the connection and try again.`, 502)
  }
  await database.query(
    'DELETE FROM oauth_tokens WHERE user_id = $1 AND service = $2',
    [userId, service],
  )
  return { connected: false }
}

export async function getGoogleOAuthAccessToken({
  userId,
  service,
  database = pool,
  env = process.env,
  googleClient = google,
  now = Date.now,
}) {
  validateGoogleService(service)
  if (!database?.query) return null
  const { rows } = await database.query(
    `SELECT access_token_encrypted, refresh_token_encrypted, expires_at, scope, status
     FROM oauth_tokens WHERE user_id = $1 AND service = $2`,
    [userId, service],
  )
  const row = rows[0]
  if (!row) return null
  if (row.status === 'reconnect_needed') throw reconnectRequired(service)

  let accessToken
  let refreshToken
  try {
    accessToken = decryptCredential({ value: row.access_token_encrypted, version: 'v1' })
    refreshToken = decryptCredential({ value: row.refresh_token_encrypted, version: 'v1' })
  } catch {
    await markReconnectNeeded({ userId, service, database })
    throw reconnectRequired(service)
  }
  if (new Date(row.expires_at).getTime() > now() + 60_000) return accessToken

  const oauthClient = createOAuthClient({ env, googleClient })
  oauthClient.setCredentials({ refresh_token: refreshToken })
  let refreshed
  try {
    ({ credentials: refreshed } = await oauthClient.refreshAccessToken())
  } catch {
    await markReconnectNeeded({ userId, service, database })
    throw reconnectRequired(service)
  }

  const nextAccessToken = refreshed?.access_token
  const nextExpiry = Number(refreshed?.expiry_date) ||
    (Number(refreshed?.expires_in) > 0 ? now() + Number(refreshed.expires_in) * 1000 : 0)
  if (typeof nextAccessToken !== 'string' || !nextAccessToken || nextExpiry <= now()) {
    await markReconnectNeeded({ userId, service, database })
    throw reconnectRequired(service)
  }

  const nextRefreshToken = typeof refreshed.refresh_token === 'string' && refreshed.refresh_token
    ? refreshed.refresh_token
    : refreshToken
  await storeOAuthTokens({
    userId,
    service,
    accessToken: nextAccessToken,
    refreshToken: nextRefreshToken,
    expiresAt: new Date(nextExpiry),
    scope: row.scope,
    database,
  })
  return nextAccessToken
}

export async function createGoogleApiClient({
  userId,
  service,
  database = pool,
  env = process.env,
  googleClient = google,
  now = Date.now,
}) {
  const accessToken = await getGoogleOAuthAccessToken({
    userId,
    service,
    database,
    env,
    googleClient,
    now,
  })
  if (!accessToken) return null
  const oauthClient = new googleClient.auth.OAuth2()
  oauthClient.setCredentials({ access_token: accessToken })
  if (service === 'gmail') return googleClient.gmail({ version: 'v1', auth: oauthClient })
  if (service === 'sheets') return googleClient.sheets({ version: 'v4', auth: oauthClient })
  return googleClient.calendar({ version: 'v3', auth: oauthClient })
}

async function storeOAuthTokens({
  userId,
  service,
  accessToken,
  refreshToken,
  expiresAt,
  scope,
  database,
}) {
  const encryptedAccessToken = encryptCredential(accessToken)
  const encryptedRefreshToken = encryptCredential(refreshToken)
  await database.query(
    `INSERT INTO oauth_tokens (
       user_id, service, access_token_encrypted, refresh_token_encrypted, expires_at, scope, status
     ) VALUES ($1, $2, $3, $4, $5, $6, 'connected')
     ON CONFLICT (user_id, service) DO UPDATE SET
       access_token_encrypted = EXCLUDED.access_token_encrypted,
       refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
       expires_at = EXCLUDED.expires_at,
       scope = EXCLUDED.scope,
       status = 'connected',
       updated_at = now()`,
    [
      userId,
      service,
      encryptedAccessToken.value,
      encryptedRefreshToken.value,
      expiresAt,
      scope,
    ],
  )
}

async function markReconnectNeeded({ userId, service, database }) {
  await database.query(
    `UPDATE oauth_tokens SET status = 'reconnect_needed', updated_at = now()
     WHERE user_id = $1 AND service = $2`,
    [userId, service],
  )
}

function createOAuthClient({ env, googleClient }) {
  const config = googleOAuthConfig(env)
  if (!config) {
    throw httpError('Google OAuth not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI (HTTPS, or localhost in development, ending /api/oauth/google/callback, exactly as registered in Google Cloud Console).', 503)
  }
  return new googleClient.auth.OAuth2(
    config.clientId,
    config.clientSecret,
    config.redirectUri,
  )
}

function validateGoogleService(service) {
  if (!Object.hasOwn(GOOGLE_OAUTH_SCOPES, service)) {
    throw httpError('Google OAuth service must be gmail, sheets, or calendar.', 400)
  }
}

function hashState(state) {
  return createHash('sha256').update(state).digest('hex')
}

function reconnectRequired(service) {
  return Object.assign(
    new Error(`Please reconnect ${SERVICE_LABELS[service]} in Connections.`),
    { code: 'GOOGLE_RECONNECT_REQUIRED' },
  )
}

function httpError(message, status) {
  return Object.assign(new Error(message), { status })
}
