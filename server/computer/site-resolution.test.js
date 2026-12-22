import test from 'node:test'
import assert from 'node:assert/strict'
import {
  candidateDirectUrls,
  pageMatchesSiteName,
  resolveKnownSiteUrl,
} from './site-resolution.js'
import { parseBingResults, probeDirectSiteCandidates } from './biz-browser.js'
import { parseNaturalBrowserRequest } from '../intelligence/browser-intent.js'
import { resolveBizBrowserTargetUrl } from '../tools/biz-browser.js'

const TASK9_GUARDIAN = 'Open The Guardian international, recover any cookie banner, scroll, open World and a top story, report final title/URL, banner and recovery action, 3 headlines and usability'
const TASK9_BBC = 'Open BBC, recover any cookie banner, scroll, open World and a top story, report final title/URL, banner and recovery action, 3 headlines and usability'
const HARD_PROMPT = 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count and the title of the most viewed video you can see. Then open Wikipedia, search Nigeria, open the page, scroll to Economy, and tell me one fact from that section. Then open GitHub, search alphatekx-ai, open the first matching repository, and tell me its main language. Show me each page in your browser as you go, and give me the three answers with the page titles. Do not log in, do not buy anything, do not submit any form.'

test('known sites and editions resolve directly, no search road', () => {
  assert.equal(resolveKnownSiteUrl('Guardian international'), 'https://www.theguardian.com/international')
  assert.equal(resolveKnownSiteUrl('The Guardian'), 'https://www.theguardian.com/')
  assert.equal(resolveKnownSiteUrl('guardian'), 'https://www.theguardian.com/')
  assert.equal(resolveKnownSiteUrl('BBC'), 'https://www.bbc.com/')
  assert.equal(resolveKnownSiteUrl('BBC news'), 'https://www.bbc.com/news')
  assert.equal(resolveKnownSiteUrl('bbc sport'), 'https://www.bbc.com/sport')
  assert.equal(resolveKnownSiteUrl('some unknown gazette'), null)
})

test('Task 9 Guardian/BBC forms are deterministic navigation with direct URL', () => {
  const guardian = parseNaturalBrowserRequest(TASK9_GUARDIAN)
  assert.equal(guardian?.siteNavigation, true)
  assert.equal(guardian?.url, 'https://www.theguardian.com/international')
  assert.equal(guardian?.steps?.length, 1)
  const bbc = parseNaturalBrowserRequest(TASK9_BBC)
  assert.equal(bbc?.siteNavigation, true)
  assert.equal(bbc?.url, 'https://www.bbc.com/')
})

test('unknown site name navigation keeps the name as topic for resolution roads', () => {
  const intent = parseNaturalBrowserRequest(
    'Open Example Gazette, recover any cookie banner, scroll, open World and a top story, report final title and usability',
  )
  assert.equal(intent?.siteNavigation, true)
  assert.equal(intent?.topic, 'example gazette')
  assert.equal(intent?.url, undefined)
})

test('exact hard prompt decomposition is unchanged (guest checkpoint)', () => {
  const intent = parseNaturalBrowserRequest(HARD_PROMPT)
  assert.equal(intent?.steps?.length, 3)
  assert.deepEqual(intent.steps.map((step) => step.topic), ['youtube', 'wikipedia', 'github'])
})

test('agent resolver: known site never touches search', async () => {
  const url = await resolveBizBrowserTargetUrl(
    { topic: 'Guardian international' },
    {
      searchTool: { execute: async () => { throw new Error('search must not run') } },
      fallbackSearch: async () => { throw new Error('search must not run') },
    },
  )
  assert.equal(url, 'https://www.theguardian.com/international')
})

test('agent resolver: DuckDuckGo challenged falls through to alternate search', async () => {
  const url = await resolveBizBrowserTargetUrl(
    { topic: 'Example Gazette' },
    {
      searchTool: null,
      fallbackSearch: async () => {
        throw new Error('DuckDuckGo search was challenged (bot/anomaly check) and returned no results.')
      },
      alternateSearch: async () => ({
        results: [{ title: 'Example Gazette — Latest news', url: 'https://www.examplegazette.com/' }],
      }),
      directProbe: async () => { throw new Error('probe must not run after alternate success') },
    },
  )
  assert.equal(url, 'https://www.examplegazette.com/')
})

test('agent resolver: all search challenged falls through to verified direct domain', async () => {
  const url = await resolveBizBrowserTargetUrl(
    { topic: 'Example Gazette' },
    {
      searchTool: null,
      fallbackSearch: async () => { throw new Error('DuckDuckGo search was challenged') },
      alternateSearch: async () => { throw new Error('alternate search challenged') },
      directProbe: async () => ({ title: 'Example Gazette', url: 'https://www.examplegazette.com/' }),
    },
  )
  assert.equal(url, 'https://www.examplegazette.com/')
})

test('agent resolver failure names roads tried, never a simpler-goal dead end', async () => {
  await assert.rejects(
    resolveBizBrowserTargetUrl(
      { topic: 'Example Gazette' },
      {
        searchTool: null,
        fallbackSearch: async () => { throw new Error('DuckDuckGo search was challenged') },
        alternateSearch: async () => { throw new Error('Bing challenged') },
        directProbe: async () => null,
      },
    ),
    (error) => {
      assert.match(error.message, /DuckDuckGo/)
      assert.match(error.message, /alternate search/)
      assert.match(error.message, /direct domain/)
      assert.match(error.message, /exact domain/)
      assert.doesNotMatch(error.message, /simpler goal/i)
      return true
    },
  )
})

test('direct candidates and page verification reject parked/wrong domains', () => {
  assert.ok(candidateDirectUrls('Daily Trust').includes('https://www.dailytrust.com/'))
  assert.equal(pageMatchesSiteName('Example Gazette', {
    title: 'Example Gazette — News', url: 'https://www.examplegazette.com/', text: 'Top stories',
  }), true)
  assert.equal(pageMatchesSiteName('Example Gazette', {
    title: 'examplegazette.com is for sale', url: 'https://www.examplegazette.com/',
    text: 'Buy this domain. Parked domain.',
  }), false)
  assert.equal(pageMatchesSiteName('Example Gazette', {
    title: 'Unrelated Shop', url: 'https://www.examplegazette.com/', text: 'Shoes and bags',
  }), false)
})

test('direct probe verifies candidate page identity before accepting', async () => {
  const fetchImpl = async (url) => ({
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: async () => (String(url).includes('examplegazette.com')
      ? '<html><head><title>Example Gazette — Latest news</title></head><body>Example Gazette top stories and world news today.</body></html>'
      : '<html><head><title>Parked</title></head><body>Domain for sale</body></html>'),
  })
  const probed = await probeDirectSiteCandidates('Example Gazette', {
    fetchImpl,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  })
  assert.equal(probed?.url, 'https://www.examplegazette.com/')
})

test('Bing alternate search results parse with redirect decoding', () => {
  const encoded = Buffer.from('https://www.theguardian.com/international').toString('base64')
  const html = `<ol><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1${encoded}">The Guardian international</a></h2></li></ol>`
  const results = parseBingResults(html)
  assert.equal(results[0]?.url, 'https://www.theguardian.com/international')
})

test('Bing HTML parser uses b_algo h2 cards, excludes Videos nav, keeps snippet', () => {
  const html = `<div class="b_scopebar"><a href="https://www.bing.com/videos/search?q=deep+sea+volcanoes">Videos</a><a href="https://www.bing.com/images/search?q=x">Images</a></div>
  <ol id="b_results"><li class="b_algo"><h2><a href="https://oceanexplorer.noaa.gov/deep">Deep-sea volcanoes | NOAA</a></h2><div class="b_caption"><p>Underwater volcano guide</p></div></li>
  <li class="b_algo"><h2><a href="https://en.wikipedia.org/wiki/Submarine_volcano">Submarine volcano - Wikipedia</a></h2></li></ol>`
  const results = parseBingResults(html)
  assert.deepEqual(results.map((r) => r.title), ['Deep-sea volcanoes | NOAA', 'Submarine volcano - Wikipedia'])
  assert.equal(results[0].snippet, 'Underwater volcano guide')
})

test('extractExactUrls preserves full path/query/hash and derives topic+entity', async () => {
  const { extractExactUrls } = await import('./site-resolution.js')
  const wiki = extractExactUrls('open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence')
  assert.deepEqual(wiki.map(({ url, topic, query }) => ({ url, topic, query })), [{
    url: 'https://en.wikipedia.org/wiki/Quantum_computing',
    topic: 'wikipedia',
    query: 'Quantum computing',
  }])
  const yt = extractExactUrls('open https://www.youtube.com/results?search_query=mr+beast&sp=EgIQAQ%3D%3D please')
  assert.equal(yt[0].url, 'https://www.youtube.com/results?search_query=mr+beast&sp=EgIQAQ%3D%3D')
  assert.equal(yt[0].topic, 'youtube')
  assert.equal(yt[0].query, 'mr beast')
  const gh = extractExactUrls('check github.com/facebook/react/issues?q=is%3Aopen#top')
  assert.equal(gh[0].url, 'https://github.com/facebook/react/issues?q=is%3Aopen#top')
  assert.equal(gh[0].topic, 'github')
  assert.equal(gh[0].query, 'facebook/react')
  // Balanced brackets in a path survive; sentence punctuation does not.
  assert.equal(
    extractExactUrls('see https://en.wikipedia.org/wiki/Map_(mathematics).')[0].url,
    'https://en.wikipedia.org/wiki/Map_(mathematics)',
  )
  // Bare site names, dotted code and emails are not exact pages.
  assert.deepEqual(extractExactUrls('browse muse.ai and tell me what it does'), [])
  assert.deepEqual(extractExactUrls('explain Array.prototype.map syntax'), [])
  assert.deepEqual(extractExactUrls('mail a@example.com/path'), [])
})
