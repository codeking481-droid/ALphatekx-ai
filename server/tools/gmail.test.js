import test from 'node:test'
import assert from 'node:assert/strict'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import { getTool, registerTool } from './registry.js'
import { registerGmailTools, sendGmail, readGmail, isValidEmail, parseGmailSendRequest, parseGmailReadRequest, summarizeGmailItems, GMAIL_BUSINESS_QUERY, encodeGmailMessage, validGmailAttachments, resolveGmailAttachments } from './gmail.js'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { blockRecentGmailDuplicate, recordGmailSend } from './gmail-duplicate.js'

test('gmail_send validates recipient and requires approval', () => {
  const unregister = registerGmailTools()
  try {
    const send = getTool('gmail_send')
    const read = getTool('gmail_read')
    assert.equal(send.requiresApproval, true)
    assert.equal(send.readOnly, false)
    assert.equal(read.requiresApproval, false)
    assert.equal(read.readOnly, true)
    assert.equal(isValidEmail('john@example.com'), true)
    assert.equal(isValidEmail('not-an-email'), false)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('gmail_send parsing rejects missing recipient and captures explicit recipient body', () => {
  assert.equal(parseGmailSendRequest('Email John but do not guess')?.to, null)
  const parsed = parseGmailSendRequest('Email John at john@example.com: Hello from Biz')
  assert.equal(parsed.to, 'john@example.com')
  assert.equal(parsed.body, 'Hello from Biz')
  assert.equal(parsed.subject, 'Message from Biz')
})

test('gmail send duplicate is blocked within five minutes', async () => {
  const sent = []
  const database = {
    async query(sql, values) {
      if (sql.includes('DELETE FROM gmail_sent_duplicates')) return { rowCount: 0, rows: [] }
      if (sql.includes('SELECT sent_at')) {
        return { rows: sent.some((item) => item.values[1] === values[1]) ? [{ sent_at: new Date().toISOString() }] : [] }
      }
      if (sql.includes('INSERT INTO gmail_sent_duplicates')) {
        sent.push({ values })
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    },
  }
  const first = await blockRecentGmailDuplicate({
    userId: 'u1',
    to: 'john@example.com',
    subject: 'Hello',
    body: 'Test',
    database,
  })
  assert.equal(first.duplicate, false)
  await recordGmailSend({ userId: 'u1', fingerprint: first.fingerprint, database })
  const second = await blockRecentGmailDuplicate({
    userId: 'u1',
    to: 'john@example.com',
    subject: 'Hello',
    body: 'Test',
    database,
  })
  assert.equal(second.duplicate, true)
})

test('gmail_read result exposes only sender subject date snippet', () => {
  const unregister = registerGmailTools()
  try {
    const read = getTool('gmail_read')
    assert.equal(read.validate({ query: 'from:John', max_results: 10 }), true)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('gmail_send direct app-password success is confirmed and does not expose secrets', async () => {
  let mail
  const result = await sendGmail({
    userId: 'u1',
    input: { to: 'john@example.com', subject: 'Hello', body: 'Test message' },
    database: null,
    directCredentials: { email: 'biz@gmail.com', appPassword: 'secret-app-password' },
    transportFactory: () => ({
      sendMail: async (message) => {
        mail = message
        return { messageId: 'sent-1' }
      },
    }),
  })

  function googleOAuthDatabase({ accessToken, refreshToken, expiresAt }) {
    const access = encryptCredential(accessToken)
    const refresh = encryptCredential(refreshToken)
    const sent = []
    const database = {
      stored: {
        user_id: 'u1',
        service: 'gmail',
        access_token_encrypted: access.value,
        refresh_token_encrypted: refresh.value,
        expires_at: expiresAt,
        scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly',
        status: 'connected',
      },
      async query(sql, values = []) {
        if (sql.includes('FROM oauth_tokens')) return { rows: [this.stored] }
        if (sql.includes('DELETE FROM gmail_sent_duplicates')) return { rowCount: 0, rows: [] }
        if (sql.includes('SELECT sent_at')) return { rows: [] }
        if (sql.includes('INSERT INTO gmail_sent_duplicates')) {
          sent.push(values)
          return { rowCount: 1, rows: [] }
        }
        if (sql.includes('INSERT INTO oauth_tokens')) {
          const [userId, service, encryptedAccess, encryptedRefresh, expiry, scope] = values
          this.stored = {
            user_id: userId,
            service,
            access_token_encrypted: encryptedAccess,
            refresh_token_encrypted: encryptedRefresh,
            expires_at: expiry,
            scope,
            status: 'connected',
          }
          return { rowCount: 1, rows: [] }
        }
        throw new Error(`Unexpected Gmail OAuth test query: ${sql}`)
      },
    }
    return { database, sent }
  }

  test('gmail_send uses the current Google OAuth token instead of Pipedream', async () => {
    const now = Date.parse('2026-11-29T16:00:00.000Z')
    const { database } = googleOAuthDatabase({
      accessToken: 'current-google-access',
      refreshToken: 'google-refresh',
      expiresAt: new Date(now + 3_600_000),
    })
    let request
    let requestOptions
    let activeToken
    class OAuth2 {
      setCredentials(credentials) { this.credentials = credentials }
    }
    const googleClient = {
      auth: { OAuth2 },
      gmail: ({ auth }) => {
        activeToken = auth.credentials.access_token
        return { users: { messages: { send: async (value, options) => {
          request = value
          requestOptions = options
          return { data: { id: 'gmail-oauth-message' } }
        } } } }
      },
    }
    const result = await sendGmail({
      userId: 'u1',
      input: { to: 'john@example.com', subject: 'Hello', body: 'Hello from Biz' },
      database,
      googleClient,
      env: {},
      now: () => now,
      callImpl: async () => assert.fail('OAuth Gmail must not call Pipedream.'),
    })
    assert.equal(result.provider, 'google-oauth')
    assert.equal(result.messageId, 'gmail-oauth-message')
    assert.equal(activeToken, 'current-google-access')
    assert.deepEqual(requestOptions, { retry: false })
    const decodedMime = Buffer.from(request.requestBody.raw, 'base64url').toString('utf8')
    assert.match(decodedMime, /To: john@example\.com/)
    assert.match(decodedMime, /Subject: Hello/)
    assert.match(Buffer.from(decodedMime.split('\r\n\r\n').at(-1), 'base64').toString('utf8'), /Hello from Biz/)
  })

  test('gmail_send falls back to enabled Pipedream when Google OAuth is absent', async () => {
    const credentials = encryptCredential(JSON.stringify({
      name: 'Pipedream',
      url: 'https://mcp.pipedream.com/mcp',
      apiKey: 'secret-pipedream-key',
      headers: {},
      tools: [{ name: 'gmail_send', description: 'Send Gmail email', enabled: true }],
    }))
    const database = {
      async query(sql) {
        if (sql.includes('FROM oauth_tokens')) return { rows: [] }
        if (sql.includes('SELECT provider_id, encrypted_credentials')) {
          return { rows: [{
            provider_id: 'mcp:mock-server',
            encrypted_credentials: credentials.value,
            credential_key_version: credentials.version,
          }] }
        }
        if (sql.includes('DELETE FROM gmail_sent_duplicates')) return { rowCount: 0, rows: [] }
        if (sql.includes('SELECT sent_at')) return { rows: [] }
        if (sql.includes('INSERT INTO gmail_sent_duplicates')) return { rowCount: 1, rows: [] }
        throw new Error(`Unexpected Pipedream Gmail test query: ${sql}`)
      },
    }
    let call
    const result = await sendGmail({
      userId: 'u1',
      input: { to: 'john@example.com', subject: 'Hello', body: 'Hello from Biz' },
      database,
      callImpl: async (request) => {
        call = request
        return { isError: false }
      },
      transportFactory: () => assert.fail('Pipedream should be used before the legacy SMTP fallback.'),
    })
    assert.equal(result.provider, 'pipedream')
    assert.equal(call.toolName, 'gmail_send')
    assert.doesNotMatch(JSON.stringify(result), /secret-pipedream-key/)
  })

  test('gmail_send refreshes an expired Google token and persists the new encrypted credentials', async () => {
    const now = Date.parse('2026-11-29T16:00:00.000Z')
    const { database } = googleOAuthDatabase({
      accessToken: 'expired-google-access',
      refreshToken: 'existing-google-refresh',
      expiresAt: new Date(now - 1000),
    })
    let tokenUsed
    class OAuth2 {
      setCredentials(credentials) { this.credentials = credentials }
      async refreshAccessToken() {
        return { credentials: {
          access_token: 'fresh-google-access',
          refresh_token: 'rotated-google-refresh',
          expiry_date: now + 3_600_000,
        } }
      }
    }
    const googleClient = {
      auth: { OAuth2 },
      gmail: ({ auth }) => {
        tokenUsed = auth.credentials.access_token
        return { users: { messages: { send: async () => ({ data: { id: 'refreshed-message' } }) } } }
      },
    }
    const result = await sendGmail({
      userId: 'u1',
      input: { to: 'john@example.com', subject: 'Hello', body: 'Hello from Biz' },
      database,
      googleClient,
      env: {
        GOOGLE_CLIENT_ID: 'client',
        GOOGLE_CLIENT_SECRET: 'secret',
        GOOGLE_REDIRECT_URI: 'https://biz.example/api/oauth/google/callback',
      },
      now: () => now,
      callImpl: async () => assert.fail('OAuth Gmail must not call Pipedream.'),
    })
    assert.equal(result.provider, 'google-oauth')
    assert.equal(tokenUsed, 'fresh-google-access')
    assert.equal(decryptCredential({ value: database.stored.access_token_encrypted, version: 'v1' }), 'fresh-google-access')
    assert.equal(decryptCredential({ value: database.stored.refresh_token_encrypted, version: 'v1' }), 'rotated-google-refresh')
    assert.equal(database.stored.status, 'connected')
  })

  test('gmail_read uses metadata-only Google requests and redacts secret-like snippet values', async () => {
    const now = Date.parse('2026-11-29T16:00:00.000Z')
    const { database } = googleOAuthDatabase({
      accessToken: 'current-google-access',
      refreshToken: 'google-refresh',
      expiresAt: new Date(now + 3_600_000),
    })
    const requests = []
    class OAuth2 {
      setCredentials() {}
    }
    const googleClient = {
      auth: { OAuth2 },
      gmail: () => ({ users: { messages: {
        list: async (request) => {
          requests.push({ method: 'list', request })
          return { data: { messages: [{ id: 'message-1' }] } }
        },
        get: async (request) => {
          requests.push({ method: 'get', request })
          return {
            data: {
              snippet: 'Your password: hunter2, please sign in.',
              payload: { headers: [
                { name: 'From', value: 'sender@example.com' },
                { name: 'Subject', value: 'Welcome' },
                { name: 'Date', value: 'Sun, 29 Nov 2026 10:00:00 -0600' },
              ] },
              body: { data: 'must-not-be-read' },
            },
          }
        },
      } } }),
    }
    const result = await readGmail({
      userId: 'u1',
      input: { query: 'from:sender@example.com', max_results: 5 },
      database,
      googleClient,
      env: {},
      now: () => now,
      callImpl: async () => assert.fail('Google OAuth Gmail must not call Pipedream.'),
    })
    assert.equal(requests[1].request.format, 'metadata')
    assert.deepEqual(requests[1].request.metadataHeaders, ['From', 'Subject', 'Date'])
    assert.deepEqual(result.items[0], {
      id: 'message-1',
      threadId: null,
      labelIds: [],
      unread: false,
      from: 'sender@example.com',
      subject: 'Welcome',
      date: 'Sun, 29 Nov 2026 10:00:00 -0600',
      snippet: 'Your password: [REDACTED], please sign in.',
    })
    assert.doesNotMatch(JSON.stringify(result), /hunter2|must-not-be-read/)
  })
  assert.equal(result.sent, true)
  assert.equal(result.provider, 'gmail-app-password')
  assert.equal(mail.to, 'john@example.com')
  assert.doesNotMatch(JSON.stringify(result), /secret-app-password/)
})

test('gmail_read without a connection returns a clear error and no fabricated emails', async () => {
  await assert.rejects(readGmail({
    userId: 'u1',
    input: { max_results: 10 },
    database: null,
  }), /Connect Gmail in Connections first\. Gmail read is not configured\. No email data was returned\./)
})

test('explicit email draft parses complete for approval routing (no LinkedIn)', () => {
  const parsed = parseGmailSendRequest('Draft an email to test@example.com with subject Hello and body This is a test. Stop at approval, do not send.')
  assert.deepEqual(
    { to: parsed.to, subject: parsed.subject, body: parsed.body },
    { to: 'test@example.com', subject: 'Hello', body: 'This is a test.' },
  )
  assert.equal(parsed.explicitSubject, true)
  assert.equal(parsed.explicitBody, true)
})

test('email draft slots stay exact across phrasings and control tails', () => {
  const cases = [
    ['Draft an email to test@example.com, subject: Hello, body: This is a test. Stop at approval.',
      { to: 'test@example.com', subject: 'Hello', body: 'This is a test.' }],
    ['Email test@example.com subject Hello body This is a test',
      { to: 'test@example.com', subject: 'Hello', body: 'This is a test' }],
    ['Draft an email to test@example.com. Subject: Hello. Body: This is a test.',
      { to: 'test@example.com', subject: 'Hello', body: 'This is a test.' }],
    ['Draft an email for test@example.com with the subject "Hello World" and body "This is a test."',
      { to: 'test@example.com', subject: 'Hello World', body: 'This is a test.' }],
    ['Please draft an email to test@example.com - subject Hello - body This is a test - do not send',
      { to: 'test@example.com', subject: 'Hello', body: 'This is a test' }],
    ['Send an email to John <john@example.com> saying hello there',
      { to: 'john@example.com', subject: 'Message from Biz', body: 'hello there' }],
    ['Draft email to jane.doe+test@example.co.uk: Subject: Meeting tomorrow Body: See you at 9.',
      { to: 'jane.doe+test@example.co.uk', subject: 'Meeting tomorrow', body: 'See you at 9.' }],
    ['Send an email to daniel@example.com, subject: Biz launch, body: Biz is launching: an AI that never sleeps.',
      { to: 'daniel@example.com', subject: 'Biz launch', body: 'Biz is launching: an AI that never sleeps.' }],
  ]
  for (const [message, expected] of cases) {
    const parsed = parseGmailSendRequest(message)
    assert.deepEqual(
      { to: parsed.to, subject: parsed.subject, body: parsed.body },
      expected,
      message,
    )
    assert.equal(parsed.explicitBody, true, message)
  }
})

test('email parser never takes the recipient or body from control copy', () => {
  // Address inside body copy is not the recipient.
  const bodyAddress = parseGmailSendRequest('Draft an email subject Hi body contact me at me@example.com please')
  assert.equal(bodyAddress.to, null)
  assert.equal(bodyAddress.body, 'contact me at me@example.com please')
  // Control-only remainder is not a body.
  const controlOnly = parseGmailSendRequest('Draft an email to test@example.com, do not send')
  assert.equal(controlOnly.to, 'test@example.com')
  assert.equal(controlOnly.body, null)
  // A dictated body starting with control words stays intact.
  const dictated = parseGmailSendRequest('Draft an email to test@example.com: Do not send the report until Friday.')
  assert.equal(dictated.body, 'Do not send the report until Friday.')
  // Freeform topic is a candidate, not exact dictated copy.
  const topic = parseGmailSendRequest('Write an email to test@example.com about the meeting tomorrow')
  assert.equal(topic.body, 'about the meeting tomorrow')
  assert.equal(topic.explicitBody, false)
  // Pure reads are not send intent.
  assert.equal(parseGmailSendRequest('Read my last email'), null)
  assert.equal(parseGmailSendRequest('Check my inbox'), null)
})


test('business messages ask becomes a real Gmail business search + summary intent', () => {
  for (const ask of [
    'Look for business messages and tell me what they say',
    'Check my Gmail for business messages, tell me what they say',
    'Search my inbox for business emails and summarize them',
  ]) {
    const parsed = parseGmailReadRequest(ask)
    assert.ok(parsed, ask)
    assert.equal(parsed.query, GMAIL_BUSINESS_QUERY, ask)
    assert.equal(parsed.topic, 'business', ask)
    assert.equal(parsed.summarize, true, ask)
    assert.equal(parsed.maxResults, 20, ask)
  }
  assert.match(parseGmailReadRequest('Check my unread emails').query, /is:unread/)
  assert.match(parseGmailReadRequest('Search Gmail about invoice from Ada').query, /invoice/)
  // Bare business+mail asks and topic-word searches are the same job.
  for (const ask of ['Business emails please', 'Read business mail', 'Any business emails?']) {
    assert.equal(parseGmailReadRequest(ask)?.query, GMAIL_BUSINESS_QUERY, ask)
  }
  assert.equal(
    parseGmailReadRequest('Show me my latest business emails').query,
    parseGmailReadRequest('Show me my latest business messages').query,
  )
  assert.match(parseGmailReadRequest('Search Gmail for client messages and summarize').query, /in:inbox client\b/)
  assert.match(parseGmailReadRequest('Check inbox for invoice messages').query, /in:inbox invoice/)
  const fromClients = parseGmailReadRequest('Find emails from clients')
  assert.match(fromClients.query, /clients/)
  assert.doesNotMatch(fromClients.query, /from:clients/)
  // WhatsApp-style asks are not claimed as Gmail.
  assert.equal(parseGmailReadRequest('Check my messages'), null)
  const summary = summarizeGmailItems([
    { from: 'Ada <ada@shop.com>', subject: 'Invoice ready', date: 'Tue, 23 Dec 2026', snippet: 'Please pay the invoice.', unread: true },
  ], { topic: 'business' })
  assert.match(summary, /Found 1 business message.*1 unread/)
  assert.match(summary, /Ada — "Invoice ready".*Please pay the invoice\./)
})

test('gmail_read business search returns summary, broadens once, never sends (mock OAuth)', async () => {
  const now = Date.parse('2026-12-23T06:00:00.000Z')
  const access = encryptCredential('mock-access')
  const refresh = encryptCredential('mock-refresh')
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) return { rows: [{
        user_id: 'u1', service: 'gmail',
        access_token_encrypted: access.value,
        refresh_token_encrypted: refresh.value,
        expires_at: new Date(now + 3_600_000),
        scope: 'https://www.googleapis.com/auth/gmail.readonly',
        status: 'connected',
      }] }
      return { rows: [] }
    },
  }
  const listQueries = []
  class OAuth2 { setCredentials(credentials) { this.credentials = credentials } }
  const googleClient = {
    auth: { OAuth2 },
    gmail: () => ({ users: { messages: {
      list: async ({ q }) => {
        listQueries.push(q)
        // First (in:inbox) search empty -> broadened retry finds mail.
        return { data: { messages: q.includes('in:inbox') ? [] : [{ id: 'm1' }, { id: 'bad' }] } }
      },
      get: async ({ id }) => {
        if (id === 'bad') throw new Error('gone')
        return { data: {
          threadId: 't1', labelIds: ['INBOX', 'UNREAD'],
          snippet: 'We want a website for our shop. Password: hunter2',
          payload: { headers: [
            { name: 'From', value: 'Client <client@shop.com>' },
            { name: 'Subject', value: 'Website order' },
            { name: 'Date', value: 'Tue, 23 Dec 2026 05:00:00 +0100' },
          ] },
        } }
      },
      send: async () => assert.fail('read must never send'),
    } } }),
  }
  const intent = parseGmailReadRequest('Look for business messages and tell me what they say')
  const result = await readGmail({
    userId: 'u1',
    input: { query: intent.query, topic: intent.topic, max_results: intent.maxResults },
    database, googleClient, env: {}, now: () => now,
    callImpl: async () => assert.fail('OAuth Gmail must not call Pipedream.'),
  })
  assert.equal(listQueries.length, 2)
  assert.equal(result.broadened, true)
  assert.equal(result.items.length, 1)
  assert.match(result.summary, /Found 1 business message/)
  assert.match(result.summary, /Website order/)
  assert.doesNotMatch(result.summary, /hunter2/)
})

test('gmail_read with app-password-only connection says Google connect is needed, not "not connected"', async () => {
  const direct = encryptCredential(JSON.stringify({
    email: 'owner@gmail.com', appPassword: 'secret-app-password', method: 'smtp-app-password',
  }))
  const database = {
    async query(sql) {
      if (sql.includes('FROM oauth_tokens')) return { rows: [] }
      if (sql.includes("provider_id LIKE 'mcp:%'")) return { rows: [] }
      if (sql.includes("provider_id='gmail_direct'")) {
        return { rows: [{ encrypted_credentials: direct.value, credential_key_version: direct.version }] }
      }
      return { rows: [] }
    },
  }
  await assert.rejects(
    readGmail({ userId: 'u1', input: { query: GMAIL_BUSINESS_QUERY, topic: 'business' }, database }),
    /app password is connected for sending, but Biz cannot search or read Gmail with it\. Connect Gmail with Google/,
  )
})

test('gmail attachments: validation requires exactly one owned-file reference', () => {
  assert.equal(validGmailAttachments(undefined), true)
  assert.equal(validGmailAttachments([{ name: 'r.md', workspace_path: 'r.md' }]), true)
  assert.equal(validGmailAttachments([{ name: 'r.md' }]), false)
  assert.equal(validGmailAttachments([{ name: 'r.md', workspace_path: 'r.md', file_id: '123e4567-e89b-42d3-a456-426614174000' }]), false)
  assert.equal(validGmailAttachments([{ name: '../r.md', workspace_path: 'r.md' }]), false)
  const unregister = registerGmailTools()
  try {
    const send = getTool('gmail_send')
    assert.equal(send.validate({
      to: 'owner@example.com', subject: 'S', body: 'B',
      attachments: [{ name: 'r.md', mime_type: 'text/markdown', workspace_path: 'r.md' }],
    }), true)
    assert.match(send.describeAction({
      to: 'owner@example.com', subject: 'S', body: 'B',
      attachments: [{ name: 'r.md', workspace_path: 'r.md' }],
    }), /Attachments: r\.md/)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('gmail attachments: MIME multipart carries exact bytes and names', () => {
  const raw = encodeGmailMessage({
    to: 'owner@example.com', subject: 'Note-taking apps comparison', body: 'Ready.',
    attachments: [
      { name: 'note-taking-apps-report.md', mimeType: 'text/markdown', content: Buffer.from('# Report\n| Notion |') },
      { name: 'cover.png', mimeType: 'image/png', content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    ],
  })
  const mime = Buffer.from(raw, 'base64url').toString('utf8')
  assert.match(mime, /Content-Type: multipart\/mixed/)
  assert.match(mime, /filename="note-taking-apps-report\.md"/)
  assert.match(mime, /filename="cover\.png"/)
  assert.ok(mime.includes(Buffer.from('# Report\n| Notion |').toString('base64')))
  assert.ok(mime.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')))
})

test('gmail attachments: workspace + owned file resolve; unowned file aborts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biz-gmail-attach-'))
  try {
    const workspaceDir = path.join(root, 'workspace')
    const uploadDir = path.join(root, 'uploads')
    await mkdir(path.join(workspaceDir, 'users'), { recursive: true })
    await mkdir(uploadDir, { recursive: true })
    // Discover the per-user workspace root layout via a first resolve
    // failure path is brittle; instead create through file_write tool
    // layout users/<hash>/ used by resolveWorkspaceTarget.
    const { getUserWorkspaceRoot } = await import('./workspace.js')
    const userRoot = await getUserWorkspaceRoot(workspaceDir, 'u1')
    await writeFile(path.join(userRoot, 'report.md'), '# Five apps')
    const fileId = '123e4567-e89b-42d3-a456-426614174000'
    await writeFile(path.join(uploadDir, fileId), Buffer.from([0x89, 0x50]))
    const database = {
      async query(sql, params) {
        if (/FROM attachments/.test(sql)) {
          return params[1] === 'u1'
            ? { rows: [{ original_name: 'cover.png', mime_type: 'image/png', storage_key: fileId }] }
            : { rows: [] }
        }
        return { rows: [] }
      },
    }
    const resolved = await resolveGmailAttachments({
      userId: 'u1', database, workspaceDir, uploadDir,
      attachments: [
        { name: 'report.md', mime_type: 'text/markdown', workspace_path: 'report.md' },
        { name: 'cover.png', file_id: fileId },
      ],
    })
    assert.equal(resolved[0].content.toString(), '# Five apps')
    assert.equal(resolved[1].mimeType, 'image/png')
    await assert.rejects(resolveGmailAttachments({
      userId: 'someone-else', database, workspaceDir, uploadDir,
      attachments: [{ name: 'cover.png', file_id: fileId }],
    }), /not found in your files/)
    await assert.rejects(resolveGmailAttachments({
      userId: 'u1', database, workspaceDir, uploadDir,
      attachments: [{ name: 'x.md', workspace_path: '../secret.md' }],
    }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('gmail send with attachments via app-password passes exact files to SMTP', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biz-gmail-smtp-'))
  try {
    const { getUserWorkspaceRoot } = await import('./workspace.js')
    const workspaceDir = path.join(root, 'workspace')
    const userRoot = await getUserWorkspaceRoot(workspaceDir, 'u-attach-test')
    await writeFile(path.join(userRoot, 'ex25-report.md'), '# Report')
    let mail
    const result = await sendGmail({
      userId: 'u-attach-test',
      input: {
        to: 'owner@example.com', subject: 'Note-taking apps comparison', body: 'Ready.',
        attachments: [{ name: 'ex25-report.md', mime_type: 'text/markdown', workspace_path: 'ex25-report.md' }],
      },
      database: null,
      directCredentials: { email: 'biz@gmail.com', appPassword: 'secret-app-password' },
      transportFactory: () => ({ sendMail: async (message) => { mail = message; return { messageId: 'sent-2' } } }),
      attachmentDirs: { workspaceDir },
    })
    assert.equal(result.sent, true)
    assert.deepEqual(result.attachments, ['ex25-report.md'])
    assert.equal(mail.attachments[0].filename, 'ex25-report.md')
    assert.equal(mail.attachments[0].content.toString(), '# Report')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
