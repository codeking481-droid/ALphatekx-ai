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
test('browser-only multi-site hard task decomposes into ordered steps, MCP-proof', () => {
  const prompt = 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count and the title of the most viewed video you can see. Then open Wikipedia, search Nigeria, open the page, scroll to Economy, and tell me one fact from that section. Then open GitHub, search alphatekx-ai, open the first matching repository, and tell me its main language. Show me each page in your browser as you go, and give me the three answers with the page titles. Do not log in, do not buy anything, do not submit any form.'
  const intent = parseNaturalBrowserRequest(prompt)
  assert.equal(intent.action, 'task')
  assert.equal(intent.browserOnly, true)
  assert.deepEqual(intent.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])
  assert.match(intent.steps[0].goal, /subscriber count/)
  assert.match(intent.steps[1].goal, /Economy/)
  assert.match(intent.steps[2].goal, /main language/)
  for (const step of intent.steps) assert.match(step.goal, /do not log in/)
  // Multi-site without the browser-only preamble also decomposes.
  const plain = parseNaturalBrowserRequest('open youtube search alphatekx then open wikipedia search Nigeria')
  assert.deepEqual(plain.steps.map((s) => s.topic), ['youtube', 'wikipedia'])
})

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

test('exam pass1 faults: search-only scope, MDN dotted term, price compare decomposition', () => {
  const yt = parseNaturalBrowserRequest('open youtube search deep sea volcanoes')
  assert.match(yt.goal, /search results only/)
  assert.doesNotMatch(yt.goal, /open the most relevant/)
  const mdn = parseNaturalBrowserRequest('open MDN, search for Array.prototype.map, and quote the correct syntax')
  assert.equal(mdn.topic, 'mdn')
  assert.match(mdn.goal, /Array\.prototype\.map/)
  assert.match(mdn.goal, /Syntax section exactly/)
  const price = parseNaturalBrowserRequest('Compare the price of the same 65W USB-C charger on two different shopping sites. Do not buy anything and do not add anything to a cart. If a site shows a bot check, stop and ask me to take over — never guess a price.')
  assert.deepEqual(price.steps.map((s) => s.topic), ['jumia', 'konga'])
  for (const step of price.steps) {
    assert.match(step.goal, /65W USB-C charger/)
    assert.match(step.goal, /never guess a price/)
    assert.match(step.goal, /do not add anything to a cart/)
  }
})
