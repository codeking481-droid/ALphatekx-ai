// Phase 5 mock acceptance: "Create LinkedIn posts for 1 month, 1 per day at
// 9am, show 30-day plan first." Fully offline: deterministic fixture plan,
// in-memory mock database, mock LinkedIn API. No real posting.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { encryptLinkedInToken } from './crypto.js'
import { createLinkedInPost, publishLinkedInPost, validatePostSchedule } from './service.js'
import { publishDueLinkedInPosts } from './scheduler.js'
import { registerLinkedInTools } from './tools.js'
import { getTool } from '../tools/registry.js'
import { parseScheduleIntent } from '../intelligence/scheduling.js'
import { generateLinkedInDrafts, hasPidginMarkers } from '../intelligence/linkedin-draft-generation.js'
import { createLinkedInDraft } from '../intelligence/linkedin-draft.js'

const userId = 'linkedin-acceptance-user'
const encryptionKey = randomBytes(32).toString('base64')
const env = {
  LINKEDIN_CLIENT_ID: 'test-client-id',
  LINKEDIN_CLIENT_SECRET: 'test-client-secret',
  LINKEDIN_REDIRECT_URI: 'https://example.invalid/api/linkedin/callback',
  LINKEDIN_API_VERSION: '202611',
  LINKEDIN_TOKEN_ENCRYPTION_KEY: encryptionKey,
}
const TIMEZONE = 'Africa/Lagos'

const TOPICS = [
  'Clear communication in remote teams', 'Building trust with clients',
  'Time management for founders', 'The value of consistent branding',
  'Learning from customer feedback', 'Effective delegation',
  'Writing proposals that win work', 'Networking with intention',
  'Managing cash flow carefully', 'Hiring for attitude and skill',
  'Productivity without burnout', 'The discipline of follow-up',
  'Pricing your services with confidence', 'Mentorship in business',
  'Digital tools for small teams', 'Handling difficult conversations',
  'Building a personal brand', 'Customer service excellence',
  'Planning a productive week', 'The power of saying no',
  'Continuous learning for professionals', 'Presenting ideas clearly',
  'Building systems that scale', 'Resilience during slow seasons',
  'Collaboration across time zones', 'Measuring what matters',
  'Integrity in leadership', 'Turning setbacks into lessons',
  'Preparing for new opportunities', 'Gratitude in professional life',
]
const POSTS = TOPICS.map((topic, index) => [
  `${topic} is a subject every professional should take seriously.`,
  `In practice, ${topic.toLowerCase()} improves results when it is treated as a daily discipline rather than an occasional effort. Small, consistent actions compound over time and create visible progress for clients and colleagues alike.`,
  `What is one step you will take this week to strengthen this area of your work?`,
  '#Leadership #BusinessGrowth #ProfessionalDevelopment',
].join('\n\n'))

// Start on the 20th of next month at 09:00 Africa/Lagos (08:00 UTC) so the
// 30-day run always crosses a month boundary and is always in the future.
function planStart() {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 20, 8, 0, 0))
}
function planSchedule() {
  return {
    mode: 'recurring',
    scheduledAt: planStart().toISOString(),
    timezone: TIMEZONE,
    count: 30,
    intervalMinutes: 1440,
    sameText: false,
    texts: POSTS,
  }
}

function createMockDatabase() {
  const approvals = new Map()
  const posts = []
  let sequence = 0
  const connection = {
    linkedin_id: 'linkedin-person-acceptance',
    token_encrypted: encryptLinkedInToken(JSON.stringify({ accessToken: 'test-access-token' }), encryptionKey),
    expires_at: new Date(Date.now() + 60 * 60_000),
  }
  async function query(sql, values = []) {
    if (sql.startsWith('DELETE FROM linkedin_action_approvals WHERE expires_at')) return { rowCount: 0, rows: [] }
    if (sql.startsWith('INSERT INTO linkedin_action_approvals')) {
      approvals.set(values[0], { userId: values[1], action: values[2], payloadHash: values[3] })
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes('DELETE FROM linkedin_action_approvals') && sql.includes('RETURNING user_id')) {
      const approval = approvals.get(values[0])
      if (!approval || approval.userId !== values[1] || approval.action !== values[2] ||
        approval.payloadHash !== values[3]) return { rowCount: 0, rows: [] }
      approvals.delete(values[0])
      return { rowCount: 1, rows: [{ user_id: userId }] }
    }
    if (sql.includes('FROM linkedin_connections')) return { rowCount: 1, rows: [connection] }
    if (sql.includes("SET status = 'published'")) {
      const post = posts.find((p) => p.id === values[0] && p.status === 'publishing')
      if (post) { post.status = 'published'; post.post_id = values[1]; post.error_message = null }
      return { rowCount: post ? 1 : 0, rows: [] }
    }
    if (sql.includes("SET status = 'failed', error_message = $2")) {
      const post = posts.find((p) => p.id === values[0] && p.status === 'publishing')
      if (post) { post.status = 'failed'; post.error_message = values[1] }
      return { rowCount: post ? 1 : 0, rows: [] }
    }
    throw new Error(`Unexpected SQL in mock: ${sql}`)
  }
  return {
    posts,
    query,
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rowCount: 0, rows: [] }
          if (sql.includes('INSERT INTO scheduled_linkedin_posts')) {
            sequence += 1
            const post = {
              id: `scheduled-${sequence}`, user_id: values[0], batch_id: values[2],
              post_text: values[3], scheduled_for: values[4], timezone: values[5],
              status: 'pending', attempts: 0, claimed_at: null, post_id: null, error_message: null,
            }
            posts.push(post)
            return { rowCount: 1, rows: [{ id: post.id, scheduled_for: post.scheduled_for }] }
          }
          if (sql.includes("status = 'publishing'") && sql.includes('uncertain')) {
            for (const post of posts) {
              if (post.status === 'publishing' && post.claimed_at < Date.now() - 10 * 60_000) {
                post.status = 'failed'
                post.error_message = 'The publishing outcome is uncertain; check LinkedIn before retrying.'
                post.claimed_at = null
              }
            }
            return { rowCount: 0, rows: [] }
          }
          if (sql.includes('FOR UPDATE SKIP LOCKED')) {
            const due = posts
              .filter((p) => p.status === 'pending' && new Date(p.scheduled_for).getTime() <= Date.now())
              .sort((a, b) => new Date(a.scheduled_for) - new Date(b.scheduled_for))
              .slice(0, values[0])
            for (const post of due) {
              post.status = 'publishing'; post.claimed_at = Date.now(); post.attempts += 1
            }
            return { rowCount: due.length, rows: due.map((p) => ({ id: p.id, user_id: p.user_id, post_text: p.post_text })) }
          }
          throw new Error(`Unexpected client SQL in mock: ${sql}`)
        },
        release() {},
      }
    },
  }
}

test('owner spec parses to 30 different posts, 1 per day at 09:00 Africa/Lagos', () => {
  const intent = parseScheduleIntent(
    'Create LinkedIn posts for 1 month, 1 per day at 9am, show 30-day plan first',
    { timezone: TIMEZONE, now: new Date('2026-12-14T20:00:00.000Z') },
  )
  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.count, 30)
  assert.equal(intent.intervalMinutes, 1440)
  assert.equal(intent.time, '09:00')
  assert.equal(intent.timezone, TIMEZONE)
  assert.equal(intent.sameText, false)
  assert.equal(intent.scheduledAt, '2026-12-15T08:00:00.000Z')
})

test('30-day plan is shown for approval first; nothing queues before approval, exactly 30 queue after', async () => {
  const database = createMockDatabase()
  const schedule = planSchedule()
  const start = planStart()

  // The approval description is the plan preview shown to the owner.
  const unregister = registerLinkedInTools()
  try {
    const tool = getTool('linkedin_post')
    assert.equal(tool.requiresApproval, true)
    const plan = tool.describeAction({ text: POSTS[0], schedule })
    assert.match(plan, /Schedule 30 LinkedIn posts, 1 per day, a different post each day/)
    assert.match(plan, /Nothing is scheduled until you approve it/)
    for (let day = 1; day <= 30; day += 1) assert.match(plan, new RegExp(`Day ${day} —`))
    assert.ok(plan.includes(TOPICS[0]) && plan.includes(TOPICS[29]))
    assert.ok(plan.includes(start.toISOString()))
  } finally {
    unregister.forEach((remove) => remove())
  }
  assert.equal(database.posts.length, 0)

  // Preview only: no scheduling.
  const preview = await createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: false, database, env,
  })
  assert.equal(preview.preview, true)
  assert.equal(database.posts.length, 0)

  // Scheduling without a valid approval is blocked and queues nothing.
  await assert.rejects(createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: true, database, env,
  }), { status: 403 })
  await assert.rejects(createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: true,
    approvalId: 'A'.repeat(43), database, env,
  }), { status: 409 })
  assert.equal(database.posts.length, 0)

  // After approval: exactly 30 queued, one batch, all pending.
  const result = await createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: true,
    approvalId: preview.approvalId, database, env,
  })
  assert.equal(result.scheduled, true)
  assert.equal(result.count, 30)
  assert.equal(database.posts.length, 30)
  assert.ok(database.posts.every((p) => p.status === 'pending' && p.timezone === TIMEZONE))
  assert.equal(new Set(database.posts.map((p) => p.batch_id)).size, 1)

  // 09:00 Africa/Lagos = 08:00 UTC, consecutive days, across a month boundary.
  const lagos = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const months = new Set()
  database.posts.forEach((post, index) => {
    const instant = new Date(post.scheduled_for)
    const expected = new Date(start.getTime() + index * 86_400_000)
    assert.equal(instant.toISOString(), expected.toISOString(), `day ${index + 1} instant`)
    assert.equal(instant.getUTCHours(), 8)
    assert.equal(instant.getUTCMinutes(), 0)
    assert.match(lagos.format(instant), /09:00$/, `day ${index + 1} Lagos wall time`)
    months.add(instant.getUTCMonth())
    assert.equal(post.post_text, POSTS[index])
  })
  assert.ok(months.size >= 2, 'plan crosses a month boundary')

  // Replaying the consumed approval cannot queue a second batch.
  await assert.rejects(createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: true,
    approvalId: preview.approvalId, database, env,
  }), { status: 409 })
  assert.equal(database.posts.length, 30)
})

test('30 distinct topics and posts; duplicates are rejected at any count', () => {
  assert.equal(new Set(TOPICS.map((t) => t.toLowerCase())).size, 30)
  assert.equal(new Set(POSTS.map((p) => p.trim().toLowerCase())).size, 30)

  const duplicated = [...POSTS]
  duplicated[29] = `  ${POSTS[0].toUpperCase()}  `
  assert.throws(
    () => validatePostSchedule({ ...planSchedule(), texts: duplicated }),
    /30 texts must all be different, you have duplicates/,
  )
  assert.throws(() => validatePostSchedule({
    mode: 'recurring', scheduledAt: planStart().toISOString(), timezone: TIMEZONE,
    count: 2, intervalMinutes: 1440, sameText: false, texts: [POSTS[0], POSTS[0]],
  }), /2 texts must all be different/)
})

test('professional English register: fixture is clean, prompt enforces it, Pidgin drafts are regenerated', async () => {
  for (const post of POSTS) assert.equal(hasPidginMarkers(post), false, post.slice(0, 60))

  const prompts = []
  let call = 0
  const provider = {
    id: 'acceptance-provider', model: 'acceptance-model',
    capabilities: { textGeneration: true, structuredOutput: true },
    async generate(request) {
      prompts.push(request.messages.map(({ content }) => content).join('\n'))
      call += 1
      const draft = call === 1
        ? `${createLinkedInDraft('coding')}\n\nNo wahala bro, we go do am.`
        : createLinkedInDraft('coding')
      return { text: JSON.stringify({ drafts: [draft] }), model: this.model }
    },
  }
  const registry = {
    list: () => [{ ...provider, available: true }],
    get: (id) => (id === provider.id ? provider : null),
  }
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'coding', count: 1,
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(call, 2, 'Pidgin draft rejected and regenerated')
  assert.equal(hasPidginMarkers(drafts[0]), false)
  assert.match(prompts[0], /professional English only/)
  assert.match(prompts[0], /Do not use Pidgin/)
})

test('fallback generation still yields 30 distinct professional drafts when the model fails', async () => {
  const provider = {
    id: 'acceptance-failing-provider', model: 'acceptance-model',
    capabilities: { textGeneration: true, structuredOutput: true },
    async generate() {
      return { text: JSON.stringify({ drafts: [{ text: 'Too short.' }] }), model: this.model }
    },
  }
  const registry = {
    list: () => [{ ...provider, available: true }],
    get: (id) => (id === provider.id ? provider : null),
  }
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'business growth', count: 30,
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(drafts.length, 30)
  assert.equal(new Set(drafts.map((d) => d.trim().toLowerCase())).size, 30)
  assert.ok(drafts.every((d) => !hasPidginMarkers(d)))
})

test('publish failure is reported honestly as not posted, never fake success, and never double-posts', async () => {
  const database = createMockDatabase()
  const schedule = planSchedule()
  const preview = await createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: false, database, env,
  })
  await createLinkedInPost({
    userId, text: POSTS[0], schedule, approved: true,
    approvalId: preview.approvalId, database, env,
  })

  // Day 1 becomes due; the mock LinkedIn API fails with HTTP 500.
  database.posts[0].scheduled_for = new Date(Date.now() - 60_000).toISOString()
  let apiCalls = 0
  const failingFetch = async () => {
    apiCalls += 1
    return new Response(JSON.stringify({ message: 'Internal error' }), { status: 500 })
  }
  const publishWith = (fetchImpl) => ({ userId: uid, text, database: db }) =>
    publishLinkedInPost({ userId: uid, text, database: db, env, fetchImpl })

  const failedRun = await publishDueLinkedInPosts({ database, publish: publishWith(failingFetch) })
  assert.deepEqual(failedRun, { published: 0, failed: 1 })
  assert.equal(database.posts[0].status, 'failed')
  assert.match(database.posts[0].error_message, /LinkedIn request failed \(HTTP 500\)/)
  assert.equal(database.posts[0].post_id, null)
  assert.equal(apiCalls, 1)

  // A scheduler retry does not repost the failed item.
  const retryRun = await publishDueLinkedInPosts({ database, publish: publishWith(failingFetch) })
  assert.deepEqual(retryRun, { published: 0, failed: 0 })
  assert.equal(apiCalls, 1)

  // Direct publish failure also throws with the real reason; no posted:true.
  await assert.rejects(
    publishLinkedInPost({ userId, text: POSTS[1], database, env, fetchImpl: failingFetch }),
    /LinkedIn request failed \(HTTP 500\)/,
  )

  // Day 2 becomes due and succeeds once; rerunning never posts it twice.
  database.posts[1].scheduled_for = new Date(Date.now() - 60_000).toISOString()
  let successCalls = 0
  const successFetch = async () => {
    successCalls += 1
    return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:acceptance-2' } })
  }
  const okRun = await publishDueLinkedInPosts({ database, publish: publishWith(successFetch) })
  assert.deepEqual(okRun, { published: 1, failed: 0 })
  assert.equal(database.posts[1].status, 'published')
  assert.equal(database.posts[1].post_id, 'urn:li:share:acceptance-2')
  const againRun = await publishDueLinkedInPosts({ database, publish: publishWith(successFetch) })
  assert.deepEqual(againRun, { published: 0, failed: 0 })
  assert.equal(successCalls, 1)

  // A post stuck in 'publishing' (crash mid-publish) is marked failed with an
  // honest uncertain outcome and is not blindly reposted.
  database.posts[2].status = 'publishing'
  database.posts[2].claimed_at = Date.now() - 11 * 60_000
  const uncertainRun = await publishDueLinkedInPosts({ database, publish: publishWith(successFetch) })
  assert.deepEqual(uncertainRun, { published: 0, failed: 0 })
  assert.equal(database.posts[2].status, 'failed')
  assert.match(database.posts[2].error_message, /outcome is uncertain/)
  assert.equal(successCalls, 1)
})
