import test from 'node:test'
import assert from 'node:assert/strict'
import { isBrowserRefusalReply, parseNaturalBrowserRequest } from './browser-intent.js'

const cases = [
  // Owner screenshot bug + variants
  ['open youtube search mr beast', 'task', 'youtube', /search for mr beast/],
  ['open youtube search mr beast and show me the channel and its latest videos', 'task', 'youtube', /first five latest video titles/],
  ['Open YouTube and search for MrBeast', 'task', 'youtube', /search for MrBeast/],
  ['abeg open youtube make you search mr beast', 'task', 'youtube', /mr beast/],
  ['search mr beast on youtube', 'task', 'youtube', /search for mr beast/],
  ['find mr beast channel for youtube', 'task', 'youtube', /search for mr beast, open the exact matching channel/],
  ['youtube mr beast', 'task', 'youtube', /search for mr beast/],
  ['I wan see mr beast for youtube', 'task', 'youtube', /mr beast/],
  ['help me open youtube search lofi beats', 'task', 'youtube', /lofi/],
  ['can you open github and search for react', 'task', 'github', /search for react/],
  ['open wikipedia search python', 'task', 'wikipedia', /search for python/],
  ['check mdn for array map', 'task', 'mdn', /Array.prototype.map/],
  ['find the cheapest phone on jumia', 'task', 'jumia', /phone/],
  ['compare iphone 15 on amazon', 'task', 'amazon', /Compare the price of iphone 15/],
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
  assert.match(parseNaturalBrowserRequest('show me alphatekx videos on youtube').goal, /search for alphatekx and report the channel and video titles visible/)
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
  assert.match(mdn.goal, /syntax, parameter meanings, return value, example, URL exactly as shown/)
  const price = parseNaturalBrowserRequest('Compare the price of the same 65W USB-C charger on two different shopping sites. Do not buy anything and do not add anything to a cart. If a site shows a bot check, stop and ask me to take over — never guess a price.')
  assert.deepEqual(price.steps.map((s) => s.topic), ['jumia', 'konga'])
  for (const step of price.steps) {
    assert.match(step.goal, /65W USB-C charger/)
    assert.match(step.goal, /never guess a price/)
    assert.match(step.goal, /do not add anything to a cart/)
  }
})

test('instruction clauses never pollute search/product queries', () => {
  const mdn = parseNaturalBrowserRequest('open MDN search for Array.prototype.map and quote the correct syntax')
  assert.match(mdn.goal, /^search for Array\.prototype\.map,/)
  assert.doesNotMatch(mdn.goal, /search for Array\.prototype\.map and quote/)
  const yt = parseNaturalBrowserRequest('open youtube search deep sea volcanoes and tell me the titles, do not open a video')
  assert.match(yt.goal, /search for deep sea volcanoes and report/)
  assert.match(yt.goal, /search results only/)
  const price = parseNaturalBrowserRequest('Compare AirPods Pro prices on Amazon and eBay and report both prices, show me each page')
  assert.equal(price.product, 'AirPods Pro')
  for (const step of price.steps) assert.match(step.goal, /search for AirPods Pro,/)
  const rock = parseNaturalBrowserRequest('open youtube search rock and roll history')
  assert.match(rock.goal, /rock and roll history/)
})

test('sentence-form and browser-wrapper prompts extract only the query (signed-in exam task 4)', () => {
  const forms=[
    'Use your browser only. Search YouTube for deep sea volcanoes and tell me the titles. Do not open any video.',
    'Search YouTube for deep sea volcanoes. Tell me the titles you can see. Do not open any video.',
    'Open YouTube and search for deep sea volcanoes. Report the titles visible. Do not open or play any video.',
    'In your browser, open YouTube and search deep sea volcanoes, then tell me titles, search results only',
    'Biz, use your browser to search YouTube for deep sea volcanoes and show me titles, do not open anything',
    'Use your browser only. Open YouTube, search deep sea volcanoes, tell me the titles you can see. Do not open any video.',
  ]
  for(const form of forms){
    const intent=parseNaturalBrowserRequest(form)
    assert.ok(intent,form)
    const goal=intent.steps?.[0]?.goal||intent.goal
    assert.match(goal,/^search for deep sea volcanoes\b/,form)
    assert.doesNotMatch(goal,/search for deep sea volcanoes[.,]?\s+(?:tell|report|do not)/i,form)
    assert.match(goal,/search results only/,form)
  }
  const mdn=parseNaturalBrowserRequest('open MDN search for Array.prototype.map. Quote the syntax.')
  assert.match(mdn.goal,/^search for Array\.prototype\.map,/)
})

test('exact signed-in task 4 prompt: "Search only" clause never pollutes query', () => {
  const forms = [
    'Open YouTube and search for deep sea volcanoes. Search only — do not open any video.',
    'Open YouTube and search for deep sea volcanoes, search only, do not open any video',
    'Open YouTube. Search deep sea volcanoes. Search only — do not open any video.',
    'Go to YouTube. Search deep sea volcanoes. Report titles visible. Do not open or play any video.',
    'Task 4: Use your browser only. Search YouTube for deep sea volcanoes. Tell me the titles you can see. Do not open any video.',
    'Use Biz Computer only. Search YouTube for deep sea volcanoes. Tell me the titles you can see. Do not open any video.',
    'Browser only: open YouTube search deep sea volcanoes tell me titles do not open any video',
  ]
  for (const form of forms) {
    const intent = parseNaturalBrowserRequest(form)
    assert.ok(intent, form)
    const goal = intent.steps?.[0]?.goal || intent.goal
    assert.match(goal, /^search for deep sea volcanoes\b/, form)
    assert.doesNotMatch(goal, /search for deep sea volcanoes[.,]?\s+(?:search only|tell|report|do not)/i, form)
    assert.match(goal, /search results only/, form)
  }
})

test('Task9 single-site navigation decomposes deterministically, no planner', () => {
  const forms = [
    'Open BBC, if a cookie banner appears dismiss it, scroll down, click World, report the banner, the action you took, the top story, and whether the page is usable',
    'Use your browser only. Open BBC. Dismiss any popup or cookie banner. Scroll down. Click the World section. Tell me the banner, action taken, top story, final page title and whether the page is usable. Do not log in.',
    'Task 9: open bbc.com and recover from any banner, scroll, open World section, report top story',
  ]
  for (const form of forms) {
    const intent = parseNaturalBrowserRequest(form)
    assert.ok(intent, form)
    assert.equal(intent.siteNavigation, true, form)
    assert.equal(intent.steps.length, 1, form)
    assert.match(intent.url, /bbc\.com/, form)
    assert.match(intent.steps[0].goal, /World/, form)
  }
})

test('explicit Biz Computer/browser is a deterministic routing contract, evidence-only', () => {
  const channel = parseNaturalBrowserRequest('Using Biz Computer, go to MrBeast YouTube channel report subscriber count and titles')
  assert.equal(channel.topic, 'youtube')
  assert.equal(channel.explicitComputer, true)
  assert.match(channel.goal, /^search for MrBeast, open the exact matching channel/)
  assert.match(channel.goal, /Visible evidence only; never substitute\/invent another channel/)
  assert.doesNotMatch(channel.goal, /Markiplier/)
  const web = parseNaturalBrowserRequest('Using Biz Computer search web deep sea volcanoes titles only')
  assert.equal(web.topic, 'web')
  assert.match(web.url, /bing\.com\/search\?q=deep%20sea%20volcanoes/)
  assert.match(web.goal, /result titles visible/)
  for (const form of [
    'Biz Computer: go to YouTube MrBeast channel',
    'Using your browser, go to MrBeast YouTube channel',
    'go to alphatekx YouTube channel using Biz Computer report subs',
    'Use Biz Computer to open MrBeast channel on YouTube and report',
  ]) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'youtube', form)
    assert.match(intent.goal, /^search for (?:MrBeast|alphatekx), open/, form)
  }
  // Owner prompt 2026-12-20: browser preamble is routing, never the
  // search entity; exact channel + subs + latest presentation.
  for (const form of [
    'Open your browser enter YouTube search Mr beast',
    'Open your browser, enter YouTube, search Mr beast',
    'Open your browser and enter YouTube and search Mr beast',
  ]) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'youtube', form)
    assert.equal(intent.explicitComputer, true, form)
    assert.match(intent.goal, /^search for Mr beast, open the exact matching channel/, form)
    assert.match(intent.goal, /subscriber count and the first five latest video titles from the channel Videos tab in Latest order/, form)
    assert.doesNotMatch(intent.goal, /search for your browser|search for .*enter/, form)
  }
  const domain = parseNaturalBrowserRequest('Open muse.ai in your browser and tell me its pricing.')
  assert.equal(domain.topic, 'muse.ai'); assert.equal(domain.url, 'https://muse.ai')
  assert.equal(parseNaturalBrowserRequest('Using Biz Computer create an animation'), null)
})

test('signed-in divergence forms canonicalise before planner/model', () => {
  const gh = parseNaturalBrowserRequest('Open GitHub search ente open first repository report description stars last commit URL')
  assert.equal(gh.topic, 'github')
  assert.match(gh.goal, /^search for ente, open the first structured repository result/)
  assert.match(gh.goal, /description, first repository in the results, star count, last commit, url/)
  const map = parseNaturalBrowserRequest('What is the MDN syntax for JavaScript Map? Return value')
  assert.equal(map.topic, 'mdn'); assert.match(map.goal, /search for Map,/); assert.match(map.goal, /return value/)
  const arrayMap = parseNaturalBrowserRequest('Open MDN JavaScript Array map syntax and return value')
  assert.match(arrayMap.goal, /search for Array\.prototype\.map,/)
  for (const form of ['Check AirPods price Jumia vs Konga', 'How much is AirPods Pro on Jumia and Konga?', 'Using Biz Computer compare AirPods Pro price Jumia vs Konga do not buy']) {
    const price = parseNaturalBrowserRequest(form)
    assert.equal(price.priceCompare, true, form)
    assert.deepEqual(price.steps.map((s) => s.topic), ['jumia', 'konga'], form)
    assert.doesNotMatch(price.goal, /apple\.com|manufacturer/i, form)
  }
  const guardian = parseNaturalBrowserRequest('Open The Guardian, international edition, close banner, scroll down, click World, open top story report summary URL headlines')
  assert.equal(guardian.url, 'https://www.theguardian.com/international')
  assert.match(guardian.goal, /click World/)
})

test('actual signed-in failed chats canonicalise to shared deterministic road', () => {
  const gh = parseNaturalBrowserRequest('Use Biz Computer to browse GitHub live. Find the main "ente" repository. Report exactly: (1) its description, (2) its star count as shown, (3) its most recent commit (message and date/time as shown), and (4) the repository URL. Do not guess; if any item is not visible, say so explicitly.')
  assert.equal(gh.topic, 'github')
  assert.match(gh.goal, /^search for ente, open the exact matching repository result/)
  assert.match(gh.goal, /description, star count, last commit, date shown, url/)
  const price = parseNaturalBrowserRequest('Use Biz Computer to browse Jumia Nigeria and Konga live. Compare Apple AirPods listings on the two sites. For each site report: the exact product/listing title, price as shown, and listing URL, choosing the closest like-for-like genuine Apple AirPods listing you can find and stating the model/generation. Then state which is cheaper and by how much. Do NOT buy anything, do NOT add anything to a cart, and do not check out.')
  assert.equal(price.product, 'Apple AirPods')
  assert.deepEqual(price.steps.map((s) => s.topic), ['jumia', 'konga'])
  const mdn = parseNaturalBrowserRequest('Open MDN Web Docs, find the Array.prototype.map() reference page, and report its exact syntax and what callbackFn, thisArg and the return value mean, with the page URL. Use the live browser.')
  assert.equal(mdn.topic, 'mdn')
  assert.match(mdn.goal, /parameter meanings/)
  assert.match(mdn.goal, /return value/)
})

test('requested-field ledger intents: GitHub exact repo, MDN example, two-shop search, Guardian headlines', () => {
  const gh = parseNaturalBrowserRequest('Task 6 — Use your Biz Computer browser to open GitHub and find the ente-io/ente repository. Report exactly: (1) repository full name, (2) description as shown, (3) primary language, (4) star count, (5) fork count, (6) licence, and (7) the exact repository URL you opened.')
  assert.match(gh.goal, /search for ente-io\/ente/)
  assert.match(gh.goal, /fork count/)
  assert.match(gh.goal, /licence/)
  const mdn = parseNaturalBrowserRequest('Task 7 — Use your Biz Computer browser to open MDN Web Docs for JavaScript Array.prototype.map(). Report exactly: (1) page title, (2) syntax shown, (3) callbackFn parameters, (4) thisArg meaning, (5) return value, (6) one example from the page with its output, and (7) exact MDN URL opened.')
  assert.match(mdn.goal, /callback parameters/)
  assert.match(mdn.goal, /example output/)
  const price = parseNaturalBrowserRequest('Task 8 — Use your Biz Computer browser to search Jumia Nigeria and Konga for Apple AirPods Pro (2nd generation). Do not add anything to a cart. For each site report: (1) exact listing title, (2) current price in naira, (3) seller if shown, (4) availability if shown, and (5) exact listing URL opened. Then state which is cheaper and by how much.')
  assert.equal(price.steps.length, 2)
  assert.equal(price.product, 'Apple AirPods Pro (2nd generation)')
  for (const step of price.steps) {
    assert.match(step.goal, /^search for Apple AirPods Pro \(2nd generation\)/)
    assert.doesNotMatch(step.goal, /Nigeria and Konga for/)
    assert.match(step.goal, /seller/)
    assert.match(step.goal, /availability/)
  }
  const guardian = parseNaturalBrowserRequest('Task 9 — Use your Biz Computer browser to open The Guardian international edition, then its World section. Report: (1) exact World section URL opened, (2) date shown on the page if any, and (3) the first five World headlines in page order, each with its exact article URL.')
  assert.equal(guardian.topic, 'guardian international')
  assert.match(guardian.goal, /first five World headlines/)
})

test('check shops for product is a two-shop price task', () => {
  const r = parseNaturalBrowserRequest('Use your browser to check Konga and Jumia Nigeria for Samsung Galaxy Buds2 Pro. For each shop give listing title, price, seller, whether in stock, and URL. Which is cheaper and by how much?')
  assert.equal(r.product, 'Samsung Galaxy Buds2 Pro')
  assert.deepEqual(r.steps.map((s) => s.topic).sort(), ['jumia', 'konga'])
})

test('owner variants: GitHub in browser + Guardian long goal not truncated', () => {
  const gh = parseNaturalBrowserRequest('Open GitHub in the browser, search for ente, open the first repository in the results, and tell me its star count and last commit.')
  assert.equal(gh.topic, 'github')
  assert.match(gh.goal, /first structured repository result/)
  assert.match(gh.goal, /first repository in the results/)
  const guardian = parseNaturalBrowserRequest('Open The Guardian international edition in the browser. If a banner or overlay blocks the page, recover by dismissing or closing it without signing in or subscribing. Scroll the page, then open the World section and open its top story. Report the banner action you took, the headlines you saw, any usability issues, and the final URL.')
  assert.match(guardian.goal, /any usability issues, and the final URL/)
  assert.match(guardian.goal, /open its top story/)
})

test('site-first shorthand navigation routes deterministically, drafting does not', () => {
  const intent = parseNaturalBrowserRequest('Guardian international edition, World section, top story, headline, summary, URL, edition, usability')
  assert.equal(intent?.topic, 'guardian international')
  assert.equal(intent?.url, 'https://www.theguardian.com/international')
  assert.match(intent.goal, /Open guardian international/)
  assert.equal(parseNaturalBrowserRequest('Draft a post about the Guardian international edition World top story summary'), null)
})

test('shorthand current facts browse sourced; MDN explain stays direct; exact search includes term', () => {
  for (const form of ['MrBeast subs', 'how many subs MrBeast', 'MrBeast subscriber count']) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'youtube', form)
    assert.match(intent.goal, /search for MrBeast, open/)
    assert.match(intent.goal, /subscriber count exactly as shown/)
    assert.match(intent.goal, /channel title and URL as the source/)
  }
  for (const form of ['MrBeast subs titles', 'MrBeast subscribers latest titles', 'open youtube MrBeast subs titles', 'youtube MrBeast channel subs latest videos', 'Open YouTube and tell me MrBeast subscriber count and latest video titles']) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'youtube', form)
    assert.match(intent.goal, /^search for MrBeast, open the exact matching channel/, form)
    assert.doesNotMatch(intent.goal, /search for MrBeast (?:subs|subscribers|channel|subscriber count)/, form)
    assert.match(intent.goal, /subscriber count/, form)
    assert.match(intent.goal, /first five (?:latest video titles from the channel Videos tab in Latest order|visible video titles)/, form)
  }
  assert.equal(parseNaturalBrowserRequest('MDN map explain'), null)
  assert.equal(parseNaturalBrowserRequest('explain MDN map'), null)
  assert.match(parseNaturalBrowserRequest('open MDN map syntax').goal, /search for Array\.prototype\.map/)
  for (const form of ['search exact alphatekx', 'search alphatekx', 'alphatekx search',
    'Search the web for the exact word alphatekx and list the first five result titles and URLs',
    'search for the exact word alphatekx, first five titles only',
    'Search the web for the exact word alphatekx only, list the first five result titles and URLs',
    'Search the web for the exact word alphatekx only and list the first five result titles and URLs',
    'search for the exact word alphatekx only, first five titles only',
    'search the exact term alphatekx']) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'web', form)
    assert.match(intent.url, /q=%22alphatekx%22/)
    assert.doesNotMatch(intent.url, /exact%20word|exact%20term/)
    assert.match(intent.goal, /search the web for "alphatekx"/)
    assert.doesNotMatch(intent.goal, /for the exact (?:word|term)/)
    assert.match(intent.goal, /exact term inclusion only/)
  }
  assert.match(parseNaturalBrowserRequest(
    'Search the web for the exact word alphatekx and list the first five result titles and URLs').goal,
    /first five/)
  assert.match(parseNaturalBrowserRequest('Search the web for members only jackets and list titles').url,
    /q=members%20only%20jackets/)
})


test('exact entity, instruction stripping, Map disambiguation', () => {
  const yt = parseNaturalBrowserRequest('Open YouTube search MrBeast tell subscriber count')
  assert.match(yt.goal, /^search for MrBeast, open the exact matching channel/)
  assert.doesNotMatch(yt.goal, /search for MrBeast tell/)
  const exact = parseNaturalBrowserRequest('Search alphatekx only list titles')
  assert.equal(exact.topic, 'web'); assert.match(exact.url, /q=%22alphatekx%22/)
  assert.match(parseNaturalBrowserRequest('Open MDN Map object explain').goal, /search for Map,/)
  assert.match(parseNaturalBrowserRequest('Open MDN JavaScript Map syntax').goal, /search for Map,/)
  assert.match(parseNaturalBrowserRequest('Open MDN array map syntax').goal, /search for Array\.prototype\.map,/)
  assert.match(parseNaturalBrowserRequest('MDN map syntax').goal, /search for Array\.prototype\.map,/)
})

test('latest channel titles route to the Videos tab Latest order', () => {
  for (const form of ['MrBeast subs latest titles', 'Open YouTube and tell me MrBeast subscriber count and latest video titles', 'youtube MrBeast channel subs latest videos']) {
    const intent = parseNaturalBrowserRequest(form)
    assert.match(intent.goal, /Videos tab in Latest order/, form)
    assert.match(intent.goal, /^search for MrBeast, open the exact matching channel/, form)
  }
})

test('bare channel latest routes direct to Videos tab, never YouTube Help', () => {
  for (const form of ['MrBeast latest', 'MrBeast latest videos', 'What is MrBeast latest video?',
    'MrBeast latest video titles', 'Open MrBeast latest videos', 'Check YouTube for MrBeast latest',
    'YouTube MrBeast latest', 'MrBeast subs latest']) {
    const intent = parseNaturalBrowserRequest(form)
    assert.equal(intent?.topic, 'youtube', form)
    assert.match(intent.goal, /^search for MrBeast, open the exact matching channel/, form)
    assert.match(intent.goal, /directly to the channel Videos tab in Latest order|Videos tab in Latest order/, form)
    assert.doesNotMatch(intent.goal, /official .*help|support\.google/i, form)
  }
  assert.equal(parseNaturalBrowserRequest('What are YouTube latest channel options?')?.topic, 'YouTube official help')
})

test('combined Guardian+MrBeast shorthand never omits a requested part', () => {
  for (const [prompt, topics] of [
    ['Guardian top headline + link and MrBeast subs latest titles', ['guardian', 'youtube']],
    ['guardian top headline rn + link, then MrBeast subs titles', ['guardian', 'youtube']],
    ['Check Guardian World top story and MrBeast subscriber count and latest titles', ['guardian', 'youtube']],
    ['MrBeast subs titles and Guardian top headline + link', ['youtube', 'guardian']],
  ]) {
    const intent = parseNaturalBrowserRequest(prompt)
    assert.deepEqual(intent.steps.map((s) => s.topic), topics, prompt)
    assert.match(intent.steps.find((s) => s.topic === 'youtube').goal, /search for MrBeast.*subscriber count.*first five latest video titles from the channel Videos tab in Latest order/)
    assert.match(intent.steps.find((s) => s.topic.startsWith('guardian')).goal, /top story.*headline.*story URL/)
    assert.match(intent.goal, /never omit a part/)
  }
})

test('exact URL intent preserves path/query, never homepage or fresh search', () => {
  const wiki = parseNaturalBrowserRequest(
    'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article',
  )
  assert.equal(wiki.topic, 'wikipedia')
  assert.equal(wiki.url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  assert.equal(wiki.exactUrl, true)
  assert.equal(wiki.steps[0].url, wiki.url)
  assert.equal(wiki.steps[0].exactUrl, true)
  assert.equal(wiki.steps[0].query, 'Quantum computing')
  assert.match(wiki.steps[0].goal, /first sentence/)
  assert.doesNotMatch(wiki.steps[0].goal, /search for/)

  const yt = parseNaturalBrowserRequest(
    'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see',
  )
  assert.equal(yt.topic, 'youtube')
  assert.equal(yt.url, 'https://www.youtube.com/results?search_query=mr+beast')
  assert.equal(yt.steps[0].query, 'mr beast')
  assert.match(yt.steps[0].goal, /channel and video titles/)

  const gh = parseNaturalBrowserRequest(
    'Using Biz Computer, open https://github.com/facebook/react and report the star count and last commit',
  )
  assert.equal(gh.url, 'https://github.com/facebook/react')
  assert.equal(gh.steps[0].query, 'facebook/react')

  const generic = parseNaturalBrowserRequest(
    'what does https://example.com/pricing?plan=pro say about price',
  )
  assert.equal(generic.topic, 'example.com')
  assert.equal(generic.url, 'https://example.com/pricing?plan=pro')

  // Drafting about a link is not browsing it; a second site leg is
  // multi-step work for combined/semantic decomposition.
  assert.equal(parseNaturalBrowserRequest('draft a LinkedIn post about https://example.com/page'), null)
  assert.equal(
    parseNaturalBrowserRequest('open https://en.wikipedia.org/wiki/Nigeria and then search YouTube for mr beast'),
    null,
  )
})
