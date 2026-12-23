import test from 'node:test'
import assert from 'node:assert/strict'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import {
  beginGoogleOAuth,
  completeGoogleOAuth,
  createGoogleApiClient,
  disconnectGoogleOAuth,
  getGoogleOAuthAccessToken,
  GOOGLE_OAUTH_SCOPES,
  isGoogleOAuthConfigured,
  listGoogleOAuthStatus,
} from './oauth.js'

const NOW = Date.parse('2026-11-29T16:00:00.000Z')
const ENV = {
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_REDIRECT_URI: 'https://biz.example/api/oauth/google/callback',
}

function createDatabase() {
  const states = new Map()
  const tokens = new Map()
  return {
    states,
    tokens,
    async query(sql, values = []) {
      if (sql.includes('DELETE FROM google_oauth_states WHERE expires_at')) {
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('INSERT INTO google_oauth_states')) {
        states.set(values[0], {
          state_hash: values[0],
          user_id: values[1],
          service: values[2],
          expires_at: values[3],
        })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes('DELETE FROM google_oauth_states') && sql.includes('RETURNING user_id')) {
        const row = states.get(values[0])
        states.delete(values[0])
        return {
          rowCount: row && row.expires_at > values[1] ? 1 : 0,
          rows: row && row.expires_at > values[1] ? [{ user_id: row.user_id, service: row.service }] : [],
        }
      }
      if (sql.includes('SELECT refresh_token_encrypted')) {
        const row = tokens.get(`${values[0]}:${values[1]}`)
        return { rows: row ? [{ refresh_token_encrypted: row.refresh_token_encrypted }] : [] }
      }
      if (sql.includes('SELECT service, status')) {
        return {
          rows: [...tokens.entries()]
            .filter(([key]) => key.startsWith(`${values[0]}:`))
            .map(([, row]) => ({ service: row.service, status: row.status })),
        }
      }
      if (sql.includes('SELECT access_token_encrypted')) {
        const row = tokens.get(`${values[0]}:${values[1]}`)
        return { rows: row ? [row] : [] }
      }
      if (sql.includes('INSERT INTO oauth_tokens')) {
        const [userId, service, accessToken, refreshToken, expiresAt, scope] = values
        tokens.set(`${userId}:${service}`, {
          user_id: userId,
          service,
          access_token_encrypted: accessToken,
          refresh_token_encrypted: refreshToken,
          expires_at: expiresAt,
          scope,
          status: 'connected',
        })
        return { rowCount: 1, rows: [] }
      }
      if (sql.includes("UPDATE oauth_tokens SET status = 'reconnect_needed'")) {
        const row = tokens.get(`${values[0]}:${values[1]}`)
        if (row) row.status = 'reconnect_needed'
        return { rowCount: row ? 1 : 0, rows: [] }
      }
      if (sql.includes('DELETE FROM oauth_tokens')) {
        return { rowCount: tokens.delete(`${values[0]}:${values[1]}`) ? 1 : 0, rows: [] }
      }
      throw new Error(`Unexpected OAuth test query: ${sql}`)
    },
  }
}

function createGoogleClient({
  tokens = {},
  refreshCredentials = {},
  refreshError = null,
  tokenError = null,
} = {}) {
  const calls = { apiClients: [], revoked: [], authOptions: null }
  class OAuth2 {
    constructor(clientId, clientSecret, redirectUri) {
      this.clientId = clientId
      this.clientSecret = clientSecret
      this.redirectUri = redirectUri
    }

    generateAuthUrl(options) {
      calls.authOptions = options
      return `https://accounts.google.com/o/oauth2/v2/auth?state=${options.state}`
    }

    async getToken(code) {
      if (tokenError) throw tokenError
      assert.equal(code, 'one-use-code')
      return { tokens }
    }

    setCredentials(credentials) {
      this.credentials = credentials
    }

    async refreshAccessToken() {
      if (refreshError) throw refreshError
      return { credentials: refreshCredentials }
    }

    async revokeToken(token) {
      calls.revoked.push(token)
    }
  }
  const googleClient = {
    auth: { OAuth2 },
    gmail: ({ auth }) => {
      calls.apiClients.push({ service: 'gmail', auth })
      return { users: { messages: { send: async () => ({ data: { id: 'gmail-message-1' } }) } } }
    },
    sheets: ({ auth }) => {
      calls.apiClients.push({ service: 'sheets', auth })
      return { spreadsheets: { values: {} } }
    },
    calendar: ({ auth }) => {
      calls.apiClients.push({ service: 'calendar', auth })
      return { events: {} }
    },
  }
  return { googleClient, calls }
}

async function begin(database, service = 'gmail', googleClient = createGoogleClient().googleClient) {
  const url = await beginGoogleOAuth({
    userId: 'user-1',
    service,
    database,
    env: ENV,
    googleClient,
    now: () => NOW,
  })
  return new URL(url).searchParams.get('state')
}

test('OAuth start rejects missing Google configuration without generating a redirect', async () => {
  const database = createDatabase()
  const { googleClient, calls } = createGoogleClient()
  await assert.rejects(
    beginGoogleOAuth({ userId: 'user-1', service: 'gmail', database, env: {}, googleClient, now: () => NOW }),
    (error) => error.status === 503 && /Google OAuth not configured/.test(error.message),
  )
  assert.equal(calls.authOptions, null)
  assert.equal(database.states.size, 0)
})

test('configured check validates the redirect URI shape, not just presence', () => {
  assert.equal(isGoogleOAuthConfigured(ENV), true)
  assert.equal(isGoogleOAuthConfigured({
    ...ENV,
    GOOGLE_REDIRECT_URI: 'https://alphatekx-ai.pages.dev/api/oauth/google/callback',
  }), true)
  assert.equal(isGoogleOAuthConfigured({
    ...ENV,
    GOOGLE_REDIRECT_URI: ' http://localhost:3001/api/oauth/google/callback ',
  }), true)
  for (const bad of [
    'https://alphatekx-ai.pages.dev/api/auth/callback/google',
    'https://alphatekx-ai.pages.dev/api/oauth/google/callback/',
    'http://alphatekx-ai.pages.dev/api/oauth/google/callback',
    'https://alphatekx-ai.pages.dev/api/oauth/google/callback?x=1',
    'not-a-url',
    '',
  ]) {
    assert.equal(isGoogleOAuthConfigured({ ...ENV, GOOGLE_REDIRECT_URI: bad }), false, bad)
  }
  assert.equal(isGoogleOAuthConfigured({ ...ENV, GOOGLE_CLIENT_SECRET: '  ' }), false)
})

test('OAuth start stores a hashed, expiring state and requests only the chosen service scopes', async () => {
  const database = createDatabase()
  const { googleClient, calls } = createGoogleClient()
  const state = await begin(database, 'calendar', googleClient)
  assert.equal(typeof state, 'string')
  assert.equal(calls.authOptions.access_type, 'offline')
  assert.deepEqual(calls.authOptions.scope, GOOGLE_OAUTH_SCOPES.calendar)
  assert.equal(calls.authOptions.prompt, 'consent')
  assert.equal([...database.states.values()][0].service, 'calendar')
  assert.notEqual([...database.states.keys()][0], state)
})

test('invalid OAuth callback code consumes state but never stores a token', async () => {
  const database = createDatabase()
  const { googleClient } = createGoogleClient({ tokenError: new Error('invalid_grant') })
  const state = await begin(database, 'gmail', googleClient)
  await assert.rejects(
    completeGoogleOAuth({ state, code: 'one-use-code', database, env: ENV, googleClient, now: () => NOW }),
    (error) => error.status === 400 && /Google authorization failed/.test(error.message),
  )
  assert.equal(database.tokens.size, 0)
  assert.equal(database.states.size, 0)
})

test('valid OAuth callback stores encrypted tokens scoped to the initiating user', async () => {
  const database = createDatabase()
  const { googleClient } = createGoogleClient({
    tokens: {
      access_token: 'plain-access-token',
      refresh_token: 'plain-refresh-token',
      expiry_date: NOW + 3_600_000,
      scope: GOOGLE_OAUTH_SCOPES.gmail.join(' '),
    },
  })
  const state = await begin(database, 'gmail', googleClient)
  assert.deepEqual(
    await completeGoogleOAuth({ state, code: 'one-use-code', database, env: ENV, googleClient, now: () => NOW }),
    { service: 'gmail', connected: true },
  )
  const stored = database.tokens.get('user-1:gmail')
  assert.ok(Buffer.isBuffer(stored.access_token_encrypted))
  assert.ok(Buffer.isBuffer(stored.refresh_token_encrypted))
  assert.notEqual(stored.access_token_encrypted.toString(), 'plain-access-token')
  assert.notEqual(stored.refresh_token_encrypted.toString(), 'plain-refresh-token')
  assert.equal(decryptCredential({ value: stored.access_token_encrypted, version: 'v1' }), 'plain-access-token')
  assert.equal(decryptCredential({ value: stored.refresh_token_encrypted, version: 'v1' }), 'plain-refresh-token')
  assert.equal(JSON.stringify(stored).includes('plain-access-token'), false)
  const status = await listGoogleOAuthStatus({ userId: 'user-1', database, env: ENV })
  assert.equal(status.services.gmail.status, 'connected')
  assert.doesNotMatch(JSON.stringify(status), /plain-access-token|plain-refresh-token/)
})

test('expired OAuth access token refreshes and persists new encrypted credentials', async () => {
  const database = createDatabase()
  const staleAccess = encryptCredential('old-access-token')
  const refresh = encryptCredential('old-refresh-token')
  database.tokens.set('user-1:gmail', {
    user_id: 'user-1',
    service: 'gmail',
    access_token_encrypted: staleAccess.value,
    refresh_token_encrypted: refresh.value,
    expires_at: new Date(NOW - 1),
    scope: GOOGLE_OAUTH_SCOPES.gmail.join(' '),
    status: 'connected',
  })
  const { googleClient, calls } = createGoogleClient({
    refreshCredentials: {
      access_token: 'refreshed-access-token',
      refresh_token: 'rotated-refresh-token',
      expiry_date: NOW + 3_600_000,
    },
  })
  const client = await createGoogleApiClient({
    userId: 'user-1',
    service: 'gmail',
    database,
    env: ENV,
    googleClient,
    now: () => NOW,
  })
  const stored = database.tokens.get('user-1:gmail')
  assert.equal(calls.apiClients[0].service, 'gmail')
  assert.equal(calls.apiClients[0].auth.credentials.access_token, 'refreshed-access-token')
  assert.equal(stored.status, 'connected')
  assert.equal(decryptCredential({ value: stored.access_token_encrypted, version: 'v1' }), 'refreshed-access-token')
  assert.equal(decryptCredential({ value: stored.refresh_token_encrypted, version: 'v1' }), 'rotated-refresh-token')
  assert.ok(client)
})

test('refresh failure marks only that user service for reconnect and gives the next step', async () => {
  const database = createDatabase()
  database.tokens.set('user-1:sheets', {
    user_id: 'user-1',
    service: 'sheets',
    access_token_encrypted: encryptCredential('expired-access').value,
    refresh_token_encrypted: encryptCredential('invalid-refresh').value,
    expires_at: new Date(NOW - 1),
    scope: GOOGLE_OAUTH_SCOPES.sheets.join(' '),
    status: 'connected',
  })
  const { googleClient } = createGoogleClient({ refreshError: new Error('invalid_grant') })
  await assert.rejects(
    getGoogleOAuthAccessToken({
      userId: 'user-1', service: 'sheets', database, env: ENV, googleClient, now: () => NOW,
    }),
    /Please reconnect Sheets in Connections/,
  )
  assert.equal(database.tokens.get('user-1:sheets').status, 'reconnect_needed')
})

test('OAuth credentials never cross user or service boundaries', async () => {
  const database = createDatabase()
  database.tokens.set('user-1:gmail', {
    user_id: 'user-1',
    service: 'gmail',
    access_token_encrypted: encryptCredential('user-one-gmail-token').value,
    refresh_token_encrypted: encryptCredential('user-one-gmail-refresh').value,
    expires_at: new Date(NOW + 3_600_000),
    scope: GOOGLE_OAUTH_SCOPES.gmail.join(' '),
    status: 'connected',
  })
  assert.equal(await getGoogleOAuthAccessToken({
    userId: 'user-2', service: 'gmail', database, env: ENV, now: () => NOW,
  }), null)
  assert.equal(await getGoogleOAuthAccessToken({
    userId: 'user-1', service: 'sheets', database, env: ENV, now: () => NOW,
  }), null)
})

test('revoke deletes the user token and reports disconnected status without returning credentials', async () => {
  const database = createDatabase()
  database.tokens.set('user-1:calendar', {
    user_id: 'user-1',
    service: 'calendar',
    access_token_encrypted: encryptCredential('calendar-access').value,
    refresh_token_encrypted: encryptCredential('calendar-refresh').value,
    expires_at: new Date(NOW + 1000),
    scope: GOOGLE_OAUTH_SCOPES.calendar.join(' '),
    status: 'connected',
  })
  const { googleClient, calls } = createGoogleClient()
  const result = await disconnectGoogleOAuth({
    userId: 'user-1', service: 'calendar', database, googleClient,
  })
  assert.deepEqual(result, { connected: false })
  assert.deepEqual(calls.revoked, ['calendar-refresh'])
  assert.equal(database.tokens.has('user-1:calendar'), false)
  assert.deepEqual(
    await listGoogleOAuthStatus({ userId: 'user-1', database, env: ENV }),
    {
      configured: true,
      services: {
        gmail: { status: 'not_connected', connected: false },
        sheets: { status: 'not_connected', connected: false },
        calendar: { status: 'not_connected', connected: false },
      },
    },
  )
})
