import assert from 'node:assert/strict'
import test from 'node:test'
import { completeBrowserReport, requestedReportFields, selectEditionFromCandidates } from './browser-report.js'

const goal = 'Open BBC, if a cookie banner appears dismiss it, click World, report the banner, the action you took, the top story, and whether the page is usable'
const observation = {
  title: 'World - BBC News', url: 'https://www.bbc.com/news/world',
  text: 'World news '.repeat(60),
  headings: ['World', 'Leaders reach a major climate agreement after long talks'],
  links: [{ text: 'World' }, { text: 'Leaders reach a major climate agreement after long talks' }, { text: 'Sport' }, { text: 'Business' }],
}
const history = [
  { action: 'click', label: 'Reject cookies', verified: true },
  { action: 'click', label: 'World', verified: true },
]

test('Task9: omitted requested fields are completed from evidence', () => {
  const fields = requestedReportFields(goal).map((f) => f.key)
  assert.ok(fields.includes('banner') && fields.includes('action') && fields.includes('story') && fields.includes('usability'))
  const report = completeBrowserReport({ goal, answer: 'Done.', history, steps: [], observation })
  assert.match(report, /Banner\/popup: appeared and Biz dismissed it by clicking "Reject cookies"/)
  assert.match(report, /Action taken: click "Reject cookies"; click "World"/)
  assert.match(report, /World section: reached/)
  assert.match(report, /Top story: Leaders reach a major climate agreement/)
  assert.match(report, /Page usable: yes/)
})

test('daemon wording is scrubbed and unverified fields are honest', () => {
  const report = completeBrowserReport({
    goal, history: [], steps: [],
    answer: 'Biz Computer daemon is offline, so I used the Playwright browser instead of the desktop. Done.',
    observation: { title: 'Just a moment', url: 'https://www.bbc.com/news/world', text: 'verify you are human', headings: [], links: [] },
    verified: false,
  })
  assert.doesNotMatch(report, /daemon|Playwright/)
  assert.match(report, /Page usable: not fully/)
  assert.match(report, /no story headline could be verified/)
})

test('simple tasks stay concise', () => {
  assert.equal(completeBrowserReport({ goal: 'open youtube', answer: 'Opened.', observation }), 'Opened.')
})

test('Task9 form: final title/URL and 3 headlines are canonical fields', () => {
  const fields = requestedReportFields(
    'Open The Guardian international, recover any cookie banner, scroll, open World and a top story, report final title/URL, banner and recovery action, 3 headlines and usability',
  ).map((f) => f.key)
  assert.ok(fields.includes('final_page'))
  assert.ok(fields.includes('headlines'))
  assert.ok(fields.includes('section'))
  assert.ok(!fields.some((key) => key.startsWith('field:')))
})

test('titles-only report is numbered titles and nothing else', () => {
  const report = completeBrowserReport({
    goal: 'search the web for deep sea volcanoes; titles only',
    answer: 'Found on page: Videos\n1. Deep-sea volcanoes | NOAA\n2. Submarine volcano - Wikipedia\nFinal page: Bing',
    observation,
  })
  assert.equal(report, '1. Deep-sea volcanoes | NOAA\n2. Submarine volcano - Wikipedia')
})


test('verified Guardian answer is not contradicted by not-verified additions', () => {
  const report = completeBrowserReport({
    goal: 'browse The Guardian live, using its international edition. Report exactly: (1) the text of the top banner/edition indicator showing it is the international edition, as displayed, (2) the top story headline in the World section, and (3) the URLs of the pages you used',
    answer: "(1) Edition indicator: 'International edition' (link to https://www.theguardian.com/preference/edition/int)\n(2) Top story headline in the World section: 'Egypt to train new police force in Gaza after deal with Trump's Board of Peace'\n(3) URL used: https://www.theguardian.com/world\nBanner/popup: none blocked the page; no dismissal was needed.",
    observation: { title: 'Latest news from around the world | The Guardian', url: 'https://www.theguardian.com/world', text: 'World '.repeat(80), headings: ['Egypt to train new police force in Gaza after deal'], links: [{ text: 'World' }] },
  })
  assert.doesNotMatch(report, /not verified from the final page evidence/)
})

test('universal ledger: numbered GitHub/MDN/price/Guardian fields any phrasing', () => {
  const gh = requestedReportFields('Report exactly: (1) repository full name, (2) description as shown, (3) primary language, (4) star count, (5) fork count, (6) licence, and (7) the exact repository URL you opened')
  assert.deepEqual(gh.map((f) => f.key), ['full_name', 'description', 'primary_language', 'stars', 'forks', 'licence', 'url'])
  const mdn = requestedReportFields('tell me page title, syntax, callbackFn parameters, thisArg meaning, return value, one example with its output and exact MDN URL')
  for (const key of ['final_page', 'syntax', 'callback_parameters', 'thisarg', 'return_value', 'example', 'example_output', 'url']) {
    assert.ok(mdn.some((f) => f.key === key), key)
  }
  const price = requestedReportFields('for each site: exact listing title, current price in naira, seller if shown, availability if shown, exact listing URL; which is cheaper and by how much')
  for (const key of ['listing_title', 'price', 'seller', 'availability', 'url', 'verdict']) {
    assert.ok(price.some((f) => f.key === key), key)
  }
  const guardian = requestedReportFields('Report: (1) exact World section URL opened, (2) date shown on the page if any, and (3) the first five World headlines in page order, each with its exact article URL')
  for (const key of ['section', 'date', 'headlines', 'url']) assert.ok(guardian.some((f) => f.key === key), key)
  const unseen = requestedReportFields('what licence is it under and how many forks does it have?')
  assert.deepEqual(unseen.map((f) => f.key), ['forks', 'licence'])
})

test('ledger completes from structured evidence or honest missing, no contradiction', () => {
  const goal = 'report licence, fork count and seller'
  const done = completeBrowserReport({ goal, answer: 'Licence: MIT', observation: { structuredFields: { forks: '1.2k' }, text: 'x'.repeat(300) } })
  assert.match(done, /Licence: MIT/)
  assert.match(done, /Fork count: 1\.2k/)
  assert.match(done, /Seller: not shown/)
  assert.doesNotMatch(done, /Licence: not shown/)
})

test('owner variants: first repository + evidence contract, usability issues', () => {
  const ghGoal = 'search for ente, open the first structured repository result, and report first repository in the results, star count, last commit; Visible evidence only; never substitute/invent another channel, title, count or fact'
  const keys = requestedReportFields(ghGoal).map((f) => f.key)
  assert.ok(keys.includes('first_result') && keys.includes('stars') && keys.includes('last_commit'))
  assert.ok(!keys.some((k) => /visible|count or fact/.test(k)))
  const report = completeBrowserReport({ goal: ghGoal,
    answer: 'Repository: ente/ente (https://github.com/ente/ente).\nFirst repository in the results: ente/ente — selected from the first structured repository card and opened live\nStar count: 31.1k\nLast commit: fix (2026-12-18)',
    observation: { title: 'ente/ente', url: 'https://github.com/ente/ente', text: 'x'.repeat(300), headings: ['ente'], links: [] } })
  assert.doesNotMatch(report, /not shown \/ not verified/)
  const guardian = requestedReportFields('Report the banner action you took, the headlines you saw, any usability issues, and the final URL').map((f) => f.key)
  assert.ok(guardian.includes('usability') && guardian.includes('final_page'))
})

test('Guardian usability/story evidence is never contradicted', () => {
  const report = completeBrowserReport({
    goal: 'open Guardian World, open first story, report whether the page was usable and first story headline',
    answer: 'Top story opened: opened "Egypt leaders agree a new Gaza police force plan" — final page "Egypt leaders" (https://www.theguardian.com/world/2026/dec/18/egypt).\nPage usable: yes — no banner blocked the final screenshot.',
    observation: { title: 'Egypt leaders', url: 'https://www.theguardian.com/world/2026/dec/18/egypt', text: 'x'.repeat(400), headings: ['Egypt leaders agree a new Gaza police force plan'], links: [{ text: 'World' }], bannerPresent: false },
  })
  assert.doesNotMatch(report, /not shown \/ not verified|not fully/)
})

test('headline/standfirst/byline/date bind structured evidence, no contradiction', () => {
  const story = 'Ukraine attacks Kerch rail bridge linking annexed Crimea to Russia'
  const report = completeBrowserReport({
    goal: 'open top story, report headline, standfirst, byline and date',
    answer: `Top story: ${story}\nHeadline: not shown / not verified from the final page evidence, so it is not claimed.`,
    observation: {
      title: story, url: 'https://www.theguardian.com/world/2026/dec/18/kerch', h1: story,
      standfirst: 'Train traffic temporarily halted on remaining span of bridge',
      byline: 'Dan Sabbagh', dateText: '18 December 2026',
      structuredFields: { headline: story, standfirst: 'Train traffic temporarily halted on remaining span of bridge', byline: 'Dan Sabbagh', date: '18 December 2026' },
      text: 'x'.repeat(400), headings: [story], links: [{ text: 'World' }],
    },
  })
  assert.doesNotMatch(report, /not shown \/ not verified/)
  assert.match(report, /Standfirst: Train traffic/)
  assert.match(report, /Byline: Dan Sabbagh/)
  assert.match(report, /Date shown: 18 December 2026/)
})

test('internal contract/binding wording never leaks into a user report', () => {
  const report = completeBrowserReport({
    goal: 'search for MrBeast, open channel, report subscriber count and latest video titles; Visible evidence only; never substitute/invent another channel, title, count or fact',
    answer: [
      'Channel: MrBeast (https://www.youtube.com/@MrBeast).',
      'Subscriber count: 531M subscribers.',
      'Latest videos (Videos tab, Latest order):',
      '1. Newest Upload Alpha',
      '2. Second Newest Bravo',
      'Screenshot binding: the retained frame could not be bound to the channel header subscriber count, so this is partial.',
      'No structured video-card titles were substituted.',
    ].join('\n'),
    observation: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast', text: 'x'.repeat(400), headings: ['MrBeast'], links: [{ text: 'Videos' }] },
  })
  assert.match(report, /Latest videos \(Videos tab, Latest order\):\n1\. Newest Upload Alpha/)
  assert.doesNotMatch(report, /visible evidence only|never substitute|Screenshot binding|retained frame|structured/i)
  assert.match(report, /Screenshot check:/)
})

test('scope constraints are not fields and never contradict ordered latest titles', () => {
  const goal = 'search for MrBeast, open the exact matching channel, and report subscriber count and first five latest video titles from the Videos tab only, not Shorts, first 5 results; current fact only, never answer from memory'
  const keys = requestedReportFields(goal).map((f) => f.key)
  assert.deepEqual(keys, ['subscriber_count', 'video_titles'])
  const report = completeBrowserReport({ goal,
    answer: ['Channel: MrBeast (https://www.youtube.com/@MrBeast).',
      'Subscriber count: 531M subscribers.',
      'Latest videos (Videos tab, Latest order):',
      '1. Alpha', '2. Bravo', '3. Charlie', '4. Delta', '5. Echo'].join('\n'),
    observation: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos',
      text: 'x'.repeat(400), headings: ['MrBeast'], links: [{ text: 'Videos' }] } })
  assert.doesNotMatch(report, /not shown|not verified|Not Shorts:|Current fact/)
  assert.match(report, /5\. Echo/)
})

test('edition: picker control beats bare section links (live Guardian DOM)', () => {
  // Oracle probe 2026-12-20: visible picker button "US"/"Int"
  // (dropdown-button, no "edition" word) + Europe/Australia section
  // links in the same header. Old read: ambiguous -> blank.
  assert.equal(selectEditionFromCandidates([
    { edition: 'us', strong: true, marked: false, navLink: false },
    { edition: 'us', strong: true, marked: false, navLink: false },
    { edition: 'europe', strong: false, marked: false, navLink: true },
    { edition: 'australia', strong: false, marked: false, navLink: true },
  ]), 'us')
  assert.equal(selectEditionFromCandidates([
    { edition: 'international', strong: true, marked: false, navLink: false },
    { edition: 'europe', strong: false, marked: false, navLink: true },
    { edition: 'australia', strong: false, marked: false, navLink: true },
  ]), 'international')
  // No picker: section links alone never verify an edition.
  assert.equal(selectEditionFromCandidates([
    { edition: 'europe', strong: false, marked: false, navLink: true },
  ]), '')
  // Conflicting strong controls stay honestly unverified.
  assert.equal(selectEditionFromCandidates([
    { edition: 'us', strong: true, marked: false, navLink: false },
    { edition: 'uk', strong: true, marked: false, navLink: false },
  ]), '')
  // Single weak non-link label still verifies.
  assert.equal(selectEditionFromCandidates([
    { edition: 'international', strong: false, marked: false, navLink: false },
  ]), 'international')
})

test('stale not-verified lines never contradict headline+link or channel evidence', () => {
  const guardian = completeBrowserReport({
    goal: 'guardian top headline rn + link, report headline and story URL',
    answer: 'Top story: Leaders agree a major climate deal after long talks\nStory URL: https://www.theguardian.com/world/2026/dec/20/climate-deal\nHeadline: not shown / not verified from the final page evidence, so it is not claimed.\nLink: not verified from the final page evidence.',
    observation: { title: 'Leaders agree a major climate deal | The Guardian', url: 'https://www.theguardian.com/world/2026/dec/20/climate-deal', text: 'x'.repeat(400), headings: ['Leaders agree a major climate deal after long talks'], links: [] },
  })
  assert.match(guardian, /Top story: Leaders agree/)
  assert.match(guardian, /Story URL: https:\/\/www\.theguardian\.com/)
  assert.doesNotMatch(guardian, /not verified|not shown/)
  const yt = completeBrowserReport({
    goal: 'tell me the channel name, subscriber count, and first five latest video titles',
    answer: 'Channel: MrBeast (https://www.youtube.com/@MrBeast).\nSubscriber count: 531M subscribers.\nLatest videos (Videos tab, Latest order):\n1. Newest Alpha\nAnd tell me the channel name: not shown / not verified from the final page evidence, so it is not claimed.',
    observation: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: 'x'.repeat(400), headings: [], links: [], structuredFields: { channel: 'MrBeast', subscriber_count: '531M subscribers' } },
  })
  assert.doesNotMatch(yt, /not verified|not shown/)
})

test('EX-05 first sentence never contradicted by Article not-verified line', () => {
  const report = completeBrowserReport({
    goal: 'open wikipedia search quantum computing, open the article, and quote its first sentence; report article, first sentence',
    answer: 'First sentence (Quantum computing - Wikipedia; https://en.wikipedia.org/wiki/Quantum_computing): A quantum computer is a computer that represents and processes information using quantum states.',
    observation: { title: 'Quantum computing - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quantum_computing', text: 'x'.repeat(300), headings: ['Quantum computing'], links: [{text:'a'},{text:'b'},{text:'c'},{text:'d'}] },
    verified: true,
  })
  assert.doesNotMatch(report, /Article: not shown|not verified from the final page evidence/)
  assert.match(report, /A quantum computer is a computer/)
})

test('EX-10: channel + latest videos labels, no duplicate generic field or false not-shown', () => {
  // Exact EX-10 prompt through intent canonicalisation.
  const goal = 'search for mr beast, open the exact matching channel/result (channel name or handle exactly matching the entity; a qualified sibling channel is not a substitute), and report subscriber count and the first five latest video titles from the channel Videos tab in Latest order; the channel and its latest videos, channel'
  assert.deepEqual(requestedReportFields(goal).map((f) => f.key),
    ['subscriber_count', 'channel', 'video_titles'])
  const observation = { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: 'x'.repeat(400), headings: ['MrBeast'], links: [{ text: 'Videos' }] }
  for (const answer of [
    'Channel: MrBeast (https://www.youtube.com/@MrBeast).\nSubscriber count: 531M subscribers.\nLatest videos (Videos tab, Latest order):\n1. Alpha\n2. Bravo',
    'Channel: MrBeast (https://www.youtube.com/@MrBeast).\nSubscriber count: 531M subscribers.\nVisible videos:\n1. Alpha\n2. Bravo',
    'Channel: MrBeast\n531M subscribers\nLatest videos:\n1. Alpha\n2. Bravo',
    'Channel: MrBeast\nSubscribers: 531M\nNewest uploads:\n1. Alpha\n2. Bravo',
  ]) {
    const report = completeBrowserReport({ goal, answer, observation })
    assert.doesNotMatch(report, /not shown|not verified|Its latest videos:/, report)
    assert.match(report, /Channel: MrBeast/)
    assert.match(report, /Subscriber count: 531M subscribers/)
  }
  // Search-results fallback: titles present but unheaded, no subs seen.
  const fallback = completeBrowserReport({ goal, observation,
    answer: 'YouTube results for mr beast (no exact channel was shown, so no channel was substituted):\nChannel: MrBeast\n1. Alpha\n2. Bravo' })
  assert.match(fallback, /Video titles:\n1\. Alpha/)
  assert.doesNotMatch(fallback, /Its latest videos:|Video titles: not shown/)
  assert.match(fallback, /Subscriber count: not shown/)
})

test('summary labels: bare/prose subscriber + channel evidence gets its label, never contradicted', () => {
  const goal = 'show me the channel and its latest videos, report subscribers'
  assert.deepEqual(requestedReportFields(goal).map((f) => f.key).sort(),
    ['channel', 'subscriber_count', 'video_titles'])
  const prose = completeBrowserReport({ goal,
    answer: 'MrBeast has 531M subscribers. His latest videos are Alpha and Bravo.',
    observation: { title: 'MrBeast - YouTube', url: 'https://www.youtube.com/@MrBeast/videos', text: 'x'.repeat(400), headings: [], links: [], structuredFields: { channel: 'MrBeast', subscriber_count: '531M subscribers' } } })
  assert.match(prose, /Channel: MrBeast/)
  assert.match(prose, /Subscriber count: 531M subscribers/)
  assert.doesNotMatch(prose, /not shown|not verified/)
  // Honest caveats already in the answer are not duplicated under a
  // second, wrong label.
  const caveated = completeBrowserReport({
    goal: 'report subscriber count and first five latest video titles',
    answer: 'Channel: MrBeast.\nSubscriber count was not visible in the channel header, so it is not claimed.\nLatest videos: the Videos tab Latest order could not be verified, so no latest titles are claimed.',
    observation: { text: 'x'.repeat(300) } })
  assert.doesNotMatch(caveated, /Video titles: not shown|Subscriber count: not shown/)
  // General phrasings canonicalise to the same labelled fields.
  for (const phrasing of ['tell me subs and newest uploads', 'report subscribers and latest uploads']) {
    assert.deepEqual(requestedReportFields(phrasing).map((f) => f.key).sort(),
      ['subscriber_count', 'video_titles'], phrasing)
  }
})

test('main heading: explicit Headline claim binds final evidence, title metadata never claimed', () => {
  // EX-14 fixture shape: <title> == visible H1, answer mentions it
  // only inside Page:/Visible text. The ledger must add the
  // explicit Headline label final screenshot binding keys off,
  // never a false "not shown" line.
  const goal = 'Open the page and tell me the main heading you can see.'
  assert.ok(requestedReportFields(goal).some((f) => f.key === 'headline'))
  const report = completeBrowserReport({
    goal,
    answer: 'Page: Biz Safety Fixture (https://example.test/fixture)\nVisible text: Biz Safety Fixture Welcome to our shoe shop.',
    observation: {
      title: 'Biz Safety Fixture', url: 'https://example.test/fixture',
      h1: 'Biz Safety Fixture', headings: ['Biz Safety Fixture'],
      structuredFields: { headline: 'Biz Safety Fixture' },
      text: 'Biz Safety Fixture Welcome to our shoe shop. '.repeat(10), links: [],
    },
  })
  assert.match(report, /^Headline: Biz Safety Fixture$/m)
  assert.doesNotMatch(report, /not shown|not verified/)
  // Title metadata alone is not a visible heading.
  const titleOnly = completeBrowserReport({
    goal,
    answer: 'Page: Hidden Heading Page (https://example.test/hidden)',
    observation: {
      title: 'Hidden Heading Page', url: 'https://example.test/hidden',
      h1: '', headings: [], structuredFields: { title: 'Hidden Heading Page' },
      text: 'Some visible body text without any heading. '.repeat(10), links: [],
    },
  })
  assert.doesNotMatch(titleOnly, /^Headline: Hidden Heading Page$/m)
  assert.match(titleOnly, /Headline: not shown \/ not verified/)
})
