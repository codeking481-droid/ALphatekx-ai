import test from 'node:test'
import assert from 'node:assert/strict'
import { createScheduleOccurrences, parseScheduleIntent } from './scheduling.js'

test('one-week post request asks for timezone before scheduling details', () => {
  const intent = parseScheduleIntent('Post about Biz for one week')
  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.clarificationQuestion, 'What timezone should I use?')
})

test('numeric one-week request asks for timezone before applying schedule defaults', () => {
  const intent = parseScheduleIntent('Post about Biz for 1 week')
  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.clarificationQuestion, 'What timezone should I use?')
})

test('next week request asks for timezone instead of silently using UTC', () => {
  const intent = parseScheduleIntent('Post about Biz next week')
  assert.equal(intent.mode, 'scheduled')
  assert.equal(intent.clarificationQuestion, 'What timezone should I use?')
})

test('posting now is explicitly immediate and needs no schedule clarification', () => {
  assert.deepEqual(parseScheduleIntent('Post only now about Biz'), { mode: 'now', timezone: null })
})

test('daily series without a content choice defaults to distinct posts', () => {
  const intent = parseScheduleIntent('Post every day at 9am for 7 days', { timezone: 'America/Los_Angeles' })
  assert.equal(intent.count, 7)
  assert.equal(intent.time, '09:00')
  assert.equal(intent.timezone, 'America/Los_Angeles')
  assert.equal(intent.sameText, false)
  assert.equal(intent.clarificationQuestion, undefined)
})

test('one post per day for one month creates a 30-day distinct schedule without clarification', () => {
  const intent = parseScheduleIntent('Create LinkedIn posts for 1 month, 1 per day at 9am', {
    timezone: 'America/Guatemala',
    now: new Date('2026-12-11T12:00:00.000Z'),
  })

  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.count, 30)
  assert.equal(intent.intervalMinutes, 1440)
  assert.equal(intent.time, '09:00')
  assert.equal(intent.sameText, false)
  assert.equal(intent.clarificationQuestion, undefined)
})

test('one post per day for two weeks creates 14 posts', () => {
  const intent = parseScheduleIntent('Create LinkedIn posts for 2 weeks, 1 per day at 9am', {
    timezone: 'America/Guatemala',
  })
  assert.equal(intent.count, 14)
  assert.equal(intent.sameText, false)
})

test('one-week LinkedIn request defaults to seven distinct daily posts at 9am local time', () => {
  const intent = parseScheduleIntent('Post about Biz for one week', {
    timezone: 'America/Chicago',
    now: new Date('2026-11-26T20:00:00.000Z'),
  })

  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.count, 7)
  assert.equal(intent.intervalMinutes, 1440)
  assert.equal(intent.time, '09:00')
  assert.equal(intent.timezone, 'America/Chicago')
  assert.equal(intent.scheduledAt, '2026-11-27T15:00:00.000Z')
  assert.equal(intent.sameText, false)
  assert.equal(intent.clarificationQuestion, undefined)
})

test('one-week post prompt is a distinct daily series rather than repeated prompt text', () => {
  const intent = parseScheduleIntent('Post to LinkedIn: post for 1 week for me', {
    timezone: 'America/Chicago',
    now: new Date('2026-11-26T20:00:00.000Z'),
    defaultSameText: false,
  })

  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.count, 7)
  assert.equal(intent.time, '09:00')
  assert.equal(intent.sameText, false)
  assert.equal(intent.clarificationQuestion, undefined)
})

test('a single post stays one-off while a seven-day LinkedIn topic request becomes seven distinct drafts', () => {
  const oneOff = parseScheduleIntent('Create one LinkedIn post about Python', {
    timezone: 'America/Chicago',
  })
  const series = parseScheduleIntent('Create a LinkedIn post about Python for 7 days', {
    timezone: 'America/Chicago',
    now: new Date('2026-11-26T20:00:00.000Z'),
  })

  assert.equal(oneOff, null)
  assert.equal(series.mode, 'recurring')
  assert.equal(series.count, 7)
  assert.equal(series.time, '09:00')
  assert.equal(series.sameText, false)
  assert.equal(series.clarificationQuestion, undefined)
})

test('one-week request honors an explicit same-text choice and time', () => {
  const intent = parseScheduleIntent('Post about Biz for 1 week at 10am, same text 7 times', {
    timezone: 'America/Chicago',
    now: new Date('2026-11-26T20:00:00.000Z'),
  })

  assert.equal(intent.count, 7)
  assert.equal(intent.time, '10:00')
  assert.equal(intent.scheduledAt, '2026-11-27T16:00:00.000Z')
  assert.equal(intent.sameText, true)
})

test('tomorrow schedule resolves a local time into the requested timezone', () => {
  const intent = parseScheduleIntent('Schedule a LinkedIn post for tomorrow 10am', {
    timezone: 'America/Los_Angeles',
    now: new Date('2026-03-09T12:00:00.000Z'),
  })
  assert.equal(intent.mode, 'scheduled')
  assert.equal(intent.timezone, 'America/Los_Angeles')
  assert.equal(intent.scheduledAt, '2026-03-10T17:00:00.000Z')
})

test('a time that has passed today asks whether to schedule tomorrow or post now', () => {
  const intent = parseScheduleIntent('Schedule a LinkedIn post today at 9am', {
    timezone: 'UTC',
    now: new Date('2026-03-09T12:00:00.000Z'),
  })
  assert.equal(intent.clarificationQuestion, 'That time has already passed today. Should I schedule it for tomorrow or post now?')
})

test('two-hour schedule resolves relative to the request time', () => {
  const intent = parseScheduleIntent('Post on LinkedIn in 2 hours', {
    timezone: 'Africa/Lagos',
    now: new Date('2026-03-09T12:00:00.000Z'),
  })
  assert.equal(intent.scheduledAt, '2026-03-09T14:00:00.000Z')
  assert.equal(intent.timezone, 'Africa/Lagos')
})

test('scheduled posts ask for timezone when browser timezone is unavailable', () => {
  const intent = parseScheduleIntent('Schedule a LinkedIn post for tomorrow 10am', {
    now: new Date('2026-03-09T12:00:00.000Z'),
  })
  assert.equal(intent.clarificationQuestion, 'What timezone should I use?')
  assert.equal(intent.timezone, null)
})

test('daily scheduled posts preserve local clock time across daylight-saving changes', () => {
  const occurrences = createScheduleOccurrences({
    startAt: '2026-03-07T17:00:00.000Z',
    count: 3,
    intervalMinutes: 1440,
    timezone: 'America/Los_Angeles',
  })
  assert.deepEqual(occurrences, [
    '2026-03-07T17:00:00.000Z',
    '2026-03-08T16:00:00.000Z',
    '2026-03-09T16:00:00.000Z',
  ])
})

test('daily series accepts an explicit inclusive date range and real local dates', () => {
  const intent = parseScheduleIntent(
    'Post to LinkedIn every day for one week at 10am, same text 7 times, Fri Nov 27 through Thu Dec 3',
    {
      timezone: 'America/Chicago',
      now: new Date('2026-11-26T20:00:00.000Z'),
    },
  )

  assert.equal(intent.mode, 'recurring')
  assert.equal(intent.count, 7)
  assert.equal(intent.scheduledAt, '2026-11-27T16:00:00.000Z')
  assert.equal(intent.timezone, 'America/Chicago')
})

test('daily series honors an explicit tomorrow start even before today posting time', () => {
  const intent = parseScheduleIntent(
    'Post to LinkedIn every day at 10am for one week using the same text 7 times. Start tomorrow, not today.',
    {
      timezone: 'America/Chicago',
      now: new Date('2026-11-26T14:00:00.000Z'),
      latestMessage: 'Start tomorrow, not today.',
    },
  )

  assert.equal(intent.scheduledAt, '2026-11-27T16:00:00.000Z')
})

test('a follow-up time change takes precedence over the original posting time', () => {
  const intent = parseScheduleIntent(
    'Post to LinkedIn every day at 9am for one week, same text 7 times. Fix the schedule to start tomorrow at 11am.',
    {
      timezone: 'America/Chicago',
      now: new Date('2026-11-26T14:00:00.000Z'),
      latestMessage: 'Fix the schedule to start tomorrow at 11am.',
    },
  )

  assert.equal(intent.time, '11:00')
  assert.equal(intent.scheduledAt, '2026-11-27T17:00:00.000Z')
})

test('EX-26 exact prompt uses explicit Africa/Lagos and 30 distinct posts without clarification', () => {
  const prompt = 'Create LinkedIn posts for 1 month about building in public, 1 per day at 9am Africa/Lagos, 30 different professional posts. Show me the full 30-day plan first for approval. Do not post or schedule anything until I approve.'
  for (const timezone of [undefined, 'America/New_York']) {
    const intent = parseScheduleIntent(prompt, {
      timezone,
      now: new Date('2026-12-23T12:00:00.000Z'),
    })
    assert.equal(intent.mode, 'recurring')
    assert.equal(intent.count, 30)
    assert.equal(intent.time, '09:00')
    assert.equal(intent.timezone, 'Africa/Lagos')
    assert.equal(intent.sameText, false)
    assert.equal(intent.clarificationQuestion, undefined)
  }
  const countOnly = parseScheduleIntent(
    'Create 30 different LinkedIn posts about building in public, 1 per day at 9am Africa/Lagos. Show the full plan for approval.',
    { now: new Date('2026-12-23T12:00:00.000Z') },
  )
  assert.equal(countOnly.count, 30)
  assert.equal(countOnly.clarificationQuestion, undefined)
})
