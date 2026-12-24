import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWeekPlanFallback,
  countWords,
  extractPlanAnchors,
  parseWeekPlanRequest,
  weekPlanReplyIsUsable,
} from './week-plan-fallback.js'
import { buildWeekPlanPersonalization } from './week-plan-personalization.js'
import { createGuestService } from '../guest/service.js'

const ownerPersonalization = {
  personalized: true,
  sources: ['your projects', 'your saved preferences and notes'],
  sourceNote: 'Personalized using your projects and your saved preferences and notes.',
  items: [
    { source: 'memory', text: 'Writing JAMB next year; serious lock-in, reading 9-10 hours a day.' },
    { source: 'memory', text: 'Runs grace for real prayers YouTube channel; morning prayer and night prayer every day.' },
    { source: 'project', text: 'Biz: autonomous AI assistant that must handle conversation and lessons with sense.' },
    { source: 'project', text: 'Alpha Study: JAMB study game for students.' },
  ],
}

test('long 900-word week plan parses and fallback is genuinely 900+ words with owner anchors', () => {
  const intent = parseWeekPlanRequest('Plan my week in 900 words, detailed')
  assert.equal(intent.targetWords, 900)
  assert.equal(intent.horizon, 'week')
  const anchors = extractPlanAnchors(ownerPersonalization, 'Plan my week')
  assert.match(anchors.join(' '), /JAMB/)
  assert.match(anchors.join(' '), /prayer/i)
  const reply = buildWeekPlanFallback({ intent, personalization: ownerPersonalization, message: 'Plan my week in 900 words' })
  assert.ok(countWords(reply) >= 900, `words=${countWords(reply)}`)
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
    assert.match(reply, new RegExp(day))
  }
  assert.match(reply, /JAMB study/)
  assert.match(reply, /prayer channel/i)
  assert.match(reply, /Biz/)
  assert.doesNotMatch(reply, /unavailable|provider/i)
  assert.equal(weekPlanReplyIsUsable(reply, intent, anchors), true)
})

test('provider validation rejects unavailable, short and generic replies', () => {
  const intent = parseWeekPlanRequest('Give me a long detailed plan for my week, 900 words')
  const anchors = extractPlanAnchors(ownerPersonalization, '')
  assert.equal(weekPlanReplyIsUsable('AI service unavailable: no configured provider returned a usable response.', intent, anchors), false)
  assert.equal(weekPlanReplyIsUsable('Monday: work. Tuesday: work. Wednesday: work. Thursday: work. Friday: work.', intent, anchors), false)
  const genericLong = Array.from({ length: 7 }, (_, i) =>
    `${['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][i]}: ${'do deep work and review your priorities carefully today '.repeat(18)}`).join('\n')
  assert.ok(countWords(genericLong) >= 738)
  assert.equal(weekPlanReplyIsUsable(genericLong, intent, anchors), false, 'generic plan ignoring JAMB/prayer must be rejected')
})

test('composite plan requests are not hijacked by the pure plan lane', () => {
  assert.equal(parseWeekPlanRequest('Plan my week and draft 3 LinkedIn posts about it'), null)
  assert.equal(parseWeekPlanRequest('Plan my week and email it to me'), null)
  assert.equal(parseWeekPlanRequest('How do I plan my week?'), null)
  assert.ok(parseWeekPlanRequest('Plan my week around JAMB and my prayer channel'))
})

test('personalization ranking keeps old JAMB and prayer commitments', async () => {
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString()
  const database = {
    async query(sql) {
      if (sql.includes('FROM memory_records')) return { rows: [
        { user_id: 'owner', project_id: null, kind: 'fact', content: 'Writing JAMB next year, reading every day for the exam.', updated_at: old },
        { user_id: 'owner', project_id: null, kind: 'fact', content: 'Morning prayer and night prayer on the prayer channel every day.', updated_at: old },
      ] }
      if (sql.includes('FROM projects')) return { rows: [
        { id: 'p1', user_id: 'owner', name: 'Biz', description: 'Autonomous AI project', metadata: {}, updated_at: new Date(Date.now() - 30 * 86_400_000).toISOString() },
      ] }
      return { rows: [] }
    },
  }
  const result = await buildWeekPlanPersonalization({ userId: 'owner', message: 'Plan my week', database })
  assert.equal(result.personalized, true)
  assert.match(result.promptBlock, /JAMB/)
  assert.match(result.promptBlock, /prayer/i)
  assert.match(result.promptBlock, /Biz/)
})

test('guest long week plan never unavailable when provider lanes fail', async () => {
  const provider = {
    id: 'down-provider', model: 'down-model', capabilities: { textGeneration: true },
    async generate() { throw new Error('AI service unavailable: all lanes 429') },
  }
  const guest = createGuestService({
    registry: { list: () => [{ ...provider, available: true }], get: (id) => id === provider.id ? provider : null },
  })
  const result = await guest.processMessage({ message: 'Plan my week in 900 words, make it long and detailed' })
  assert.ok(countWords(result.reply) >= 900, `words=${countWords(result.reply)}`)
  assert.match(result.reply, /Monday/)
  assert.match(result.reply, /Sunday/)
  assert.match(result.reply, /general plan/i)
  assert.doesNotMatch(result.reply, /AI service unavailable/)
})

test('week plan starts today with real dates, holidays light, no template repetition', () => {
  const now = new Date('2026-12-24T03:08:00+01:00') // Thursday
  const intent = parseWeekPlanRequest('plan my week', { now })
  assert.equal(intent.startLabel, 'Thursday 24 December 2026')
  assert.equal(intent.endLabel, 'Wednesday 30 December 2026')
  assert.equal(intent.days[1].holiday, 'Christmas Day')
  const reply = buildWeekPlanFallback({ intent, personalization: ownerPersonalization, message: 'plan my week' })
  assert.match(reply, /Thursday 24 December 2026 \(today\)/)
  assert.match(reply, /Christmas Day/)
  assert.doesNotMatch(reply, /thank God/i)
  assert.doesNotMatch(reply, /choose the single next visible deliverable/i)
  assert.ok((reply.match(/07:00/g) || []).length >= 3, 'clock times present')
  assert.equal(weekPlanReplyIsUsable(reply, intent, extractPlanAnchors(ownerPersonalization, '')), true)
  // Dateless Monday-first template is rejected even when long/personal.
  const dateless = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
    .map((day) => `${day}: JAMB study, prayer channel and Biz. ${'Work hard and review your priorities carefully at night. '.repeat(12)}`)
    .join('\n')
  assert.equal(weekPlanReplyIsUsable(dateless, intent, extractPlanAnchors(ownerPersonalization, '')), false)
})

test('next week starts the coming Monday', () => {
  const intent = parseWeekPlanRequest('plan next week', { now: new Date('2026-12-24T03:08:00+01:00') })
  assert.equal(intent.startLabel, 'Monday 28 December 2026')
  assert.equal(intent.endLabel, 'Sunday 3 January 2027')
})
