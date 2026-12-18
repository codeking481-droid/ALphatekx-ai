import assert from 'node:assert/strict'
import test from 'node:test'
import { completeBrowserReport, requestedReportFields } from './browser-report.js'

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
