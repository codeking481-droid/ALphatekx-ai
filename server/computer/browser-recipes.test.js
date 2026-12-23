import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentControl } from './agent-loop.js'
import {
  buildRecipeFromRun,
  createMemoryRecipeStore,
  createRecipeStore,
  deriveRecipeKey,
  runBrowserTaskWithRecipes,
  validateRecipe,
} from './browser-recipes.js'

const FAST = { stepDelayMs: 0, cursorDelayMs: 0, typeDelayMs: 0 }
const START = 'https://www.youtube.com/'

// A tiny dynamic video site: home searchbox -> results -> channel page.
// Typing a different query really changes the results, so parameter
// generalization is proven against page state, not canned snapshots.
function fakeVideoSite() {
  const site = {
    view: 'home',
    query: '',
    buffer: '',
    searchName: 'Search',
    searchSelector: '#search-input',
    clicks: [],
  }
  const elements = () => {
    if (site.view === 'home') {
      return [{ index: 0, tag: 'input', kind: 'searchbox', role: 'searchbox', name: site.searchName, selector: site.searchSelector, sensitive: false, value: '', x: 100, y: 50, width: 200, height: 30 }]
    }
    if (site.view === 'results') {
      return [
        { index: 0, tag: 'input', kind: 'searchbox', role: 'searchbox', name: site.searchName, selector: site.searchSelector, sensitive: false, value: site.query, x: 100, y: 50, width: 200, height: 30 },
        { index: 1, tag: 'a', kind: 'link', role: 'link', name: site.query, selector: '', sensitive: false, x: 100, y: 120, width: 200, height: 30 },
      ]
    }
    return [{ index: 0, tag: 'button', kind: 'button', role: 'button', name: 'Subscribe', selector: '', sensitive: false, x: 100, y: 80, width: 120, height: 30 }]
  }
  const text = () => site.view === 'home'
    ? 'YouTube Search'
    : site.view === 'results'
      ? `${site.query} results\n${site.query}\n1.2M subscribers`
      : `${site.query}\n1.2M subscribers\nLatest ${site.query} video`
  const page = {
    url: () => site.view === 'home' ? START
      : site.view === 'results' ? `https://www.youtube.com/results?search_query=${encodeURIComponent(site.query)}`
        : 'https://www.youtube.com/channel/abc',
    title: async () => site.view === 'home' ? 'YouTube' : `${site.query} - YouTube`,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({ elements: elements(), text: text(), headings: [] }),
    focus: async (selector) => {
      if (selector !== site.searchSelector) throw new Error('no such selector')
    },
    mouse: {
      move: async () => {},
      wheel: async () => {},
      click: async (x, y) => {
        site.clicks.push([x, y])
        if (site.view === 'results' && y === 120) site.view = 'channel'
      },
    },
    keyboard: {
      type: async (value) => { site.buffer += value },
      press: async (key) => {
        if (key === 'Backspace') site.buffer = ''
        if (key === 'Enter' && site.buffer) {
          site.query = site.buffer
          site.view = 'results'
        }
      },
    },
  }
  const navigate = async () => { site.view = 'home'; site.buffer = '' }
  return { site, page, navigate }
}

function searchPlanner(query) {
  const replies = [
    JSON.stringify({ action: 'type', index: 0, text: query, submit: true, reason: 'search', expected_text: query }),
    JSON.stringify({ action: 'click', index: 1, reason: 'open channel', expected_text: 'subscribers' }),
    JSON.stringify({ action: 'done', text: `Found ${query}.`, expected_text: 'subscribers' }),
  ]
  const planner = async () => {
    planner.calls += 1
    return replies.shift()
  }
  planner.calls = 0
  return planner
}

const goalFor = (query) => `search for ${query}, open the most relevant result, and report what you find`

test('recipe key parameterizes the query: mr beast teaches alphatekx', () => {
  const a = deriveRecipeKey({ goal: goalFor('mr beast'), startUrl: START })
  const b = deriveRecipeKey({ goal: goalFor('alphatekx'), startUrl: START })
  assert.equal(a.intentTemplate, b.intentTemplate)
  assert.equal(a.siteHost, 'youtube.com')
  assert.deepEqual(a.params, { query: 'mr beast' })
  assert.deepEqual(b.params, { query: 'alphatekx' })
})

test('learns from a successful run, then replays a new query with no model call', async () => {
  const store = createMemoryRecipeStore()
  const first = fakeVideoSite()
  const planner = searchPlanner('mr beast')
  const learned = await runBrowserTaskWithRecipes({
    page: first.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, planner, navigate: first.navigate,
  })
  assert.equal(learned.state, 'done')
  assert.equal(learned.recipe.learned, true)
  const stored = await store.get({ userId: 'user-a', ...deriveRecipeKey({ goal: goalFor('alphatekx'), startUrl: START }) })
  assert.ok(stored)
  assert.equal(stored.steps[0].text, '{{query}}')
  assert.equal(stored.steps[1].element.name, '{{query}}')
  assert.ok(!JSON.stringify(stored.steps).includes('mr beast'), 'old query must not be baked into steps')

  const second = fakeVideoSite()
  let modelCalls = 0
  const replayed = await runBrowserTaskWithRecipes({
    page: second.page, goal: goalFor('alphatekx'), startUrl: START,
    userId: 'user-a', store, navigate: second.navigate, replayOptions: FAST,
    planner: async () => { modelCalls += 1; throw new Error('model must not be called on replay') },
  })
  assert.equal(replayed.state, 'done')
  assert.equal(replayed.verified, true)
  assert.equal(replayed.recipe.replayed, true)
  assert.equal(modelCalls, 0)
  assert.equal(second.site.query, 'alphatekx')
  assert.equal(second.site.view, 'channel')
  assert.match(replayed.answer, /alphatekx/)
})

test('stale selector+label heals through the agent loop and updates the recipe', async () => {
  const store = createMemoryRecipeStore()
  const first = fakeVideoSite()
  await runBrowserTaskWithRecipes({
    page: first.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, planner: searchPlanner('mr beast'), navigate: first.navigate,
  })
  // Site redesign: search box renamed and re-id'd.
  const second = fakeVideoSite()
  second.site.searchName = 'Find videos'
  second.site.searchSelector = '#find-box'
  const healPlanner = searchPlanner('alphatekx')
  const healed = await runBrowserTaskWithRecipes({
    page: second.page, goal: goalFor('alphatekx'), startUrl: START,
    userId: 'user-a', store, planner: healPlanner, navigate: second.navigate, replayOptions: FAST,
  })
  assert.equal(healed.state, 'done')
  assert.equal(healed.recipe.healed, true)
  assert.ok(healPlanner.calls > 0)
  const updated = await store.get({ userId: 'user-a', ...deriveRecipeKey({ goal: goalFor('alphatekx'), startUrl: START }) })
  assert.equal(updated.steps[0].element.selector, '#find-box')
  assert.equal(updated.steps[0].element.name, 'Find videos')
})

test('stale recipe that cannot heal is invalidated, not replayed forever', async () => {
  const store = createMemoryRecipeStore()
  const first = fakeVideoSite()
  await runBrowserTaskWithRecipes({
    page: first.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, planner: searchPlanner('mr beast'), navigate: first.navigate,
  })
  const second = fakeVideoSite()
  second.site.searchName = 'Find videos'
  second.site.searchSelector = '#find-box'
  const result = await runBrowserTaskWithRecipes({
    page: second.page, goal: goalFor('alphatekx'), startUrl: START,
    userId: 'user-a', store, navigate: second.navigate, replayOptions: FAST,
    planner: async () => '{"action":"ask_user","text":"I cannot find the search box."}',
  })
  assert.equal(result.state, 'needs_user')
  assert.equal(result.recipe.invalidated, true)
  assert.equal(await store.get({ userId: 'user-a', ...deriveRecipeKey({ goal: goalFor('alphatekx'), startUrl: START }) }), null)
})

test('recipes are per-user: another user never replays my recipe', async () => {
  const store = createMemoryRecipeStore()
  const first = fakeVideoSite()
  await runBrowserTaskWithRecipes({
    page: first.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, planner: searchPlanner('mr beast'), navigate: first.navigate,
  })
  assert.equal(await store.get({ userId: 'user-b', ...deriveRecipeKey({ goal: goalFor('alphatekx'), startUrl: START }) }), null)
  const second = fakeVideoSite()
  const planner = searchPlanner('alphatekx')
  const result = await runBrowserTaskWithRecipes({
    page: second.page, goal: goalFor('alphatekx'), startUrl: START,
    userId: 'user-b', store, planner, navigate: second.navigate, replayOptions: FAST,
  })
  assert.equal(result.state, 'done')
  assert.ok(planner.calls > 0, 'user-b must run the agent loop, not replay user-a recipe')
  assert.notEqual(result.recipe?.replayed, true)
})

function fakeCheckout() {
  const state = { submitted: false }
  const page = {
    url: () => 'https://example.com/checkout',
    title: async () => 'Checkout',
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({
      elements: [{ index: 0, tag: 'input', kind: 'textbox', role: 'textbox', name: 'Customer name', selector: '#custname', sensitive: false, value: 'Ada Lovelace', x: 100, y: 20, width: 200, height: 30 }, { index: 1, tag: 'button', kind: 'button', role: 'button', name: 'Submit order', selector: '#submit', sensitive: false, x: 100, y: 50, width: 140, height: 30 }],
      text: state.submitted ? 'Order placed. Thank you.' : 'Review your order',
      headings: [],
    }),
    mouse: {
      move: async () => {},
      wheel: async () => {},
      click: async () => { state.submitted = true },
    },
    keyboard: { type: async () => {}, press: async () => {} },
  }
  return { state, page }
}

async function seedConsequentialRecipe(store) {
  await store.upsert({
    userId: 'user-a',
    recipe: {
      siteHost: 'example.com',
      startPath: '/checkout',
      intentTemplate: 'submit the order',
      params: {},
      steps: [{
        action: 'click',
        expectedText: 'Order placed',
        consequential: true,
        element: { kind: 'button', role: 'button', name: 'Submit order', selector: '#submit' },
      }],
      verify: { expectedText: 'Order placed' },
      consequential: true,
    },
  })
}

test('consequential replay pauses for approval; rejection never heals around it', async () => {
  const store = createMemoryRecipeStore()
  await seedConsequentialRecipe(store)
  const { state, page } = fakeCheckout()
  const control = createAgentControl()
  let modelCalls = 0
  const pauses = []
  const result = await runBrowserTaskWithRecipes({
    page, goal: 'submit the order', startUrl: 'https://example.com/checkout',
    userId: 'user-a', store, control, replayOptions: FAST,
    planner: async () => { modelCalls += 1; return '{"action":"click","index":0}' },
    onProgress: async (entry) => {
      if (entry.agent_state === 'paused_approval') {
        pauses.push(entry.pending_action)
        setTimeout(() => control.handle({ type: 'control', action: 'reject' }), 5)
      }
    },
  })
  assert.deepEqual(pauses[0].formValues, { 'Customer name': 'Ada Lovelace' })
  assert.equal(result.state, 'needs_user')
  assert.equal(state.submitted, false)
  assert.equal(modelCalls, 0, 'rejected consequential replay must not fall through to the agent loop')
  assert.ok(await store.get({
    userId: 'user-a', siteHost: 'example.com', startPath: '/checkout', intentTemplate: 'submit the order',
  }), 'rejection is not staleness: recipe stays active')
})

test('consequential replay proceeds only after explicit approval', async () => {
  const store = createMemoryRecipeStore()
  await seedConsequentialRecipe(store)
  const { state, page } = fakeCheckout()
  const control = createAgentControl()
  const result = await runBrowserTaskWithRecipes({
    page, goal: 'submit the order', startUrl: 'https://example.com/checkout',
    userId: 'user-a', store, control, replayOptions: FAST,
    planner: async () => { throw new Error('model must not be called') },
    onProgress: async (entry) => {
      if (entry.agent_state === 'paused_approval') {
        setTimeout(() => control.handle({ type: 'control', action: 'approve' }), 5)
      }
    },
  })
  assert.equal(result.state, 'done')
  assert.equal(state.submitted, true)
  assert.equal(result.recipe.replayed, true)
})

test('secrets are never cached', () => {
  const base = { goal: 'sign in and report', startUrl: 'https://example.com/login' }
  const run = (step) => ({
    state: 'done', verified: true, redirected: false, initialUrl: base.startUrl,
    doneExpectedText: 'Welcome', recipeSteps: [step],
  })
  assert.equal(buildRecipeFromRun({
    ...base,
    result: run({
      action: 'type', text: 'hunter2', verified: true, consequential: true,
      element: { kind: 'textbox', name: 'Password', selector: '#pw', sensitive: true },
    }),
  }), null)
  assert.equal(buildRecipeFromRun({
    ...base,
    result: run({
      action: 'type', text: '4242 4242 4242 4242', verified: true, consequential: false,
      element: { kind: 'textbox', name: 'Card number', selector: '#card', sensitive: false },
    }),
  }), null)
  assert.equal(buildRecipeFromRun({
    ...base,
    result: run({
      action: 'type', text: 'someone@example.com', verified: true, consequential: false,
      element: { kind: 'textbox', name: 'Email', selector: '#email', sensitive: false },
    }),
  }), null)
  assert.equal(validateRecipe({
    siteHost: 'example.com', intentTemplate: 'sign in',
    steps: [{ action: 'type', text: 'x', element: { kind: 'textbox', name: 'Password', selector: '#pw' } }],
  }), null)
})

test('SQL store scopes every query to the user', async () => {
  const calls = []
  const database = {
    query: async (sql, params) => {
      calls.push({ sql, params })
      return { rows: [] }
    },
  }
  const store = createRecipeStore(database)
  await store.get({ userId: 'user-a', siteHost: 'youtube.com', startPath: '/', intentTemplate: 'search for {{query}}' })
  await store.upsert({
    userId: 'user-a',
    recipe: {
      siteHost: 'youtube.com', startPath: '/', intentTemplate: 'search for {{query}}',
      params: {}, steps: [{ action: 'scroll', direction: 'down', element: null }],
      verify: {}, consequential: false,
    },
  })
  await store.markInvalid({ userId: 'user-a', id: 'recipe-1' })
  await store.touchSuccess({ userId: 'user-a', id: 'recipe-1' })
  assert.equal(calls.length, 4)
  for (const call of calls) {
    assert.match(call.sql, /user_id/)
    assert.ok(call.params.includes('user-a'))
  }
  assert.match(calls[0].sql, /user_id = \$1/)
  assert.match(calls[1].sql, /ON CONFLICT \(user_id, site_host, start_path, intent_template\)/)
})

async function seedSearchRecipe(store) {
  await store.upsert({
    userId: 'user-a',
    recipe: {
      siteHost: 'youtube.com',
      startPath: '/',
      intentTemplate: 'search for {{query}}, open the most relevant result, and report what you find',
      params: {},
      steps: [
        {
          action: 'type', text: '{{query}}', submit: true, expectedText: '{{query}}', consequential: false,
          element: { kind: 'searchbox', role: 'searchbox', name: 'Search', selector: '#search-input' },
        },
        {
          action: 'click', expectedText: 'subscribers', consequential: false,
          element: { kind: 'link', role: 'link', name: '{{query}}', selector: '' },
        },
      ],
      verify: { expectedText: 'subscribers' },
      consequential: false,
    },
  })
}

test('owner redirect during replay wins; takeover pauses replay', async () => {
  const store = createMemoryRecipeStore()
  await seedSearchRecipe(store)
  const redirectedSite = fakeVideoSite()
  const control = createAgentControl()
  control.handle({ type: 'control', action: 'redirect', text: goalFor('alphatekx') })
  const planner = searchPlanner('alphatekx')
  const redirected = await runBrowserTaskWithRecipes({
    page: redirectedSite.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, control, planner, navigate: redirectedSite.navigate, replayOptions: FAST,
  })
  assert.equal(redirected.state, 'done')
  assert.equal(redirectedSite.site.query, 'alphatekx')
  assert.ok(planner.calls > 0)

  const takeoverSite = fakeVideoSite()
  const control2 = createAgentControl()
  control2.handle({ type: 'control', action: 'takeover' })
  setTimeout(() => control2.handle({ type: 'control', action: 'handback' }), 200)
  const replayed = await runBrowserTaskWithRecipes({
    page: takeoverSite.page, goal: goalFor('alphatekx'), startUrl: START,
    userId: 'user-a', store, control: control2, navigate: takeoverSite.navigate, replayOptions: FAST,
    planner: async () => { throw new Error('model must not be called') },
  })
  assert.equal(replayed.state, 'done')
  assert.equal(replayed.recipe.replayed, true)
  assert.equal(takeoverSite.site.view, 'channel')
})

test('recorded search URLs are parameterized in encoded form too', () => {
  const recipe = buildRecipeFromRun({
    goal: goalFor('mr beast'),
    startUrl: START,
    result: {
      state: 'done', verified: true, redirected: false, initialUrl: START, doneExpectedText: 'subscribers',
      recipeSteps: [{
        action: 'navigate', url: 'https://www.youtube.com/results?search_query=mr+beast',
        verified: true, consequential: false, element: null,
      }],
    },
  })
  assert.equal(recipe.steps[0].url, 'https://www.youtube.com/results?search_query={{query}}')
})

// Slice A: repeat prompt after thank-you — the saved-recipe replay must
// announce itself and report every step live (with frames flowing via
// the screencast heartbeat), never silently return the same text.
test('recipe replay emits live progress at start and after each step', async () => {
  const store = createMemoryRecipeStore()
  const first = fakeVideoSite()
  await runBrowserTaskWithRecipes({
    page: first.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, planner: searchPlanner('mr beast'), navigate: first.navigate,
  })
  const second = fakeVideoSite()
  const progress = []
  const replayed = await runBrowserTaskWithRecipes({
    page: second.page, goal: goalFor('mr beast'), startUrl: START,
    userId: 'user-a', store, navigate: second.navigate, replayOptions: FAST,
    planner: async () => { throw new Error('model must not be called on replay') },
    onProgress: async (entry) => { progress.push(entry) },
  })
  assert.equal(replayed.recipe.replayed, true)
  assert.ok(progress.length >= 3, `expected start + per-step progress, got ${progress.length}`)
  assert.match(progress[0].message, /Replaying the saved recipe live/)
  assert.equal(progress[0].recipe_replay, true)
  assert.ok(progress.every((entry) => entry.stage === 'biz_browser'))
  assert.ok(progress.some((entry) => /Typing "mr beast"/.test(entry.current_action || '')))
  assert.ok(progress.some((entry) => /Clicking/.test(entry.current_action || '')))
})
