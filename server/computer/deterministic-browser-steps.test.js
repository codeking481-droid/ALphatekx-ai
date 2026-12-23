import test from 'node:test'
import assert from 'node:assert/strict'
import { deterministicSearchUrl, headlineLinksFromObservation, normalizeYouTubeObservation, ownStorySummary, parseDeterministicStep, parseNavigationStep, selectYouTubeChannel, pickStoryLinks, priceQueryApplied, productIdentityScore, renderDocsReport, renderGitHubRepoReport, renderPriceReport, runDeterministicStep, subscriberEvidence, verifyYouTubeEvidence } from './deterministic-browser-steps.js'

function fakeSession(pages) {
  const visited = []
  let current = null
  return {
    visited,
    page: {
      url: () => current?.page?.url || 'about:blank',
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
      links: { links: [{ href: 'https://github.com/codeking481-droid/ALphatekx-ai', text: 'codeking481-droid/ALphatekx-ai' }] },
      githubSearch: { repos: [{ href: 'https://github.com/codeking481-droid/ALphatekx-ai', fullName: 'codeking481-droid/ALphatekx-ai', owner: 'codeking481-droid', name: 'ALphatekx-ai', text: 'codeking481-droid/ALphatekx-ai' }] } },
    { match: 'https://github.com/codeking481-droid/ALphatekx-ai',
      page: { title: 'GitHub - codeking481-droid/ALphatekx-ai', url: 'https://github.com/codeking481-droid/ALphatekx-ai', text: 'Languages JavaScript 98.8%' },
      githubRepo: { title: 'x', url: 'https://github.com/codeking481-droid/ALphatekx-ai', language: 'JavaScript', percent: '98.8%', stars: '3', lastCommit: { message: 'fix', date: '2026-12-18T00:00:00Z', href: 'https://github.com/codeking481-droid/ALphatekx-ai/commit/abc' }, text: 'Languages JavaScript 98.8%' } },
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
      youtube:{title:'alphatekx - YouTube',url:'https://www.youtube.com/results?search_query=alphatekx',channels:[{name:'Alphatekx',handle:'@RisewithAlphatekx',subscribers:'3K subscribers',href:'https://www.youtube.com/@RisewithAlphatekx'}],videos:[]} },
    { match: 'https://www.youtube.com/@RisewithAlphatekx/videos',
      page: { title: 'Alphatekxai - YouTube', url: 'https://www.youtube.com/@RisewithAlphatekx/videos', text: '' },
      youtubePopular: { url: 'https://www.youtube.com/@RisewithAlphatekx/videos', selected: false, firstTitle: 'Some video', views: '1K views' }, youtube:{title:'Alphatekxai - YouTube',url:'https://www.youtube.com/@RisewithAlphatekx/videos',header:{name:'Alphatekxai',subscribers:'3K subscribers'},videos:[{title:'Some video',href:'https://www.youtube.com/watch?v=1',views:'1K views'}]} },
    { match: 'https://www.youtube.com/@RisewithAlphatekx',
      page: { title: 'Alphatekxai - YouTube', url: 'https://www.youtube.com/@RisewithAlphatekx', text: 'Other 80.4K subscribers' }, youtube:{title:'Alphatekxai - YouTube',url:'https://www.youtube.com/@RisewithAlphatekx',header:{name:'Alphatekxai',handle:'@RisewithAlphatekx',subscribers:'3K subscribers'},videos:[{title:'Some video',href:'https://www.youtube.com/watch?v=1'}]} },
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
      youtube:{title:'deep sea volcanoes - YouTube',url:'https://www.youtube.com/results?search_query=deep+sea+volcanoes',channels:[{name:'Geo Channel',href:'https://www.youtube.com/@geo',subscribers:'80.4K subscribers'}],videos:[
        {href:'https://www.youtube.com/watch?v=1',title:'Deep Sea Volcanoes Erupting Underwater',channel:'Geo Channel'},
        {href:'https://www.youtube.com/watch?v=1&t=42',title:'Deep Sea Volcanoes Erupting Underwater',channel:'Geo Channel'},
        {href:'https://www.youtube.com/watch?v=2',title:'Inside a Submarine Volcano',channel:'Ocean Lab'},
      ]} },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for deep sea volcanoes and report titles visible; do not open or play any video or channel — search results only' }, session,
  })
  assert.equal(result.verified, true)
  assert.equal(session.visited.length, 1)
  assert.match(result.answer, /no video or channel opened/); assert.match(result.answer,/Inside a Submarine Volcano/); assert.doesNotMatch(result.answer,/Geo Channel|80\.4K/); assert.equal((result.answer.match(/Deep Sea Volcanoes Erupting/g)||[]).length,1)
})

test('explicit YouTube search with no exact channel falls back to verified results, no sibling substitution', async () => {
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'lofi beats - YouTube', url: 'https://www.youtube.com/results?search_query=lofi+beats', text: '' },
      youtube: { title: 'lofi beats - YouTube', url: 'https://www.youtube.com/results?search_query=lofi+beats',
        channels: [{ name: 'lofi beats radio', handle: '@lofibeatsradio', subscribers: '9M subscribers', href: 'https://www.youtube.com/@lofibeatsradio' }],
        videos: [{ href: 'https://www.youtube.com/watch?v=1', title: 'lofi hip hop radio beats to relax to' }] } },
    { match: 'https://www.youtube.com/@lofibeats', page: { title: 'YouTube', url: 'https://www.youtube.com/@lofibeats', text: '' },
      youtube: { title: 'YouTube', url: 'https://www.youtube.com/@lofibeats', channels: [], videos: [] } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for lofi beats, open the exact matching channel/result if an exact channel is shown; if no exact channel is shown, report the verified search-result video titles instead and do not substitute a sibling, and report subscriber count and the first five latest video titles from the channel Videos tab in Latest order' },
    session,
  })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /no exact channel was shown, so no channel was substituted/)
  assert.match(result.answer, /lofi hip hop radio beats to relax to/)
  assert.doesNotMatch(result.answer, /9M subscribers|Subscriber count/)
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

test('polluted goals strip instruction clauses; MDN term stays dotted', () => {
  assert.equal(parseDeterministicStep({topic:'mdn',goal:'search for Array.prototype.filter and tell me the syntax'}).term,'Array.prototype.filter')
  assert.equal(parseDeterministicStep({topic:'youtube',goal:'search for deep sea volcanoes and tell me titles, do not open a video'}).term,'deep sea volcanoes')
  assert.equal(parseDeterministicStep({topic:'amazon',goal:'search for AirPods Pro prices and report both'}).term,'AirPods Pro')
})

test('price fallback opens same-shop product page before claiming price', async () => {
  const session=fakeSession([
    {match:'https://www.jumia.com.ng/catalog/',page:{title:'Jumia',url:'https://www.jumia.com.ng/catalog/?q=charger',text:''},links:{links:[]},price:{title:'Jumia',url:'https://www.jumia.com.ng/catalog/?q=charger',wall:false,prices:[],cards:[],text:''}},
    {match:'https://www.jumia.com.ng/?q=',page:{title:'Jumia',url:'https://www.jumia.com.ng/?q=charger',text:''},links:{links:[]},price:{title:'Jumia',url:'https://www.jumia.com.ng/?q=charger',wall:false,prices:[],cards:[],text:''}},
    {match:'https://jumia.com.ng/catalog/',page:{title:'Jumia',url:'https://jumia.com.ng/catalog/?q=charger',text:''},links:{links:[]},price:{title:'Jumia',url:'https://jumia.com.ng/catalog/?q=charger',wall:false,prices:[],cards:[],text:''}},
    {match:'https://www.bing.com/search',page:{title:'Bing',url:'https://www.bing.com/search',text:''},links:{links:[{href:'https://www.jumia.com.ng/65w-usb-c-charger.html',text:'65W USB-C charger price'}]}},
    {match:'https://www.jumia.com.ng/65w-usb-c-charger.html',page:{title:'65W USB-C Charger | Jumia',url:'https://www.jumia.com.ng/65w-usb-c-charger.html',text:''},links:{links:[]},price:{title:'65W USB-C Charger | Jumia',url:'https://www.jumia.com.ng/65w-usb-c-charger.html',wall:false,prices:['₦18,500'],cards:[],h1:'65W USB-C Charger',text:'₦18,500'}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'jumia',goal:'search for 65W USB-C charger, report visible price; never guess'},session})
  assert.equal(result.verified,true)
  assert.match(result.answer,/₦18,500/)
})

test('sentence-form goals never search the whole instruction', () => {
  assert.equal(parseDeterministicStep({topic:'youtube',goal:'search for deep sea volcanoes. Tell me the titles you can see. Do not open any video.'}).term,'deep sea volcanoes')
  assert.equal(parseDeterministicStep({topic:'youtube',goal:'Open YouTube. Search deep sea volcanoes. Report titles visible. Do not open or play any video.'}).term,'deep sea volcanoes')
  assert.equal(parseDeterministicStep({topic:'mdn',goal:'search for Array.prototype.map. Quote the syntax.'}).term,'Array.prototype.map')
  assert.equal(parseDeterministicStep({topic:'jumia',goal:'search for 65W USB-C charger. Report the visible price. Do not buy anything.'}).term,'65W USB-C charger')
})

test('price fallback tries several same-shop candidates, structured seller/url claimed', async () => {
  const empty={title:'Konga',url:'https://www.konga.com/search',wall:false,prices:[],cards:[],text:''}
  const bingHref='https://www.bing.com/ck/a?u=a1'+Buffer.from('https://www.konga.com/product/65w-usb-c-charger-123').toString('base64url')
  const session=fakeSession([
    {match:'https://www.konga.com/search?',page:{title:'Konga',url:'https://www.konga.com/search?query=charger',text:''},links:{links:[]},price:empty},
    {match:'https://www.konga.com/catalogsearch/',page:{title:'Konga',url:'https://www.konga.com/catalogsearch/result/?q=charger',text:''},links:{links:[]},price:empty},
    {match:'https://konga.com/search',page:{title:'Konga',url:'https://konga.com/search?query=charger',text:''},links:{links:[]},price:empty},
    {match:'https://www.bing.com/search',page:{title:'Bing',url:'https://www.bing.com/search',text:''},links:{links:[
      {href:'https://www.konga.com/product/65w-usb-c-charger-stale',text:'65W USB-C charger',aria:''},
      {href:bingHref,text:'Konga Nigeria',aria:''},
    ]}},
    {match:'https://www.konga.com/product/65w-usb-c-charger-stale',page:{title:'Gone',url:'https://www.konga.com/product/65w-usb-c-charger-stale',text:''},links:{links:[]},price:{title:'Gone',url:'https://www.konga.com/product/65w-usb-c-charger-stale',wall:false,prices:[],cards:[],h1:'',text:''}},
    {match:'https://www.konga.com/product/65w-usb-c-charger-123',page:{title:'65W USB-C Charger | Konga',url:'https://www.konga.com/product/65w-usb-c-charger-123',text:''},links:{links:[]},
      price:{title:'65W USB-C Charger | Konga',url:'https://www.konga.com/product/65w-usb-c-charger-123',wall:false,prices:[],cards:[],h1:'65W USB-C Charger',seller:'TechHub NG',
        structured:{title:'65W USB-C Charger',price:'₦21,000',seller:'TechHub NG',href:'https://www.konga.com/product/65w-usb-c-charger-123'},text:'₦21,000'}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'konga',goal:'search for 65W USB-C charger, report visible price; never guess'},session})
  assert.equal(result.verified,true)
  assert.match(result.answer,/₦21,000/)
  assert.match(result.answer,/TechHub NG/)
  assert.match(result.answer,/konga\.com\/product\/65w-usb-c-charger-123/)
})

test('price failure ends back on named shop with takeover, not on Bing', async () => {
  const empty={title:'Jumia',url:'https://www.jumia.com.ng/catalog/?q=charger',wall:false,prices:[],cards:[],text:''}
  const session=fakeSession([
    {match:'https://www.jumia.com.ng/catalog/',page:{title:'Jumia',url:'https://www.jumia.com.ng/catalog/?q=charger',text:''},links:{links:[]},price:empty},
    {match:'https://www.jumia.com.ng/?q=',page:{title:'Jumia',url:'https://www.jumia.com.ng/?q=charger',text:''},links:{links:[]},price:empty},
    {match:'https://jumia.com.ng/catalog/',page:{title:'Jumia',url:'https://jumia.com.ng/catalog/?q=charger',text:''},links:{links:[]},price:empty},
    {match:'https://www.bing.com/search',page:{title:'Bing',url:'https://www.bing.com/search',text:''},links:{links:[]}},
    {match:'https://html.duckduckgo.com/html/',page:{title:'DuckDuckGo',url:'https://html.duckduckgo.com/html/',text:''},links:{links:[]}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'jumia',goal:'search for 65W USB-C charger, report visible price; never guess'},session})
  assert.equal(result.verified,false)
  assert.match(result.answer,/take over/)
  assert.doesNotMatch(result.answer,/₦/)
  assert.match(session.visited.at(-1),/jumia\.com\.ng\/catalog/)
})

test('exact signed-in task 4 goal extracts only the query; bot wall flags takeover', async () => {
  assert.equal(parseDeterministicStep({topic:'youtube',goal:'search for deep sea volcanoes. Search only — do not open any video.'}).term,'deep sea volcanoes')
  assert.equal(parseDeterministicStep({topic:'youtube',goal:'search for deep sea volcanoes tell me titles do not open any video'}).term,'deep sea volcanoes')
  const session = fakeSession([
    { match: 'https://www.jumia.com.ng/catalog/', page: { title: 'Just a moment...', url: 'https://www.jumia.com.ng/catalog/?q=airpods', text: 'checking your browser' },
      links: { links: [] }, price: { title: 'Just a moment...', url: 'https://www.jumia.com.ng/catalog/?q=airpods', wall: true, prices: [], text: 'checking your browser' } },
  ])
  const result = await runDeterministicStep({ step: { topic: 'jumia', goal: 'search for Apple AirPods Pro, report visible price; never guess a price' }, session })
  assert.equal(result.takeover, true)
  assert.equal(result.reason, 'bot_check')
  assert.equal(result.verified, false)
})

test('Task9 navigation: banner dismiss, scroll, World click, story report verified', async () => {
  const goal = 'Open BBC, if a cookie banner appears dismiss it, scroll down, click World, report the banner, the action you took, the top story, and whether the page is usable'
  const plan = parseDeterministicStep({ topic: 'bbc', url: 'https://www.bbc.com/', goal })
  assert.equal(plan.navigation, true)
  assert.deepEqual(plan.actions.map((a) => a.kind), ['banner', 'scroll', 'click', 'headline'])
  let page = 'home'
  let banner = true
  const visited = []
  const session = {
    visited,
    page: {
      waitForTimeout: async () => {},
      evaluate: async (_fn, { kind }) => {
        if (kind === 'dismissBanner') {
          if (!banner) return { clicked: false, bannerPresent: false }
          banner = false
          return { clicked: true, label: 'Reject cookies', bannerPresent: true }
        }
        if (kind === 'scroll') return { moved: true, before: 0, after: 600 }
        if (kind === 'clickLink') { page = 'world'; return { clicked: true, label: 'World', href: 'https://www.bbc.com/news/world' } }
        if (kind === 'reportPage') return page === 'world'
          ? { title: 'World - BBC News', url: 'https://www.bbc.com/news/world', text: 'World news '.repeat(60),
              headings: ['World', 'Leaders reach a major climate agreement after long talks'],
              links: [{ text: 'World' }, { text: 'Leaders reach a major climate agreement after long talks' }, { text: 'Sport' }, { text: 'Business' }] }
          : { title: 'BBC Home', url: 'https://www.bbc.com/', text: 'home '.repeat(60), headings: ['BBC'], links: [{ text: 'World' }] }
        return {}
      },
    },
    navigate: async (url) => { visited.push(url) },
    screenshot: async () => Buffer.from('x'),
  }
  const result = await runDeterministicStep({ step: { topic: 'bbc', url: 'https://www.bbc.com/', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Banner\/popup: appeared and Biz dismissed it by clicking "Reject cookies"/)
  assert.match(result.answer, /Scroll: scrolled down/)
  assert.match(result.answer, /World section: reached/)
  assert.match(result.answer, /Top story: Leaders reach a major climate agreement/)
  assert.match(result.answer, /Page usable: yes/)
  assert.match(result.answer, /Final page: World - BBC News/)
  assert.doesNotMatch(result.answer, /Playwright|daemon|Pricing evidence/)
})

test('Task9 navigation: unreached section is honest Partial, never homepage Done', async () => {
  const goal = 'Open BBC, dismiss any cookie banner, scroll down, click World, report the top story and whether the page is usable'
  const session = {
    page: {
      waitForTimeout: async () => {},
      evaluate: async (_fn, { kind }) => {
        if (kind === 'dismissBanner') return { clicked: false, bannerPresent: false }
        if (kind === 'scroll') return { moved: true }
        if (kind === 'clickLink') return { clicked: false, label: '', href: '' }
        if (kind === 'reportPage') return { title: 'BBC Home', url: 'https://www.bbc.com/', text: 'home '.repeat(60), headings: ['BBC'], links: [{ text: 'Sport' }] }
        return {}
      },
    },
    navigate: async () => {},
    screenshot: async () => Buffer.from('x'),
  }
  const result = await runDeterministicStep({ step: { topic: 'bbc', url: 'https://www.bbc.com/', goal }, session })
  assert.equal(result.verified, false)
  assert.match(result.answer, /^Partial/)
  assert.match(result.answer, /World section: no visible World link/)
  assert.match(result.answer, /Top story: no story headline could be verified/)
})

test('Task9 form: bare scroll, open World and a top story parse as ordered actions', () => {
  const plan = parseDeterministicStep({
    topic: 'guardian international',
    url: 'https://www.theguardian.com/international',
    goal: 'Open The Guardian international, recover any cookie banner, scroll, open World and a top story, report final title/URL, banner and recovery action, 3 headlines and usability',
  })
  assert.equal(plan.navigation, true)
  assert.deepEqual(plan.actions.map((a) => a.kind), ['edition', 'banner', 'scroll', 'click', 'story'])
  assert.equal(plan.actions[3].label, 'World')
  assert.equal(plan.requestedEdition, 'international')
})

test('top story picker rejects logo/home/edition links, picks article', async () => {
  const { pickStoryLink } = await import('./deterministic-browser-steps.js')
  const links = [
    { text: 'British Broadcasting Corporation', href: 'https://www.bbc.com/' },
    { text: 'The Guardian - Back to home The Guardian', href: 'https://www.theguardian.com/us' },
    { text: 'World', href: 'https://www.bbc.com/news/world' },
    { text: 'Leaders reach a major climate agreement after long talks', href: 'https://www.bbc.com/news/articles/c123' },
  ]
  assert.equal(pickStoryLink(links, 'https://www.bbc.com/news/world')?.href,
    'https://www.bbc.com/news/articles/c123')
})
test('unseen variants: wiki first sentence no Economy, youtube channel-bound subs+titles', async () => {
  const wiki = fakeSession([
    { match:'https://en.wikipedia.org/w/index.php', page:{title:'Search',url:'https://en.wikipedia.org/w/index.php?search=photosynthesis',text:''}, links:{links:[{href:'https://en.wikipedia.org/wiki/Photosynthesis',text:'Photosynthesis'}]} },
    { match:'https://en.wikipedia.org/wiki/Photosynthesis', page:{title:'Photosynthesis - Wikipedia',url:'https://en.wikipedia.org/wiki/Photosynthesis',text:''}, wikiLead:{title:'Photosynthesis - Wikipedia',url:'https://en.wikipedia.org/wiki/Photosynthesis',lead:'Photosynthesis is a biological process used by many cellular organisms to convert light energy into chemical energy.',sentence:'Photosynthesis is a biological process used by many cellular organisms to convert light energy into chemical energy.'} },
  ])
  const wr = await runDeterministicStep({step:{topic:'wikipedia',goal:'search photosynthesis, open article, quote the first sentence'},session:wiki})
  assert.equal(wr.verified,true); assert.match(wr.answer,/First sentence/); assert.ok(!wiki.visited.some(u=>u.includes('#Economy')))
  const yt = fakeSession([
    { match:'https://www.youtube.com/results', page:{title:'x',url:'https://www.youtube.com/results?search_query=kurzgesagt',text:'Other 80.3K subscribers'}, youtube:{title:'x',url:'u',channels:[{name:'Other',handle:'@other',subscribers:'80.4K subscribers',href:'https://www.youtube.com/@other'},{name:'Kurzgesagt',handle:'@kurzgesagt',subscribers:'24M subscribers',href:'https://www.youtube.com/@kurzgesagt'}],videos:[]} },
    { match:'https://www.youtube.com/@kurzgesagt', page:{title:'Kurzgesagt - YouTube',url:'https://www.youtube.com/@kurzgesagt',text:'24M subscribers'}, youtube:{title:'Kurzgesagt - YouTube',url:'https://www.youtube.com/@kurzgesagt',header:{name:'Kurzgesagt',handle:'@kurzgesagt',subscribers:'531M subscribers'},videos:[{href:'https://www.youtube.com/watch?v=1',title:'The Egg - A Short Story'}]} },
  ])
  const yr = await runDeterministicStep({step:{topic:'youtube',goal:'search kurzgesagt, open channel, report channel, subscriber count and visible videos'},session:yt})
  assert.match(yr.answer,/Channel: Kurzgesagt/); assert.match(yr.answer,/531M subscribers/); assert.doesNotMatch(yr.answer,/80\.4K|24M subscribers/); assert.match(yr.answer,/The Egg/)
})

test('youtube structured gate rejects other-channel count and chapter/channel titles; unseen term dedupes',()=>{
  const obs=normalizeYouTubeObservation({header:{name:'Unseen Creator',subscribers:'531M subscribers'},channels:[{name:'Other',subscribers:'80.4K subscribers',href:'https://www.youtube.com/@other'}],videos:[
    {title:'A Real Visible Title',href:'https://www.youtube.com/watch?v=a'},
    {title:'A Real Visible Title',href:'https://www.youtube.com/watch?v=a&t=9'},
    {title:'Second | Visible Title',href:'https://www.youtube.com/watch?v=b'}]})
  assert.equal(obs.videos.length,2)
  assert.equal(verifyYouTubeEvidence('Channel: Unseen Creator\nSubscriber count: 531M subscribers.\nVisible videos:\n1. A Real Visible Title\n2. Second | Visible Title',obs),true)
  assert.equal(verifyYouTubeEvidence('Subscriber count: 80.4K subscribers.',obs),false)
  assert.equal(verifyYouTubeEvidence('Visible videos:\n1. Chapter One',obs),false)
})

test('web search: Bing organic h2 cards only, nav Videos excluded, titles-only exact', async () => {
  const plan = parseDeterministicStep({ topic:'web', url:'https://www.bing.com/search?q=deep%20sea%20volcanoes',
    goal:'search the web for deep sea volcanoes and report the result titles visible on the search page; titles only unless more was asked' })
  assert.equal(plan.term,'deep sea volcanoes'); assert.equal(plan.titlesOnly,true); assert.equal(plan.engine,'bing')
  const session=fakeSession([
    {match:'https://www.bing.com/search',page:{title:'deep sea volcanoes - Search',url:'https://www.bing.com/search?q=deep+sea+volcanoes',text:'Videos Images News'},
     webSearch:{title:'deep sea volcanoes - Search',url:'https://www.bing.com/search?q=deep+sea+volcanoes',results:[
       {title:'Videos',href:'https://www.bing.com/videos/search?q=deep+sea+volcanoes'},
       {title:'Images',href:'https://www.bing.com/images/search?q=deep+sea+volcanoes'},
       {title:'Deep-sea volcanoes | NOAA Ocean Exploration',href:'https://oceanexplorer.noaa.gov/deep-sea-volcanoes',snippet:'Underwater volcanoes'},
       {title:'Deep-sea volcanoes | NOAA Ocean Exploration',href:'https://oceanexplorer.noaa.gov/deep-sea-volcanoes'},
       {title:'Submarine volcano - Wikipedia',href:'https://en.wikipedia.org/wiki/Submarine_volcano'},
     ]}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'web',url:'https://www.bing.com/search?q=deep%20sea%20volcanoes',goal:plan.goal},session})
  assert.equal(result.verified,true)
  assert.equal(result.answer,'1. Deep-sea volcanoes | NOAA Ocean Exploration\n2. Submarine volcano - Wikipedia')
  assert.doesNotMatch(result.answer,/Found on page|Videos|Images|https?:|Underwater volcanoes/)
})

test('web search unseen query/engine fallback: Bing wall then DuckDuckGo organic titles', async () => {
  const session=fakeSession([
    {match:'https://www.bing.com/search',page:{title:'Verify',url:'https://www.bing.com/search?q=quantum+gardening',text:'captcha'},
     webSearch:{title:'Verify',url:'https://www.bing.com/search?q=quantum+gardening',wall:true,results:[]}},
    {match:'https://html.duckduckgo.com/html/',page:{title:'quantum gardening',url:'https://html.duckduckgo.com/html/?q=quantum+gardening',text:''},
     webSearch:{title:'quantum gardening',url:'https://html.duckduckgo.com/html/?q=quantum+gardening',results:[
       {title:'Quantum Gardening Basics',href:'https://example.org/quantum-gardening',snippet:'A guide'},
       {title:'News',href:'https://duckduckgo.com/?q=quantum+gardening&ia=news'},
     ]}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'web',goal:'search the web for quantum gardening, titles only'},session})
  assert.equal(result.verified,true); assert.equal(result.answer,'1. Quantum Gardening Basics')
  assert.match(session.visited[0],/bing\.com/); assert.match(session.visited[1],/duckduckgo\.com/)
})

test('web search named unseen engine and titles/links format carries URL without snippet', async () => {
  const plan=parseDeterministicStep({topic:'brave',goal:'search Brave for Lagos tide tables and report result titles and links'})
  assert.equal(plan.engine,'brave'); assert.equal(plan.term,'Lagos tide tables'); assert.equal(plan.titlesOnly,false)
  const session=fakeSession([
    {match:'https://search.brave.com/search',page:{title:'Lagos tide tables',url:'https://search.brave.com/search?q=Lagos+tide+tables',text:''},
     webSearch:{title:'Lagos tide tables',url:'https://search.brave.com/search?q=Lagos+tide+tables',results:[
       {title:'Lagos Tide Times',href:'https://example.org/lagos-tides',snippet:'Daily tide table'}]}},
  ])
  session.page.waitForTimeout=async()=>{}
  const result=await runDeterministicStep({step:{topic:'brave',goal:plan.goal},session})
  assert.equal(result.verified,true); assert.match(result.answer,/example\.org\/lagos-tides/); assert.doesNotMatch(result.answer,/Daily tide table/)
})

test('web search count recovery: quoted DDG Lite 1 of 5 broadens, merges engines, dedupes', async () => {
  const goal = 'search DuckDuckGo Lite for "deep sea volcanoes", give me the first 5 result titles only'
  const plan = parseDeterministicStep({ topic: 'web', goal })
  assert.equal(plan.engine, 'duckduckgo-lite')
  assert.equal(plan.term, '"deep sea volcanoes"')
  assert.equal(plan.requestedCount, 5)
  const session = fakeSession([
    { match: 'https://lite.duckduckgo.com/lite/?q=%22deep', page: { title: 'q', url: 'https://lite.duckduckgo.com/lite/', text: '' },
      webSearch: { title: 'q', url: 'https://lite.duckduckgo.com/lite/', results: [
        { title: 'Submarine volcano - Wikipedia', href: 'https://en.wikipedia.org/wiki/Submarine_volcano' },
      ] } },
    { match: 'https://lite.duckduckgo.com/lite/?q=deep', page: { title: 'q', url: 'https://lite.duckduckgo.com/lite/', text: '' },
      webSearch: { title: 'q', url: 'https://lite.duckduckgo.com/lite/', results: [
        { title: 'Submarine volcano - Wikipedia', href: 'https://en.wikipedia.org/wiki/Submarine_volcano?utm_source=ddg' },
        { title: 'Deep-sea volcanoes | NOAA Ocean Exploration', href: 'https://oceanexplorer.noaa.gov/deep-sea-volcanoes' },
        { title: 'Underwater volcanoes explained', href: 'https://example.org/underwater-volcanoes', snippet: 'Deep sea volcanoes explained' },
      ] } },
    { match: 'https://www.bing.com/search?q=deep', page: { title: 'q', url: 'https://www.bing.com/search', text: '' },
      webSearch: { title: 'q', url: 'https://www.bing.com/search', results: [
        { title: 'Deep-sea volcanoes | NOAA Ocean Exploration', href: 'https://www.oceanexplorer.noaa.gov/deep-sea-volcanoes/' },
        { title: 'Hydrothermal vents and volcanoes', href: 'https://example.net/vents', snippet: 'Deep sea volcanoes and hydrothermal vents' },
        { title: 'Volcanoes beneath the waves', href: 'https://example.com/beneath-waves', snippet: 'Deep sea volcanoes beneath ocean waves' },
      ] } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, true)
  assert.equal(result.answer.split('\n').length, 5)
  assert.match(result.answer, /^1\. Submarine volcano - Wikipedia$/m)
  assert.match(result.answer, /^5\. Volcanoes beneath the waves$/m)
  assert.equal((result.answer.match(/NOAA Ocean Exploration/g) || []).length, 1)
  assert.match(session.visited[0], /lite\.duckduckgo\.com.*%22deep/)
  assert.match(session.visited[1], /lite\.duckduckgo\.com.*q=deep/)
  assert.match(session.visited[2], /bing\.com/)
})

test('web search count recovery: still short after broadening/other engines is honest partial', async () => {
  const goal = 'search the web for "obscure quoted topic xyz", first five titles only'
  const one = [{ title: 'Obscure quoted topic xyz result', href: 'https://example.org/only', snippet: 'obscure quoted topic xyz' }]
  const pageFor = (match) => ({ match, page: { title: 'q', url: match, text: '' },
    webSearch: { title: 'q', url: match, results: one } })
  const session = fakeSession([
    pageFor('https://www.bing.com/search'),
    pageFor('https://html.duckduckgo.com/html/'),
    pageFor('https://lite.duckduckgo.com/lite/'),
    pageFor('https://search.brave.com/search'),
    pageFor('https://www.mojeek.com/search'),
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, false)
  assert.equal(result.state, 'partial')
  assert.match(result.answer, /1\. Obscure quoted topic xyz result/)
  assert.match(result.answer, /Only 1 of the 5 requested/)
  assert.match(result.answer, /no titles were invented/)
  assert.ok(session.visited.length > 3, 'broadened and other-engine roads were tried')
})

test('web search exact titles first five URLs: full phrase, relevance, URL text', async () => {
  const goal = 'Search web for deep sea volcanoes list exact titles first five URLs'
  const plan = parseDeterministicStep({ topic: 'web', goal })
  assert.equal(plan.term, 'deep sea volcanoes'); assert.equal(plan.requestedCount, 5)
  assert.equal(plan.includeUrls, true); assert.equal(plan.exactTitles, true); assert.equal(plan.titlesOnly, false)
  const session = fakeSession([{ match: 'https://www.bing.com/search', page: { title: 'deep sea volcanoes - Search', url: 'https://www.bing.com/search?q=deep+sea+volcanoes', text: '' },
    webSearch: { title: 'deep sea volcanoes - Search', url: 'https://www.bing.com/search?q=deep+sea+volcanoes', results: [
      { title: 'DeepL Translator', href: 'https://www.deepl.com/translator', snippet: 'Translate with deep learning' },
      { title: 'Deep-sea volcanoes | NOAA', href: 'https://oceanexplorer.noaa.gov/deep-sea-volcanoes', snippet: 'Underwater volcanoes' },
      { title: 'Submarine volcano - Wikipedia', href: 'https://en.wikipedia.org/wiki/Submarine_volcano', snippet: 'Ocean floor volcano' },
      { title: 'Underwater volcanoes explained', href: 'https://example.org/underwater-volcanoes', snippet: 'Deep sea volcanoes' },
      { title: 'Volcanoes beneath the sea', href: 'https://example.org/beneath-sea', snippet: 'Deep ocean volcanoes' },
      { title: 'Ocean volcanoes', href: 'https://example.org/ocean-volcanoes', snippet: 'Deep sea volcanic systems' },
    ] } }])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, true)
  assert.match(session.visited[0], /q=deep%20sea%20volcanoes/)
  assert.equal(result.answer.split('\n').length, 5)
  assert.doesNotMatch(result.answer, /DeepL/)
  assert.match(result.answer, /^1\. Deep-sea volcanoes \| NOAA — https:\/\/oceanexplorer\.noaa\.gov/m)
})

test('web search DDG sufficient relevant count: exact DOM order, no recovery, full title/URL, no snippets', async () => {
  const longTitle = `Deep sea volcanoes ${'exact title '.repeat(35)}`.trim()
  const longUrl = `https://example.org/deep-sea-volcanoes/${'exact-path-'.repeat(20)}?q=deep+sea+volcanoes`
  const goal = 'Search DuckDuckGo for deep sea volcanoes, give me the first five result titles and URLs exactly'
  const session = fakeSession([
    { match: 'https://html.duckduckgo.com/html/', page: { title: 'deep sea volcanoes', url: 'https://html.duckduckgo.com/html/?q=deep+sea+volcanoes', text: '' },
      webSearch: { title: 'deep sea volcanoes', url: 'https://html.duckduckgo.com/html/?q=deep+sea+volcanoes', results: [
        { title: 'Submarine volcano - Wikipedia', href: 'https://en.wikipedia.org/wiki/Submarine_volcano', snippet: 'SNIPPET ONE' },
        { title: 'DeepL Translator', href: 'https://www.deepl.com/translator', snippet: 'Translate' },
        { title: longTitle, href: longUrl, snippet: 'SNIPPET TWO' },
        { title: 'Underwater volcanoes explained', href: 'https://example.org/underwater-volcanoes', snippet: 'SNIPPET THREE' },
        { title: 'Volcanoes beneath the sea', href: 'https://example.org/beneath-sea', snippet: 'SNIPPET FOUR' },
        { title: 'Ocean volcanoes', href: 'https://example.org/ocean-volcanoes', snippet: 'SNIPPET FIVE' },
        { title: 'Deep sea volcanoes highest scoring later result', href: 'https://example.org/later', snippet: 'SNIPPET SIX' },
      ] } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, true)
  assert.equal(session.visited.length, 1)
  assert.deepEqual(result.answer.split('\n'), [
    '1. Submarine volcano - Wikipedia — https://en.wikipedia.org/wiki/Submarine_volcano',
    `2. ${longTitle} — ${longUrl}`,
    '3. Underwater volcanoes explained — https://example.org/underwater-volcanoes',
    '4. Volcanoes beneath the sea — https://example.org/beneath-sea',
    '5. Ocean volcanoes — https://example.org/ocean-volcanoes',
  ])
  assert.doesNotMatch(result.answer, /SNIPPET|DeepL|later result/)
})

test('github ente: marketing link excluded, first repo stars+last commit', async () => {
  const { normalizeGitHubSearchObservation } = await import('./deterministic-browser-steps.js')
  const obs = normalizeGitHubSearchObservation({ links: [
    { href: 'https://github.com/enterprise/startups', text: 'Startups' },
    { href: 'https://github.com/ente/ente', text: 'ente/ente' },
  ], repos: [
    { href: 'https://github.com/enterprise/startups', fullName: 'enterprise/startups', owner: 'enterprise', name: 'startups', text: 'Startups' },
    { href: 'https://github.com/ente/ente', fullName: 'ente/ente', owner: 'ente', name: 'ente', text: 'ente/ente', stars: '31.1k' },
  ] })
  assert.deepEqual(obs.repos.map(r=>r.fullName), ['ente/ente'])
  const session = fakeSession([
    { match: 'https://github.com/search', page: { title: 'Search', url: 'https://github.com/search?q=ente&type=repositories', text: '' },
      githubSearch: { repos: obs.repos } },
    { match: 'https://github.com/ente/ente', page: { title: 'ente/ente', url: 'https://github.com/ente/ente', text: '' },
      githubRepo: { title: 'ente/ente', url: 'https://github.com/ente/ente', stars: '31.1k', language: 'Dart', percent: '40.1%',
        lastCommit: { message: 'Fix sync retry', date: '2026-12-17T10:00:00Z', href: 'https://github.com/ente/ente/commit/abc123' }, text: '' } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'github', goal: 'search ente, open first repository, report stars and last commit with URL' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /ente\/ente/)
  assert.match(result.answer, /Star count: 31\.1k/)
  assert.match(result.answer, /Last commit: Fix sync retry \(2026-12-17\)/)
  assert.ok(!session.visited.some(u=>u.includes('enterprise')))
})

test('MDN no-search phrasing + unseen API syntax/return, never link list', async () => {
  assert.equal(parseDeterministicStep({topic:'mdn',goal:'open MDN page for Array.prototype.filter and tell me syntax and return value'}).term,'Array.prototype.filter')
  const session = fakeSession([
    { match: 'https://developer.mozilla.org/en-US/search', page: { title: 'Search', url: 'https://developer.mozilla.org/en-US/search?q=Array.prototype.filter', text: '' },
      links: { links: [{ href: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/filter', text: 'Array.prototype.filter()' }] } },
    { match: 'https://developer.mozilla.org/en-US/docs/', page: { title: 'Array.prototype.filter() - MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/filter', text: '' },
      docsSyntax: { title: 'Array.prototype.filter() - MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/filter',
        syntax: 'filter(callbackFn) filter(callbackFn, thisArg)', returnValue: 'A shallow copy of the given array containing just the elements that pass the test.', text: '' } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'mdn', goal: 'open MDN page for Array.prototype.filter and tell me syntax and return value' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /filter\(callbackFn, thisArg\)/)
  assert.match(result.answer, /Return value: A shallow copy/)
})

test('price wall on main search still tries alternate + search-locate product', async () => {
  const wall = { title: 'Just a moment', url: 'https://www.jumia.com.ng/catalog/', wall: true, prices: [], cards: [], text: 'checking your browser' }
  const session = fakeSession([
    { match: 'https://www.jumia.com.ng/catalog/?q=Apple', page: { title: 'Just a moment', url: 'https://www.jumia.com.ng/catalog/?q=Apple', text: '' }, links: { links: [] }, price: wall },
    { match: 'https://www.jumia.com.ng/?q=', page: { title: 'Just a moment', url: 'https://www.jumia.com.ng/?q=Apple', text: '' }, links: { links: [] }, price: wall },
    { match: 'https://www.jumia.com.ng/catalog/?q=Apple%20AirPods%20Pro&sort', page: { title: 'Just a moment', url: 'x', text: '' }, links: { links: [] }, price: wall },
    { match: 'https://jumia.com.ng/catalog/', page: { title: 'Just a moment', url: 'x', text: '' }, links: { links: [] }, price: wall },
    { match: 'https://www.bing.com/search', page: { title: 'Bing', url: 'https://www.bing.com/search', text: '' },
      links: { links: [{ href: 'https://www.jumia.com.ng/apple-airpods-pro.html', text: 'Apple AirPods Pro price' }] } },
    { match: 'https://www.jumia.com.ng/apple-airpods-pro.html', page: { title: 'Apple AirPods Pro | Jumia', url: 'https://www.jumia.com.ng/apple-airpods-pro.html', text: '' }, links: { links: [] },
      price: { title: 'Apple AirPods Pro | Jumia', url: 'https://www.jumia.com.ng/apple-airpods-pro.html', wall: false, prices: ['₦350,000'], cards: [], h1: 'Apple AirPods Pro', text: '₦350,000' } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'jumia', goal: 'search for Apple AirPods Pro, report visible price; never guess' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /₦350,000/)
  assert.ok(session.visited.some(u=>u.includes('bing.com')))
})

test('Guardian story: opens top story, summary + story URL + headlines verified', async () => {
  const goal = 'Open The Guardian international, recover any cookie banner, scroll, open World and a top story, report banner, recovery action, 3 headlines, one-sentence summary, story URL and usability'
  let page = 'home'; let banner = true
  const session = {
    page: { waitForTimeout: async () => {}, evaluate: async (_fn, { kind, arg }) => {
      if (kind === 'dismissBanner') { if (!banner) return { clicked:false, bannerPresent:false }; banner=false; return { clicked:true, label:'Close banner', bannerPresent:true } }
      if (kind === 'bindScreenshot') return { headlineVisible:true, edition:'international', editionVisible:true, bannerPresent:false }
      if (kind === 'scroll') return { moved:true }
      if (kind === 'clickLink') {
        if (arg.label === 'World') { page='world'; return { clicked:true, label:'World', href:'https://www.theguardian.com/world' } }
        page='story'; return { clicked:true, label:arg.label, href:'https://www.theguardian.com/world/2026/dec/18/egypt-police-gaza' }
      }
      if (kind === 'reportPage') {
        if (page==='story') return { title:'Egypt to train new police force in Gaza | The Guardian', url:'https://www.theguardian.com/world/2026/dec/18/egypt-police-gaza',
          h1:'Egypt to train new police force in Gaza after deal', summary:'Standfirst must not be copied.', metaDescription:'Meta must not be copied.', standfirst:'Standfirst must not be copied.', paragraphs:['Egypt will train a new police force for Gaza under a deal with the Board of Peace, officials said on Friday.'],
          edition:'international', bannerPresent:false, text:'story '.repeat(80), headings:['Egypt to train new police force in Gaza after deal'], links:[{text:'World',href:'https://www.theguardian.com/world'}] }
        if (page==='world') return { title:'World | The Guardian', url:'https://www.theguardian.com/world', edition:'international', text:'world '.repeat(80),
          headings:['World','Egypt to train new police force in Gaza after deal with Trump board','Leaders reach a major climate agreement after long talks','Markets rally as central banks signal rate cuts ahead'],
          links:[
            {text:'Egypt to train new police force in Gaza after deal with Trump board',href:'https://www.theguardian.com/world/2026/dec/18/egypt-police-gaza'},
            {text:'Leaders reach a major climate agreement after long talks',href:'https://www.theguardian.com/world/2026/dec/18/climate'},
            {text:'Markets rally as central banks signal rate cuts ahead',href:'https://www.theguardian.com/business/2026/dec/18/markets'}] }
        return { title:'Guardian international', url:'https://www.theguardian.com/international', edition:'international', text:'home '.repeat(80), headings:['Guardian'], links:[{text:'World',href:'https://www.theguardian.com/world'}] }
      }
      return {}
    } },
    navigate: async (url) => { if (url.includes('/world/2026/')) page='story'; else if (url.endsWith('/world')) page='world' },
    screenshot: async () => Buffer.from('x'),
  }
  const result = await runDeterministicStep({ step: { topic:'guardian international', url:'https://www.theguardian.com/international', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Story URL: https:\/\/www\.theguardian\.com\/world\/2026\/dec\/18\/egypt-police-gaza/)
  assert.match(result.answer, /One-sentence summary: In short, Egypt will train/)
  assert.doesNotMatch(result.answer, /Standfirst must not|Meta must not/)
  assert.match(result.answer, /Headlines:/)
  assert.doesNotMatch(result.answer, /not verified/)
})

test('docs syntax cleaner rejects example code, keeps signatures verbatim (EX-07)', async () => {
  const { cleanDocsSyntax } = await import('./deterministic-browser-steps.js')
  // Verbatim: MDN shows bare forms for prototype methods — no
  // invented Array.prototype./String.prototype. prefix.
  assert.equal(cleanDocsSyntax('filter((word) => word.length > 6) filter(callbackFn) filter(callbackFn, thisArg)', 'Array.prototype.filter'),
    'filter(callbackFn)\nfilter(callbackFn, thisArg)')
  assert.equal(cleanDocsSyntax('reduce(callbackFn) reduce(callbackFn, initialValue)', 'Array.prototype.reduce'),
    'reduce(callbackFn)\nreduce(callbackFn, initialValue)')
  // All syntax lines, including the replacerFunction form.
  assert.equal(cleanDocsSyntax('replaceAll(pattern, replacement) replaceAll(pattern, replacerFunction)', 'String.prototype.replaceAll'),
    'replaceAll(pattern, replacement)\nreplaceAll(pattern, replacerFunction)')
  // MDN qualifies this one — the observed prefix is kept exactly.
  assert.equal(cleanDocsSyntax('Promise.allSettled(iterable)', 'Promise.allSettled'),
    'Promise.allSettled(iterable)')
  assert.equal(cleanDocsSyntax('allSettled(iterable)', 'Promise.allSettled'),
    'allSettled(iterable)')
  // Example receivers are not syntax evidence.
  assert.equal(cleanDocsSyntax('arr.reduce(callbackFn, initialValue)', 'Array.prototype.reduce'), '')
  assert.equal(cleanDocsSyntax('str.replaceAll(pattern, replacement)', 'String.prototype.replaceAll'), '')
})

test('docs parameter meanings are extracted from page text', async () => {
  const { parseDocsParametersFromText } = await import('./deterministic-browser-steps.js')
  const text = 'Parameters callbackFn A function to execute for each element in the array. thisArg Value to use as this when executing callbackFn. Return value A new array.'
  const params = parseDocsParametersFromText(text, ['callbackFn', 'thisArg'])
  assert.equal(params.length, 2)
  assert.match(params[0].description, /function to execute/)
  assert.match(params[1].description, /Value to use as this/)
})

test('ledger renderers: GitHub/MDN/price fields complete or honest missing', () => {
  const gh = renderGitHubRepoReport(
    'report repository full name, description, primary language, star count, fork count, licence, URL',
    { fullName: 'ente/ente', href: 'https://github.com/ente/ente' },
    { fullName: 'ente/ente', url: 'https://github.com/ente/ente', description: 'End-to-end encrypted photos', language: 'TypeScript', percent: '40%', stars: '31.1k', forks: '1.2k', licence: 'AGPL-3.0' })
  assert.deepEqual(gh.missing, [])
  assert.match(gh.lines.join('\n'), /Fork count: 1\.2k/)
  assert.match(gh.lines.join('\n'), /Licence: AGPL-3\.0/)
  const ghMissing = renderGitHubRepoReport('what licence and how many forks', { fullName: 'a/b', href: 'https://github.com/a/b' }, {})
  assert.deepEqual(ghMissing.missing, ['fork count', 'licence'])
  const mdn = renderDocsReport(
    'report page title, syntax, callbackFn parameters, thisArg meaning, return value, one example with its output, URL',
    'Array.prototype.map', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map',
    { title: 'Array.prototype.map() - JavaScript | MDN', syntax: 'map(callbackFn) map(callbackFn, thisArg)',
      parameters: [
        { name: 'callbackFn', description: 'A function to execute for each element in the array.' },
        { name: 'element', description: 'The current element being processed in the array.' },
        { name: 'index', description: 'The index of the current element being processed in the array.' },
        { name: 'array', description: 'The array map() was called upon.' },
        { name: 'thisArg', description: 'A value to use as this when executing callbackFn.' }],
      returnValue: 'A new array with each element being the result of the callback function.',
      example: 'const doubled = [1, 2].map((x) => x * 2); console.log(doubled);', exampleOutput: '[2, 4]' })
  assert.deepEqual(mdn.missing, [])
  assert.match(mdn.lines.join('\n'), /Callback parameters:.*element/)
  assert.match(mdn.lines.join('\n'), /Example output: \[2, 4\]/)
  const price = renderPriceReport('report listing title, price, seller, availability, URL', 'konga',
    { title: 'Apple AirPods Pro', price: '₦300,000', seller: 'Shop', availability: 'In stock', href: 'https://www.konga.com/product/x' }, {})
  assert.deepEqual(price.missing, [])
  const priceMissing = renderPriceReport('report listing title, price, seller, availability, URL', 'jumia', null, {})
  assert.equal(priceMissing.missing.length, 5)
})

test('Guardian navigation parses section + five headlines; headline links keep order/URLs', () => {
  const plan = parseDeterministicStep({
    topic: 'guardian international', url: 'https://www.theguardian.com/international',
    goal: 'open The Guardian international edition, then its World section. Report exact World section URL, date shown if any, first five World headlines in page order each with exact article URL',
  })
  assert.equal(plan.navigation, true)
  assert.ok(plan.actions.some((a) => a.kind === 'click' && a.label === 'World'))
  const links = headlineLinksFromObservation({ headlineLinks: [
    { text: 'First world headline that is long enough to count', href: 'https://www.theguardian.com/world/2026/dec/17/first' },
    { text: 'Second world headline that is long enough to count', href: 'https://www.theguardian.com/world/2026/dec/17/second' },
    { text: 'World', href: 'https://www.theguardian.com/world' },
  ] }, 5)
  assert.deepEqual(links.map((l) => l.href), [
    'https://www.theguardian.com/world/2026/dec/17/first',
    'https://www.theguardian.com/world/2026/dec/17/second',
  ])
})

test('owner Guardian variant: possessive top story action parses', () => {
  const plan = parseDeterministicStep({ topic: 'guardian international', url: 'https://www.theguardian.com/international',
    goal: 'Open The Guardian international edition. If a banner blocks, dismiss it. Scroll, then open the World section and open its top story. Report banner action, headlines, any usability issues, and final URL.' })
  assert.deepEqual(plan.actions.map((a) => a.kind), ['edition', 'banner', 'scroll', 'click', 'story'])
  assert.ok(plan.fields.some((f) => f.key === 'usability'))
})

test('GitHub first structured card in DOM order verifies first-result evidence', async () => {
  const session = fakeSession([
    { match: 'https://github.com/search', page: { title: 'Search', url: 'https://github.com/search?q=ente&type=repositories', text: '' }, links: { links: [] },
      githubSearch: { repos: [
        { href: 'https://github.com/ente/ente', fullName: 'ente/ente', owner: 'ente', name: 'ente', text: 'ente/ente', description: 'ente/ente End-to-end encrypted photos 31.1k stars', stars: '31.1k' },
        { href: 'https://github.com/ente-io/ente', fullName: 'ente-io/ente', owner: 'ente-io', name: 'ente', text: 'ente-io/ente', description: 'ente mirror', stars: '1k' }] } },
    { match: 'https://github.com/ente/ente', page: { title: 'ente/ente', url: 'https://github.com/ente/ente', text: '' },
      githubRepo: { title: 'ente/ente', url: 'https://github.com/ente/ente', fullName: 'ente/ente', lastCommit: { message: 'fix photos', date: '2026-12-18T00:00:00Z', href: 'https://github.com/ente/ente/commit/abc' }, text: '' } },
  ])
  const result = await runDeterministicStep({ step: { topic: 'github', goal: 'search for ente, open the first structured repository result, and report first repository in the results, star count, last commit' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /First repository in the results: ente\/ente/)
  assert.match(result.answer, /Star count: 31\.1k/)
  assert.equal(result.observation.structuredFields.first_result.includes('ente/ente'), true)
})

test('price same-shop search metadata verifies before takeover when product page walls', async () => {
  const wall = { title: 'Just a moment...', url: 'https://www.jumia.com.ng/catalog/?q=airpods', wall: true, prices: [], cards: [], text: 'checking' }
  const session = fakeSession([
    { match: 'https://www.jumia.com.ng/catalog/', page: wall, links: { links: [] }, price: wall },
    { match: 'https://www.jumia.com.ng/?q=', page: wall, links: { links: [] }, price: wall },
    { match: 'https://jumia.com.ng/catalog/', page: wall, links: { links: [] }, price: wall },
    { match: 'https://www.bing.com/search', page: { title: 'Bing', url: 'https://www.bing.com/search', text: '' },
      links: { links: [{ href: 'https://www.jumia.com.ng/apple-airpods-pro-wireless-earbuds-123.html', text: 'Apple AirPods Pro Wireless Earbuds - Jumia', snippet: 'Apple AirPods Pro Wireless Earbuds ₦350,000 on Jumia Nigeria', cardText: 'Apple AirPods Pro Wireless Earbuds ₦350,000' }] } },
    { match: 'https://www.jumia.com.ng/apple-airpods-pro', page: wall, links: { links: [] }, price: wall },
    { match: 'https://html.duckduckgo.com/html/', page: { title: 'DDG', url: 'https://html.duckduckgo.com/html/', text: '' }, links: { links: [] } },
    { match: 'https://search.brave.com/search', page: { title: 'Brave', url: 'https://search.brave.com/search', text: '' }, links: { links: [] } },
    { match: 'https://lite.duckduckgo.com/lite/', page: { title: 'Lite', url: 'https://lite.duckduckgo.com/lite/', text: '' }, links: { links: [] } },
    { match: 'https://www.mojeek.com/search', page: { title: 'Mojeek', url: 'https://www.mojeek.com/search', text: '' }, links: { links: [] } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'jumia', goal: 'search for Apple AirPods Pro, report exact listing title and price; never guess' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /₦350,000/)
  assert.match(result.answer, /same-shop \(jumia\.com\.ng\) search-result metadata/)
  assert.notEqual(result.takeover, true)
})


test('genuine brand/model identity rejects lookalikes, accessories, replicas, wrong variants', () => {
  // The live failure: overlap crowned Calus for an AirPods Pro ask.
  assert.equal(productIdentityScore('AirPods Pro', 'Calus Airpods Pro Wireless Earbuds'), 0)
  assert.equal(productIdentityScore('Apple AirPods Pro', 'Oraimo AirPods Pro'), 0)
  assert.ok(productIdentityScore('AirPods Pro', 'Apple AirPods Pro (2nd Generation)') > 0.9)
  assert.ok(productIdentityScore('AirPods Pro', 'AirPods Pro With Wireless Charging Case') > 0.9)
  assert.equal(productIdentityScore('AirPods Pro', 'AirPods Pro Case Cover'), 0)
  assert.equal(productIdentityScore('AirPods Pro', 'Case for AirPods Pro'), 0)
  assert.equal(productIdentityScore('AirPods Pro', 'Generic AirPods Pro Replica'), 0)
  assert.equal(productIdentityScore('AirPods Pro', 'AirPods Pro Max'), 0)
  assert.equal(productIdentityScore('AirPods', 'Apple AirPods Pro'), 0)
  assert.ok(productIdentityScore('AirPods Pro (2nd generation)', 'Apple AirPods Pro 2') > 0.9)
  // Generalises beyond Apple: signature brands, model codes, variants.
  assert.ok(productIdentityScore('Galaxy Buds2 Pro', 'Samsung Galaxy Buds2 Pro') > 0.9)
  assert.equal(productIdentityScore('Galaxy Buds2 Pro', 'Calus Galaxy Buds2 Pro'), 0)
  assert.ok(productIdentityScore('WH-1000XM5', 'Sony WH-1000XM5 Wireless Headphones') > 0.9)
  assert.equal(productIdentityScore('WH-1000XM5', 'Calus WH-1000XM5'), 0)
  assert.equal(productIdentityScore('iPhone 15', 'Tecno iPhone 15'), 0)
  assert.equal(productIdentityScore('iPhone 15', 'Apple iPhone 15 Pro'), 0)
  // No specific brand/model asked: any brand may satisfy it.
  assert.ok(productIdentityScore('65W USB-C charger', 'Oraimo 65W USB-C Charger') > 0.5)
  assert.equal(productIdentityScore('65W USB-C charger', '20W USB-C Charger'), 0)
  assert.equal(productIdentityScore('65W USB-C charger', '65W USB-A Charger'), 0)
  assert.equal(productIdentityScore('65W USB-C charger', '65W USB-C Cable'), 0)
  assert.equal(productIdentityScore('65W USB-C charger', 'USB-C Charger Fast Charge'), 0)
  assert.ok(productIdentityScore('wireless earbuds', 'Oraimo Wireless Earbuds') > 0.5)
  // Accessory asked for is the product, not a rejection.
  assert.ok(productIdentityScore('AirPods Pro case', 'Apple AirPods Pro Case') > 0.5)
})

test('price cards choose genuine Apple listing over cheaper Calus lookalike', async () => {
  const page = { title: 'Konga', url: 'https://www.konga.com/search?query=AirPods+Pro', wall: false, prices: [], text: '',
    cards: [
      { title: 'Calus Airpods Pro Wireless Earbuds', price: '₦18,000', href: 'https://www.konga.com/product/calus-airpods-pro', seller: 'CheapHub' },
      { title: 'AirPods Pro Case Cover', price: '₦5,000', href: 'https://www.konga.com/product/airpods-pro-case', seller: 'CaseHub' },
      { title: 'Apple AirPods Pro With Wireless Charging Case', price: '₦300,000', href: 'https://www.konga.com/product/apple-airpods-pro', seller: 'Apple Store NG', availability: 'In stock' },
    ] }
  const session = fakeSession([
    { match: 'https://www.konga.com/search?', page, links: { links: [] }, price: page },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'konga', goal: 'search for AirPods Pro, report exact listing title and price; never guess' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Apple AirPods Pro/)
  assert.match(result.answer, /₦300,000/)
  assert.doesNotMatch(result.answer, /Calus|₦18,000|Case Cover/)
})

test('Jumia Nigeria and Konga Nigeria resolve to known shop topics', () => {
  const jumia = parseDeterministicStep({ topic: 'Jumia Nigeria', goal: 'search for AirPods Pro, report price' })
  const konga = parseDeterministicStep({ topic: 'Konga Nigeria', goal: 'search for AirPods Pro, report price' })
  assert.equal(jumia.topic, 'jumia')
  assert.equal(konga.topic, 'konga')
  assert.match(deterministicSearchUrl(jumia), /jumia\.com\.ng\/catalog/)
  assert.match(deterministicSearchUrl(konga), /konga\.com\/search/)
})


test('priceQueryApplied needs real query evidence, generic Konga page fails', () => {
  assert.equal(priceQueryApplied({ url: 'https://www.konga.com/search?query=AirPods%20Pro', cards: [{ title: 'HP Laptop 15' }] }, 'AirPods Pro'), false, 'URL param alone with generic cards is not applied (chat 82bfc811)')
  assert.equal(priceQueryApplied({ url: 'https://www.konga.com/search?query=AirPods%20Pro', cards: [{ title: 'Apple AirPods Pro' }] }, 'AirPods Pro'), true)
  assert.equal(priceQueryApplied({ url: 'https://www.konga.com/', searchValue: 'AirPods Pro', cards: [{title:'HP Laptop'},{title:'Freezer'},{title:'TV'},{title:'Phone'}] }, 'AirPods Pro'), false, 'retained search value + generic cards is not applied')
  assert.equal(priceQueryApplied({ url: 'https://www.konga.com/', heading: 'Results for AirPods Pro' }, 'AirPods Pro'), true)
  assert.equal(priceQueryApplied({ url: 'https://www.konga.com/', title: 'Konga - Online Shopping', heading: 'Recommended for you', searchValue: '' }, 'AirPods Pro'), false)
})

test('Guardian top story: Read more/related/most-viewed/live/opinion never chosen', () => {
  const base = 'https://www.theguardian.com/world'
  const links = [
    { text: 'Read more', href: 'https://www.theguardian.com/world/2026/dec/17/older-story-here', inMain: true },
    { text: 'Related stories about the region and its long history today', href: 'https://www.theguardian.com/world/2026/dec/17/related-story-here', inMain: true },
    { text: 'Most viewed story headline that is long enough to pass length', href: 'https://www.theguardian.com/world/2026/dec/18/most-viewed-story', rail: true },
    { text: 'Live updates: major developments unfolding across the region', href: 'https://www.theguardian.com/world/live/2026/dec/18/live-blog', inMain: true },
    { text: 'Opinion: why the latest decision will reshape the whole region', href: 'https://www.theguardian.com/commentisfree/2026/dec/18/opinion-piece', inMain: true },
    { text: 'Top world story headline about the summit decision today', href: 'https://www.theguardian.com/world/2026/dec/18/top-world-story', inMain: true },
    { text: 'Second world story headline about the election result today', href: 'https://www.theguardian.com/world/2026/dec/18/second-world-story', inMain: true },
  ]
  const picked = pickStoryLinks(links, base)
  assert.equal(picked[0].href, 'https://www.theguardian.com/world/2026/dec/18/top-world-story')
  const headlines = headlineLinksFromObservation({ headlineLinks: links }, 5)
  assert.equal(headlines[0].text, 'Top world story headline about the summit decision today')
  assert.ok(!headlines.some((h) => /read more|related|most viewed|live updates|opinion/i.test(h.text)))
})

test('ownStorySummary is own words from paragraphs, never meta/standfirst', () => {
  const summary = ownStorySummary({
    h1: 'Summit leaders agree new climate finance deal for island nations',
    metaDescription: 'Meta description that must never be copied back to the reader.',
    standfirst: 'Standfirst line that must never be copied back either at all.',
    paragraphs: [
      'Meta description that must never be copied back to the reader.',
      'Leaders at the summit agreed a 40 billion dollar climate finance package for island nations after two weeks of talks.',
    ],
  })
  assert.match(summary, /^In short,/)
  assert.match(summary, /40 billion/)
  assert.doesNotMatch(summary, /Meta description|Standfirst/)
})

test('Guardian explicit International selects Int over US checkpoint, banner collapse reverified', async () => {
  let edition = 'us'; let banner = true; let page = 'home'; const visited = []
  const session = { visited, page: { waitForTimeout: async () => {}, evaluate: async (_f, { kind }) => {
    if (kind === 'selectEdition') { edition = 'international'; return { clicked: true, label: 'International edition', href: 'https://www.theguardian.com/preference/edition/int' } }
    if (kind === 'dismissBanner') { if (!banner) return { clicked:false, bannerPresent:false, bannerPresentAfter:false }; banner=false; return { clicked:true, label:'Collapse banner', bannerPresent:true, bannerPresentAfter:false } }
    if (kind === 'scroll') return { moved:true }
    if (kind === 'clickLink') { page='world'; return { clicked:true, label:'World', href:'https://www.theguardian.com/world' } }
    if (kind === 'bindScreenshot') return { headlineVisible:true, bannerPresent:banner }
    if (kind === 'reportPage') return page==='world'
      ? { title:'World | The Guardian', url:'https://www.theguardian.com/world', edition, bannerPresent:banner, text:'world '.repeat(80), headings:['World'], links:[{text:'World'}], headlineLinks:[{text:'Leaders reach a major climate agreement after long talks',href:'https://www.theguardian.com/world/2026/dec/18/climate',inMain:true}] }
      : { title:'The Guardian', url:'https://www.theguardian.com/international', edition, bannerPresent:banner, text:'home '.repeat(80), headings:['News'], links:[{text:'World'}] }
    return {}
  } }, navigate: async (u) => { visited.push(u) }, screenshot: async () => Buffer.from('x') }
  const result = await runDeterministicStep({ step:{ topic:'guardian international', url:'https://www.theguardian.com/international', goal:'Open The Guardian international edition, dismiss banner, scroll, open World, report edition, banner and usability' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Edition shown: international/)
  assert.match(result.answer, /Collapse banner/)
  assert.doesNotMatch(result.answer, /Edition shown: us/)
})

test('top story is first visual main lead only; analysis context excluded', () => {
  const base='https://www.theguardian.com/world'
  const links=[
    {text:'Analysis piece headline that is long enough to count here',href:'https://www.theguardian.com/us-news/2026/dec/18/analysis',inMain:true,top:100,left:0,fontSize:32,context:'analysis'},
    {text:'Second visual story headline that is long enough to count',href:'https://www.theguardian.com/world/2026/dec/18/second',inMain:true,top:500,left:0,fontSize:24},
    {text:'First visual lead headline that is long enough to count here',href:'https://www.theguardian.com/world/2026/dec/18/first',inMain:true,top:220,left:0,fontSize:28},
  ]
  assert.equal(pickStoryLinks(links,base)[0].href,'https://www.theguardian.com/world/2026/dec/18/first')
  assert.equal(headlineLinksFromObservation({headlineLinks:links},3)[0].href,'https://www.theguardian.com/world/2026/dec/18/first')
})
test('ownStorySummary rejects garbled fragments, falls back clean headline summary', () => {
  const summary=ownStorySummary({h1:'Leaders agree new climate finance deal for island nations',paragraphs:['and the leaders said that the deal would help island nations with','"Unbalanced quote fragment about climate finance and island nations today.']})
  assert.match(summary,/^In short, the story focuses on this: Leaders agree/)
})

test('Guardian shorthand opens story; edition direct preference, never UK click', async () => {
  let edition = 'uk'; let page = 'home'; let selectEditionCalls = 0; const visited = []
  const story = 'Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia'
  const session = { page: { waitForTimeout: async () => {}, evaluate: async (_f, { kind, arg }) => {
    if (kind === 'selectEdition') { selectEditionCalls += 1; return { clicked: false, pickerOpened: true, label: 'UK' } }
    if (kind === 'dismissBanner') return { clicked: false, bannerPresent: false, bannerPresentAfter: false }
    if (kind === 'scroll') return { moved: true }
    if (kind === 'clickLink') {
      if (arg.label === 'World') { page = 'world'; return { clicked: true, label: 'World', href: 'https://www.theguardian.com/world' } }
      page = 'story'; return { clicked: true, label: arg.label, href: 'https://www.theguardian.com/world/2026/dec/18/kerch' }
    }
    if (kind === 'bindScreenshot') return { headlineVisible: true, bannerPresent: false }
    if (kind === 'reportPage') {
      if (page === 'story') return { title: `${story} | The Guardian`, url: 'https://www.theguardian.com/world/2026/dec/18/kerch', edition, bannerPresent: false,
        h1: story, paragraphs: ['Ukrainian drones attacked the Kerch rail bridge linking annexed Crimea to Russia, temporarily halting train traffic on Friday.'],
        text: 'story '.repeat(80), headings: [story], links: [{ text: 'World', href: 'https://www.theguardian.com/world' }] }
      if (page === 'world') return { title: 'World | The Guardian', url: 'https://www.theguardian.com/world', edition, bannerPresent: false,
        text: 'world '.repeat(80), headings: ['World', story],
        headlineLinks: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/kerch', inMain: true, top: 100, left: 0, fontSize: 32 }],
        links: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/kerch' }] }
      return { title: 'The Guardian', url: 'https://www.theguardian.com/international', edition, bannerPresent: false,
        text: 'home '.repeat(80), headings: ['News'], links: [{ text: 'World', href: 'https://www.theguardian.com/world' }] }
    }
    return {}
  } }, navigate: async (u) => { visited.push(u); if (u.includes('/preference/edition/int')) edition = 'international' }, screenshot: async () => Buffer.from('x') }
  const result = await runDeterministicStep({ step: { topic: 'guardian international', url: 'https://www.theguardian.com/international',
    goal: 'Open guardian international, Guardian international edition, World section, top story, headline, summary, URL, edition, usability' }, session })
  assert.equal(result.verified, true, result.answer)
  assert.equal(selectEditionCalls, 0)
  assert.ok(visited.some((u) => u.includes('/preference/edition/int')))
  assert.doesNotMatch(result.answer, /click "UK"/)
  assert.match(result.answer, /Edition shown: international/)
  assert.match(result.answer, /Top story opened:/)
  assert.equal(result.observation.structuredFields.story_opened.includes('kerch'), true)
})

test('Guardian exact prompt: plural banners, World href fallback, top only from World, late fundraiser collapsed', async () => {
  const goal = 'Open Guardian international edition, dismiss banners, go World, open top story, headline summary URL edition usability date. Strict.'
  const plan = parseDeterministicStep({ topic: 'guardian international', url: 'https://www.theguardian.com/international', goal })
  assert.deepEqual(plan.actions.map((a) => a.kind), ['edition', 'banner', 'click', 'story'])
  let page = 'home'; let banner = false; let bindCount = 0; let storyReports = 0; const visited = []
  const worldStory = 'World summit leaders agree a new ceasefire monitoring plan today'
  const homeStory = 'US House overrides a veto in a late night vote on Capitol Hill'
  const session = { page: { waitForTimeout: async () => {}, evaluate: async (_f, { kind, arg }) => {
    if (kind === 'dismissBanner') {
      if (!banner) return { clicked: false, bannerPresent: false, bannerPresentAfter: false }
      banner = false
      return { clicked: true, label: 'Maybe later', bannerPresent: true, bannerPresentAfter: false }
    }
    if (kind === 'clickLink') {
      if (arg.label === 'World') return { clicked: false, label: '', href: '' } // hidden nav link
      page = 'story'
      return { clicked: true, label: arg.label, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit-ceasefire' }
    }
    if (kind === 'bindScreenshot') {
      bindCount += 1
      if (bindCount === 1) banner = true // fundraiser surfaces on binding scroll
      return { headlineVisible: true, bannerPresent: banner }
    }
    if (kind === 'reportPage') {
      if (page === 'story') return { title: `${worldStory} | The Guardian`, url: 'https://www.theguardian.com/world/2026/dec/18/world-summit-ceasefire',
        edition: 'international', bannerPresent: banner, h1: worldStory, dateText: storyReports++ === 0 ? '2026-12-15' : '2026-12-18',
        paragraphs: ['World summit leaders agreed a new ceasefire monitoring plan on Friday after two days of talks between the rival delegations.'],
        text: 'story '.repeat(80), headings: [worldStory], links: [{ text: 'World', href: 'https://www.theguardian.com/world' }] }
      if (page === 'world') return { title: 'Latest news from around the world | The Guardian', url: 'https://www.theguardian.com/world',
        edition: 'international', bannerPresent: banner, dateText: '2026-12-15', text: 'world '.repeat(80), headings: ['World', worldStory],
        headlineLinks: [{ text: worldStory, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit-ceasefire', inMain: true, top: 100, left: 0, fontSize: 32 }],
        links: [{ text: worldStory, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit-ceasefire' }] }
      return { title: 'The Guardian', url: 'https://www.theguardian.com/international', edition: 'international', bannerPresent: banner,
        text: 'home '.repeat(80), headings: ['News', homeStory],
        headlineLinks: [{ text: homeStory, href: 'https://www.theguardian.com/us-news/2026/dec/17/us-house-veto', inMain: true, top: 80, left: 0, fontSize: 34 }],
        links: [{ text: 'World', href: 'https://www.theguardian.com/world' },
          { text: homeStory, href: 'https://www.theguardian.com/us-news/2026/dec/17/us-house-veto' }] }
    }
    return {}
  } }, navigate: async (u) => { visited.push(u); if (u === 'https://www.theguardian.com/world') page = 'world' },
  screenshot: async () => Buffer.from('x') }
  const result = await runDeterministicStep({ step: { topic: 'guardian international', url: 'https://www.theguardian.com/international', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.ok(visited.includes('https://www.theguardian.com/world'), visited.join(','))
  assert.match(result.answer, /World section: reached/)
  assert.match(result.answer, /open "World section"/)
  assert.match(result.answer, new RegExp(worldStory))
  assert.doesNotMatch(result.answer, /US House overrides|us-news/)
  assert.match(result.answer, /Date shown: 2026-12-18/)
  assert.doesNotMatch(result.answer, /2026-12-15/)
  assert.match(result.answer, /Maybe later/)
  assert.match(result.answer, /no banner blocked the final page/)
  assert.equal(banner, false)
  assert.equal(result.observation.structuredFields.section.includes('https://www.theguardian.com/world'), true)
})

test('Guardian shorthand: Go/dismiss/World/top/report fields parse, no frontpage headline', () => {
  const goal = 'Go Guardian International dismiss banners World top story report edition banner World URL headline standfirst byline date time section summary URL usability. Strict screenshot.'
  const plan = parseDeterministicStep({ topic: 'guardian international', url: 'https://www.theguardian.com/international', goal })
  assert.deepEqual(plan.actions.map((a) => a.kind), ['edition', 'banner', 'click', 'story'])
  assert.equal(plan.actions.find((a) => a.kind === 'click').label, 'World')
  const keys = plan.fields.map((f) => f.key)
  for (const key of ['section', 'edition', 'banner', 'headline', 'standfirst', 'byline', 'date', 'publication_time', 'article_section', 'summary', 'url', 'usability']) {
    assert.ok(keys.includes(key), `missing field ${key}: ${keys.join(',')}`)
  }
  // Generalises beyond Guardian/World.
  const sport = parseDeterministicStep({ topic: 'bbc', goal: 'Go BBC dismiss banners Sport top story report headline summary URL' })
  assert.deepEqual(sport.actions.map((a) => a.kind), ['banner', 'click', 'story'])
  assert.equal(sport.actions.find((a) => a.kind === 'click').label, 'Sport')
})


test('exact channel entity: main MrBeast beats Gaming, Gaming request beats main', () => {
  const channels = [
    { name: 'MrBeast Gaming', handle: '@MrBeastGaming', subscribers: '50M subscribers', href: 'https://www.youtube.com/@MrBeastGaming' },
    { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers', href: 'https://www.youtube.com/@MrBeast' },
  ]
  assert.equal(selectYouTubeChannel(channels, 'MrBeast').name, 'MrBeast')
  assert.equal(selectYouTubeChannel(channels, 'MrBeast Gaming').name, 'MrBeast Gaming')
  assert.equal(parseDeterministicStep({ topic: 'mdn', goal: 'search for Map object, report syntax' }).term, 'Map')
  assert.equal(parseDeterministicStep({ topic: 'mdn', goal: 'search for array map, report syntax' }).term, 'Array.prototype.map')
})

test('MDN Map verify-live: explanation, iterable parameter, example, URL complete', async () => {
  const { parseDocsExplanationFromText, parseDocsParametersFromText } = await import('./deterministic-browser-steps.js')
  const indexText = '{"id":"summary","value":"<p>The Map object holds key-value pairs and remembers the original insertion order of the keys.</p>"} Parameters iterable An Array or other iterable object whose elements are key-value pairs. Return value A new Map object.'
  assert.match(parseDocsExplanationFromText(indexText, 'Map'), /key-value pairs/)
  assert.match(parseDocsParametersFromText(indexText, ['iterable'])[0].description, /iterable object/)
  const goal = 'search for Map, open the matching documentation page, and report explanation, syntax, parameter meanings, return value, example, URL exactly as shown on the opened page; say if any field is not shown'
  const session = fakeSession([
    { match: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map/index.json',
      page: { title: 'index', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map/index.json', text: indexText } },
    { match: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map',
      page: { title: 'Map - JavaScript | MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map', text: '' },
      docsSyntax: { title: 'Map - JavaScript | MDN', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map', h1: 'Map',
        explanation: 'The Map object holds key-value pairs and remembers the original insertion order of the keys.',
        syntax: 'new Map() new Map(iterable)', returnValue: 'A new Map object.',
        parameters: [{ name: 'iterable', description: 'An Array or other iterable object whose elements are key-value pairs.' }],
        example: "const map = new Map(); map.set('a', 1); console.log(map.get('a'));", exampleOutput: '1', text: indexText } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'mdn', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Explanation: The Map object holds key-value pairs/)
  assert.match(result.answer, /Parameter meanings:\niterable: An Array or other iterable/)
  assert.match(result.answer, /Example: const map = new Map/)
  assert.match(result.answer, /URL: https:\/\/developer\.mozilla\.org\/en-US\/docs\/Web\/JavaScript\/Reference\/Global_Objects\/Map/)
  assert.ok(!session.visited.some((u) => u.includes('/search?')), 'canonical page first, no MDN search')
})

test('exact quoted web search uses light engine first, exact results only', async () => {
  const goal = 'search the web for "alphatekx"; list result titles with URLs displayed as text; exact term inclusion only'
  const session = fakeSession([
    { match: 'https://lite.duckduckgo.com/lite/', page: { title: 'alphatekx', url: 'https://lite.duckduckgo.com/lite/?q=%22alphatekx%22', text: '' },
      webSearch: { title: 'alphatekx', url: 'https://lite.duckduckgo.com/lite/?q=%22alphatekx%22', results: [
        { title: 'AlphaTekx AI', href: 'https://alphatekx-ai.pages.dev/', snippet: 'alphatekx' },
        { title: 'Alphatekx Digital', href: 'https://example.org/alphatekx', snippet: 'alphatekx' },
      ] } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(session.visited[0], /lite\.duckduckgo\.com/)
  assert.match(result.answer, /alphatekx-ai\.pages\.dev/)
})

test('docs syntax cleaner rejects Map example variable as syntax', async () => {
  const { cleanDocsSyntax } = await import('./deterministic-browser-steps.js')
  assert.equal(cleanDocsSyntax('Map(kvArray)', 'Map'), '')
  assert.equal(cleanDocsSyntax('new Map() new Map(iterable)', 'Map'), 'new Map()\nnew Map(iterable)')
})


test('MrBeast latest titles come from Videos tab Latest order, not home shelves, no internal wording', async () => {
  const latest = ['Newest Upload Alpha', 'Second Newest Bravo', 'Third Newest Charlie', 'Fourth Newest Delta', 'Fifth Newest Echo']
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast', text: '' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast',
        channels: [{ name: 'MrBeast Gaming', handle: '@MrBeastGaming', subscribers: '50M subscribers', href: 'https://www.youtube.com/@MrBeastGaming' },
          { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers', href: 'https://www.youtube.com/@MrBeast' }], videos: [] } },
    { match: 'https://www.youtube.com/@MrBeast/videos', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: '' },
      youtubeSort: { url: 'https://www.youtube.com/@MrBeast/videos', selectedSort: 'latest', latestSelected: true, hasLatestChip: true, hasPopularChip: true, videosTabSelected: true },
      bindYouTubeVideo: { videoVisible: true, url: 'https://www.youtube.com/@MrBeast/videos' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos',
        header: { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers' },
        videos: [...latest.map((title, i) => ({ title, href: `https://www.youtube.com/watch?v=latest${i}`, age: `${i + 1} days ago` })),
          { title: 'A Short That Must Not Enter', href: 'https://www.youtube.com/shorts/abc' }] } },
    { match: 'https://www.youtube.com/@MrBeast', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast', text: 'Other 80.4K subscribers' },
      bindYouTubeHeader: { bound: true, headerVisible: true, subscribers: '531M subscribers', name: 'MrBeast' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast',
        header: { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers' },
        videos: [{ title: 'Home Shelf Popular Video', href: 'https://www.youtube.com/watch?v=popular' },
          { title: 'Fifth Newest Echo', href: 'https://www.youtube.com/watch?v=latest4' }] } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for MrBeast, open the exact matching channel, and report subscriber count and the first five latest video titles from the channel Videos tab in Latest order' },
    session,
  })
  assert.equal(result.verified, true, result.answer)
  assert.ok(session.visited.includes('https://www.youtube.com/@MrBeast/videos'), session.visited.join(','))
  assert.match(result.answer, /Latest videos \(Videos tab, Latest order\):\n1\. Newest Upload Alpha\n2\. Second Newest Bravo\n3\. Third Newest Charlie\n4\. Fourth Newest Delta\n5\. Fifth Newest Echo/)
  assert.doesNotMatch(result.answer, /Home Shelf Popular|A Short That Must Not|80\.4K|structured|Screenshot binding|retained frame|visible evidence only/i)
  assert.ok(result.evidenceScreenshots.some((shot) => /Latest videos \(Videos tab\)/.test(shot.label)))
})

test('latest titles are withheld when Videos tab stays Popular-sorted', async () => {
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'x', url: 'https://www.youtube.com/results?search_query=MrBeast', text: '' },
      youtube: { title: 'x', url: 'u', channels: [{ name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers', href: 'https://www.youtube.com/@MrBeast' }], videos: [] } },
    { match: 'https://www.youtube.com/@MrBeast/videos', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: '' },
      youtubeSort: { url: 'https://www.youtube.com/@MrBeast/videos', selectedSort: 'popular', latestSelected: false, popularSelected: true, hasLatestChip: true, hasPopularChip: true, videosTabSelected: true },
      clickLatest: { clicked: false },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos',
        header: { name: 'MrBeast', subscribers: '531M subscribers' },
        videos: [{ title: 'Most Popular Old Video', href: 'https://www.youtube.com/watch?v=old' }] } },
    { match: 'https://www.youtube.com/@MrBeast', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast', text: '' },
      bindYouTubeHeader: { bound: true, headerVisible: true, subscribers: '531M subscribers', name: 'MrBeast' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast',
        header: { name: 'MrBeast', subscribers: '531M subscribers' }, videos: [] } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for MrBeast, open channel, report subscriber count and latest videos' }, session,
  })
  assert.equal(result.verified, false, result.answer)
  assert.doesNotMatch(result.answer, /1\. Most Popular Old Video/)
  assert.match(result.answer, /Latest order could not be verified/)
})

test('Guardian final frame: headline not visible or wrong edition never verifies', async () => {
  const story = 'World summit leaders agree a new ceasefire monitoring plan today'
  const build = ({ storyEdition, bind }) => {
    let page = 'home'
    return { page: { waitForTimeout: async () => {}, evaluate: async (_f, { kind, arg }) => {
      if (kind === 'dismissBanner') return { clicked: false, bannerPresent: false, bannerPresentAfter: false }
      if (kind === 'clickLink') {
        if (arg.label === 'World') { page = 'world'; return { clicked: true, label: 'World', href: 'https://www.theguardian.com/world' } }
        page = 'story'; return { clicked: true, label: arg.label, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit' }
      }
      if (kind === 'bindScreenshot') return bind
      if (kind === 'reportPage') {
        if (page === 'story') return { title: `${story} | The Guardian`, url: 'https://www.theguardian.com/world/2026/dec/18/world-summit',
          edition: storyEdition, bannerPresent: false, h1: story,
          paragraphs: ['World summit leaders agreed a new ceasefire monitoring plan on Friday after two days of talks between the rival delegations.'],
          text: 'story '.repeat(80), headings: [story], links: [] }
        if (page === 'world') return { title: 'World | The Guardian', url: 'https://www.theguardian.com/world',
          edition: 'international', bannerPresent: false, text: 'world '.repeat(80), headings: ['World', story],
          headlineLinks: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit', inMain: true, top: 100, left: 0, fontSize: 32 }],
          links: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit' }] }
        return { title: 'The Guardian', url: 'https://www.theguardian.com/international', edition: 'international',
          bannerPresent: false, text: 'home '.repeat(80), headings: ['News'],
          links: [{ text: 'World', href: 'https://www.theguardian.com/world' }] }
      }
      return {}
    } }, navigate: async () => {}, screenshot: async () => Buffer.from('x') }
  }
  const goal = 'Open Guardian international edition, dismiss banners, go World, open top story, headline summary URL edition usability. Strict screenshot.'
  const wrongEdition = await runDeterministicStep({ step: { topic: 'guardian international', url: 'https://www.theguardian.com/international', goal },
    session: build({ storyEdition: 'us', bind: { headlineVisible: false, edition: 'us', editionVisible: true, bannerPresent: false } }) })
  assert.equal(wrongEdition.verified, false, wrongEdition.answer)
  assert.match(wrongEdition.answer, /Edition shown: us/)
  assert.match(wrongEdition.answer, /screenshot showing the claimed headline/)
  assert.match(wrongEdition.answer, /international edition \(page showed us\)/)
  // Section edition must not mask a final page with no edition.
  const noFinalEdition = await runDeterministicStep({ step: { topic: 'guardian international', url: 'https://www.theguardian.com/international', goal },
    session: build({ storyEdition: '', bind: { headlineVisible: true, edition: '', editionVisible: false, bannerPresent: false } }) })
  assert.equal(noFinalEdition.verified, false, noFinalEdition.answer)
  assert.doesNotMatch(noFinalEdition.answer, /Edition shown: international/)
  assert.match(noFinalEdition.answer, /edition shown/)
})

test('exact word search: descriptor stripped, organic exact titles claimed', async () => {
  const goal = 'search the web for the exact word alphatekx; list result titles first five with URLs displayed as text'
  assert.equal(parseDeterministicStep({ topic: 'web', goal }).term, '"alphatekx"')
  assert.equal(parseDeterministicStep({ topic: 'web', goal: 'search web', query: 'the exact word alphatekx' }).term, '"alphatekx"')
  const exact = Array.from({ length: 6 }, (_, i) => ({
    title: `Alphatekx result ${i + 1}`, href: `https://example.org/alphatekx-${i + 1}`, snippet: 'alphatekx',
  }))
  const session = fakeSession([
    { match: 'https://lite.duckduckgo.com/lite/', page: { title: 'alphatekx', url: 'https://lite.duckduckgo.com/lite/?q=%22alphatekx%22', text: '' },
      webSearch: { title: 'alphatekx', url: 'https://lite.duckduckgo.com/lite/?q=%22alphatekx%22',
        results: [{ title: 'AlphaTek near spelling', href: 'https://example.org/near', snippet: 'exact word' }, ...exact] } },
  ])
  session.page.waitForTimeout = async () => {}
  const result = await runDeterministicStep({ step: { topic: 'web', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.ok(!session.visited.some((u) => /exact%20word|exact\+word/.test(u)), session.visited.join(','))
  assert.match(result.answer, /1\. Alphatekx result 1/)
  assert.match(result.answer, /5\. Alphatekx result 5/)
  assert.doesNotMatch(result.answer, /near spelling|no titles are claimed/)
})

test('MrBeast late header binding retries instead of screenshot caveat', async () => {
  const latest = ['Newest Alpha', 'Second Bravo', 'Third Charlie', 'Fourth Delta', 'Fifth Echo']
  let bindCalls = 0
  let current = null
  const pages = [
    { match: 'https://www.youtube.com/results', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast', text: '' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast',
        channels: [{ name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers', href: 'https://www.youtube.com/@MrBeast' }], videos: [] } },
    { match: 'https://www.youtube.com/@MrBeast/videos', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: '' },
      youtubeSort: { url: 'https://www.youtube.com/@MrBeast/videos', selectedSort: 'latest', latestSelected: true, hasLatestChip: true, hasPopularChip: true, videosTabSelected: true },
      bindYouTubeVideo: { videoVisible: true, url: 'https://www.youtube.com/@MrBeast/videos' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos',
        header: { name: 'MrBeast', subscribers: '531M subscribers' },
        videos: latest.map((title, i) => ({ title, href: `https://www.youtube.com/watch?v=latest${i}` })) } },
    { match: 'https://www.youtube.com/@MrBeast', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast', text: '' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast',
        header: { name: 'MrBeast', subscribers: '531M subscribers' }, videos: [] } },
  ]
  const session = {
    visited: [],
    page: { evaluate: async (_fn, { kind }) => {
      if (kind === 'bindYouTubeHeader') {
        bindCalls += 1
        // Header not yet bound on the first reads, bound after.
        return bindCalls <= 2
          ? { bound: false, headerVisible: false, subscribers: '', name: '' }
          : { bound: true, headerVisible: true, subscribers: '531M subscribers', name: 'MrBeast' }
      }
      if (kind === 'page') return current.page
      return current[kind] || {}
    } },
    navigate: async (url) => { session.visited.push(url); current = pages.find((p) => url.startsWith(p.match)); assert.ok(current, url) },
    screenshot: async () => Buffer.from('x'),
  }
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for MrBeast, open the exact matching channel, and report subscriber count and the first five latest video titles from the channel Videos tab in Latest order, not Shorts' },
    session,
  })
  assert.equal(result.verified, true, result.answer)
  assert.ok(bindCalls > 2)
  assert.doesNotMatch(result.answer, /Screenshot check|not verified|not shown/)
  assert.match(result.answer, /Latest videos \(Videos tab, Latest order\):\n1\. Newest Alpha/)
})

test('Guardian edition header hydration: blank first reads do not force preference road', async () => {
  const story = 'World summit leaders agree a new ceasefire monitoring plan today'
  let page = 'home'
  let homeReads = 0
  const visited = []
  const session = { page: { waitForTimeout: async () => {}, evaluate: async (_f, { kind, arg }) => {
    if (kind === 'dismissBanner') return { clicked: false, bannerPresent: false, bannerPresentAfter: false }
    if (kind === 'clickLink') {
      if (arg.label === 'World') { page = 'world'; return { clicked: true, label: 'World', href: 'https://www.theguardian.com/world' } }
      page = 'story'; return { clicked: true, label: arg.label, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit' }
    }
    if (kind === 'bindScreenshot') return { headlineVisible: true, edition: 'international', editionVisible: true, bannerPresent: false }
    if (kind === 'reportPage') {
      if (page === 'story') return { title: `${story} | The Guardian`, url: 'https://www.theguardian.com/world/2026/dec/18/world-summit',
        edition: 'international', bannerPresent: false, h1: story,
        paragraphs: ['World summit leaders agreed a new ceasefire monitoring plan on Friday after two days of talks between the rival delegations.'],
        text: 'story '.repeat(80), headings: [story], links: [] }
      if (page === 'world') return { title: 'World | The Guardian', url: 'https://www.theguardian.com/world',
        edition: 'international', bannerPresent: false, text: 'world '.repeat(80), headings: ['World', story],
        headlineLinks: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit', inMain: true, top: 100, left: 0, fontSize: 32 }],
        links: [{ text: story, href: 'https://www.theguardian.com/world/2026/dec/18/world-summit' }] }
      homeReads += 1
      return { title: 'The Guardian', url: 'https://www.theguardian.com/international',
        edition: homeReads <= 2 ? '' : 'international',
        bannerPresent: false, text: 'home '.repeat(80), headings: ['News'],
        links: [{ text: 'World', href: 'https://www.theguardian.com/world' }] }
    }
    return {}
  } }, navigate: async (url) => { visited.push(url) }, screenshot: async () => Buffer.from('x') }
  const goal = 'Open Guardian international edition, dismiss banners, go World, open top story, headline summary URL edition usability'
  const result = await runDeterministicStep({
    step: { topic: 'guardian international', url: 'https://www.theguardian.com/international', goal }, session })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Edition shown: international/)
  assert.ok(!visited.some((u) => u.includes('/preference/edition/')), visited.join(','))
})

test('subscriberEvidence: live MrBeast header shapes normalise compact', () => {
  // Oracle probe 2026-12-20: visible "@MrBeast 531M 1K", aria
  // "531 million subscribers, 1K videos" — neither contains the
  // claimed "531M subscribers" string, so header binding failed.
  assert.equal(subscriberEvidence('@MrBeast 531M 1K'), '531M subscribers')
  assert.equal(subscriberEvidence('531 million subscribers, 1K videos'), '531M subscribers')
  assert.equal(subscriberEvidence('MrBeast @MrBeast 531M 1K SUBSCRIBE FOR A COOKIE!'), '531M subscribers')
  assert.equal(subscriberEvidence('@handle \u2022 531M subscribers \u2022 992 videos'), '531M subscribers')
  assert.equal(subscriberEvidence('531M subscribers'), '531M subscribers')
  assert.equal(subscriberEvidence('24.5 thousand subscribers'), '24.5K subscribers')
  assert.equal(subscriberEvidence('no count here'), null)
  const obs = normalizeYouTubeObservation({
    header: { name: 'MrBeast', handle: '@MrBeast', subscribers: '@MrBeast 531M 1K' }, videos: [] })
  assert.equal(obs.header.subscribers, '531M subscribers')
})

test('MrBeast first attempt: sibling-only search recovers exact channel, final frame is Videos tab title', async () => {
  const latest = ['Newest Upload Alpha', 'Second Newest Bravo', 'Third Newest Charlie', 'Fourth Newest Delta', 'Fifth Newest Echo']
  const session = fakeSession([
    { match: 'https://www.youtube.com/results', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast', text: '' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/results?search_query=MrBeast',
        channels: [{ name: 'MrBeast Gaming', handle: '@MrBeastGaming', subscribers: '63.8M subscribers', href: 'https://www.youtube.com/@MrBeastGaming' }],
        videos: [{ title: 'Gaming Video', href: 'https://www.youtube.com/watch?v=gaming' }] } },
    { match: 'https://www.youtube.com/@MrBeast/videos', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: '' },
      youtubeSort: { url: 'https://www.youtube.com/@MrBeast/videos', selectedSort: 'latest', latestSelected: true, hasLatestChip: true, hasPopularChip: true, videosTabSelected: true },
      bindYouTubeVideo: { videoVisible: true, url: 'https://www.youtube.com/@MrBeast/videos' },
      bindYouTubeHeader: { bound: true, headerVisible: true, subscribers: '531M subscribers', name: 'MrBeast' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos',
        header: { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers' },
        videos: latest.map((title, i) => ({ title, href: `https://www.youtube.com/watch?v=latest${i}` })) } },
    { match: 'https://www.youtube.com/@MrBeast', page: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast', text: '' },
      bindYouTubeHeader: { bound: true, headerVisible: true, subscribers: '531M subscribers', name: 'MrBeast' },
      youtube: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast',
        header: { name: 'MrBeast', handle: '@MrBeast', subscribers: '531M subscribers' },
        videos: [{ title: 'Home Shelf Popular Video', href: 'https://www.youtube.com/watch?v=popular' }] } },
  ])
  const result = await runDeterministicStep({
    step: { topic: 'youtube', goal: 'search for MrBeast, open the exact matching channel, and report subscriber count and the first five latest video titles from the channel Videos tab in Latest order' },
    session,
  })
  assert.equal(result.verified, true, result.answer)
  assert.match(result.answer, /Channel: MrBeast \(https:\/\/www\.youtube\.com\/@MrBeast\)/)
  assert.match(result.answer, /531M subscribers/)
  assert.doesNotMatch(result.answer, /MrBeast Gaming|63\.8M|Gaming Video|not verified/)
  assert.equal(session.visited[session.visited.length - 1], 'https://www.youtube.com/@MrBeast/videos')
  assert.equal(result.observation.screenshotBinding.matchedTitle, 'Newest Upload Alpha')
  assert.equal(result.observation.screenshotBinding.videoVisible, true)
})

test('exact URL steps navigate the supplied address literally and read that page', async () => {
  const { parseNaturalBrowserRequest } = await import('../intelligence/browser-intent.js')
  const cases = [
    {
      message: 'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article',
      pages: [{ match: 'https://en.wikipedia.org/wiki/Quantum_computing',
        page: { title: 'Quantum computing - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quantum_computing', text: '' },
        wikiLead: { title: 'Quantum computing - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quantum_computing',
          lead: 'Quantum computing is a type of computation whose operations can harness quantum mechanics. More follows.',
          sentence: 'Quantum computing is a type of computation whose operations can harness quantum mechanics.' } }],
      visited: ['https://en.wikipedia.org/wiki/Quantum_computing'],
      answer: /Quantum computing is a type of computation/,
    },
    {
      message: 'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see',
      pages: [{ match: 'https://www.youtube.com/results?search_query=mr+beast',
        page: { title: 'mr beast - YouTube', url: 'https://www.youtube.com/results?search_query=mr+beast', text: '' },
        youtube: { title: 'mr beast - YouTube', url: 'https://www.youtube.com/results?search_query=mr+beast',
          channels: [{ name: 'MrBeast', handle: '@MrBeast', subscribers: '300M subscribers', href: 'https://www.youtube.com/@MrBeast' }],
          videos: [
            { title: 'I Built a House', href: 'https://www.youtube.com/watch?v=1', channel: 'MrBeast' },
            { title: 'Last To Leave Circle', href: 'https://www.youtube.com/watch?v=2', channel: 'MrBeast' },
          ] } }],
      visited: ['https://www.youtube.com/results?search_query=mr+beast'],
      answer: /Channel: MrBeast[\s\S]*1\. I Built a House/,
    },
    {
      message: 'open https://github.com/facebook/react and report the star count and last commit',
      pages: [{ match: 'https://github.com/facebook/react',
        page: { title: 'facebook/react', url: 'https://github.com/facebook/react', text: '' },
        githubRepo: { title: 'facebook/react', url: 'https://github.com/facebook/react', fullName: 'facebook/react',
          stars: '230k', language: 'JavaScript', description: 'React library',
          lastCommit: { message: 'Fix bug', date: '2026-12-01T00:00:00Z', href: 'https://github.com/facebook/react/commit/abc' },
          text: '' } }],
      visited: ['https://github.com/facebook/react'],
      answer: /Star count: 230k[\s\S]*Last commit: Fix bug/,
    },
    {
      message: 'open https://example.com/pricing?plan=pro and tell me the price',
      pages: [{ match: 'https://example.com/pricing?plan=pro',
        page: { title: 'Pricing', url: 'https://example.com/pricing?plan=pro', text: '' },
        reportPage: { title: 'Pricing', url: 'https://example.com/pricing?plan=pro', h1: 'Pro plan',
          summary: 'Pro costs $20 monthly.', text: 'Pro plan costs $20 per month with all features included for teams.',
          headings: ['Pro plan'], links: [], headlineLinks: [] } }],
      visited: ['https://example.com/pricing?plan=pro'],
      answer: /Pro costs \$20/,
    },
  ]
  for (const { message, pages, visited, answer } of cases) {
    const intent = parseNaturalBrowserRequest(message)
    const session = fakeSession(pages)
    const result = await runDeterministicStep({ step: intent.steps[0], session })
    assert.deepEqual(session.visited, visited, message)
    assert.equal(result.verified, true, result.answer)
    assert.match(result.answer, answer)
  }
})

test('exact URL redirect to homepage is partial, terms never claimed', async () => {
  const session = fakeSession([
    { match: 'https://en.wikipedia.org/wiki/Quantum_computing',
      page: { title: 'Wikipedia', url: 'https://en.wikipedia.org/', text: 'Search Wikipedia' },
      wikiLead: { title: 'Wikipedia', url: 'https://en.wikipedia.org/', lead: '', sentence: '' } },
  ])
  const result = await runDeterministicStep({
    step: {
      topic: 'wikipedia', url: 'https://en.wikipedia.org/wiki/Quantum_computing', exactUrl: true,
      query: 'Quantum computing',
      goal: 'open the exact URL https://en.wikipedia.org/wiki/Quantum_computing and stay on that page; quote the first sentence',
    },
    session,
  })
  assert.equal(result.verified, false)
  assert.match(result.answer, /redirected to the en\.wikipedia\.org homepage/)
  assert.doesNotMatch(result.answer, /Quantum computing is/)
})

test('exact URL interaction goal falls to agent loop, never a fresh site search', () => {
  const plan = parseDeterministicStep({
    topic: 'youtube', url: 'https://www.youtube.com/results?search_query=mr+beast', exactUrl: true,
    query: 'mr beast',
    goal: 'open the exact URL https://www.youtube.com/results?search_query=mr+beast and stay on that page; type hello into the search box and submit',
  })
  assert.equal(plan, null)
})

test('exact YouTube wall uses public results fallback, labelled partial', async () => {
  const url = 'https://www.youtube.com/results?search_query=mr+beast'
  const session = fakeSession([
    { match: url, page: { title: 'Before you continue', url, text: 'consent' },
      youtube: { title: 'Before you continue', url, channels: [], videos: [] } },
  ])
  const html = '{"videoRenderer":{"videoId":"abc123XYZ09","title":{"runs":[{"text":"I Built a House"}]},"ownerText":{"runs":[{"text":"MrBeast"}]}}}'
  const result = await runDeterministicStep({
    step: {
      topic: 'youtube', url, exactUrl: true, query: 'mr beast',
      goal: `open the exact URL ${url} and stay on that page; tell me the channel and video titles`,
    },
    session,
    allowExactFallback: true,
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async () => ({
      ok: true, status: 200, headers: new Headers(), text: async () => html,
    }),
  })
  assert.deepEqual(session.visited, [url])
  assert.equal(result.verified, false)
  assert.equal(result.fallbackRoad, 'youtube-results-fetch')
  assert.match(result.answer, /consent\/bot wall/)
  assert.match(result.answer, /Channel: MrBeast/)
  assert.match(result.answer, /1\. I Built a House/)
})

test('EX-48 visible typing term is exact, never the instruction clause', () => {
  const plan = parseDeterministicStep({ topic: 'youtube', goal: 'search for alphatekx, type alphatekx into the YouTube search box visibly, then click the first channel result and report the opened channel name, subscriber count and first five visible video titles' })
  assert.equal(plan.term, 'alphatekx')
})

test('EX-48 exact prompt without search verb still parses typed term', () => {
  const plan = parseDeterministicStep({ topic: 'youtube', goal: 'open youtube, type alphatekx into the search box, then click the first channel result' })
  assert.equal(plan.term, 'alphatekx')
  assert.equal(plan.topic, 'youtube')
})

test('EX-09 BBC top headline reads index, never clicks article; Guardian +link opens story', () => {
  const bbc = parseNavigationStep({ topic: 'bbc', url: 'https://www.bbc.com/news', goal: 'open https://www.bbc.com/news and tell me the top headline you can see' })
  assert.deepEqual(bbc.actions.map((a) => a.kind), ['banner', 'headline'])
  const guardian = parseNavigationStep({ topic: 'guardian', goal: 'guardian top headline rn + link' })
  assert.ok(guardian.actions.some((a) => a.kind === 'story'))
  const exactIndex = parseNavigationStep({ topic: 'bbc', exactUrl: true, url: 'https://www.bbc.com/news', selection: 'top_story', actions: ['open_top_story'], goal: 'open https://www.bbc.com/news and tell me the top headline you can see + link' })
  assert.deepEqual(exactIndex.actions.map((a) => a.kind), ['banner', 'headline'])
})

test('EX-09 headline action reports index headline without story click', async () => {
  const headline = 'Russian strikes kill at least 10 in Ukraine on eve of Christmas ceasefire'
  const session = fakeSession([
    { match: 'https://www.bbc.com/news', page: { title: 'BBC News', url: 'https://www.bbc.com/news', text: `${headline} ${'news '.repeat(80)}`, headings: [headline], links: [{ text: headline, href: 'https://www.bbc.com/news/articles/cqgkk722013zo' }] },
      reportPage: { title: 'BBC News', url: 'https://www.bbc.com/news', text: `${headline} ${'news '.repeat(80)}`, headings: [headline], links: [{ text: headline, href: 'https://www.bbc.com/news/articles/cqgkk722013zo' }] },
      dismissBanner: { clicked: false, bannerPresent: false } },
  ])
  const result = await runDeterministicStep({ step: { topic: 'bbc', url: 'https://www.bbc.com/news', goal: 'open https://www.bbc.com/news and tell me the top headline you can see' }, session })
  assert.match(result.answer, /Top headline on the page:/)
  assert.match(result.answer, new RegExp(headline.slice(0, 30)))
  assert.doesNotMatch(result.answer, /Top story opened:/)
  assert.deepEqual(session.visited, ['https://www.bbc.com/news'])
})
