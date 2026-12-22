import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyConversation, conversationSystemPrompt } from './conversation-intent.js'
import { parseNaturalBrowserRequest } from './browser-intent.js'
import { detectCurrentUiFact } from './current-ui-facts.js'
import { bizBrowserRequiresApproval } from '../tools/biz-browser.js'
import { officialUiLinesAnswerQuestion, parseDeterministicStep, relevantOfficialUiLines, selectOfficialUiResults } from '../computer/deterministic-browser-steps.js'
import { completeBrowserReport } from '../computer/browser-report.js'
import { findUnavailableMessagingService } from './orchestrator.js'

test('WhatsApp mute durations browse official help, never direct memory', () => {
  for (const message of [
    'What mute durations does WhatsApp offer?',
    'WhatsApp mute options',
    'How long can I mute a WhatsApp chat?',
    'Can I mute WhatsApp notifications forever?',
  ]) {
    const classification = classifyConversation(message)
    assert.equal(classification.route, 'browse', message)
    assert.equal(classification.kind, 'current_ui_fact', message)
    const intent = parseNaturalBrowserRequest(message)
    assert.equal(intent.topic, 'WhatsApp official help', message)
    assert.match(decodeURIComponent(intent.url), /site:faq\.whatsapp\.com/, message)
    assert.match(intent.goal, /official WhatsApp help/, message)
    assert.match(intent.goal, /could not be verified/, message)
    assert.match(intent.goal, /do not list guessed options/, message)
    assert.equal(bizBrowserRequiresApproval({ action: 'task', topic: intent.topic, url: intent.url, goal: intent.goal, steps: intent.steps }), false, message)
    assert.equal(parseDeterministicStep(intent.steps[0]).topic, 'official-ui', message)
  }
})

test('general current UI limits, labels and availability verify officially', () => {
  const cases = [
    ['What is the Instagram close friends list limit?', 'help.instagram.com'],
    ['What are the exact current steps to hide last seen on Telegram?', 'telegram.org'],
    ['Does TikTok still have a video length limit option?', 'support.tiktok.com'],
    ['What delete message time limit options does WhatsApp give?', 'faq.whatsapp.com'],
  ]
  for (const [message, domain] of cases) {
    const intent = parseNaturalBrowserRequest(message)
    assert.ok(intent, message)
    assert.match(decodeURIComponent(intent.url), new RegExp(domain.replace('.', '\\.')), message)
    assert.equal(bizBrowserRequiresApproval({ action: 'task', topic: intent.topic, url: intent.url, goal: intent.goal, steps: intent.steps }), false, message)
  }
})

test('follow-up options inherit app feature context', () => {
  const history = [
    { role: 'user', content: 'How do I mute WhatsApp notifications?' },
    { role: 'assistant', content: 'Open the chat and use Mute notifications.' },
  ]
  const fact = detectCurrentUiFact('What options does it give?', { history })
  assert.equal(fact.app, 'WhatsApp')
  assert.equal(fact.domain, 'faq.whatsapp.com')
  assert.equal(classifyConversation('What options does it give?', { history }).route, 'browse')
})

test('stable concepts and advice stay direct, with no invented specifics', () => {
  for (const message of [
    'How do I mute WhatsApp notifications for one person?',
    'Should I mute or archive this chat?',
    'What is the difference between mute and archive on WhatsApp?',
    'Teach me Hooke law for JAMB',
  ]) assert.equal(classifyConversation(message).route, 'direct', message)
  const prompt = conversationSystemPrompt({ classification: classifyConversation('How do I mute WhatsApp notifications?') })
  assert.match(prompt, /Never invent current UI options, durations, limits/)
  assert.match(prompt, /instead of listing guessed choices/)
})

test('official UI road filters domains and extracts only relevant official lines', () => {
  const fact = detectCurrentUiFact('What mute durations does WhatsApp offer?')
  const selected = selectOfficialUiResults([
    { title: 'WhatsApp mute durations blog', href: 'https://example.com/whatsapp-mute', snippet: '8 hours' },
    { title: 'How to mute or unmute individual or group chat notifications', href: 'https://faq.whatsapp.com/694350718331007/', snippet: 'Mute notifications' },
  ], fact)
  assert.equal(selected.length, 1)
  assert.match(selected[0].href, /faq\.whatsapp\.com/)
  const lines = relevantOfficialUiLines(
    'Privacy Policy. You can mute individual or group chat notifications for a specified period. You can choose 8 hours, 1 week, or Always. Download the app.',
    fact,
  )
  assert.ok(lines.some((line) => /8 hours, 1 week, or Always/.test(line)))
  assert.ok(!lines.some((line) => /Privacy Policy|Download the app/.test(line)))
})

test('official UI answer has no contradictory generic field ledger', () => {
  const intent = parseNaturalBrowserRequest('What mute durations does WhatsApp offer?')
  const answer = 'Verified from official WhatsApp help:\n- You can choose 8 hours, 1 week, or Always.\nSource: https://faq.whatsapp.com/694350718331007/'
  assert.equal(completeBrowserReport({ goal: intent.goal, answer, observation: { text: answer } }), answer)
})


test('WhatsApp research is public official-help browsing, not a WhatsApp connector task', () => {
  for (const message of [
    'Research WhatsApp mute durations on Android and iPhone',
    'Search WhatsApp mute durations on Android and iPhone',
    'Find WhatsApp mute duration options on Android and iPhone',
    'Use WhatsApp to research mute durations on Android and iPhone',
  ]) {
    assert.equal(findUnavailableMessagingService(message, []), null, message)
    const fact = detectCurrentUiFact(message)
    assert.equal(fact.app, 'WhatsApp', message)
    assert.equal(fact.domain, 'faq.whatsapp.com', message)
    assert.deepEqual(fact.platforms, ['Android', 'iPhone'], message)
    const intent = parseNaturalBrowserRequest(message)
    assert.equal(intent.topic, 'WhatsApp official help', message)
    assert.match(decodeURIComponent(intent.url), /site:faq\.whatsapp\.com/, message)
    assert.doesNotMatch(decodeURIComponent(intent.url), /site:(?:support\.google\.com|support\.apple\.com)/, message)
    assert.match(intent.goal, /Platform modifier: Android and iPhone/, message)
    assert.match(intent.goal, /official source, which remains WhatsApp help \(faq\.whatsapp\.com\)/, message)
  }
})

test('platform words never override the named or inherited app domain', () => {
  const cases = [
    ['Research Telegram group limits on Android', 'Telegram', 'telegram.org', ['Android']],
    ['Research Spotify download limits on iPhone', 'Spotify', 'support.spotify.com', ['iPhone']],
    ['On iPhone, what are the current Slack message edit limits?', 'Slack', 'slack.com', ['iPhone']],
  ]
  for (const [message, app, domain, platforms] of cases) {
    const fact = detectCurrentUiFact(message)
    assert.equal(fact.app, app, message)
    assert.equal(fact.domain, domain, message)
    assert.deepEqual(fact.platforms, platforms, message)
  }
  const history = [{ role: 'user', content: 'How do I mute WhatsApp notifications?' }]
  const inherited = detectCurrentUiFact('What duration options does it give on Android?', { history })
  assert.equal(inherited.app, 'WhatsApp')
  assert.equal(inherited.domain, 'faq.whatsapp.com')
  assert.deepEqual(inherited.platforms, ['Android'])
  const platformOnly = detectCurrentUiFact('What notification options does Android give?')
  assert.equal(platformOnly.app, 'Android')
  assert.equal(platformOnly.domain, 'support.google.com')
})

test('WhatsApp account actions still require a connected WhatsApp tool', () => {
  for (const message of [
    'Send a WhatsApp message to Ada',
    'Search my WhatsApp messages for invoice',
    'Read my WhatsApp chats',
    'Use WhatsApp to message Ada',
  ]) assert.equal(findUnavailableMessagingService(message, []), 'WhatsApp', message)
})


test('official steps without durations do not answer a duration question', () => {
  const fact = detectCurrentUiFact('Research WhatsApp mute durations on Android and iPhone')
  assert.equal(officialUiLinesAnswerQuestion([
    'Tap Mute notifications.',
    'Select the length of time you would like to mute notifications for, then tap OK.',
  ], fact), false)
  assert.equal(officialUiLinesAnswerQuestion([
    'You can choose 8 hours, 1 week, or Always.',
  ], fact), true)
})

test('official UI completeness: plural durations reject single stray quantity, variant pages penalised', () => {
  const fact = detectCurrentUiFact('What mute durations does WhatsApp offer?')
  assert.equal(officialUiLinesAnswerQuestion([
    'On desktop you can mute for 8 hours.',
  ], fact), false)
  assert.equal(officialUiLinesAnswerQuestion([
    'You can choose 8 hours or Always.',
  ], fact), true)
  const selected = selectOfficialUiResults([
    { title: 'Mute notifications on WhatsApp Desktop community', href: 'https://faq.whatsapp.com/desktop-mute/', snippet: 'mute notifications desktop 8 hours' },
    { title: 'How to mute individual or group chat notifications', href: 'https://faq.whatsapp.com/694350718331007/', snippet: 'mute notifications choose 8 hours, 1 week, or Always' },
  ], fact)
  assert.match(selected[0].href, /694350718331007/)
})
