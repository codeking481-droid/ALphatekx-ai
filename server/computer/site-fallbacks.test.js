import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyInterstitial,
  extractSiteSearchQuery,
  fetchYouTubeFallback,
  interstitialFailureMessage,
  parseYouTubeResultsHtml,
  resolveInterstitialFallback,
  youTubeVideoId,
} from './site-fallbacks.js'

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
const ytHtml = [
  '{"videoRenderer":{"videoId":"abc123XYZ09","thumbnail":{},"title":{"runs":[{"text":"I Built a House"}]},"ownerText":{"runs":[{"text":"MrBeast"}]},"viewCountText":{"simpleText":"10M views"}}}',
  '{"channelRenderer":{"channelId":"UCX6OQ3DkcsbYNE6H8uQQuVA","title":{"simpleText":"MrBeast"},"subscriberCountText":{"simpleText":"300M subscribers"}}}',
].join(',')

test('classifyInterstitial catches blank, consent, bot and login walls, not content', () => {
  assert.equal(classifyInterstitial({ title: 'www.youtube.com', text: '', url: 'https://www.youtube.com/results?search_query=mr+beast' }).kind, 'blank')
  assert.equal(classifyInterstitial({ title: 'Before you continue', text: 'Before you continue to YouTube Reject all Accept all', url: 'https://consent.youtube.com/m?continue=x' }).kind, 'consent')
  assert.equal(classifyInterstitial({ title: 'YouTube', text: 'Our systems have detected unusual traffic from your computer network.', url: 'https://www.youtube.com/results?search_query=x' }).kind, 'bot-wall')
  assert.equal(classifyInterstitial({ title: 'Sign in', text: 'Sign in to continue to this site.', url: 'https://example.com/private' }).kind, 'login-wall')
  assert.equal(classifyInterstitial({ title: 'MrBeast - YouTube', text: 'MrBeast 300M subscribers Videos '.repeat(20), url: 'https://www.youtube.com/@MrBeast' }), null)
  assert.equal(classifyInterstitial({ title: 'Quantum computing - Wikipedia', text: 'Quantum computing is a type of computation whose operations can harness quantum mechanics.', url: 'https://en.wikipedia.org/wiki/Quantum_computing' }), null)
})

test('query and video id extraction generalise across sites and URL shapes', () => {
  assert.equal(extractSiteSearchQuery('https://www.youtube.com/results?search_query=mr+beast'), 'mr beast')
  assert.equal(extractSiteSearchQuery('https://developer.mozilla.org/en-US/search?q=array+map'), 'array map')
  assert.equal(extractSiteSearchQuery('https://example.com/search/quantum+computing'), 'quantum computing')
  assert.equal(youTubeVideoId('https://www.youtube.com/watch?v=abc123XYZ09'), 'abc123XYZ09')
  assert.equal(youTubeVideoId('https://www.youtube-nocookie.com/embed/abc123XYZ09'), 'abc123XYZ09')
  assert.equal(youTubeVideoId('https://youtu.be/abc123XYZ09'), 'abc123XYZ09')
  assert.equal(youTubeVideoId('https://example.com/watch?v=abc123XYZ09'), '')
})

test('parseYouTubeResultsHtml extracts real video and channel cards, deduped', () => {
  const results = parseYouTubeResultsHtml(ytHtml + ytHtml)
  assert.equal(results.length, 2)
  assert.equal(results[0].title, 'I Built a House')
  assert.equal(results[0].channel, 'MrBeast')
  assert.equal(results[1].kind, 'channel')
  assert.match(results[1].views, /300M subscribers/)
})

test('YouTube fallback: oEmbed road for watch URLs', async () => {
  const result = await fetchYouTubeFallback({
    url: 'https://www.youtube.com/watch?v=abc123XYZ09',
    resolveHost: publicDns,
    fetchImpl: async (url) => {
      assert.match(url, /youtube\.com\/oembed/)
      return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ title: 'Real Video', author_name: 'Real Channel' }) }
    },
  })
  assert.equal(result.road, 'youtube-oembed')
  assert.equal(result.results[0].title, 'Real Video')
})

test('YouTube fallback: consent-cookie results road for search URLs, any term', async () => {
  let cookie = ''
  const result = await fetchYouTubeFallback({
    url: 'https://www.youtube.com/results?search_query=some+unseen+term',
    resolveHost: publicDns,
    fetchImpl: async (url, options) => {
      cookie = options.headers.cookie
      assert.match(url, /search_query=some%20unseen%20term/)
      return { ok: true, status: 200, headers: new Headers(), text: async () => ytHtml }
    },
  })
  assert.match(cookie, /SOCS=/)
  assert.equal(result.road, 'youtube-results-fetch')
  assert.equal(result.results.length, 2)
})

test('resolveInterstitialFallback labels fallback evidence honestly, never fake ready', async () => {
  const result = await resolveInterstitialFallback({
    url: 'https://www.youtube.com/results?search_query=mr+beast',
    wall: { kind: 'blank' },
    resolveHost: publicDns,
    fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => ytHtml }),
  })
  assert.equal(result.road, 'youtube-results-fetch')
  assert.match(result.notice, /page itself stayed blank/)
  assert.match(result.notice, /not verified live/)
  assert.match(result.text, /I Built a House/)
})

test('generic site wall falls to scoped web search; total failure names roads tried', async () => {
  const searched = []
  const result = await resolveInterstitialFallback({
    url: 'https://shop.example/search?q=red+shoes',
    wall: { kind: 'bot-wall' },
    search: async (query) => {
      searched.push(query)
      return { results: [{ title: 'Red Shoes', url: 'https://shop.example/p/1', snippet: '£40' }] }
    },
  })
  assert.equal(searched[0], 'site:shop.example red shoes')
  assert.equal(result.road, 'site-search')
  assert.match(result.notice, /bot-check wall/)

  const failed = await resolveInterstitialFallback({
    url: 'https://shop.example/search?q=red+shoes',
    wall: { kind: 'bot-wall' },
    search: async () => ({ results: [] }),
  })
  assert.equal(failed.road, null)
  const message = interstitialFailureMessage({ host: 'shop.example', wall: { kind: 'bot-wall' }, tried: failed.tried })
  assert.match(message, /Nothing was verified/)
  assert.match(message, /Roads tried: web search scoped to shop\.example/)
  assert.match(message, /take over/)
})
