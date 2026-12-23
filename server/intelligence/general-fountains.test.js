import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLongDecadeEssayFallback,
  decadeEssayIsUsable,
  parseLongDecadeEssay,
  parseResearchQuoteBullets,
  renderResearchQuoteBullets,
} from './general-fountains.js'
import { parseGmailSendRequest } from '../tools/gmail.js'
import { resolveLinkedInPostIntent } from './linkedin-post-intent.js'
import { nigerianFilmDecadeReportLines } from './artifact-creation.js'

test('research quote bullets parses as research, never LinkedIn', () => {
  for (const message of [
    'Research the history of Nollywood and give me a quote and bullet points',
    'Research climate adaptation in Lagos, quote one line, then 5 bullet points',
    'Investigate AI agents with a quote and bullets',
    'Research LinkedIn marketing and give me a quote and bullet points',
  ]) {
    const intent = parseResearchQuoteBullets(message)
    assert.ok(intent?.query, message)
    assert.doesNotMatch(intent.query, /quote|bullet/i, message)
  }
  assert.equal(parseResearchQuoteBullets('Draft a LinkedIn post about research, quote and bullets'), null)
  assert.equal(parseResearchQuoteBullets('Research Nollywood'), null)
  const reply = renderResearchQuoteBullets(
    { query: 'Nollywood history', bulletCount: 3 },
    [
      { title: 'Source A', url: 'https://example.com/a', snippet: 'Nollywood grew through home video distribution across Nigeria and the diaspora. It became a major film industry.' },
      { title: 'Source B', url: 'https://example.com/b', snippet: 'Streaming later changed how Nigerian films reached global audiences.' },
      { title: 'Source C', url: 'https://example.com/c', snippet: 'Cinema releases returned alongside YouTube and streaming platforms.' },
    ],
  )
  assert.match(reply, /^## Research: Nollywood history/m)
  assert.match(reply, /> “Nollywood grew through home video/)
  assert.equal((reply.match(/^- \*\*/gm) || []).length, 3)
  assert.doesNotMatch(reply, /LinkedIn draft|Approvals/)
})

test('email draft compose fills subject and body for approval, dictated slots stay exact', () => {
  const composed = parseGmailSendRequest(
    'Draft an email to ada@example.com about the meeting tomorrow, compose the subject and body, stop at approval, do not send.',
  )
  assert.equal(composed.to, 'ada@example.com')
  assert.equal(composed.subject, 'The meeting tomorrow')
  assert.match(composed.body, /^Hello Ada,/)
  assert.match(composed.body, /meeting tomorrow/)
  assert.equal(composed.composed, true)

  const delay = parseGmailSendRequest(
    'Write an email to ada@example.com, you compose subject and body about the delayed delivery. Stop at approval.',
  )
  assert.equal(delay.subject, 'The delayed delivery')
  assert.match(delay.body, /apologise/i)

  const approvalOnly = parseGmailSendRequest(
    'Draft an email to ada@example.com about the invoice payment, stop at approval.',
  )
  assert.equal(approvalOnly.subject, 'The invoice payment')
  assert.match(approvalOnly.body, /invoice payment/i)

  const dictated = parseGmailSendRequest(
    'Draft an email to test@example.com with subject Hello and body This is a test. Stop at approval, do not send.',
  )
  assert.deepEqual(
    { subject: dictated.subject, body: dictated.body, composed: dictated.composed },
    { subject: 'Hello', body: 'This is a test.', composed: undefined },
  )
})

test('long decade essay parses variants and fallback is long, structured, never unavailable', () => {
  for (const message of [
    'Write a long essay on the history of the Nigerian film industry, decade by decade',
    'Write a detailed essay about the history of jazz with sections on each decade',
    'Give me a long history of computing by decade',
  ]) {
    const intent = parseLongDecadeEssay(message)
    assert.ok(intent?.topic, message)
    const essay = buildLongDecadeEssayFallback(intent, intent.nigerianFilm ? nigerianFilmDecadeReportLines().join('\n') : null)
    assert.ok(essay.length > 2500, message)
    assert.doesNotMatch(essay, /unavailable|brain lane/i)
    assert.ok(decadeEssayIsUsable(essay, intent), message)
  }
  const generic = parseLongDecadeEssay('Write a long essay about the history of jazz, decade by decade from the 1920s to the 2020s')
  assert.equal(generic.startDecade, 1920)
  const essay = buildLongDecadeEssayFallback(generic)
  for (const decade of ['1920s', '1950s', '1980s', '2020s']) assert.match(essay, new RegExp(`## The ${decade}`))
  assert.equal(parseLongDecadeEssay('Write a long essay about jazz'), null)
  assert.equal(decadeEssayIsUsable('AI service unavailable', generic), false)
})

test('research wording does not become LinkedIn intent through topic state', () => {
  const intent = resolveLinkedInPostIntent(
    'Research the history of Nollywood and give me a quote and bullet points',
    { history: [{ role: 'user', content: 'Draft a LinkedIn post about AI' }] },
  )
  assert.equal(intent, null)
})
