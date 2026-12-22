import { getTool, getAllTools, registerTool } from './registry.js'
import { runIsolatedWebSearch } from './isolated-web-search.js'
import { getIntegrationCredentials } from '../integrations/service.js'
import { searchAlternateWeb, searchDuckDuckGo } from '../computer/biz-browser.js'
import { broadenWebSearchQueries, mergeWebSearchResults, filterWebSearchResults, parseWebSearchOutputRequest, normalizeWebSearchQuery } from '../computer/web-search-recovery.js'
import { stripInstructionClauses, hasExactDescriptor } from '../computer/query-clause.js'

const DEFAULT_RESULTS = 5
const MAX_RESULTS = 10
const CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 500
const resultCache = new Map()
const QUERY_KEYS = ['query', 'search_query', 'searchQuery', 'q', 'keywords', 'search_term']
const RESULT_KEYS = ['results', 'web', 'organic_results', 'organicResults', 'items']

export function registerWebSearchTool() {
  return registerTool({
    id: 'web_search',
    name: 'Web Search',
    description: 'Read-only public web search via a connected Pipedream Brave/Web Search tool first, then Tavily. Return only provider-supplied titles, HTTPS URLs, and snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 400 },
        max_results: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, default: DEFAULT_RESULTS },
      },
      required: ['query'],
      additionalProperties: false,
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 20_000,
    auditDetails: (input) => ({ query: input.query, max_results: input.max_results || DEFAULT_RESULTS }),
    normalizeInput: normalizeWebSearchInput,
    validate: (input) => typeof input?.query === 'string' &&
      input.query.trim().length > 0 &&
      input.query.length <= 400 &&
      (input.max_results === undefined ||
        (Number.isInteger(input.max_results) && input.max_results >= 1 && input.max_results <= MAX_RESULTS)),
    execute: ({ input, userId, database, signal }) =>
      executeWebSearch({ input, userId, database, signal }),
    verifyResult: (result) => Boolean(result && Array.isArray(result.results) &&
      result.results.length > 0 &&
      result.results.every((item) => typeof item.title === 'string' &&
        typeof item.url === 'string' && isSafeHttpsUrl(item.url) &&
        typeof item.snippet === 'string')),
  })
}

export function parseWebSearchRequest(message, { context = {} } = {}) {
  if (typeof message !== 'string' || !message.trim()) return null
  const pending = context?.pendingQuestion
  if (pending && /(?:what should i search for|shorten the search topic)/i.test(pending.question || '') &&
    typeof pending.previousUserMessage === 'string') {
    const previousIntent = parseWebSearchRequest(pending.previousUserMessage)
    if (previousIntent && !previousIntent.query) {
      return makeWebSearchIntent(message)
    }
  }
  const command = /^\s*(?:please\s+)?(?:(?:web|internet)\s+search|search(?:\s+(?:the\s+)?(?:web|internet|online))?|google)\b/i.exec(message) ||
    /^\s*(?:please\s+)?look\s+up\s+(?:(?:the\s+)?(?:web|internet|online)|on\s+the\s+(?:web|internet))\b/i.exec(message)
  if (command) {
    const query = message.slice(command[0].length)
      .replace(/^\s*(?:for|about)\b/i, '')
      .replace(/^\s*[:,-]+\s*/, '')
      .replace(/\s+\b(?:online|on the web|from the web)\s*$/i, '')
      .trim()
    return makeWebSearchIntent(hasExactDescriptor(query) ? normalizeWebSearchQuery(query) : stripInstructionClauses(query), message)
  }
  if (/^\s*(?:please\s+)?(?:(?:what(?:'s| is)\s+)?(?:the\s+)?(?:latest|current|fresh|recent)\s+(?:news|updates|information|developments)|what happened (?:today|this week))\b/i.test(message)) {
    return makeWebSearchIntent(message.trim())
  }
  if (/\b(?:price|pricing|cost|rate|quote|exchange\s+rate)\b/i.test(message) &&
    /\b(?:today|current|currently|latest|live|right\s+now|now)\b/i.test(message)) {
    return makeWebSearchIntent(message.trim())
  }
  return null
}

function makeWebSearchIntent(value, original = value) {
  const query = typeof value === 'string' ? value.trim() : ''
  const output = parseWebSearchOutputRequest(original)
  const placeholder = query.replace(/[.!?]+$/, '').trim()
  if (!query || /^(?:something|anything|stuff|whatever|a topic|the topic|it|this)$/i.test(placeholder)) {
    return { query: null, clarificationQuestion: 'What should I search for?' }
  }
  if (query.length > 400) {
    return { query: null, clarificationQuestion: 'Please shorten the search topic to 400 characters or fewer.' }
  }
  return { query, clarificationQuestion: null,
    ...(output.requestedCount ? { maxResults: output.requestedCount } : {}),
    ...(output.includeUrls ? { includeUrls: true } : {}),
    ...(output.includeSnippets ? { includeSnippets: true } : {}),
    ...(output.exactTitles ? { exactTitles: true } : {}),
    ...(output.titlesOnly ? { titlesOnly: true } : {}) }
}

function normalizeWebSearchInput(input = {}, context = {}) {
  const intent = context.webSearchIntent
  return {
    query: normalizeWebSearchQuery(intent?.query || input.query || ''),
    max_results: Number.isInteger(intent?.maxResults) ? intent.maxResults
      : Number.isInteger(input.max_results)
        ? Math.min(MAX_RESULTS, Math.max(1, input.max_results))
        : DEFAULT_RESULTS,
  }
}

export async function executeWebSearch({
  input,
  userId = 'anonymous',
  database,
  signal,
  now = Date.now(),
  tavilySearch = runIsolatedWebSearch,
  duckDuckGoSearch = searchDuckDuckGo,
  alternateSearch = searchAlternateWeb,
} = {}) {
  const query = typeof input?.query === 'string' ? normalizeWebSearchQuery(input.query) : ''
  const requestedCount = Number.isInteger(input?.max_results)
    ? Math.min(MAX_RESULTS, Math.max(1, input.max_results)) : null
  const maxResults = requestedCount || DEFAULT_RESULTS
  if (!query || query.length > 400) {
    throw new Error('What should I search for? No web search was run.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Search was cancelled.')

  const normalizedQuery = query.replace(/\s+/g, ' ').toLowerCase()
  const cacheKey = `${userId}:${normalizedQuery}`
  const cached = resultCache.get(cacheKey)
  if (cached && now - cached.createdAt < CACHE_TTL_MS &&
      (!requestedCount || cached.result.results.length >= requestedCount)) {
    return {
      ...cached.result,
      results: cached.result.results.slice(0, maxResults),
      cached: true,
    }
  }
  if (requestedCount) {
    return executeCountRecoverySearch({
      query, requestedCount, maxResults, userId, database, signal, now,
      tavilySearch, duckDuckGoSearch, alternateSearch,
      cacheKey, seed: cached && now - cached.createdAt < CACHE_TTL_MS ? cached.result : null,
    })
  }
  if (cached) resultCache.delete(cacheKey)

  const pipedreamTool = findPipedreamSearchTool()
  if (pipedreamTool) {
    try {
      const toolInput = makePipedreamSearchInput(pipedreamTool, query)
      if (toolInput) {
        const result = await getTool(pipedreamTool.id).execute({
          input: toolInput,
          userId,
          database,
          signal,
        })
        const normalized = normalizeSearchResults(result, 'pipedream', query)
        if (normalized.length) return cacheSearchResult(cacheKey, query, maxResults, 'pipedream', normalized, now)
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
    }
  }

  const userCredentials = userId !== 'anonymous' && database?.query
    ? await getIntegrationCredentials({ userId, providerId: 'tavily_search', database })
    : null
  const apiKey = userCredentials?.apiKey || process.env.TAVILY_API_KEY
  if (!apiKey) {
    return fallbackToDuckDuckGo({
      query,
      maxResults,
      cacheKey,
      now,
      signal,
      duckDuckGoSearch,
      alternateSearch,
      reason: 'Tavily is not configured',
    })
  }

  try {
    const response = await tavilySearch({ query, maxResults: MAX_RESULTS, signal, apiKey })
    const normalized = normalizeSearchResults(response, 'tavily', query)
    if (!normalized.length) throw new Error('No usable results were returned.')
    return cacheSearchResult(cacheKey, query, maxResults, 'tavily', normalized, now)
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error
    return fallbackToDuckDuckGo({
      query,
      maxResults,
      cacheKey,
      now,
      signal,
      duckDuckGoSearch,
      alternateSearch,
      reason: 'Tavily search failed',
    })
  }
}


async function executeCountRecoverySearch({
  query, requestedCount, maxResults, userId, database, signal, now,
  tavilySearch, duckDuckGoSearch, alternateSearch, cacheKey, seed,
}) {
  const variants = broadenWebSearchQueries(query)
  let merged = mergeWebSearchResults([], seed?.results || [], MAX_RESULTS, query)
  const providers = seed?.provider ? [seed.provider] : []
  const roads = []
  const add = (label, provider, normalized) => {
    const before = merged.length
    merged = mergeWebSearchResults(merged, normalized, MAX_RESULTS, query)
    if (merged.length > before && provider && !providers.includes(provider)) providers.push(provider)
    roads.push(`${label}: ${normalized.length} usable result${normalized.length === 1 ? '' : 's'}`)
  }
  const enough = () => merged.length >= requestedCount

  const pipedreamTool = findPipedreamSearchTool()
  if (pipedreamTool) {
    for (const variant of variants) {
      if (enough()) break
      try {
        const toolInput = makePipedreamSearchInput(pipedreamTool, variant)
        if (!toolInput) { roads.push('Pipedream search input could not be built'); break }
        const result = await getTool(pipedreamTool.id).execute({ input: toolInput, userId, database, signal })
        add(`Pipedream (${variant})`, 'pipedream', normalizeSearchResults(result, 'pipedream', query))
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
        roads.push(`Pipedream (${variant}): ${error.message}`)
      }
    }
  }

  if (!enough()) {
    const userCredentials = userId !== 'anonymous' && database?.query
      ? await getIntegrationCredentials({ userId, providerId: 'tavily_search', database }).catch(() => null)
      : null
    const apiKey = userCredentials?.apiKey || process.env.TAVILY_API_KEY
    if (!apiKey) roads.push('Tavily is not configured')
    else {
      for (const variant of variants) {
        if (enough()) break
        try {
          const response = await tavilySearch({ query: variant, maxResults: MAX_RESULTS, signal, apiKey })
          add(`Tavily (${variant})`, 'tavily', normalizeSearchResults(response, 'tavily', query))
        } catch (error) {
          if (signal?.aborted) throw signal.reason || error
          roads.push(`Tavily (${variant}): ${error.message}`)
        }
      }
    }
  }

  for (const variant of variants) {
    if (enough()) break
    try {
      const response = await duckDuckGoSearch(variant, { signal })
      add(`DuckDuckGo (${variant})`, response?.provider || 'duckduckgo',
        normalizeSearchResults(response, response?.provider || 'duckduckgo', variant))
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      roads.push(`DuckDuckGo (${variant}): ${error.message}`)
    }
  }
  for (const variant of variants) {
    if (enough()) break
    try {
      const response = await alternateSearch(variant, {
        signal, minResults: requestedCount, existingResults: merged,
      })
      add(`alternate search (${variant})`, response?.provider || 'alternate',
        normalizeSearchResults(response, response?.provider || 'alternate', variant))
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      roads.push(`alternate search (${variant}): ${error.message}`)
    }
  }

  if (!merged.length) {
    throw new Error(`Live web search failed: ${roads.join('; ')}. No results were invented. Next step: check internet access or configure Tavily.`)
  }
  return cacheSearchResult(cacheKey, query, maxResults, providers.join('+') || 'web-search', merged, now, {
    requestedCount,
    foundCount: Math.min(merged.length, requestedCount),
    partial: merged.length < requestedCount,
    roadsTried: roads,
  })
}

async function fallbackToDuckDuckGo({
  query,
  maxResults,
  cacheKey,
  now,
  signal,
  duckDuckGoSearch,
  alternateSearch = searchAlternateWeb,
  reason,
}) {
  // A challenged DuckDuckGo is one blocked road: alternate search
  // (Bing / DuckDuckGo Lite) runs before search is declared failed.
  const roads = []
  for (const [label, run, provider] of [
    ['DuckDuckGo', () => duckDuckGoSearch(query, { signal }), 'duckduckgo'],
    ['alternate search', () => alternateSearch(query, { signal }), 'alternate'],
  ]) {
    try {
      const response = await run()
      const normalized = normalizeSearchResults(response, response?.provider || provider, query)
      if (!normalized.length) throw new Error('No usable results were returned.')
      return cacheSearchResult(cacheKey, query, maxResults, response?.provider || provider, normalized, now)
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      roads.push(`${label}: ${error.message}`)
    }
  }
  throw new Error(`Live web search failed: ${reason}; ${roads.join('; ')}. No results were invented. Next step: check internet access or configure Tavily.`)
}

function cacheSearchResult(cacheKey, query, maxResults, provider, results, now, meta = {}) {
  const result = {
    query,
    provider,
    results: results.slice(0, MAX_RESULTS),
    cached: false,
    ...meta,
  }
  resultCache.set(cacheKey, { createdAt: now, result })
  if (resultCache.size > MAX_CACHE_ENTRIES) resultCache.delete(resultCache.keys().next().value)
  return { ...result, results: result.results.slice(0, maxResults) }
}

function findPipedreamSearchTool() {
  return getAllTools()
    .filter((tool) => tool.connector === 'mcp' && tool.readOnly === true &&
      tool.requiresApproval === false &&
      (/^Pipedream:/i.test(tool.name) || /\(MCP server:\s*Pipedream\)/i.test(tool.description)) &&
      /\bsearch\b/i.test(`${tool.name} ${tool.description}`) &&
      /\b(?:brave|web|internet)\b/i.test(`${tool.id} ${tool.name} ${tool.description}`))
    .sort((left, right) => Number(/\bbrave\b/i.test(right.name)) - Number(/\bbrave\b/i.test(left.name)))[0] || null
}

function makePipedreamSearchInput(tool, query) {
  const properties = tool.inputSchema?.properties || {}
  const queryKey = QUERY_KEYS.find((key) => Object.hasOwn(properties, key)) ||
    (Object.keys(properties).length ? null : 'query')
  if (!queryKey) return null
  const input = { [queryKey]: query }
  const resultKey = ['max_results', 'maxResults', 'count', 'limit', 'num_results', 'numResults']
    .find((key) => Object.hasOwn(properties, key))
  if (resultKey) input[resultKey] = MAX_RESULTS
  if ((tool.inputSchema?.required || []).some((key) => !Object.hasOwn(input, key))) return null
  try {
    return getTool(tool.id).validate(input) ? input : null
  } catch {
    return null
  }
}

function normalizeSearchResults(response, provider, query = '') {
  const source = findResultList(response)
  if (!source) return []
  const normalized = source.slice(0, MAX_RESULTS).map((item) => {
    if (!item || typeof item !== 'object') return null
    const title = typeof item.title === 'string' ? item.title.trim() : typeof item.name === 'string' ? item.name.trim() : ''
    const url = typeof item.url === 'string' ? item.url.trim() : typeof item.link === 'string' ? item.link.trim() : ''
    const snippetValue = item.snippet ?? item.content ?? item.description ?? item.text
    if (!title || !url || typeof snippetValue !== 'string' || !isSafeHttpsUrl(url)) return null
    return {
      title: redactSensitiveText(title),
      url,
      snippet: redactSensitiveText(snippetValue).slice(0, 2000),
    }
  }).filter(Boolean).map((item) => ({ ...item, provider }))
  return query ? filterWebSearchResults(normalized, query, MAX_RESULTS) : normalized
}

function findResultList(value, depth = 0) {
  if (value === null || depth > 6) return null
  if (typeof value === 'string') {
    try {
      return findResultList(JSON.parse(value), depth + 1)
    } catch {
      return null
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item?.type === 'text' && typeof item.text === 'string') {
        const parsed = findResultList(item.text, depth + 1)
        if (parsed) return parsed
      }
    }
    return value.length && value.every((item) => item && typeof item === 'object') ? value : null
  }
  if (typeof value !== 'object') return null
  for (const key of RESULT_KEYS) {
    if (Array.isArray(value[key])) return value[key]
  }
  for (const key of ['structuredContent', 'content', 'data', 'result']) {
    const nested = findResultList(value[key], depth + 1)
    if (nested) return nested
  }
  return null
}

function redactSensitiveText(value) {
  return value
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?[^,\s"']+/gi, '$1=[redacted]')
}

function isSafeHttpsUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password &&
      ![...url.searchParams.keys()].some((key) => /(?:token|secret|password|api[_-]?key|auth)/i.test(key))
  } catch {
    return false
  }
}

export function renderWebSearchResults(result, options = {}) {
  if (!result || !Array.isArray(result.results) || !result.results.length) return null
  const entries = result.results
    .filter((item) => item && typeof item.title === 'string' && typeof item.url === 'string' &&
      isSafeHttpsUrl(item.url) && typeof item.snippet === 'string')
  if (!entries.length) return null
  const heading = result.cached ? 'Cached web search results (less than one minute old):' : 'Web search results:'
  const partialNote = result.partial && result.requestedCount
    ? `\n\nOnly ${entries.length} of the ${result.requestedCount} requested results could be verified after broadening the query and trying other engines, so this is partial — no results were invented to fill the count.`
    : ''
  if (options.titlesOnly || (options.exactTitles && !options.includeUrls)) {
    return `${entries.map((item, i) => `${i + 1}. ${item.title}`).join('\n')}${partialNote}`
  }
  if (options.includeUrls || options.exactTitles) {
    return `${entries.map((item, i) => `${i + 1}. ${item.title} — ${item.url}${options.includeSnippets && item.snippet ? `\n   ${item.snippet.replace(/\s+/g, ' ').trim()}` : ''}`).join('\n')}${partialNote}`
  }
  return `${heading}\n\n${entries.map((item) =>
    `- [${item.title.replace(/[\[\]]/g, '\\$&')}](${item.url.replace(/[()\\]/g, '\\$&')})\n  ${item.snippet.replace(/\s+/g, ' ').trim()}`,
  ).join('\n\n')}${partialNote}`
}
