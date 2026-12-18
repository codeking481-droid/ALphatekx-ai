import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createSearchWorkerEnv, getSearchWorkerLaunchOptions, runIsolatedWebSearch } from './isolated-web-search.js'
import { searchTavily } from './runtime/tavily-search.mjs'
import { encryptCredential } from '../integrations/credential-vault.js'
import { getTool, registerTool, withScopedTools } from './registry.js'
import { registerWebSearchTool } from './web-search.js'
import { executeWebSearch, parseWebSearchRequest, renderWebSearchResults } from './web-search.js'

test('web_search is a bounded read-only tool with no approval requirement', () => {
  const unregister = registerWebSearchTool()
  try {
    const tool = getTool('web_search')
    assert.equal(tool.requiresApproval, false)
    assert.equal(tool.readOnly, true)
    assert.equal(tool.retrySafe, true)
    assert.deepEqual(tool.permissions, ['tool:read'])
    assert.equal(tool.timeoutMs, 20_000)
    assert.equal(tool.validate({ query: 'latest research', max_results: 5 }), true)
    assert.equal(tool.validate({ query: 'latest research', max_results: 10 }), true)
    assert.equal(tool.validate({ query: 'latest research', max_results: 11 }), false)
    assert.equal(tool.validate({ query: '  ' }), false)
    assert.equal(tool.normalizeInput({ query: 'latest research' }).max_results, 5)
  } finally {
    unregister()
  }
})

test('web search asks for a topic instead of inventing an empty-query search', () => {
  assert.deepEqual(parseWebSearchRequest('Search for something'), {
    query: null,
    clarificationQuestion: 'What should I search for?',
  })
  assert.deepEqual(parseWebSearchRequest('Search for something.'), {
    query: null,
    clarificationQuestion: 'What should I search for?',
  })
  assert.deepEqual(parseWebSearchRequest('Search web for SkinSnap competitors'), {
    query: 'SkinSnap competitors',
    clarificationQuestion: null,
  })
  assert.deepEqual(parseWebSearchRequest('Search AI competitors'), {
    query: 'AI competitors',
    clarificationQuestion: null,
  })
  assert.equal(parseWebSearchRequest('fresh news about AI')?.query, 'fresh news about AI')
  assert.equal(parseWebSearchRequest('What is the price of gold today?')?.query, 'What is the price of gold today?')
  assert.equal(parseWebSearchRequest('Current price of Bitcoin right now')?.query, 'Current price of Bitcoin right now')
  assert.deepEqual(parseWebSearchRequest('SkinSnap competitors', {
    context: {
      pendingQuestion: {
        question: 'What should I search for?',
        previousUserMessage: 'Search for something',
      },
    },
  }), {
    query: 'SkinSnap competitors',
    clarificationQuestion: null,
  })
  assert.deepEqual(parseWebSearchRequest(`Search web for ${'x'.repeat(401)}`), {
    query: null,
    clarificationQuestion: 'Please shorten the search topic to 400 characters or fewer.',
  })
  assert.equal(parseWebSearchRequest('Create a calendar event'), null)
})

test('Tavily search sends bounded queries and returns only safe HTTPS results', async () => {
  let request
  const result = await searchTavily({
    apiKey: 'test-tavily-key',
    query: '  current AI research  ',
    maxResults: 9,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) }
      return {
        ok: true,
        async json() {
          return {
            results: [
              { title: 'Research', url: 'https://example.com/paper', content: 'Summary', score: 0.9 },
              { title: 'Insecure', url: 'http://example.com/', content: 'Not allowed' },
              { title: 'Credentials', url: 'https://user:pass@example.com/', content: 'Not allowed' },
            ],
          }
        },
      }
    },
  })

  assert.equal(request.url, 'https://api.tavily.com/search')
  assert.equal(request.options.method, 'POST')
  assert.equal(request.body.api_key, 'test-tavily-key')
  assert.equal(request.body.query, 'current AI research')
  assert.equal(request.body.max_results, 9)
  assert.equal(request.body.include_answer, false)
  assert.deepEqual(result.results.map((item) => item.title), ['Research'])
  assert.equal(result.results[0].url, 'https://example.com/paper')
})

test('search results are cached per user and query for one minute', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  process.env.TAVILY_API_KEY = 'test-key'
  let calls = 0
  const tavilySearch = async ({ maxResults }) => {
    calls += 1
    assert.equal(maxResults, 10)
    return {
      provider: 'tavily',
      results: Array.from({ length: 10 }, (_, index) => ({
        title: `Unique cache query result ${index + 1}`,
        url: `https://example.com/${index + 1}`,
        content: `Unique cache query snippet ${index + 1}`,
      })),
    }
  }
  try {
    const first = await executeWebSearch({
      input: { query: 'unique cache query', max_results: 5 },
      userId: 'cache-user',
      now: 50_000,
      tavilySearch,
    })
    const second = await executeWebSearch({
      input: { query: ' UNIQUE   CACHE QUERY ', max_results: 10 },
      userId: 'cache-user',
      now: 50_500,
      tavilySearch,
    })
    assert.equal(first.cached, false)
    assert.equal(first.results.length, 5)
    assert.equal(second.cached, true)
    assert.equal(second.results.length, 10)
    assert.equal(calls, 1)
    assert.match(renderWebSearchResults(second), /^Cached web search results/)
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('connected read-only Pipedream web search is tried before Tavily', async () => {
  let pipedreamCalls = 0
  let tavilyCalls = 0
  const pipedreamTool = {
    id: 'mcp:pipedream:brave-search',
    name: 'Pipedream: Brave Search',
    description: 'Search the web using Brave. (MCP server: Pipedream)',
    connector: 'mcp',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, count: { type: 'integer' } },
      required: ['query'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 30_000,
    validate: (input) => typeof input.query === 'string',
    execute: async ({ input }) => {
      pipedreamCalls += 1
      assert.deepEqual(input, { query: 'SkinSnap competitors', count: 10 })
      return {
        structuredContent: {
          results: [{ title: 'SkinSnap competitors list', url: 'https://example.com/competitors', snippet: 'SkinSnap competitors compared.' }],
        },
      }
    },
  }
  const result = await withScopedTools([pipedreamTool], () => executeWebSearch({
    input: { query: 'SkinSnap competitors' },
    userId: 'pipedream-user',
    now: 60_000,
    tavilySearch: async () => {
      tavilyCalls += 1
      throw new Error('Tavily must not run when Pipedream succeeds.')
    },
  }))

  assert.equal(result.provider, 'pipedream')
  assert.equal(result.results[0].url, 'https://example.com/competitors')
  assert.equal(result.results[0].snippet, 'SkinSnap competitors compared.')
  assert.equal(pipedreamCalls, 1)
  assert.equal(tavilyCalls, 0)
})

test('missing Tavily falls back to DuckDuckGo instead of fabricating results', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  delete process.env.TAVILY_API_KEY
  try {
    await assert.rejects(executeWebSearch({
      input: { query: 'unique no provider query' },
      userId: 'no-provider-user',
      now: 70_000,
      tavilySearch: async () => assert.fail('Tavily must not run without its key'),
      duckDuckGoSearch: async () => { throw new Error('offline') },
      alternateSearch: async () => { throw new Error('offline') },
    }), /Tavily is not configured; DuckDuckGo: offline; alternate search: offline\. No results were invented/)
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('missing Tavily uses real DuckDuckGo result data when available', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  delete process.env.TAVILY_API_KEY
  try {
    const result = await executeWebSearch({
      input: { query: 'unique DDG fallback query' },
      userId: 'ddg-fallback-user',
      now: 71_000,
      tavilySearch: async () => assert.fail('Tavily must not run without its key'),
      duckDuckGoSearch: async (query) => ({
        results: [{ title: 'Search result', url: 'https://example.com/result', snippet: `Found for ${query}` }],
      }),
    })
    assert.equal(result.provider, 'duckduckgo')
    assert.equal(result.results[0].snippet, 'Found for unique DDG fallback query')
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('web search uses the user-scoped encrypted Tavily key without exposing it', async () => {
  const apiKey = 'tavily-user-secret-key'
  const encrypted = encryptCredential(JSON.stringify({ apiKey }))
  const database = {
    async query(sql) {
      assert.match(sql, /FROM integration_accounts/)
      return {
        rows: [{
          encrypted_credentials: encrypted.value,
          credential_key_version: encrypted.version,
        }],
      }
    },
  }
  let receivedKey
  const result = await executeWebSearch({
    input: { query: 'unique user key search query' },
    userId: 'user-key-search',
    database,
    now: 72_000,
    tavilySearch: async ({ apiKey: key }) => {
      receivedKey = key
      return { results: [{ title: 'Unique user key search query', url: 'https://example.com', content: 'Unique user key search query verified.' }] }
    },
  })

  assert.equal(receivedKey, apiKey)
  assert.equal(result.results[0].url, 'https://example.com')
  assert.doesNotMatch(JSON.stringify(result), /tavily-user-secret-key/)
})

test('provider failures return a plain next step instead of fabricated results', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  process.env.TAVILY_API_KEY = 'test-key'
  try {
    await assert.rejects(executeWebSearch({
      input: { query: 'unique network failure query' },
      userId: 'network-failure-user',
      now: 75_000,
      tavilySearch: async () => { throw new Error('network unreachable') },
      duckDuckGoSearch: async () => { throw new Error('DuckDuckGo search was challenged') },
      alternateSearch: async () => { throw new Error('Bing search was challenged') },
    }), /Tavily search failed; DuckDuckGo: DuckDuckGo search was challenged; alternate search: Bing search was challenged\. No results were invented/)
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('web search rejects empty input and refuses non-HTTPS or credential-bearing URLs', async () => {
  await assert.rejects(executeWebSearch({ input: { query: '' } }), /What should I search for/)
  const previousKey = process.env.TAVILY_API_KEY
  process.env.TAVILY_API_KEY = 'test-key'
  try {
    await assert.rejects(executeWebSearch({
      input: { query: 'unique invalid result query' },
      userId: 'invalid-results-user',
      now: 80_000,
      tavilySearch: async () => ({
        results: [
          { title: 'Insecure', url: 'http://example.com', content: 'No' },
          { title: 'Secret URL', url: 'https://example.com/?access_token=secret', content: 'No' },
        ],
      }),
      duckDuckGoSearch: async () => { throw new Error('offline') },
      alternateSearch: async () => { throw new Error('offline') },
    }), /Tavily search failed; DuckDuckGo: offline; alternate search: offline\. No results were invented/)
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('Tavily errors are explicit and invalid queries never make a request', async () => {
  let requests = 0
  await assert.rejects(
    searchTavily({ apiKey: 'test-key', query: ' ', fetchImpl: async () => { requests += 1 } }),
    /query is invalid/,
  )
  await assert.rejects(
    searchTavily({
      apiKey: 'test-key',
      query: 'query',
      fetchImpl: async () => {
        requests += 1
        return { ok: false, status: 429 }
      },
    }),
    /HTTP 429/,
  )
  assert.equal(requests, 1)
})

test('isolated search child receives no application or model-provider secrets', () => {
  const sourceEnv = {
    SystemRoot: 'C:\\Windows',
    DATABASE_URL: 'database-secret',
    BETTER_AUTH_SECRET: 'auth-secret',
    OPENAI_API_KEY: 'model-secret',
    TAVILY_API_KEY: 'search-secret',
  }
  const env = createSearchWorkerEnv(sourceEnv.TAVILY_API_KEY, 'win32', sourceEnv)
  const options = getSearchWorkerLaunchOptions(sourceEnv.TAVILY_API_KEY, 'win32', sourceEnv)

  assert.deepEqual(env, { TAVILY_API_KEY: 'search-secret', SystemRoot: 'C:\\Windows' })
  assert.deepEqual(options.env, env)
  assert.match(options.cwd, /server[\\/]tools[\\/]runtime$/)
  assert.ok(options.execArgv.some((argument) => argument.startsWith('--allow-fs-read=')))
})

test('isolated search runner returns worker results through IPC', async () => {
  const priorKey = process.env.TAVILY_API_KEY
  process.env.TAVILY_API_KEY = 'test-key'
  let launch
  try {
    const result = await runIsolatedWebSearch({
      query: 'AlphaTekx',
      maxResults: 2,
      timeoutMs: 1000,
      forkProcess: (file, args, options) => {
        launch = { file, args, options }
        const child = new EventEmitter()
        child.kill = () => {}
        child.send = (message) => {
          assert.deepEqual(message, { query: 'AlphaTekx', maxResults: 2 })
          setImmediate(() => child.emit('message', {
            type: 'result',
            result: { provider: 'tavily', query: 'AlphaTekx', results: [] },
          }))
        }
        return child
      },
    })
    assert.equal(result.provider, 'tavily')
    assert.match(launch.file, /web-search-worker\.mjs$/)
    assert.deepEqual(launch.args, [])
    assert.equal(launch.options.env.TAVILY_API_KEY, 'test-key')
    assert.equal(Object.hasOwn(launch.options.env, 'OPENAI_API_KEY'), false)
  } finally {
    if (priorKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = priorKey
  }
})

test('restricted search subprocess starts and rejects invalid input without network access', async () => {
  const file = fileURLToPath(new URL('./runtime/web-search-worker.mjs', import.meta.url))
  const child = fork(file, [], getSearchWorkerLaunchOptions('test-key'))
  const message = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Isolated search subprocess did not respond.'))
    }, 5000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('message', (result) => {
      clearTimeout(timer)
      resolve(result)
    })
    child.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer)
        reject(new Error(`Isolated search subprocess exited with code ${code}.`))
      }
    })
    child.send({ query: '', maxResults: 1 })
  })
  assert.deepEqual(message, { type: 'error', message: 'The web search query is invalid.' })
})

test('DuckDuckGo challenged falls through to alternate search road', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  delete process.env.TAVILY_API_KEY
  try {
    const result = await executeWebSearch({
      input: { query: 'unique challenged fallback query' },
      userId: 'challenged-fallback-user',
      now: 90_000,
      duckDuckGoSearch: async () => {
        throw new Error('DuckDuckGo search was challenged (bot/anomaly check) and returned no results.')
      },
      alternateSearch: async () => ({
        provider: 'bing',
        results: [{ title: 'Unique challenged fallback query', url: 'https://example.com/', snippet: 'Unique challenged fallback query result.' }],
      }),
    })
    assert.equal(result.provider, 'bing')
    assert.equal(result.results[0].url, 'https://example.com/')
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('explicit count recovery broadens quoted query and merges engines to requested count', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  delete process.env.TAVILY_API_KEY
  const ddgQueries = []
  try {
    const result = await executeWebSearch({
      input: { query: '"deep sea volcanoes"', max_results: 5 },
      userId: 'count-recovery-user',
      now: 95_000,
      duckDuckGoSearch: async (query) => {
        ddgQueries.push(query)
        return { provider: 'duckduckgo-lite', results: query.startsWith('"')
          ? [{ title: 'Deep sea volcanoes one', url: 'https://example.org/1', snippet: 'deep sea volcanoes' }]
          : [
              { title: 'Deep sea volcanoes one', url: 'https://example.org/1?utm_source=x', snippet: 'deep sea volcanoes' },
              { title: 'Deep sea volcanoes two', url: 'https://example.org/2', snippet: 'deep sea volcanoes' },
              { title: 'Deep sea volcanoes three', url: 'https://example.org/3', snippet: 'deep sea volcanoes' },
            ] }
      },
      alternateSearch: async (query, options) => {
        assert.equal(options.minResults, 5)
        return { provider: 'bing+duckduckgo-lite', results: [
          { title: 'Deep sea volcanoes three', url: 'https://www.example.org/3/', snippet: 'deep sea volcanoes' },
          { title: 'Deep sea volcanoes four', url: 'https://example.org/4', snippet: 'deep sea volcanoes' },
          { title: 'Deep sea volcanoes five', url: 'https://example.org/5', snippet: 'deep sea volcanoes' },
        ] }
      },
    })
    assert.deepEqual(ddgQueries, ['"deep sea volcanoes"', 'deep sea volcanoes'])
    assert.equal(result.results.length, 5)
    assert.equal(result.partial, false)
    assert.equal(result.requestedCount, 5)
    assert.deepEqual(result.results.map((r) => r.title), ['Deep sea volcanoes one', 'Deep sea volcanoes two', 'Deep sea volcanoes three', 'Deep sea volcanoes four', 'Deep sea volcanoes five'])
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('explicit count still short renders honest partial, no invented fill', async () => {
  const previousKey = process.env.TAVILY_API_KEY
  delete process.env.TAVILY_API_KEY
  try {
    const result = await executeWebSearch({
      input: { query: '"obscure quoted topic"', max_results: 5 },
      userId: 'count-partial-user',
      now: 96_000,
      duckDuckGoSearch: async () => ({ provider: 'duckduckgo-lite',
        results: [{ title: 'Obscure quoted topic only', url: 'https://example.org/only', snippet: 'obscure quoted topic' }] }),
      alternateSearch: async () => ({ provider: 'bing',
        results: [{ title: 'Obscure quoted topic only', url: 'https://example.org/only', snippet: 'obscure quoted topic' }] }),
    })
    assert.equal(result.results.length, 1)
    assert.equal(result.partial, true)
    assert.match(renderWebSearchResults(result), /Only 1 of the 5 requested/)
    assert.match(renderWebSearchResults(result), /no results were invented/)
  } finally {
    if (previousKey === undefined) delete process.env.TAVILY_API_KEY
    else process.env.TAVILY_API_KEY = previousKey
  }
})

test('exact titles first five URLs preserves full phrase and renders URLs as text', async () => {
  assert.deepEqual(parseWebSearchRequest('Search web for deep sea volcanoes list exact titles first five URLs'), {
    query: 'deep sea volcanoes', clarificationQuestion: null, maxResults: 5, includeUrls: true, exactTitles: true,
  })
  const result = await executeWebSearch({
    input: { query: 'deep sea volcanoes', max_results: 5 }, userId: 'relevance-user', now: 97_000,
    duckDuckGoSearch: async () => ({ provider: 'duckduckgo', results: [
      { title: 'DeepL Translator', url: 'https://www.deepl.com/translator', snippet: 'Translate text' },
      { title: 'Deep sea fishing', url: 'https://example.org/fishing', snippet: 'Deep sea trips' },
      { title: 'Deep-sea volcanoes | NOAA', url: 'https://oceanexplorer.noaa.gov/deep-sea-volcanoes', snippet: 'Underwater volcanoes' },
      { title: 'Submarine volcano', url: 'https://en.wikipedia.org/wiki/Submarine_volcano', snippet: 'A volcano on the ocean floor' },
    ] }),
    alternateSearch: async () => ({ provider: 'bing', results: [
      { title: 'Underwater volcanoes explained', url: 'https://example.org/underwater-volcanoes', snippet: 'Deep sea volcanoes and vents' },
      { title: 'Volcanoes beneath the sea', url: 'https://example.org/beneath-sea', snippet: 'Deep ocean volcanoes' },
      { title: 'Ocean volcanoes', url: 'https://example.org/ocean-volcanoes', snippet: 'Deep sea volcanic systems' },
    ] }),
  })
  assert.equal(result.results.length, 5)
  assert.doesNotMatch(result.results.map((r) => r.title).join(' '), /DeepL|fishing/)
  const rendered = renderWebSearchResults(result, { includeUrls: true, exactTitles: true })
  assert.match(rendered, /^1\. Deep-sea volcanoes \| NOAA — https:\/\/oceanexplorer\.noaa\.gov/m)
  assert.doesNotMatch(rendered, /\]\(https:/); assert.doesNotMatch(rendered, /Underwater volcanoes\n|A volcano on the ocean floor/); assert.match(renderWebSearchResults(result, { includeUrls: true, includeSnippets: true }), /Underwater volcanoes/)
})
