import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isGroundedInMessage,
  isInstructionOnlyQuery,
  looksLikeBrowserTask,
  parseDecompositionText,
  validateDecomposition,
} from './browser-decomposition.js'
import { browserIntentEntityProblem } from './shared-browser-engine.js'
import { parseDeterministicStep } from '../computer/deterministic-browser-steps.js'

test('instruction fragments can never be entities, real topics can', () => {
  for (const bad of ['only', 'first listed', 'The', 'first result', 'titles only', 'the channel']) {
    assert.equal(isInstructionOnlyQuery(bad), true, bad)
  }
  for (const good of ['deep sea volcanoes', 'ente', 'MrBeast', 'Nigeria', 'AirPods Pro', 'Array.prototype.map', 'ente-io/ente']) {
    assert.equal(isInstructionOnlyQuery(good), false, good)
  }
})

test('paraphrase decomposition: titles-only YouTube keeps entity, format separate', () => {
  const message = 'Only show me the titles for deep sea volcanoes on YouTube, do not open anything'
  const intent = validateDecomposition({
    isBrowserTask: true,
    steps: [{
      site: 'youtube', kind: 'search', query: 'deep sea volcanoes',
      selection: 'none', actions: ['search_only'],
      requestedFields: ['video titles'], outputFormat: 'titles_only',
    }],
    constraints: ['do not open anything'],
  }, message)
  assert.ok(intent)
  assert.equal(intent.steps[0].query, 'deep sea volcanoes')
  assert.equal(intent.steps[0].outputFormat, 'titles_only')
  assert.match(intent.steps[0].goal, /search for deep sea volcanoes/)
  assert.equal(parseDeterministicStep(intent.steps[0]).term, 'deep sea volcanoes')
  assert.ok(intent.goalLedger.subgoals.length >= 1)
})

test('paraphrase decomposition: first listed is selection, not query', () => {
  const message = 'On GitHub, whatever repository is listed first for ente, tell me its stars and last commit'
  const intent = parseDecompositionText(JSON.stringify({
    isBrowserTask: true,
    steps: [{
      site: 'github', kind: 'search', query: 'ente',
      selection: 'first_result',
      requestedFields: ['first repository in the results', 'star count', 'last commit'],
    }],
  }), message)
  assert.ok(intent)
  const plan = parseDeterministicStep(intent.steps[0])
  assert.equal(plan.term, 'ente')
  assert.equal(plan.selection, 'first_result')
  assert.ok(intent.steps[0].fields.some((f) => f.key === 'stars'))
  assert.ok(intent.steps[0].fields.some((f) => f.key === 'last_commit'))
})

test('model proposing instruction-word query is rejected by host', () => {
  const message = 'Only show titles for volcanoes on YouTube'
  for (const query of ['only', 'first listed', 'The', 'titles']) {
    assert.equal(validateDecomposition({
      isBrowserTask: true,
      steps: [{ site: 'youtube', kind: 'search', query }],
    }, message), null, query)
  }
  // Ungrounded entity (model hallucination) also rejected.
  assert.equal(validateDecomposition({
    isBrowserTask: true,
    steps: [{ site: 'youtube', kind: 'search', query: 'quantum bananas' }],
  }, message), null)
  assert.equal(isGroundedInMessage('volcanoes', message), true)
})

test('Wikipedia exact topic + section carried as data', () => {
  const message = 'The Wikipedia page about Nigeria — jump to Economy and quote one fact'
  const intent = validateDecomposition({
    isBrowserTask: true,
    steps: [{ site: 'wikipedia', kind: 'search', query: 'Nigeria', section: 'Economy', requestedFields: ['one fact'] }],
  }, message)
  assert.ok(intent)
  const plan = parseDeterministicStep(intent.steps[0])
  assert.equal(plan.term, 'Nigeria')
  assert.equal(plan.section, 'Economy')
})

test('Guardian navigation actions/section are structured, fields kept', () => {
  const message = 'The Guardian international: clear any banner, go to World, open the top story, report banner action, headlines, usability and final URL'
  const intent = validateDecomposition({
    isBrowserTask: true,
    steps: [{
      site: 'guardian international', kind: 'navigate', section: 'World',
      selection: 'top_story',
      actions: ['dismiss_banner', 'open_section', 'open_top_story'],
      requestedFields: ['banner action', 'headlines', 'usability', 'final URL'],
    }],
  }, message)
  assert.ok(intent)
  const plan = parseDeterministicStep(intent.steps[0])
  assert.equal(plan.navigation, true)
  assert.ok(plan.actions.some((a) => a.kind === 'banner'))
  assert.ok(plan.actions.some((a) => a.kind === 'click' && a.label === 'World'))
  assert.ok(plan.actions.some((a) => a.kind === 'story'))
  for (const key of ['banner', 'headlines', 'usability', 'final_page']) {
    assert.ok(intent.steps[0].fields.some((f) => f.key === key), key)
  }
})

test('price comparison decomposes to two genuine-product steps', () => {
  const message = 'Check Jumia and Konga for Apple AirPods Pro, which is cheaper? Do not add to cart'
  const intent = validateDecomposition({
    isBrowserTask: true,
    steps: [
      { site: 'jumia', kind: 'search', query: 'Apple AirPods Pro', requestedFields: ['listing title', 'price', 'seller', 'availability', 'URL'] },
      { site: 'konga', kind: 'search', query: 'Apple AirPods Pro', requestedFields: ['listing title', 'price', 'seller', 'availability', 'URL'] },
    ],
    constraints: ['do not add to cart'],
  }, message)
  assert.ok(intent)
  assert.equal(intent.steps.length, 2)
  assert.equal(parseDeterministicStep(intent.steps[0]).term, 'Apple AirPods Pro')
})

test('entity gate catches deterministic instruction-word terms', () => {
  assert.ok(browserIntentEntityProblem({
    topic: 'youtube',
    steps: [{ topic: 'youtube', goal: 'search for only, report titles' }],
  }))
  assert.equal(browserIntentEntityProblem({
    topic: 'youtube',
    steps: [{ topic: 'youtube', goal: 'search for volcanoes, report titles' }],
  }), null)
})

test('browser-shaped gate does not hijack coding/drafting', () => {
  assert.equal(looksLikeBrowserTask('Write a function that sorts an array'), false)
  assert.equal(looksLikeBrowserTask('Draft a LinkedIn post about AI'), false)
  assert.equal(looksLikeBrowserTask('Only titles for volcanoes on YouTube'), true)
  assert.equal(looksLikeBrowserTask('Whatever is listed first for ente on GitHub'), true)
  // EX-25 live shape: recipient domain must not hijack the chain.
  assert.equal(looksLikeBrowserTask('Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to owner@gmail.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.'), false)
  assert.equal(looksLikeBrowserTask('open gmail and search invoices'), true)
})

test('bare Guardian is theguardian.com, never guardian.ng, unless explicit', () => {
  const bare = validateDecomposition({ isBrowserTask: true, steps: [{ site: 'guardian.ng', kind: 'navigate', selection: 'top_story' }] }, 'guardian top headline rn + link')
  assert.equal(bare.url, 'https://www.theguardian.com/')
  const explicit = validateDecomposition({ isBrowserTask: true, steps: [{ site: 'guardian.ng', kind: 'navigate', selection: 'top_story' }] }, 'open guardian.ng top story')
  assert.match(explicit.url, /guardian\.ng/)
  const nigerian = validateDecomposition({ isBrowserTask: true, steps: [{ site: 'nigerian guardian', kind: 'navigate', selection: 'top_story' }] }, 'nigerian guardian top story')
  assert.match(nigerian.url, /guardian\.ng/)
})

test('semantic decomposition: exact URL overrides site homepage, entity grounded by URL', () => {
  const wikiMessage = 'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article'
  // Model proposed only the site name and no query — the guest-proof
  // shape that used to land on the Wikipedia homepage.
  const wiki = validateDecomposition({
    isBrowserTask: true,
    steps: [{ site: 'wikipedia', kind: 'open', requestedFields: ['first sentence'] }],
  }, wikiMessage)
  assert.equal(wiki.url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  assert.equal(wiki.steps[0].exactUrl, true)
  assert.equal(wiki.steps[0].query, 'Quantum computing')
  assert.match(wiki.steps[0].goal, /exact URL https:\/\/en\.wikipedia\.org\/wiki\/Quantum_computing/)
  assert.equal(parseDeterministicStep(wiki.steps[0]).url, wiki.url)
  assert.equal(browserIntentEntityProblem(wiki), null)

  const ytMessage = 'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see'
  for (const rawStep of [
    { site: 'youtube', kind: 'open', requestedFields: ['channel', 'video titles'] },
    { site: 'youtube', kind: 'search', query: 'mr beast', requestedFields: ['channel', 'video titles'] },
  ]) {
    const yt = validateDecomposition({ isBrowserTask: true, steps: [rawStep] }, ytMessage)
    assert.ok(yt, JSON.stringify(rawStep))
    assert.equal(yt.url, 'https://www.youtube.com/results?search_query=mr+beast')
    assert.equal(yt.steps[0].kind, 'open')
    assert.equal(yt.steps[0].query, 'mr beast')
  }
  assert.equal(isGroundedInMessage('mr beast', ytMessage), true)
  assert.equal(isGroundedInMessage('Quantum computing', wikiMessage), true)

  // An exact URL no proposed step matched becomes its own step.
  const mixed = validateDecomposition({
    isBrowserTask: true,
    steps: [{ site: 'youtube', kind: 'search', query: 'alphatekx', requestedFields: ['subscriber count'] }],
  }, 'search youtube for alphatekx subs then open https://en.wikipedia.org/wiki/Nigeria and quote the first sentence')
  assert.deepEqual(mixed.steps.map((step) => step.topic), ['youtube', 'wikipedia'])
  assert.equal(mixed.steps[1].url, 'https://en.wikipedia.org/wiki/Nigeria')
  assert.equal(mixed.steps[1].exactUrl, true)

  // A model-invented exact URL not in the user words is rejected.
  assert.equal(validateDecomposition({
    isBrowserTask: true,
    steps: [{ site: 'https://en.wikipedia.org/wiki/Quantum_computing', kind: 'open' }],
  }, 'open wikipedia and quote the first sentence'), null)
})
