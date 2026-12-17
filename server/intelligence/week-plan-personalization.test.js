import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWeekPlanPersonalization,
  isWeekOrDayPlanRequest,
} from './week-plan-personalization.js'
import { retrieveContext } from './context.js'
import { createGuestService } from '../guest/service.js'

const NOW = new Date('2026-12-17T08:00:00Z')
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString()

// Mock database that returns every row it was given regardless of the
// WHERE clause, so the tests prove both that queries are user-scoped and
// that foreign rows are dropped in code if they ever slip through.
function mockDatabase({ projects = [], tasks = [], memories = [], conversations = [] } = {}) {
  const calls = []
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params })
      if (sql.includes('FROM projects')) return { rows: projects }
      if (sql.includes('FROM tasks')) return { rows: tasks }
      if (sql.includes('FROM memory_records')) return { rows: memories }
      if (sql.includes('FROM messages m')) return { rows: conversations }
      return { rows: [] }
    },
  }
}

test('week/day plan detection covers week, day and focus requests only', () => {
  for (const message of [
    'Plan my week',
    'Plan my work week end-to-end with priorities',
    'Organize my day tomorrow',
    'What should I focus on today?',
    'Make me a daily plan',
  ]) assert.equal(isWeekOrDayPlanRequest(message), true, message)
  for (const message of [
    'How do I plan my week?',
    'Write a LinkedIn post about planning',
    'What is marketing?',
    '',
  ]) assert.equal(isWeekOrDayPlanRequest(message), false, message)
})

test('relevant own project, goal, preference and conversation personalize the plan', async () => {
  const database = mockDatabase({
    projects: [{
      id: 'p1', user_id: 'user-a', name: 'Alpha Study',
      description: 'JAMB and WAEC study game for students',
      metadata: { goal: 'Reach 500 active students' },
      updated_at: daysAgo(1),
    }],
    tasks: [{
      id: 't1', user_id: 'user-a', project_id: 'p1',
      title: 'Add physics questions', description: '', status: 'pending',
      updated_at: daysAgo(1),
    }],
    memories: [{
      user_id: 'user-a', project_id: null, kind: 'preference',
      content: 'Prefers deep work blocks in the morning.',
      updated_at: daysAgo(2),
    }],
    conversations: [{
      conversation_id: 'c-old', user_id: 'user-a', title: 'Alpha Study launch',
      content: 'I need to finish the Alpha Study onboarding flow this week',
      role: 'user', updated_at: daysAgo(1),
    }],
  })

  const result = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week around Alpha Study', database, now: NOW,
  })

  assert.equal(result.personalized, true)
  const texts = result.items.map(({ text }) => text).join('\n')
  assert.match(texts, /Alpha Study/)
  assert.match(texts, /500 active students/)
  assert.match(texts, /deep work blocks/)
  assert.match(result.promptBlock, /Alpha Study/)
  // Sources are explained generically, without leaking raw memory text.
  assert.match(result.sourceNote, /^Personalized using your/)
  assert.doesNotMatch(result.sourceNote, /Alpha Study|deep work|500/)
  assert.match(result.promptBlock, /never quote saved notes verbatim/)
  // Every query is scoped to the signed-in user.
  assert.ok(database.calls.length >= 4)
  for (const call of database.calls) {
    assert.match(call.sql, /user_id = \$1/)
    assert.deepEqual(call.params, ['user-a'])
  }
})

test('cross-user isolation: another user\'s data never enters the plan', async () => {
  const database = mockDatabase({
    projects: [
      { id: 'p-a', user_id: 'user-a', name: 'Alpha Study', description: 'Study game', updated_at: daysAgo(1) },
      { id: 'p-b', user_id: 'user-b', name: 'Secret Bakery Empire', description: 'User B private project', updated_at: daysAgo(0) },
    ],
    tasks: [
      { id: 't-b', user_id: 'user-b', project_id: 'p-b', title: 'User B private task', status: 'pending', updated_at: daysAgo(0) },
    ],
    memories: [
      { user_id: 'user-b', project_id: null, kind: 'fact', content: 'User B runs a secret bakery.', updated_at: daysAgo(0) },
      { user_id: 'user-a', project_id: null, kind: 'preference', content: 'Prefers morning deep work.', updated_at: daysAgo(1) },
    ],
    conversations: [
      { conversation_id: 'c-b', user_id: 'user-b', title: 'Bakery', content: 'My secret bakery launch is on Friday', role: 'user', updated_at: daysAgo(0) },
    ],
  })

  const result = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week', database, now: NOW,
  })

  assert.equal(result.personalized, true)
  assert.doesNotMatch(result.promptBlock, /Bakery|bakery|User B/)
  assert.match(result.promptBlock, /Alpha Study/)
})

test('guest gets no personal context and no account query runs', async () => {
  const database = {
    async query() { assert.fail('guest planning must not query account data') },
  }
  for (const userId of [null, undefined, '', '   ']) {
    const result = await buildWeekPlanPersonalization({
      userId, message: 'Plan my week', database, now: NOW,
    })
    assert.equal(result.personalized, false)
    assert.equal(result.reason, 'guest')
    assert.deepEqual(result.items, [])
    assert.match(result.sourceNote, /general plan/)
    assert.match(result.promptBlock, /do not claim this plan is personalized/)
  }
})

test('guest service week plan prompt carries the honest generic fallback', async () => {
  const requests = []
  const provider = {
    id: 'guest-plan-test', model: 'guest-plan-model',
    capabilities: { textGeneration: true },
    async generate(request) {
      requests.push(request)
      return { text: 'Monday: focus block. This is a general plan.', model: this.model }
    },
  }
  const guest = createGuestService({
    registry: {
      list: () => [{ ...provider, available: true }],
      get: (id) => id === provider.id ? provider : null,
    },
  })

  const result = await guest.processMessage({ message: 'Plan my week' })

  assert.match(result.reply, /Monday/)
  const system = requests[0].messages[0].content
  assert.match(system, /Guest runtime limitations/)
  assert.match(system, /none available for this request/)
  assert.match(system, /do not claim this plan is personalized/)
})

test('sensitive items are excluded entirely, safe items remain', async () => {
  const database = mockDatabase({
    projects: [{
      id: 'p1', user_id: 'user-a', name: 'Alpha Study',
      description: 'Study game', updated_at: daysAgo(1),
    }],
    memories: [
      { user_id: 'user-a', kind: 'fact', content: 'Bank account balance is low and salary arrives Friday.', updated_at: daysAgo(0) },
      { user_id: 'user-a', kind: 'fact', content: 'Diagnosed with diabetes, medication in the morning.', updated_at: daysAgo(0) },
      { user_id: 'user-a', kind: 'fact', content: 'Contact me at someone@example.com or +234 801 234 5678.', updated_at: daysAgo(0) },
      { user_id: 'user-a', kind: 'fact', content: 'The api key for the deploy is stored in the vault.', updated_at: daysAgo(0) },
      { user_id: 'user-a', kind: 'preference', content: 'Prefers short morning planning sessions.', updated_at: daysAgo(0) },
    ],
    conversations: [{
      conversation_id: 'c1', user_id: 'user-a', title: 'Private',
      content: 'My passport number renewal appointment is next week',
      role: 'user', updated_at: daysAgo(0),
    }],
  })

  const result = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week', database, now: NOW,
  })

  assert.equal(result.personalized, true)
  assert.doesNotMatch(
    result.promptBlock,
    /Bank account|salary|diabetes|medication|example\.com|801 234|api key|passport/i,
  )
  assert.match(result.promptBlock, /Alpha Study/)
  assert.match(result.promptBlock, /short morning planning/)
})

test('stale items are deprioritized and stale irrelevant items dropped', async () => {
  const database = mockDatabase({
    projects: [
      { id: 'p-stale', user_id: 'user-a', name: 'Alpha Study archive', description: 'Old Alpha Study prototype', updated_at: daysAgo(400) },
      { id: 'p-fresh', user_id: 'user-a', name: 'Alpha Study', description: 'Current Alpha Study build', updated_at: daysAgo(1) },
      { id: 'p-ancient', user_id: 'user-a', name: 'Forgotten side project', description: 'Untouched experiment', updated_at: daysAgo(500) },
    ],
  })

  const result = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week around Alpha Study', database, now: NOW,
  })

  const names = result.items.map(({ text }) => text)
  assert.ok(names[0].startsWith('Alpha Study:'), `fresh project first, got: ${names.join(' | ')}`)
  assert.ok(names.some((text) => text.includes('archive')), 'named stale item may still appear, ranked lower')
  assert.ok(
    names.findIndex((text) => text.includes('archive')) >
      names.findIndex((text) => text.startsWith('Alpha Study:')),
  )
  assert.ok(!names.some((text) => text.includes('Forgotten')), 'stale irrelevant project dropped')
})

test('consent: opt-out setting and explicit generic request skip personal data', async () => {
  const database = {
    async query() { assert.fail('opted-out planning must not query account data') },
  }
  const optedOut = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week',
    preferences: { personalization_enabled: false }, database, now: NOW,
  })
  assert.equal(optedOut.personalized, false)
  assert.equal(optedOut.reason, 'opted_out')

  const generic = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my week, but make it a generic plan without using my projects',
    database, now: NOW,
  })
  assert.equal(generic.personalized, false)
  assert.equal(generic.reason, 'user_asked_generic')
  assert.match(generic.sourceNote, /without using your saved/)
})

test('fallback is generic and honest when the account has nothing saved', async () => {
  const result = await buildWeekPlanPersonalization({
    userId: 'user-a', message: 'Plan my day tomorrow',
    database: mockDatabase(), now: NOW,
  })
  assert.equal(result.personalized, false)
  assert.equal(result.reason, 'no_context')
  assert.match(result.sourceNote, /did not find saved projects/)
  assert.match(result.promptBlock, /do not invent projects, goals, deadlines/)
})

test('context wiring: week plan sees own unselected projects, other requests do not', async () => {
  const database = {
    async query(sql, params) {
      if (sql.includes('FROM projects')) {
        return { rows: [{
          id: 'p1', user_id: 'user-a', name: 'Alpha Study',
          description: 'Study game', metadata: {}, updated_at: daysAgo(1),
        }] }
      }
      if (sql.includes('FROM memory_records')) return { rows: [] }
      if (sql.includes('FROM user_settings')) return { rows: [{ preferences: {} }] }
      return { rows: [] }
    },
  }

  const planContext = await retrieveContext({
    userId: 'user-a', message: 'Plan my week', database,
  })
  assert.equal(planContext.project, null)
  assert.equal(planContext.weekPlanPersonalization.personalized, true)
  assert.match(planContext.weekPlanPersonalization.promptBlock, /Alpha Study/)

  const chatContext = await retrieveContext({
    userId: 'user-a', message: 'What is marketing?', database,
  })
  assert.equal(chatContext.weekPlanPersonalization, null)

  const guestContext = await retrieveContext({
    userId: null, message: 'Plan my week',
    database: { async query() { assert.fail('guest context must not query') } },
  })
  assert.equal(guestContext.weekPlanPersonalization.personalized, false)
  assert.deepEqual(guestContext.memories, [])
})
