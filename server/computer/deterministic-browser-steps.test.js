import test from 'node:test'
import assert from 'node:assert/strict'
import { deterministicSearchUrl, parseDeterministicStep, runDeterministicStep } from './deterministic-browser-steps.js'

function fakeSession(pages) {
  const visited = []
  let current = null
  return {
    visited,
    page: {
      evaluate: async (_fn, { kind }) => {
        if (kind === 'links') return current.links
        if (kind === 'page') return current.page
        return current[kind] || {}
      },
    },
    navigate: async (url) => {
      visited.push(url)
      current = pages.find((p) => url.startsWith(p.match))
      assert.ok(current, `unexpected navigation ${url}`)
    },
    screenshot: async () => Buffer.from('x'),
  }
}

test('exact hard prompt steps parse search-first', () => {
  const yt = parseDeterministicStep({ topic: 'youtube', goal: 'Start on YouTube, search alphatekx, open the channel, tell me subscriber count and most viewed video' })
  const wiki = parseDeterministicStep({ topic: 'wikipedia', goal: 'open Wikipedia, search Nigeria, open the page, scroll to Economy, tell me one fact' })
  const gh = parseDeterministicStep({ topic: 'github', goal: 'open GitHub, search alphatekx-ai, open the first matching repository, tell me main language' })
  assert.equal(yt.term, 'alphatekx')
  assert.equal(wiki.section, 'Economy')
  assert.equal(gh.term, 'alphatekx-ai')
  assert.match(deterministicSearchUrl(gh), /github\.com\/search\?q=alphatekx-ai&type=repositories/)
})

test('github opens first search result, never guesses github.com/<term>', async () => {
  const session = fakeSession([
    { match: 'https://github.com/search', page: { title: 'Search', url: 'https://github.com/search?q=alphatekx-ai&type=repositories', text: '' },
      links: { links: [{ href: 'https://github.com/codeking481-droid/ALphatekx-ai', text: 'codeking481-droid/ALphatekx-ai' }] } },
    { match: 'https://github.com/codeking481-droid/ALphatekx-ai',
      page: { title: 'GitHub - codeking481-droid/ALphatekx-ai', url: 'https://github.com/codeking481-droid/ALphatekx-ai', text: 'Languages JavaScript 98.8%' },
      githubLanguage: { title: 'x', url: 'https://github.com/codeking481-droid/ALphatekx-ai', language: 'JavaScript', percent: '98.8%' } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'github', goal: 'search alphatekx-ai, open first matching repository, main language' }, session,
  })
  assert.equal(result.verified, true)
  assert.match(result.answer, /JavaScript \(98\.8%\)/)
  assert.ok(!session.visited.includes('https://github.com/alphatekx-ai'))
})

test('youtube unsupported Popular makes no most-viewed claim', async () => {
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'alphatekx - YouTube', url: 'https://www.youtube.com/results?search_query=alphatekx', text: '' },
      links: { links: [{ href: 'https://www.youtube.com/@RisewithAlphatekx', text: 'Alphatekx' }] } },
    { match: 'https://www.youtube.com/@RisewithAlphatekx/videos',
      page: { title: 'Alphatekxai - YouTube', url: 'https://www.youtube.com/@RisewithAlphatekx/videos', text: '' },
      youtubePopular: { url: 'https://www.youtube.com/@RisewithAlphatekx/videos', selected: false, firstTitle: 'Some video', views: '1K views' } },
    { match: 'https://www.youtube.com/@RisewithAlphatekx',
      page: { title: 'Alphatekxai - YouTube', url: 'https://www.youtube.com/@RisewithAlphatekx', text: '3K subscribers' } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search alphatekx, open channel, subscriber count, most viewed' }, session,
  })
  assert.equal(result.verified, false)
  assert.match(result.answer, /no most-viewed claim/)
  assert.doesNotMatch(result.answer, /Most viewed video \(Popular/)
})

test('wikipedia fact only from visited section', async () => {
  const session = fakeSession([
    { match: 'https://en.wikipedia.org/w/index.php', page: { title: 'Search', url: 'https://en.wikipedia.org/w/index.php?search=Nigeria', text: '' },
      links: { links: [{ href: 'https://en.wikipedia.org/wiki/Nigeria', text: 'Nigeria' }] } },
    { match: 'https://en.wikipedia.org/wiki/Nigeria',
      page: { title: 'Nigeria - Wikipedia', url: 'https://en.wikipedia.org/wiki/Nigeria#Economy', text: '' },
      wikiSection: { title: 'Nigeria - Wikipedia', url: 'https://en.wikipedia.org/wiki/Nigeria#Economy', heading: 'Economy', fact: "Nigeria's economy is the third largest in Africa." } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'wikipedia', goal: 'search Nigeria, open page, scroll to Economy, one fact' }, session,
  })
  assert.equal(result.verified, true)
  assert.match(result.answer, /third largest in Africa/)
})

test('MDN dotted term searches whole term and quotes syntax from page', async () => {
  const plan = parseDeterministicStep({ topic: 'mdn', goal: 'search for Array.prototype.map, open matching documentation page, quote Syntax' })
  assert.equal(plan.term, 'Array.prototype.map')
  assert.match(deterministicSearchUrl(plan), /q=Array\.prototype\.map/)
  const session = fakeSession([
    { match: 'https://developer.mozilla.org/en-US/search', page: { title: 'Search', url: 'https://developer.mozilla.org/en-US/search?q=Array.prototype.map', text: '' },
      links: { links: [{ href: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map', text: 'Array.prototype.map()' }] } },
    { match: 'https://developer.mozilla.org/en-US/docs/', page: { title: 'Array.prototype.map() - MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map', text: 'Array.prototype.map Syntax map(callbackFn)' },
      docsSyntax: { title: 'Array.prototype.map() - MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map', syntax: 'map(callbackFn)', text: 'Array.prototype.map Syntax map(callbackFn)' } },
  ])
  const result = await runDeterministicStep({ step: { topic: 'mdn', goal: 'search for Array.prototype.map, quote Syntax' }, session })
  assert.equal(result.verified, true)
  assert.match(result.answer, /map\(callbackFn\)/)
})

test('youtube search-only ends on results, opens no video/channel', async () => {
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'deep sea volcanoes - YouTube', url: 'https://www.youtube.com/results?search_query=deep+sea+volcanoes', text: 'deep sea volcanoes' },
      links: { links: [
        { href: 'https://www.youtube.com/watch?v=1', text: 'Deep Sea Volcanoes Erupting Underwater' },
        { href: 'https://www.youtube.com/@geo', text: 'Geo Channel Deep Sea Volcanoes' },
      ] } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for deep sea volcanoes and report titles visible; do not open or play any video or channel — search results only' }, session,
  })
  assert.equal(result.verified, true)
  assert.equal(session.visited.length, 1)
  assert.match(result.answer, /no video or channel opened/)
})

test('price step: bot wall asks takeover, never guesses price', async () => {
  const session = fakeSession([
    { match: 'https://www.jumia.com.ng/catalog/', page: { title: 'Verify', url: 'https://www.jumia.com.ng/catalog/?q=charger', text: 'captcha verify you are human' },
      links: { links: [] }, price: { title: 'Verify', url: 'https://www.jumia.com.ng/catalog/?q=charger', wall: true, prices: [], text: 'captcha' } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'jumia', goal: 'search for 65W USB-C charger, report visible price; never guess a price' }, session,
  })
  assert.equal(result.verified, false)
  assert.match(result.answer, /take over/)
  assert.doesNotMatch(result.answer, /₦|\$/)
})
