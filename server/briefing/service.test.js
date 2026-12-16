import test from 'node:test'
import assert from 'node:assert/strict'
import {
  composeMorningBrief,
  deliverMorningBrief,
  registerMorningBriefTool,
  scheduleMorningBrief,
} from './service.js'
import { getTool } from '../tools/registry.js'

const until = new Date('2026-12-15T07:00:00.000Z')
const since = new Date('2026-12-14T19:00:00.000Z')

function fixtureFetchers() {
  return {
    jobs: async () => [
      { id: 'j1', user_id: 'user-1', status: 'completed', summary: 'Research done' },
      { id: 'j2', user_id: 'user-1', status: 'completed', summary: 'Draft written' },
      { id: 'j3', user_id: 'user-1', status: 'failed', summary: 'Provider timed out' },
      { id: 'j4', user_id: 'user-1', status: 'cancelled', summary: 'Stopped by owner' },
    ],
    scheduledPosts: async () => [
      { id: 'p1', user_id: 'user-1', status: 'published', post_text: 'Day 4 post' },
      { id: 'p2', user_id: 'user-1', status: 'failed', post_text: 'Day 5 post', error_message: 'LinkedIn rejected the post.' },
      { id: 'p3', user_id: 'user-1', status: 'pending', post_text: 'Day 6 post', scheduled_for: '2026-12-15T09:00:00.000Z' },
    ],
    pendingApprovals: async () => [
      { id: 'a1', user_id: 'user-1', description: 'Publish LinkedIn post: Day 6' },
      { id: 'a2', user_id: 'user-1', description: 'Send email to a client' },
    ],
    automationRuns: async () => [
      { id: 'r1', user_id: 'user-1', status: 'success', automation_name: 'Daily research' },
      { id: 'r2', user_id: 'user-1', status: 'success', automation_name: 'LinkedIn series' },
      { id: 'r3', user_id: 'user-1', status: 'failed', automation_name: 'Inbox check', error: 'Gmail not connected.' },
    ],
    notifications: async () => [
      { id: 'n1', user_id: 'user-1', status: 'completed' },
      { id: 'n2', user_id: 'user-1', status: 'failed' },
      { id: 'n3', user_id: 'user-1', status: 'waiting_approval' },
    ],
  }
}

test('morning brief contains every section with correct counts from overnight data', async () => {
  const brief = await composeMorningBrief({ userId: 'user-1', since, until, fetchers: fixtureFetchers() })
  assert.equal(brief.quiet, false)
  assert.deepEqual(brief.counts, {
    jobsCompleted: 2,
    jobsFailed: 1,
    jobsCancelled: 1,
    postsPublished: 1,
    postsFailed: 1,
    postsDue: 1,
    approvalsPending: 2,
    automationsRun: 3,
    automationsSucceeded: 2,
    automationsFailed: 1,
    notifications: 3,
  })
  assert.match(brief.text, /Jobs: 2 completed, 1 failed, 1 cancelled\./)
  assert.match(brief.text, /Failed: Provider timed out/)
  assert.match(brief.text, /Scheduled posts: 1 published, 1 failed, 1 due in the next 24 hours\./)
  assert.match(brief.text, /Post failed: LinkedIn rejected the post\./)
  assert.match(brief.text, /Due 2026-12-15T09:00:00\.000Z: Day 6 post/)
  assert.match(brief.text, /Approvals waiting: 2\./)
  assert.match(brief.text, /Publish LinkedIn post: Day 6/)
  assert.match(brief.text, /Automations: 3 ran \(2 succeeded, 1 failed\)\./)
  assert.match(brief.text, /Inbox check failed: Gmail not connected\./)
  assert.match(brief.text, /Notifications: 3 updates from overnight work\./)
})

test('empty night produces an honest nothing-happened brief with no invented activity', async () => {
  const empty = {
    jobs: async () => [],
    scheduledPosts: async () => [],
    pendingApprovals: async () => [],
    automationRuns: async () => [],
    notifications: async () => [],
  }
  const brief = await composeMorningBrief({ userId: 'user-1', since, until, fetchers: empty })
  assert.equal(brief.quiet, true)
  assert.equal(brief.headline, 'Nothing happened overnight.')
  assert.match(brief.text, /Nothing happened overnight: no jobs ran/)
  assert.ok(Object.values(brief.counts).every((count) => count === 0))
  assert.doesNotMatch(brief.text, /completed,|published,|Approvals waiting: [1-9]/)
})

test('brief only contains the owner\'s data even if a fetcher returns other users\' rows', async () => {
  const fetchers = fixtureFetchers()
  const mixed = {}
  for (const [key, fetcher] of Object.entries(fetchers)) {
    mixed[key] = async (window) => [
      ...(await fetcher(window)),
      { id: 'other', user_id: 'user-2', status: 'completed', summary: 'SECRET other user work', post_text: 'other post', description: 'other approval', automation_name: 'Other automation' },
      { id: 'other2', user_id: 'user-2', status: 'failed', summary: 'other failure', error_message: 'other error', error: 'other run error' },
      { id: 'other3', user_id: 'user-2', status: 'pending', post_text: 'other due post', scheduled_for: '2026-12-15T10:00:00.000Z' },
    ]
  }
  const brief = await composeMorningBrief({ userId: 'user-1', since, until, fetchers: mixed })
  assert.equal(brief.counts.jobsCompleted, 2)
  assert.equal(brief.counts.approvalsPending, 2)
  assert.equal(brief.counts.postsDue, 1)
  assert.doesNotMatch(brief.text, /SECRET|other/)
})

test('default fetchers scope every query to the requesting user', async () => {
  const queries = []
  const database = {
    query: async (sql, params) => {
      queries.push({ sql, params })
      return { rows: [] }
    },
  }
  const brief = await composeMorningBrief({ userId: 'user-9', since, until, database })
  assert.equal(brief.quiet, true)
  assert.equal(queries.length, 5)
  for (const { sql, params } of queries) {
    assert.match(sql, /user_id = \$1/)
    assert.equal(params[0], 'user-9')
  }
})

test('delivery uses injected push only and reports unconfigured push honestly', async () => {
  const sent = []
  const { brief, delivery } = await deliverMorningBrief({
    userId: 'user-1',
    since,
    until,
    fetchers: fixtureFetchers(),
    sendPush: async (request) => {
      sent.push(request)
      return { configured: false, sent: 0, removed: 0, failed: 0 }
    },
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].userId, 'user-1')
  assert.equal(sent[0].notification.title, 'Your morning brief')
  assert.equal(sent[0].notification.body, brief.headline)
  assert.equal(delivery.configured, false)
  assert.equal(delivery.sent, 0)
  assert.match(brief.text, /Jobs: 2 completed/)
})

test('scheduleMorningBrief creates a daily automation once and dedupes after that', async () => {
  const created = []
  const automations = []
  const deps = {
    userId: 'user-1',
    timezone: 'Africa/Lagos',
    hour: 7,
    minute: 0,
    database: {},
    listExisting: async () => automations,
    create: async (input) => {
      created.push(input)
      const automation = { id: 'auto-1', status: 'active', next_run_at: '2026-12-16T06:00:00.000Z', ...input }
      automations.push(automation)
      return automation
    },
  }
  const first = await scheduleMorningBrief(deps)
  assert.equal(first.created, true)
  assert.equal(created.length, 1)
  assert.deepEqual(created[0].schedule, { kind: 'daily', hour: 7, minute: 0 })
  assert.equal(created[0].steps[0].toolId, 'morning_brief')
  assert.deepEqual(created[0].steps[0].input, { deliver: true })

  const second = await scheduleMorningBrief(deps)
  assert.equal(second.created, false)
  assert.equal(second.automation.id, 'auto-1')
  assert.equal(created.length, 1)
})

test('morning_brief tool is read-only, approval-free, and composes real data', async () => {
  const dispose = registerMorningBriefTool({
    compose: async ({ userId }) => composeMorningBrief({ userId, since, until, fetchers: fixtureFetchers() }),
  })
  try {
    const tool = getTool('morning_brief')
    assert.equal(tool.readOnly, true)
    assert.equal(tool.requiresApproval, false)
    assert.equal(tool.validate({}), true)
    assert.equal(tool.validate({ deliver: 'yes' }), false)
    const result = await tool.execute({ input: {}, userId: 'user-1', database: {} })
    assert.equal(result.counts.jobsCompleted, 2)
    assert.equal(tool.verifyResult(result), true)
  } finally {
    dispose()
  }
})

test('quiet brief does not push; important flag marks failures/approvals', async () => {
  const empty = {
    jobs: async () => [], scheduledPosts: async () => [], pendingApprovals: async () => [],
    automationRuns: async () => [], notifications: async () => [],
  }
  let pushes = 0
  const { brief, delivery } = await deliverMorningBrief({
    userId: 'user-1', since, until, fetchers: empty,
    sendPush: async () => { pushes += 1; return { sent: 1 } },
  })
  assert.equal(brief.quiet, true)
  assert.equal(brief.important, false)
  assert.equal(pushes, 0)
  assert.equal(delivery.skipped, 'quiet')
  const active = await composeMorningBrief({ userId: 'user-1', since, until, fetchers: fixtureFetchers() })
  assert.equal(active.important, true)
})
