import test from 'node:test'
import assert from 'node:assert/strict'
import { parseNaturalBrowserRequest } from './browser-intent.js'

// Browser eval set (Duet priority 3): 40 scored routing cases.
// Routing = correct site/topic/action; planning = goal carries the
// task; observation/clicking are scored by agent-loop fake-page tests.
const BROWSER_CASES = [
  ['open youtube search mr beast', 'youtube'],
  ['Open YouTube and search for MrBeast', 'youtube'],
  ['abeg open youtube make you search mr beast', 'youtube'],
  ['search mr beast on youtube', 'youtube'],
  ['find mr beast channel for youtube', 'youtube'],
  ['youtube mr beast', 'youtube'],
  ['I wan see mr beast for youtube', 'youtube'],
  ['help me open youtube search lofi beats', 'youtube'],
  ['open github and search for react', 'github'],
  ['search react hooks on github', 'github'],
  ['check wikipedia for ada lovelace', 'wikipedia'],
  ['open wikipedia search python', 'wikipedia'],
  ['check mdn for array map', 'mdn'],
  ['find the cheapest phone on jumia', 'jumia'],
  ['compare phones on jumia', 'jumia'],
  ['search for shoes on amazon', 'amazon'],
  ['open amazon search headphones', 'amazon'],
  ['check stack overflow for javascript closure', 'stack overflow'],
  ['search for jobs on linkedin', 'linkedin'],
  ['open reddit search nigeria tech', 'reddit'],
  ['find hotels on booking.com', 'booking'],
  ['search flights on expedia', 'expedia'],
  ['open tiktok search dance', 'tiktok'],
  ['check bbc for nigeria news', 'bbc'],
  ['search python tutorial on coursera', 'coursera'],
  ['open npm search express', 'npm'],
  ['find templates on canva', 'canva'],
  ['search for gigs on fiverr', 'fiverr'],
  ['check testdriller for jamb questions', 'testdriller'],
  ['open gmail', 'gmail'],
  ['search for a blender on konga', 'konga'],
  ['compare laptops on aliexpress', 'aliexpress'],
]
const NON_BROWSER_CASES = [
  'open my laptop files',
  'open vs code on my computer',
  'remember that I like rice',
  'write a poem about rain',
  'plan my week',
  'what is 2 plus 2',
  'draft a linkedin post about python',
  'hello bro how far',
]

test('browser eval set: routing score', () => {
  let passed = 0
  const failures = []
  for (const [message, topic] of BROWSER_CASES) {
    const intent = parseNaturalBrowserRequest(message)
    if (intent && intent.topic === topic) passed += 1
    else failures.push(`${message} -> ${intent?.topic || 'null'} (want ${topic})`)
  }
  for (const message of NON_BROWSER_CASES) {
    if (!parseNaturalBrowserRequest(message)) passed += 1
    else failures.push(`${message} -> routed (want null)`)
  }
  const total = BROWSER_CASES.length + NON_BROWSER_CASES.length
  assert.ok(total >= 40, `eval set has ${total} cases`)
  assert.equal(failures.length, 0, `routing ${passed}/${total}\n${failures.join('\n')}`)
})
