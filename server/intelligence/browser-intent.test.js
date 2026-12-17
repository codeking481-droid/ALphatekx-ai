import test from 'node:test'
import assert from 'node:assert/strict'
import { isBrowserRefusalReply, parseNaturalBrowserRequest } from './browser-intent.js'

const cases = [
  // Owner screenshot bug + variants
  ['open youtube search mr beast', 'task', 'youtube', /search for mr beast/],
  ['Open YouTube and search for MrBeast', 'task', 'youtube', /search for MrBeast/],
  ['abeg open youtube make you search mr beast', 'task', 'youtube', /mr beast/],
  ['search mr beast on youtube', 'task', 'youtube', /search for mr beast/],
  ['find mr beast channel for youtube', 'task', 'youtube', /mr beast channel/],
  ['youtube mr beast', 'task', 'youtube', /search for mr beast/],
  ['I wan see mr beast for youtube', 'task', 'youtube', /mr beast/],
  ['help me open youtube search lofi beats', 'task', 'youtube', /lofi/],
  ['can you open github and search for react', 'task', 'github', /search for react/],
  ['open wikipedia search python', 'task', 'wikipedia', /search for python/],
  ['check mdn for array map', 'task', 'mdn', /array map/],
  ['find the cheapest phone on jumia', 'task', 'jumia', /phone/],
  ['compare iphone 15 on amazon', 'task', 'amazon', /compare/],
  ['open youtube', 'open', 'youtube', null],
  ['go to github abeg', 'open', 'github', null],
  ['open jumia and click the phones category', 'task', 'jumia', /click the phones/],
  ['open testdriller search jamb past questions', 'task', 'testdriller', /jamb/],
  ['read the react docs on hooks', 'task', 'react documentation', /hooks/],
  ['open someunknownshop search red shoes', 'task', 'someunknownshop', /red shoes/],
]

test('natural/vague/Nigerian browser requests route to browser tasks', () => {
  for (const [message, action, topic, goalPattern] of cases) {
    const intent = parseNaturalBrowserRequest(message)
    assert.ok(intent, message)
    assert.equal(intent.action, action, message)
    assert.equal(intent.topic, topic, message)
    if (goalPattern) assert.match(intent.goal, goalPattern, message)
    if (topic !== 'someunknownshop' && topic !== 'react documentation') {
      assert.match(intent.url, /^https:\/\//, message)
    }
  }
})

test('non-browser requests do not route to the browser', () => {
  for (const message of [
    'open my laptop and check the file',
    'search my memory for python',
    'youtube is a video platform, explain it',
    'write a linkedin post about youtube',
    'plan my week',
    'open the browser',
    'what is mr beast net worth',
  ]) {
    assert.equal(parseNaturalBrowserRequest(message), null, message)
  }
})

test('refusal/link-dump replies are recognised', () => {
  assert.equal(isBrowserRefusalReply("I can't open a browser on your behalf in this context. However, here's the direct link — just click it:"), true)
  assert.equal(isBrowserRefusalReply('Opened YouTube and searched for MrBeast.'), false)
})

test('generalisation: any query/action on a known site routes, no keyword dependence', () => {
  for (const message of [
    'open youtube search alphatekx',
    'search youtube for zxqwv random term',
    'show me alphatekx videos on youtube',
    'open alphatekx channel on youtube',
    'how many subscribers does alphatekx have on youtube',
    'youtube alphatekx',
    'find lofi beats videos on youtube',
    'open github search some-random-repo-xyz',
    'check wikipedia for quantum tunnelling',
  ]) {
    const intent = parseNaturalBrowserRequest(message)
    assert.equal(intent?.action, 'task', message)
    assert.ok(intent.goal.length > 10, message)
  }
  assert.match(parseNaturalBrowserRequest('show me alphatekx videos on youtube').goal, /search for alphatekx videos/)
  // Same-chat follow-up inherits the site from history.
  const follow = parseNaturalBrowserRequest('now search alphatekx', {
    history: [{ role: 'user', content: 'open youtube search mr beast' }],
  })
  assert.equal(follow.topic, 'youtube')
  assert.match(follow.goal, /alphatekx/)
})

// Slice A: repeating the same prompt after praise/thank-you must route
// to a fresh live browse again — history (including the previous
// answer) must never turn it into a text-only reply from memory.
test('same prompt repeated after thank-you still routes to live browse', () => {
  const history = [
    { role: 'user', content: 'open youtube search mr beast' },
    { role: 'assistant', content: 'Found MrBeast on YouTube: 400M subscribers.' },
    { role: 'user', content: 'You tried' },
    { role: 'assistant', content: 'Thank you! What would you like me to do next?' },
  ]
  const first = parseNaturalBrowserRequest('open youtube search mr beast')
  const repeat = parseNaturalBrowserRequest('open youtube search mr beast', { history })
  assert.deepEqual(repeat, first)
  assert.equal(repeat.action, 'task')
  assert.match(repeat.goal, /search for mr beast/)
})
