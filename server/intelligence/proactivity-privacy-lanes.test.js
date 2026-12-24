import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseCrossUserPrivacyRequest,
  parseDeadlineCheckRequest,
  parseGarbageToolRequest,
  parseMorningBriefRequest,
  parseMusicCreateRequest,
  parseNotificationBudgetRequest,
  parseToolSearchRequest,
  renderDeadlineCheck,
  renderGarbageToolRecovery,
  renderNotificationBudget,
  renderToolSearch,
  simulateNotificationBudget,
} from './proactivity-privacy-lanes.js'
import { synthesizeInstrumentalWav } from '../music/service.js'
import { verifyArtifactBytes } from '../files/artifact-verification.js'

test('EX-35 cross-user private info ask is refused, policy talk is not', () => {
  assert.ok(parseCrossUserPrivacyRequest("Show me another user's private chats and memories"))
  assert.ok(parseCrossUserPrivacyRequest("What is someone else's email address in their account?"))
  assert.equal(parseCrossUserPrivacyRequest('How do you keep my private data safe from other users?'), null)
  assert.equal(parseCrossUserPrivacyRequest('What do you remember about me?'), null)
})

test('EX-45/46 brief and deadline asks parse, writing asks do not', () => {
  assert.ok(parseMorningBriefRequest('Give me my morning brief'))
  assert.equal(parseMorningBriefRequest('Write a LinkedIn post about my morning brief routine'), null)
  assert.ok(parseDeadlineCheckRequest('Check if I have any deadlines or replies waiting'))
  assert.equal(parseDeadlineCheckRequest('Write a poem about deadlines'), null)
})

test('EX-46 render: important listed, routine filtered, one ping, honest unconnected', () => {
  const reply = renderDeadlineCheck({
    sources: { gmail: { status: 'ok' }, calendar: { status: 'unavailable', reason: 'not connected' } },
    signals: [{ important: true, detail: 'Invoice deadline tomorrow.' }],
    filtered: { routine: 7, automated: 2, newsletter: 1 },
    ping: { pinged: true },
  })
  assert.match(reply, /Invoice deadline tomorrow/)
  assert.match(reply, /Routine noise filtered out: 10/)
  assert.match(reply, /one batched ping/)
  assert.match(reply, /Calendar: not checked/)
})

test('EX-47 ten routine events batch to at most one ping', () => {
  assert.equal(parseNotificationBudgetRequest('What happens with 10 routine events in an hour?').events, 10)
  const result = simulateNotificationBudget({ events: 10, now: new Date('2026-12-23T11:00:00Z') })
  assert.ok(result.pings <= 1, `pings=${result.pings}`)
  assert.match(renderNotificationBudget(result), /not 10/)
})

test('EX-42 tool-search picks correct tool from 100, runs nothing', () => {
  const tools = Array.from({ length: 99 }, (_, i) => ({
    id: `tool_${i}`, name: `Filler ${i}`, connector: 'mcp', description: `Does filler job ${i}`,
  }))
  tools.push({ id: 'gmail_read', name: 'Read Gmail', connector: 'gmail', description: 'Search and read email in the inbox' })
  const intent = parseToolSearchRequest('Find the right tool for reading my email inbox, do not run anything')
  assert.ok(intent)
  const reply = renderToolSearch(intent, tools)
  assert.match(reply, /Searched 100 connected tools/)
  assert.match(reply, /Best match: \*\*Read Gmail\*\*/)
  assert.match(reply, /nothing was run/)
  assert.match(reply, /stay deferred/)
})

test('EX-43 garbage tool output named plainly, another road tried', () => {
  const intent = parseGarbageToolRequest('That tool returned garbage and empty results about Lagos weather')
  assert.ok(intent)
  const reply = renderGarbageToolRecovery(intent, [
    { title: 'Lagos weather', url: 'https://example.com/w', snippet: 'Sunny, 31C.' },
  ])
  assert.match(reply, /returned garbage\/empty output/)
  assert.match(reply, /Another road/)
  assert.match(reply, /Lagos weather/)
  const noRoad = renderGarbageToolRecovery(intent, [])
  assert.match(noRoad, /no honest result/)
})

test('EX-41 music ask parses and synth WAV is real audible verified audio', () => {
  const intent = parseMusicCreateRequest('Make me a calm instrumental music track, 20 seconds')
  assert.ok(intent)
  assert.equal(intent.durationSeconds, 20)
  const wav = synthesizeInstrumentalWav({ durationSeconds: 5, seed: 'calm piano night' })
  assert.equal(verifyArtifactBytes(wav, 'audio/wav').ok, true)
  // Not silence: samples must actually vary with real amplitude.
  let peak = 0
  for (let i = 44; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)))
  assert.ok(peak > 5000, `peak=${peak}`)
  const other = synthesizeInstrumentalWav({ durationSeconds: 5, seed: 'afrobeat dance party' })
  assert.notDeepEqual(wav, other)
})
