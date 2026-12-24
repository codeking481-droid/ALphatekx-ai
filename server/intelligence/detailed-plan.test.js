import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDetailedPlanFallback,
  countPlanWords,
  detailedPlanReplyIsUsable,
  parseDetailedPlanRequest,
} from './detailed-plan.js'
import { parseWeekPlanRequest } from './week-plan-fallback.js'
import { isWeekOrDayPlanRequest } from './week-plan-personalization.js'
import { createGuestService } from '../guest/service.js'

const AGENCY_900 = 'Write a detailed 900-word plan for launching my agency this week, with milestones, risks and a budget'

test('900-word agency plan routes to detailed plan, never week plan', () => {
  const intent = parseDetailedPlanRequest(AGENCY_900)
  assert.ok(intent)
  assert.equal(intent.targetWords, 900)
  assert.equal(intent.agency, true)
  assert.deepEqual(intent.sections, ['milestones', 'risks', 'budget'])
  assert.equal(parseWeekPlanRequest(AGENCY_900), null)
  assert.equal(isWeekOrDayPlanRequest(AGENCY_900), false)
})

test('detailed agency fallback is genuinely 900+ words with milestones, risks, budget', () => {
  const intent = parseDetailedPlanRequest(AGENCY_900)
  const reply = buildDetailedPlanFallback(intent, AGENCY_900)
  assert.ok(countPlanWords(reply) >= 900, `words=${countPlanWords(reply)}`)
  assert.match(reply, /agency/i)
  assert.match(reply, /## Milestones/)
  assert.match(reply, /## Risks/)
  assert.match(reply, /## Budget/)
  assert.doesNotMatch(reply, /# Your week plan/)
  assert.doesNotMatch(reply, /\bMonday\b[\s\S]*\bTuesday\b[\s\S]*\bWednesday\b/)
  assert.doesNotMatch(reply, /unavailable|provider/i)
  assert.equal(detailedPlanReplyIsUsable(reply, intent), true)
})

test('provider validation rejects week-plan drift, short and sectionless replies', () => {
  const intent = parseDetailedPlanRequest(AGENCY_900)
  const weekDrift = `# Your week plan\n${'Monday Tuesday Wednesday Thursday Friday Saturday Sunday plan your agency work and review. '.repeat(80)}`
  assert.equal(detailedPlanReplyIsUsable(weekDrift, intent), false)
  assert.equal(detailedPlanReplyIsUsable('Agency plan: milestones, risks, budget. Good luck.', intent), false)
  const noSections = `Agency ${'grow clients with outreach and delivery excellence every single day. '.repeat(120)}`
  assert.ok(countPlanWords(noSections) >= 738)
  assert.equal(detailedPlanReplyIsUsable(noSections, intent), false)
  assert.equal(
    detailedPlanReplyIsUsable('AI service unavailable: no configured provider returned a usable response.', intent),
    false,
  )
})

test('generalises beyond agency; pure week plan stays in week lane', () => {
  const startup = parseDetailedPlanRequest(
    'Give me a comprehensive 1200-word roadmap for launching my startup, including milestones, risks and budget',
  )
  assert.ok(startup)
  assert.equal(startup.targetWords, 1200)
  assert.ok(countPlanWords(buildDetailedPlanFallback(startup)) >= 1200)

  const relocation = parseDetailedPlanRequest(
    'Write a detailed plan for relocating to Abuja with milestones, risks and a budget of ₦900,000',
  )
  assert.ok(relocation)
  assert.equal(relocation.budgetAmount, 900000)
  assert.match(buildDetailedPlanFallback(relocation), /₦900,000/)
  assert.equal(parseWeekPlanRequest('Write a detailed plan for relocating to Abuja with milestones, risks and a budget'), null)

  assert.equal(parseDetailedPlanRequest('Plan my week in 900 words, detailed'), null)
  assert.ok(parseWeekPlanRequest('Plan my week in 900 words, detailed'))
  assert.equal(parseDetailedPlanRequest('Plan my week and email it to me'), null)
  assert.equal(
    parseDetailedPlanRequest('Write a detailed 900-word agency plan and email it to me'),
    null,
    'composite send jobs are not hijacked',
  )
})

test('guest 900-word agency plan never unavailable and never a week plan when providers fail', async () => {
  const provider = {
    id: 'down-provider', model: 'down-model', capabilities: { textGeneration: true },
    async generate() { throw new Error('AI service unavailable: all lanes 429') },
  }
  const guest = createGuestService({
    registry: { list: () => [{ ...provider, available: true }], get: (id) => id === provider.id ? provider : null },
  })
  const result = await guest.processMessage({ message: AGENCY_900 })
  assert.ok(countPlanWords(result.reply) >= 900, `words=${countPlanWords(result.reply)}`)
  assert.match(result.reply, /agency/i)
  assert.match(result.reply, /Milestones/)
  assert.match(result.reply, /Risks/)
  assert.match(result.reply, /Budget/)
  assert.doesNotMatch(result.reply, /Your week plan|AI service unavailable/)
})
