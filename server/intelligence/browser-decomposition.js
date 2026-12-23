// Semantic browser-task decomposition (host-validated).
//
// Root cause of the 5/10 paraphrase exam: intent was regex/order
// dependent, so instruction words ("only", "first listed", "The")
// became search entities and requested fields were re-derived by every
// lane. Leading browser agents separate proposal from execution: the
// model proposes a typed goal contract, the HOST validates grounding,
// owns state/permissions, executes deterministically, and verifies
// evidence. This module is that contract + validator. It never trusts
// model JSON blindly: every entity/query must be grounded in the
// user's own words, instruction-only phrases are rejected, sites are
// resolved by the host, and fields/selection/actions are carried as
// data through execution and reporting (goal ledger), not re-parsed
// from prose by each road.

import { KNOWN_SITES, canonicalGuardianUrl, canonicalSiteTopic, extractExactUrls, mentionsBareGuardian, resolveKnownSiteUrl } from '../computer/site-resolution.js'
import { requestedReportFields } from '../computer/browser-report.js'
import { createGoalLedger } from './goal-ledger.js'
import { classifyConversation } from './conversation-intent.js'

export const BROWSER_DECOMPOSITION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['isBrowserTask', 'steps'],
  properties: {
    isBrowserTask: { type: 'boolean' },
    steps: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['site', 'kind'],
        properties: {
          site: { type: 'string', description: 'Site name or domain the user named, e.g. youtube, wikipedia, github, the guardian, jumia, web' },
          url: { type: 'string', description: 'Exact URL the user supplied for this step, copied verbatim including path and query. Omit when the user gave no URL; never invent one.' },
          kind: { type: 'string', enum: ['search', 'navigate', 'open'] },
          query: { type: 'string', description: 'Exact entity/topic/product to search for, copied from the user words. Never an instruction word.' },
          entity: { type: 'string', description: 'Named entity the step is about, if different from query' },
          section: { type: 'string', description: 'Page section to open/scroll to, e.g. Economy, World' },
          selection: { type: 'string', enum: ['first_result', 'exact_match', 'most_relevant', 'top_story', 'none'] },
          actions: {
            type: 'array',
            items: { type: 'string', enum: ['dismiss_banner', 'scroll_down', 'scroll_up', 'open_section', 'open_top_story', 'open_channel', 'open_result', 'search_only'] },
          },
          requestedFields: { type: 'array', items: { type: 'string' } },
          outputFormat: { type: 'string', enum: ['normal', 'titles_only', 'titles_and_urls', 'exact_titles'] },
          count: { type: 'integer', minimum: 1, maximum: 20 },
        },
      },
    },
    constraints: { type: 'array', items: { type: 'string' } },
  },
}

export function buildDecompositionMessages(message, history = []) {
  const recent = (history || []).slice(-4)
    .map((item) => `${item.role || 'user'}: ${String(item.content || '').slice(0, 300)}`)
    .join('\n')
  return [
    {
      role: 'system',
      content: [
        'You decompose a user request into a typed browser goal contract. Return ONLY JSON matching the schema.',
        'Rules:',
        '- isBrowserTask=true only for public-web browsing/search/open/read/compare tasks. Local files, sending, posting, buying, login, coding, drafting, scheduling are NOT browser tasks here.',
        '- One step per site, in the order the user asked. A price comparison across two shops is two steps with the same product query.',
        '- If the user supplied an exact URL, copy it verbatim into that step url (full path and query) with kind="open"; the query/entity is what the URL itself carries (search term, article title, owner/repo). Never replace an exact URL with the site homepage or a fresh search.',
        '- query/entity must be copied from the user\'s own words: the actual channel, topic, repository, product or search phrase. NEVER use instruction words as the query: not "only", "first", "first listed", "the", "results", "titles", "search", "open", "report", site names, or field names.',
        '- "first listed/first result/top result" is selection="first_result", not part of the query. "titles only" is outputFormat="titles_only". Counts go in count.',
        '- requestedFields: every item the user wants reported, in their words (subscriber count, most viewed video, description, stars, last commit, price, seller, availability, headlines, banner action, final URL, ...). Do not drop any.',
        '- section: a named page section to open or scroll to (Economy, World). actions: ordered page actions the user asked for.',
        '- constraints: explicit do-nots (do not log in / buy / add to cart / submit / open a video).',
        '- If a follow-up refers to the previous site ("now search X too"), use that site from history.',
        'Examples:',
        '"Only show me the titles for deep sea volcanoes on YouTube, do not open anything" -> steps:[{site:"youtube",kind:"search",query:"deep sea volcanoes",selection:"none",actions:["search_only"],requestedFields:["video titles"],outputFormat:"titles_only"}]',
        '"On GitHub, whatever repository is listed first for ente, tell me its stars" -> steps:[{site:"github",kind:"search",query:"ente",selection:"first_result",requestedFields:["first repository in the results","star count"]}]',
        '"The Guardian international: clear any banner, go to World, open the top story" -> steps:[{site:"guardian international",kind:"navigate",section:"World",selection:"top_story",actions:["dismiss_banner","open_section","open_top_story"],requestedFields:["banner action","top story","final URL"]}]',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `${recent ? `Recent conversation:\n${recent}\n\n` : ''}Request:\n${String(message || '').slice(0, 4000)}`,
    },
  ]
}

const clean = (value, max = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const normTokens = (value) => clean(value).toLowerCase()
  .replace(/['’]/g, '')
  .split(/[^a-z0-9.+/-]+/)
  .filter(Boolean)

// Words that can never BE an entity on their own. A query made only of
// these is an instruction fragment, whatever the phrasing — this is a
// grammar gate, not a patch for one exam prompt.
const INSTRUCTION_TOKENS = new Set([
  'the', 'a', 'an', 'only', 'first', 'listed', 'listing', 'result', 'results',
  'top', 'search', 'open', 'show', 'tell', 'report', 'give', 'list', 'find',
  'check', 'look', 'titles', 'title', 'urls', 'url', 'links', 'link', 'page',
  'pages', 'site', 'website', 'browser', 'please', 'me', 'my', 'its', 'it',
  'this', 'that', 'them', 'they', 'exact', 'exactly', 'visible', 'shown',
  'displayed', 'matching', 'relevant', 'most', 'main', 'official', 'primary',
  'repository', 'repo', 'channel', 'video', 'videos', 'story', 'headline',
  'headlines', 'section', 'article', 'product', 'item', 'items', 'genuine',
  'same', 'different', 'two', 'both', 'each', 'every', 'any', 'all', 'what',
  'which', 'whichever', 'whatever', 'whomever', 'wherever', 'whenever',
  'how', 'many', 'much', 'when', 'where', 'who', 'why', 'do', 'not',
  'dont', 'never', 'no', 'and', 'or', 'for', 'on', 'in', 'at', 'to', 'of',
  'with', 'from', 'then', 'after', 'before', 'now', 'also', 'too', 'again',
  'scroll', 'click', 'dismiss', 'close', 'banner', 'popup', 'price', 'prices',
  'cheaper', 'cheapest', 'compare', 'comparison', 'cost', 'subscriber',
  'subscribers', 'stars', 'star', 'count', 'description', 'language',
  'licence', 'license', 'forks', 'commit', 'seller', 'availability',
  'stock', 'summary', 'date', 'usable', 'usability', 'action', 'taken',
  'final', 'order', 'use', 'using', 'via', 'through', 'go', 'visit',
  'browse', 'enter', 'load', 'start', 'starting', 'get', 'fetch', 'read',
  'see', 'watch', 'play', 'web', 'internet', 'online', 'computer', 'biz',
  'your', 'you', 'i', 'we', 'he', 'she', 'his', 'her', 'their', 'one',
  'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
])

export function isInstructionOnlyQuery(value) {
  const tokens = normTokens(value)
  if (!tokens.length) return true
  return tokens.every((token) => INSTRUCTION_TOKENS.has(token) || /^\d+$/.test(token))
}

/** Entity must be grounded in the user's words (token-wise). */
export function isGroundedInMessage(value, message) {
  const wanted = normTokens(value)
  if (!wanted.length) return false
  // Entities carried inside an exact URL are grounded by that URL:
  // "mr beast" in ?search_query=mr+beast and "Quantum computing" in
  // /wiki/Quantum_computing never appear as separated words, and
  // rejecting them dropped the query (then the whole destination).
  let decoded = String(message || '')
  try { decoded = decodeURIComponent(decoded.replace(/\+/g, ' ')) } catch { /* keep raw */ }
  const haystack = new Set([
    ...normTokens(message),
    ...normTokens(decoded.replace(/[_+?=&%#/]/g, ' ')),
  ])
  // Exact owner/repo, dotted API names and domains ground as units too.
  const raw = clean(message).toLowerCase()
  if (raw.includes(clean(value).toLowerCase())) return true
  return wanted.every((token) => haystack.has(token) ||
    token.split(/[/.]/).every((part) => !part || haystack.has(part)))
}

function resolveSite(siteRaw, message) {
  const site = clean(siteRaw, 2000).toLowerCase().replace(/^the\s+/, (m) => m)
  if (!site || isInstructionOnlyQuery(site)) return null
  // Model proposed the exact address itself: preserve path/query and
  // derive the canonical topic, but only when that address is really
  // in the user's words (host validation, never model invention).
  const proposedExact = extractExactUrls(site)[0]
  if (proposedExact) {
    const userExact = extractExactUrls(message)
      .find((exact) => exact.url === proposedExact.url || exact.hostname === proposedExact.hostname)
    if (userExact) {
      return { topic: userExact.topic, url: userExact.url, exactUrl: true, query: userExact.query }
    }
    return null
  }
  if (site === 'web' || site === 'internet' || site === 'online') {
    return { topic: 'web', url: null }
  }
  const knownUrl = resolveKnownSiteUrl(site) || KNOWN_SITES.get(site)
  if (knownUrl) return { topic: canonicalSiteTopic(site), url: knownUrl }
  const domain = /^(?:https:\/\/)?((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?)$/i.exec(site)?.[1]
  if (domain) {
    // A model-proposed domain must be grounded in the user's own
    // words. Bare "Guardian" must never become guardian.ng (the
    // Nigerian paper) just because the model guessed that host.
    if (mentionsBareGuardian(message)) {
      return { topic: 'guardian', url: 'https://www.theguardian.com/' }
    }
    const host = domain.split('/')[0].replace(/^www\./, '')
    if (!isGroundedInMessage(host, message) && !isGroundedInMessage(domain, message)) {
      const nameOnly = host.split('.')[0]
      const known = resolveKnownSiteUrl(nameOnly)
      if (known) return { topic: canonicalSiteTopic(nameOnly), url: canonicalGuardianUrl(known, message) }
      return null
    }
    return { topic: host, url: canonicalGuardianUrl(`https://${domain}`, message) }
  }
  if (mentionsBareGuardian(message) && /guardian/.test(site)) {
    return { topic: 'guardian', url: resolveKnownSiteUrl(site) || 'https://www.theguardian.com/' }
  }
  // Unknown site NAME the user actually named: resolution (verified
  // direct domain / search roads) happens in the browser tool.
  if (!isGroundedInMessage(site, message)) return null
  return { topic: site, url: null }
}

const FIELD_LABELS = new Map([
  ['subscriber count', 'subscriber_count'], ['subscribers', 'subscriber_count'],
  ['most viewed video', 'video_titles'], ['video titles', 'video_titles'],
  ['titles', 'video_titles'], ['description', 'description'],
  ['star count', 'stars'], ['stars', 'stars'], ['fork count', 'forks'],
  ['forks', 'forks'], ['licence', 'licence'], ['license', 'licence'],
  ['primary language', 'primary_language'], ['main language', 'primary_language'],
  ['last commit', 'last_commit'], ['most recent commit', 'last_commit'],
  ['repository full name', 'full_name'], ['full name', 'full_name'],
  ['first repository in the results', 'first_result'],
  ['first result', 'first_result'], ['price', 'price'], ['seller', 'seller'],
  ['availability', 'availability'], ['in stock', 'availability'],
  ['listing title', 'listing_title'], ['product title', 'listing_title'],
  ['url', 'url'], ['final url', 'final_page'], ['page title', 'final_page'],
  ['headlines', 'headlines'], ['top story', 'story'],
  ['banner action', 'banner'], ['banner', 'banner'],
  ['action taken', 'action'], ['page usable', 'usability'],
  ['usability', 'usability'], ['summary', 'summary'], ['date shown', 'date'],
  ['syntax', 'syntax'], ['return value', 'return_value'],
  ['example', 'example'], ['cheaper verdict', 'verdict'],
  ['opening sentence', 'first_sentence'], ['first sentence', 'first_sentence'],
])

function normalizeFields(rawFields, message) {
  const fields = []
  const add = (key, label) => {
    if (key && !fields.some((field) => field.key === key)) fields.push({ key, label })
  }
  const SYNONYMS = { stars: 'star', forks: 'fork', licence: 'license', license: 'licence', subscribers: 'subscriber' }
  for (const raw of Array.isArray(rawFields) ? rawFields.slice(0, 16) : []) {
    const label = clean(raw, 80)
    if (!label || isInstructionOnlyQuery(label) && label.length < 4) continue
    // Model-proposed fields must be grounded in the user's words:
    // a Wikipedia ask must not gain a "first repository" field.
    const labelTokens = normTokens(label).filter((t) => t.length > 2)
    const grounded = labelTokens.length > 0 && labelTokens.every((t) =>
      isGroundedInMessage(t, message) || (SYNONYMS[t] && isGroundedInMessage(SYNONYMS[t], message)))
    if (!grounded) continue
    const key = FIELD_LABELS.get(label.toLowerCase()) ||
      requestedReportFields(label)[0]?.key ||
      `field:${label.toLowerCase()}`
    add(key, label[0].toUpperCase() + label.slice(1))
  }
  // Host backstop: fields the deterministic ledger can see in the
  // user's words are never dropped because the model omitted them.
  for (const field of requestedReportFields(message)) add(field.key, field.label)
  return fields
}

function stepGoal(step, constraints) {
  const parts = []
  if (step.exactUrl && step.url) {
    parts.push(step.url.length <= 420
      ? `open the exact URL ${step.url} and stay on that page (full path and query preserved; do not replace it with the site homepage)`
      : 'open the exact URL supplied for this step and stay on that page (full path and query preserved; do not replace it with the site homepage)')
    if (step.actions.includes('search_only')) {
      parts.push('search results only; do not open or play any result')
    } else if (step.actions.includes('open_channel')) {
      parts.push('open the exact matching channel from that page')
    } else if (step.actions.includes('open_result')) {
      parts.push('open the most relevant result from that page')
    }
  } else if (step.kind === 'search' && step.query) {
    parts.push(`search for ${step.query}`)
    if (step.selection === 'first_result') {
      parts.push('open the first structured result in page order')
    } else if (step.actions.includes('search_only')) {
      parts.push('search results only; do not open or play any result')
    } else if (step.actions.includes('open_channel')) {
      parts.push('open the most relevant channel')
    } else {
      parts.push('open the most relevant result')
    }
  } else {
    parts.push(`open ${step.topic}`)
  }
  if (step.actions.includes('dismiss_banner')) parts.push('dismiss any banner or popup by rejecting or closing it')
  if (step.actions.includes('scroll_down')) parts.push('scroll down')
  if (step.actions.includes('scroll_up')) parts.push('scroll up')
  if (step.section) parts.push(`open the ${step.section} section`)
  if (step.actions.includes('open_top_story') || step.selection === 'top_story') {
    parts.push('open its top story')
  }
  if (step.fields.length) {
    parts.push(`report ${step.fields.map((field) => field.label.toLowerCase()).join(', ')}`)
  }
  if (step.outputFormat === 'titles_only') parts.push('titles only')
  if (step.outputFormat === 'titles_and_urls') parts.push('exact titles with URLs displayed as text')
  if (step.count) parts.push(`first ${step.count} results`)
  parts.push('visible evidence only; say explicitly if a field is not shown')
  for (const constraint of constraints) parts.push(constraint)
  return parts.join('; ').slice(0, 900)
}

/**
 * Validate model-proposed decomposition into an executable intent.
 * Returns null when invalid/un-grounded; caller falls back to the
 * deterministic parser (itself entity-gated) or an honest clarification.
 */
export function validateDecomposition(raw, message) {
  if (!raw || typeof raw !== 'object' || raw.isBrowserTask !== true) return null
  if (!Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > 6) return null
  const constraints = (Array.isArray(raw.constraints) ? raw.constraints : [])
    .map((item) => clean(item, 120)).filter(Boolean).slice(0, 8)
  // Host-owned exact URLs: whatever site name the model proposed,
  // a user-supplied address for that site replaces the known-site
  // homepage, with its path/query and carried entity intact.
  const exactUrls = extractExactUrls(message)
  let messageWithoutUrls = String(message || '')
  for (const exact of exactUrls) {
    messageWithoutUrls = messageWithoutUrls.split(exact.raw).join(' ')
    messageWithoutUrls = messageWithoutUrls.split(exact.url).join(' ')
  }
  const assignedExact = new Set()
  const exactForStep = (rawStep, site) => {
    const proposed = typeof rawStep.url === 'string'
      ? exactUrls.find((exact) => exact.url === rawStep.url.trim())
      : null
    const matched = proposed || exactUrls.find((exact) => !assignedExact.has(exact.url) && (
      canonicalSiteTopic(exact.topic) === canonicalSiteTopic(site.topic) ||
      (() => { try { return Boolean(site.url) && new URL(site.url).hostname.toLowerCase() === exact.hostname } catch { return false } })()
    ))
    if (matched) assignedExact.add(matched.url)
    return matched || null
  }
  const steps = []
  for (const rawStep of raw.steps) {
    if (!rawStep || typeof rawStep !== 'object') return null
    const site = resolveSite(rawStep.site, message)
    if (!site) return null
    const exact = site.exactUrl
      ? exactUrls.find((candidate) => candidate.url === site.url) || null
      : exactForStep(rawStep, site)
    if (exact) assignedExact.add(exact.url)
    const rawKind = ['search', 'navigate', 'open'].includes(rawStep.kind) ? rawStep.kind : 'search'
    // The exact address already encodes the article/results/repo:
    // opening it is the task, not searching the site again. Explicit
    // navigation actions (section/top story) keep their kind.
    const kind = exact && rawKind === 'search' ? 'open' : rawKind
    let query = clean(rawStep.query || rawStep.entity, 200)
    // Strip a leading article the model kept ("the ente" -> "ente"),
    // but never invent or extend the entity.
    query = query.replace(/^(?:the|a|an)\s+/i, '')
    if (query && (isInstructionOnlyQuery(query) || !isGroundedInMessage(query, message))) {
      // The entity the exact URL itself carries is grounded by
      // construction; it rescues a model query the host cannot ground.
      query = exact?.query || ''
    }
    if (!query && exact?.query) query = exact.query
    if (kind === 'search') {
      if (!query || isInstructionOnlyQuery(query)) return null
      if (query.toLowerCase() === site.topic) return null
      if (!isGroundedInMessage(query, message)) return null
    }
    const section = clean(rawStep.section, 60)
    if (section && !isGroundedInMessage(section, message)) return null
    const actions = (Array.isArray(rawStep.actions) ? rawStep.actions : [])
      .filter((action) => BROWSER_DECOMPOSITION_SCHEMA.properties.steps.items.properties.actions.items.enum.includes(action))
    const step = {
      topic: exact?.topic || site.topic,
      ...((exact?.url || site.url) ? { url: exact?.url || site.url } : {}),
      ...(exact ? { exactUrl: true } : {}),
      kind,
      ...(query ? { query, entity: query } : {}),
      ...(section ? { section } : {}),
      selection: ['first_result', 'exact_match', 'most_relevant', 'top_story', 'none']
        .includes(rawStep.selection) ? rawStep.selection : 'most_relevant',
      actions: [...new Set(actions)],
      fields: normalizeFields(rawStep.requestedFields, messageWithoutUrls),
      outputFormat: ['normal', 'titles_only', 'titles_and_urls', 'exact_titles']
        .includes(rawStep.outputFormat) ? rawStep.outputFormat : 'normal',
      ...(Number.isInteger(rawStep.count) && rawStep.count >= 1 && rawStep.count <= 20
        ? { count: rawStep.count } : {}),
    }
    step.goal = stepGoal(step, constraints)
    steps.push(step)
  }
  // An exact URL no proposed step matched is still an explicit
  // destination the user asked for: insert it as its own step (in
  // message order) instead of silently dropping it behind another
  // site's homepage/search.
  for (const exact of exactUrls) {
    if (assignedExact.has(exact.url) || steps.length >= 6) continue
    const step = {
      topic: exact.topic,
      url: exact.url,
      exactUrl: true,
      kind: 'open',
      ...(exact.query ? { query: exact.query, entity: exact.query } : {}),
      selection: 'none',
      actions: [],
      fields: normalizeFields([], messageWithoutUrls),
      outputFormat: 'normal',
    }
    step.goal = stepGoal(step, constraints)
    const lowerMessage = String(message || '').toLowerCase()
    const insertAt = steps.findIndex((existing) => {
      const mention = lowerMessage.indexOf(String(existing.topic || '').toLowerCase())
      return mention > exact.index
    })
    if (insertAt === -1) steps.push(step)
    else steps.splice(insertAt, 0, step)
    assignedExact.add(exact.url)
  }
  const ledger = createGoalLedger({
    goal: clean(message, 1000),
    source: 'browser-decomposition',
    constraints,
    successCriteria: steps.flatMap((step) => step.fields.map((field) =>
      `${step.topic}: ${field.label} verified from page evidence or explicitly not shown`)),
    subgoals: steps.map((step, index) => ({
      id: `browser-step-${index + 1}`,
      title: `${step.topic}: ${step.query || step.section || step.kind}`,
      state: index === 0 ? 'current' : 'pending',
      action: {
        kind: 'browser',
        toolId: 'biz_browser_browse',
        description: step.goal,
        expectedPostcondition: 'Typed page evidence (structured DOM, final URL/title, bound screenshot) proves every requested field, or the step is honestly partial.',
        groundedArgs: { topic: step.topic, query: step.query || null, section: step.section || null, selection: step.selection, ...(step.url ? { url: step.url } : {}), ...(step.exactUrl ? { exactUrl: true } : {}) },
      },
    })),
  })
  return {
    action: 'task',
    topic: steps[0].topic,
    ...(steps[0].url ? { url: steps[0].url } : {}),
    ...(steps[0].exactUrl ? { exactUrl: true } : {}),
    goal: `Complete ${steps.length} browser step${steps.length === 1 ? '' : 's'} in order (${steps.map((step) => step.topic).join(' → ')}), showing each page live, and report every requested field with page evidence.${constraints.length ? ` Constraints: ${constraints.join('; ')}.` : ''}`.slice(0, 500),
    steps,
    constraints,
    decomposition: 'semantic',
    goalLedger: ledger,
  }
}

export function parseDecompositionText(text, message) {
  const raw = String(text || '').trim()
  const json = raw.startsWith('{') ? raw : /\{[\s\S]*\}/.exec(raw)?.[0]
  if (!json) return null
  try {
    return validateDecomposition(JSON.parse(json), message)
  } catch {
    return null
  }
}

/**
 * Ask the provider chain for a decomposition. Any failure returns null
 * so the deterministic road (entity-gated) still runs — the model
 * proposes, it is never a single point of failure.
 */
export async function decomposeBrowserRequest({
  message,
  history = [],
  registry,
  provider,
  invoke,
  userId = null,
  requestId = null,
  database = null,
  signal = null,
} = {}) {
  if (!registry || !provider || typeof invoke !== 'function') return null
  try {
    const completion = await invoke(registry, provider, {
      messages: buildDecompositionMessages(message, history),
      ...(provider.capabilities?.structuredOutput
        ? { jsonSchema: BROWSER_DECOMPOSITION_SCHEMA } : {}),
      maxTokens: 700,
      signal,
    }, { userId, requestId, database, signal })
    if (completion?.provider?.id === 'local-fallback') return null
    return parseDecompositionText(completion?.result?.text, message)
  } catch {
    return null
  }
}

/**
 * Routing gate only: is this worth a semantic decomposition attempt?
 * Entity extraction is the model's job; this merely avoids spending a
 * model call on coding/drafting/scheduling/MCP work. A deterministic
 * intent, an explicit browser marker, a named known site/domain, or a
 * browse/search/open verb aimed at a site all qualify.
 */
export function looksLikeBrowserTask(message, deterministicIntent = null) {
  if (deterministicIntent) return true
  // An email recipient's domain is not a website to browse:
  // owner@gmail.com must not make a report/email job "browser-shaped"
  // merely because gmail is a known site name.
  const text = clean(message, 4000).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ')
  if (!text.trim()) return false
  // Normal question/lesson about a named app/site is conversation,
  // never browsing merely because the name is a known site.
  if (classifyConversation(text).route === 'direct') return false
  if (/\b(?:my\s+(?:laptop|computer|pc|desktop|phone|files?|documents?)|local\s+(?:file|folder|app))\b/i.test(text)) return false
  if (/\b(?:biz\s+computer|your\s+browser|the\s+browser|browser\s+only|in\s+the\s+browser)\b/i.test(text)) return true
  // Drafting/posting/scheduling/coding about a site is not browsing it.
  if (/\b(?:draft|write|create|compose|schedule|publish|post|generate|code|build|implement)\b/i.test(text) &&
      !/\b(?:browse|search|open|visit|check|look\s+(?:up|at))\b/i.test(text)) return false
  const lower = ` ${text.toLowerCase()} `
  for (const name of KNOWN_SITES.keys()) {
    if (name.length >= 3 && (lower.includes(` ${name} `) || lower.includes(` ${name},`) || lower.includes(` ${name}.`))) return true
  }
  if (/\bhttps?:\/\/[^\s]+/i.test(text)) return true
  if (/\b(?:browse|search|open|visit|check|look\s+(?:up|at|for))\b[^.]{0,80}\b(?:site|website|page|online|web|internet|shop|store|channel|repository|repo|headlines?|story)\b/i.test(text)) return true
  if (/\b(?:compare|cheapest|how\s+much)\b[^.]{0,100}\b(?:price|prices|shop|store|site)\b/i.test(text)) return true
  return false
}
