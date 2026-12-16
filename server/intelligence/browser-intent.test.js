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
