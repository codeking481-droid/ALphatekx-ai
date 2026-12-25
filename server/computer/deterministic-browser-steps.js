// Deterministic multi-site browser steps.
//
// Guest passed the exact hard prompt while signed-in Biz looped and
// guessed URLs. The parity differences were signed-in-only saved
// recipes, a reused profile, and model-planner freedom. Multi-site
// read-only steps therefore run search-first deterministic roads in
// the same live Chrome for BOTH lanes: no recipe replay, no guessed
// owner/repo/channel URL, and no claim without page evidence.
import { splitInstructionClause, hasExactDescriptor } from './query-clause.js'
import { requestedReportFields, requestedCountBefore } from './browser-report.js'
import { broadenWebSearchQueries, mergeWebSearchResults, parseWebSearchOutputRequest } from './web-search-recovery.js'
import { canonicalSiteTopic, extractExactUrls } from './site-resolution.js'
import { fetchYouTubeFallback } from './site-fallbacks.js'
import { EXTRACT_VISIBLE_HEADINGS_SOURCE } from './visible-heading.js'
import { abortableDelay, gateTakeover, isCancellationError, raceCancellation, registerTakeoverPage, takeoverHappenedSince, takeoverSnapshot, throwIfStopped, waitWhileTakeover } from './cancellation.js'

const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
const norm = (v) => clean(v).toLowerCase().replace(/[^a-z0-9]+/g, '')
// Defence in depth: even if a caller hands us a polluted goal, the
// search term stops before reporting/scope instructions. Same shared
// fountain as browser-intent (query-clause.js) — no lane-local copy.
export function stripInstructionClauses(value) {
  return splitInstructionClause(value, (v) => clean(v).replace(/^[.!?]+|[.!?]+$/g, '').trim()).query
}

// General single-site navigation decomposition (Task 9 fountain):
// ordered banner-recovery / scroll / section-click actions extracted
// from the goal itself, each verified against page evidence in an
// evidence-completion loop. Search-topic steps keep their proven
// roads unless the goal is explicitly banner+section navigation.
export function requestedEdition(step) {
  const hay = `${step?.topic || ''} ${step?.goal || ''} ${step?.url || ''}`.toLowerCase()
  const m = /\b(international|uk|us|australia|europe)\s+edition\b/.exec(hay)
    || /guardian\s+(international|uk|us|australia|europe)\b/.exec(hay)
    || /theguardian\.com\/(international|uk|us|au|europe)(?:\/|\b)/.exec(hay)
  if (!m) return ''
  return m[1] === 'au' ? 'australia' : m[1]
}
export function parseNavigationStep(step) {
  const topic = step?.exactUrl && step?.url
    ? (extractExactUrls(step.url)[0]?.topic || canonicalSiteTopic(step?.topic))
    : canonicalSiteTopic(step?.topic)
  const goal = clean(step?.goal)
  if (!goal) return null
  const actions = []
  // Structured contract first: semantic decomposition actions/section
  // are data, never re-derived from paraphrase wording.
  const structured = Array.isArray(step?.actions) ? step.actions : []
  structured.forEach((kind, index) => {
    if (kind === 'dismiss_banner') actions.push({ kind: 'banner', index })
    if (kind === 'scroll_down') actions.push({ kind: 'scroll', direction: 'down', index })
    if (kind === 'scroll_up') actions.push({ kind: 'scroll', direction: 'up', index })
    if (kind === 'open_top_story') actions.push({ kind: 'story', index: 100 + index })
  })
  if (step?.section && (structured.includes('open_section') || step?.kind === 'navigate')) {
    actions.push({ kind: 'click', label: clean(step.section), index: 50 })
  }
  if (step?.selection === 'top_story' && !actions.some((a) => a.kind === 'story')) {
    actions.push({ kind: 'story', index: 101 })
  }
  const banner = /\b(?:dismiss|close|reject|decline|recover(?:\s+from)?)\b[^.;]{0,80}\b(?:banners?|popups?|pop-ups?|cookies?|consent)\b|\b(?:banners?|popups?|pop-ups?|cookies?|consent)\b[^.;]{0,80}\b(?:dismiss|close|reject|decline|recover)\b|\bif\s+(?:a\s+)?(?:cookie\s+)?(?:banner|popup|pop-up)\s+(?:appears|shows)\b/i.exec(goal)
  if (banner) actions.push({ kind: 'banner', index: banner.index })
  for (const match of goal.matchAll(/\bscroll\s+(down|up)\b/gi)) {
    actions.push({ kind: 'scroll', direction: match[1].toLowerCase(), index: match.index })
  }
  // Bare "scroll," / "scroll and …" is a scroll-down instruction.
  if (!actions.some((a) => a.kind === 'scroll')) {
    const bareScroll = /\bscroll\b(?!\s+(?:to|up|down)\b)/i.exec(goal)
    if (bareScroll) actions.push({ kind: 'scroll', direction: 'down', index: bareScroll.index })
  }
  const scrollTo = /\bscroll\s+to\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})(?:\s+section)?\b/.exec(goal)
  if (scrollTo && !/^(?:economy|top|bottom)$/i.test(scrollTo[1])) {
    actions.push({ kind: 'scroll', direction: 'down', index: scrollTo.index })
  }
  for (const match of goal.matchAll(/\b(?:click|tap|select)\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})(?:\s+(?:section|link|tab|category|page))?\b/g)) {
    const label = clean(match[1])
    if (/^(?:reject|decline|close|dismiss|accept|agree|allow|subscribe|sign|log|buy|submit|first|result|channel|video|videos|popular|home|search|menu|international|uk|us|australia|europe|edition)$/i.test(label)) continue
    if (!actions.some((a) => a.kind === 'click' && norm(a.label) === norm(label))) {
      actions.push({ kind: 'click', label, index: match.index })
    }
  }
  // "open/go to the World section" form (not "open BBC" itself).
  const sectionOpen = /\b(?:open|go\s+to|visit)\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})\s+(?:section|page|category)\b/.exec(goal)
    || /\bthen\s+(?:its\s+|the\s+)?([A-Z][A-Za-z&'-]{1,30})\s+section\b/.exec(goal)
    || /\b([A-Z][A-Za-z&'-]{1,30})\s+section\b/.exec(goal)
  if (sectionOpen && norm(sectionOpen[1]) !== norm(topic) &&
      !actions.some((a) => a.kind === 'click' && norm(a.label) === norm(sectionOpen[1]))) {
    actions.push({ kind: 'click', label: clean(sectionOpen[1]), index: sectionOpen.index })
  }
  // Shorthand sequence grammar: "Go Guardian International dismiss
  // banners World top story report …" — a capitalised label directly
  // before the top-story phrase IS the section to open, even with no
  // verb/comma/"section" word. Same for a label right after the
  // banner clause ("dismiss banners World …"). Without this the
  // plan stayed on the front page and invented a headline from it.
  const shorthandSection = /\b([A-Z][A-Za-z&'-]{1,30})\s+(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/.exec(goal)
    || /\b(?:dismiss|close|reject|decline|recover)\s+(?:any\s+|the\s+)?(?:banners?|popups?|pop-ups?|cookies?|consent)\s+([A-Z][A-Za-z&'-]{1,30})\b/.exec(goal)
  if (shorthandSection) {
    const label = clean(shorthandSection[1])
    if (norm(label) !== norm(topic) && !topic.split(/\s+/).some((word) => norm(word) === norm(label)) &&
        !/^(?:top|first|main|latest|story|headline|article|banner|page|result|channel|video|home|search|menu|report|international|uk|us|australia|europe|edition|guardian|bbc)$/i.test(label) &&
        !actions.some((a) => a.kind === 'click' && norm(a.label) === norm(label))) {
      actions.push({ kind: 'click', label, index: shorthandSection.index })
    }
  }
  // "open World and a top story" / "open Sport, then …": opening a
  // capitalised section label (not the site itself) is a click.
  for (const match of goal.matchAll(/\b(?:open|go(?:\s+to)?|visit)\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})(?=\s*(?:,|\s+and\b|\s+then\b|\.|$))/g)) {
    const label = clean(match[1])
    if (norm(label) === norm(topic) || topic.split(/\s+/).some((word) => norm(word) === norm(label))) continue
    if (/^(?:top|first|main|latest|story|headline|article|banner|page|result|channel|video|home|search|menu)$/i.test(label)) continue
    if (!actions.some((a) => a.kind === 'click' && norm(a.label) === norm(label))) {
      actions.push({ kind: 'click', label, index: match.index })
    }
  }
  // "open a top story" / "… and a top story" after a section.
  // Report-only index headline: "tell me the top headline you can
  // see" reads the index page itself — never click into the article.
  // Opening needs an explicit open/click verb or article fields
  // (link/summary/byline/story URL).
  const explicitStoryOpen = /\b(?:open|click|tap)\b[^.;,]{0,40}\b(?:top|first|main|latest|lead(?:ing)?)[-\s]+(?:story|headline|article)\b/i.test(goal)
  // Exact index URL + "tell me the top headline" stays on the index
  // even if a planner adds selection/actions or asks for its link:
  // the link is read from the index, the article is never opened.
  const indexHeadlineOnly = Boolean(step?.exactUrl && step?.url) &&
    /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.test(goal) && !explicitStoryOpen
  const headlineOnly = indexHeadlineOnly || (/\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.test(goal) &&
    !explicitStoryOpen &&
    !/(?:\b(?:summary|story\s+url|article\s+url|standfirst|byline)\b|\+\s*link\b|\band\s+(?:its\s+)?link\b)/i.test(goal) &&
    step?.selection !== 'top_story' && !structured.includes('open_top_story'))
  const storyOpen = headlineOnly ? null : /\b(?:open|click|identify)\b[^.;,]{0,40}\b(?:top|first|main|latest|lead(?:ing)?)[-\s]+(?:top[-\s]+)?(?:story|headline|article)\b/i.exec(goal)
    || /\bclick\s+(?:the\s+)?(?:first\s+)?(?:top-story\s+)?headline\b/i.exec(goal)
    || /\bopen\s+(?:a\s+|the\s+|its\s+|their\s+)?(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.exec(goal) ||
    (actions.some((a) => a.kind === 'click')
      ? /\band\s+(?:open\s+)?(?:a\s+|the\s+|its\s+|their\s+)?(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.exec(goal)
        // Site-first shorthand lists the deliverable without a verb:
        // "World section, top story, headline, summary, URL". A bare
        // "report the top story" stays report-only (Task9 BBC form);
        // summary/story-URL fields imply opening the article.
        || (/\b(?:summary|story\s+url|article\s+url|standfirst|byline)\b/i.test(goal) ||
            // Shorthand "… World top story report …": the top-story
            // phrase sits in the action sequence before "report",
            // so it is an opening instruction, not report-only.
            /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\s+(?:report|tell|state|give|list)\b/i.test(goal)
          ? /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.exec(goal)
          : null)
      : null)
  if (storyOpen) actions.push({ kind: 'story', index: Math.max(storyOpen.index, 90) })
  // News shorthand report ("guardian top headline rn + link") is
  // still top-story work: dismiss fundraiser/banner, open the lead
  // story, bind text to its headline frame. Generic page summary
  // claimed a headline the fundraiser screenshot did not show.
  if (headlineOnly) {
    for (let i = actions.length - 1; i >= 0; i -= 1) if (actions[i].kind === 'story') actions.splice(i, 1)
  }
  if (headlineOnly && !actions.some((a) => a.kind === 'headline')) {
    if (!actions.some((a) => a.kind === 'banner')) actions.push({ kind: 'banner', index: 0 })
    actions.push({ kind: 'headline', index: 90 })
  }
  if (!headlineOnly && !actions.some((a) => a.kind === 'story') &&
      /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/i.test(goal) &&
      !['youtube','wikipedia','github','mdn','jumia','konga','amazon','ebay','aliexpress','temu','shein','web','bing','google','duckduckgo','brave','yahoo','ecosia','mojeek','startpage'].includes(topic)) {
    if (!actions.some((a) => a.kind === 'banner')) actions.push({ kind: 'banner', index: 0 })
    actions.push({ kind: 'story', index: 90 })
  }
  actions.sort((a, b) => a.index - b.index)
  const edition = requestedEdition(step)
  if (edition) actions.unshift({ kind: 'edition', edition, index: -1 })
  const fields = Array.isArray(step?.fields) && step.fields.length
    ? step.fields : requestedReportFields(goal)
  const searchTopics = ['youtube', 'wikipedia', 'github', 'mdn', 'jumia', 'konga', 'amazon', 'ebay', 'aliexpress', 'temu', 'shein', 'web', 'bing', 'google', 'duckduckgo', 'brave', 'yahoo', 'ecosia', 'mojeek', 'startpage']
  const explicitNav = actions.some((a) => a.kind === 'banner') && actions.some((a) => a.kind === 'click')
  if (actions.length < 2 && !(actions.length === 1 && fields.length >= 2) && !(structured.length && step?.kind === 'navigate')) return null
  if (searchTopics.includes(topic) && !explicitNav) return null
  return { topic, goal, url: step?.url || null, actions, fields, navigation: true, requestedEdition: edition }
}

const WEB_ENGINES = {
  bing: { label: 'Bing', host: /(^|\.)bing\.com$/i, url: (q) => `https://www.bing.com/search?q=${q}` },
  duckduckgo: { label: 'DuckDuckGo', host: /(^|\.)duckduckgo\.com$/i, url: (q) => `https://html.duckduckgo.com/html/?q=${q}` },
  'duckduckgo-lite': { label: 'DuckDuckGo Lite', host: /(^|\.)duckduckgo\.com$/i, url: (q) => `https://lite.duckduckgo.com/lite/?q=${q}` },
  brave: { label: 'Brave Search', host: /(^|\.)search\.brave\.com$/i, url: (q) => `https://search.brave.com/search?q=${q}` },
  google: { label: 'Google', host: /(^|\.)google\.[a-z.]+$/i, url: (q) => `https://www.google.com/search?q=${q}` },
  yahoo: { label: 'Yahoo Search', host: /(^|\.)search\.yahoo\.com$/i, url: (q) => `https://search.yahoo.com/search?p=${q}` },
  ecosia: { label: 'Ecosia', host: /(^|\.)ecosia\.org$/i, url: (q) => `https://www.ecosia.org/search?q=${q}` },
  mojeek: { label: 'Mojeek', host: /(^|\.)mojeek\.com$/i, url: (q) => `https://www.mojeek.com/search?q=${q}` },
  startpage: { label: 'Startpage', host: /(^|\.)startpage\.com$/i, url: (q) => `https://www.startpage.com/sp/search?query=${q}` },
}
const WEB_TOPIC_ENGINES = {
  web: 'bing', search: 'bing', bing: 'bing', google: 'google',
  duckduckgo: 'duckduckgo', ddg: 'duckduckgo', 'duckduckgo-lite': 'duckduckgo-lite',
  'ddg-lite': 'duckduckgo-lite', brave: 'brave',
  yahoo: 'yahoo', ecosia: 'ecosia', mojeek: 'mojeek', startpage: 'startpage',
}
function webEngineFromUrl(value) {
  try {
    const url = new URL(value)
    if (!/\/(?:search|html|lite|sp\/search)/i.test(url.pathname)) return null
    return Object.entries(WEB_ENGINES).find(([, engine]) => engine.host.test(url.hostname))?.[0] || null
  } catch { return null }
}
function webSearchTerm(goal, stepUrl) {
  let raw = ''
  const patterns = [
    /\bsearch\s+(?:the\s+)?(?:web|internet|online)\s+(?:for\s+)?(.+)$/i,
    /\bsearch\s+(?:on\s+)?(?:bing|google|duckduckgo(?:\s+lite)?|ddg(?:\s+lite)?|brave|yahoo|ecosia|mojeek|startpage)\s+(?:for\s+)?(.+)$/i,
    /\b(?:bing|google|duckduckgo(?:\s+lite)?|ddg(?:\s+lite)?|brave|yahoo|ecosia|mojeek|startpage)\s+search\s+(?:for\s+)?(.+)$/i,
    /\bsearch\s+(?:for\s+)?(.+)$/i,
  ]
  for (const pattern of patterns) {
    raw = pattern.exec(goal)?.[1] || ''
    if (raw) break
  }
  if (!raw && stepUrl) {
    try {
      const url = new URL(stepUrl)
      raw = url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('p') || ''
    } catch {}
  }
  const term = stripInstructionClauses(raw)
    .replace(/^(?:the\s+)?(?:web|internet|online)\s+(?:for\s+)?/i, '')
    .replace(/[;,.]?\s*(?:(?:give|list|show|report|return)\s+(?:me\s+)?)?(?:the\s+)?(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b.*$/i, '')
    .replace(/[;,.]?\s*(?:(?:give|list|show|report|return)\s+(?:me\s+)?)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:result\s+)?(?:titles?|results?)\b.*$/i, '')
    .replace(/\s+(?:titles?\s+only|only\s+titles?|results?\s+only)$/i, '')
    .replace(/[;,.]?\s*(?:exact\s+)?(?:titles?|urls?|links?)(?:\s+and\s+(?:titles?|urls?|links?))?\s*$/i, '')
    .replace(/^(?:for|about)\s+/i, '')
    .trim()
  // "the exact word X" -> quoted "X": descriptor never reaches the
  // engine, and exact inclusion replaces near-spelling relevance.
  if (term && hasExactDescriptor(clean(raw)) && !/^["“].*["”]$/.test(term)) {
    return `"${term.replace(/^["“]|["”]$/g, '')}"`
  }
  return term
}
// Structured query/entity can carry the same polluted descriptor a
// planner copied from the prompt; normalise it through the same road.
function structuredWebTerm(value) {
  const raw = clean(value)
  if (!raw) return ''
  return webSearchTerm(`search the web for ${raw}`, null) || raw
}


/**
 * Exact-URL step plan. A user-supplied address is the destination:
 * navigate it literally (path/query/hash preserved) and read that
 * page. Read/report goals run deterministically here; interaction
 * goals (click/type/fill/open a result/scroll) return null so the
 * agent loop starts ON the exact page — they must never fall through
 * to a site search that abandons the supplied address.
 */
export function parseExactUrlStep(step) {
  if (!step?.exactUrl || typeof step.url !== 'string') return null
  const exact = extractExactUrls(step.url)[0]
  if (!exact || exact.url !== step.url) {
    // Still honour an explicit https URL the extractor normalised
    // differently (trailing slash etc.) as long as it parses.
    try {
      const parsed = new URL(step.url)
      if (parsed.protocol !== 'https:') return null
    } catch { return null }
  }
  const url = exact?.url || step.url
  const topic = exact?.topic || canonicalSiteTopic(step.topic) || clean(step.topic)
  const goal = clean(step.goal)
  // Search-engine results URLs keep the proven web-search road
  // (term + engine preserved there); exact-page reading would only
  // list raw engine links.
  if (webEngineFromUrl(url)) return null
  const instruction = goal
    .replace(/open the exact URL\s+\S+\s+and stay on that page[^;]*;?/i, '')
    .replace(/open the exact URL supplied for this step and stay on that page[^;]*;?/i, '')
    .split(url).join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  const actions = Array.isArray(step.actions) ? step.actions : []
  const wantsYouTubeChannel = topic === 'youtube' &&
    (actions.includes('open_channel') ||
      /\b(?:open\s+(?:the\s+)?(?:exact\s+)?(?:matching\s+)?channel|subscriber|latest\s+(?:videos?|titles?)|most\s+viewed|popular\s+videos?)\b/i.test(instruction))
  const wantsWikiSection = topic === 'wikipedia' &&
    Boolean(clean(step.section) || /\bscroll\s+to\b|\bsection\b/i.test(instruction) ||
      (() => { try { return Boolean(new URL(url).hash) } catch { return false } })())
  const interaction =
    actions.some((action) => ['open_top_story', 'open_result'].includes(action)) ||
    (actions.includes('open_section') && !wantsWikiSection) ||
    (actions.includes('open_channel') && !wantsYouTubeChannel) ||
    /\b(?:click|tap|press|type|fill|submit|select|choose|log\s*in|sign\s*in|buy|add\s+to\s+cart|checkout|upload)\b/i.test(instruction) ||
    /\bscroll\s+(?:down|up)\b/i.test(instruction) ||
    /\b(?:open|go\s+to|visit)\s+(?:the\s+)?(?:first|top|most\s+relevant|matching)?\s*(?:result|video|article|story|headline|link|button|tab|page)\b/i.test(instruction) ||
    (/\bopen\s+(?:the\s+)?(?:exact\s+)?(?:matching\s+)?channel\b/i.test(instruction) && !wantsYouTubeChannel) ||
    /\bsearch\s+(?:for\s+)?(?!results?\b)/i.test(instruction.replace(/search results only/gi, ''))
  if (interaction) return null
  let section = clean(step.section)
  if (!section) {
    section = clean(/\bscroll\s+to\s+(?:the\s+)?([A-Za-z][A-Za-z -]{1,40}?)(?:\s+section)?(?:,| and\b| tell\b|;|$)/i.exec(instruction)?.[1])
  }
  if (!section && topic === 'wikipedia') {
    try {
      const hash = decodeURIComponent(new URL(url).hash.replace(/^#/, '')).replace(/_/g, ' ')
      if (hash && /\b(?:section|fact|scroll)\b/i.test(instruction)) section = hash
    } catch { /* no hash section */ }
  }
  return {
    topic,
    term: clean(step.query || step.entity) || exact?.query || '',
    section,
    goal,
    url,
    exactUrl: true,
    selection: step.selection || 'none',
    actions,
    fields: Array.isArray(step.fields) ? step.fields : [],
    outputFormat: step.outputFormat || 'normal',
    ...(step.count ? { count: step.count } : {}),
  }
}

export function parseDeterministicStep(step) {
  if (step?.currentUiFact) {
    return { topic: 'official-ui', term: step.currentUiFact.query, goal: clean(step.goal), currentUiFact: step.currentUiFact }
  }
  const navigation = parseNavigationStep(step)
  if (navigation) return navigation
  if (step?.exactUrl && !webEngineFromUrl(step.url)) {
    // Exact destination: deterministic read here, or null for the
    // agent loop starting on that page. Never a fresh site search.
    // (Search-engine results URLs keep the web road below, which
    // preserves their term and engine.)
    return parseExactUrlStep(step)
  }
  const goal = clean(step?.goal)
  const topic = canonicalSiteTopic(step?.topic) ||
    (/\byoutube\b|\bfirst channel\b/i.test(goal) ? 'youtube' : '')
  const urlEngine = webEngineFromUrl(step?.url)
  const goalEngine = /\b(?:duckduckgo|ddg)\s+lite\b/i.test(goal) ? 'duckduckgo-lite'
    : /\bduckduckgo\b/i.test(goal) ? 'duckduckgo'
    : /\bbing\b/i.test(goal) ? 'bing'
    : /\bbrave\b/i.test(goal) ? 'brave' : null
  const webEngine = (topic === 'web' && goalEngine) ? goalEngine : WEB_TOPIC_ENGINES[topic] || urlEngine || goalEngine
  if (webEngine && (topic === 'web' || WEB_TOPIC_ENGINES[topic] || urlEngine)) {
    const term = structuredWebTerm(step?.query || step?.entity) || webSearchTerm(goal, step?.url)
    if (!term) return null
    const output = parseWebSearchOutputRequest(goal)
    const requestedCount = output.requestedCount
    return {
      topic: 'web', term, goal, engine: webEngine, engineExplicit: Boolean(goalEngine || urlEngine || (topic !== 'web' && WEB_TOPIC_ENGINES[topic])),
      titlesOnly: output.titlesOnly || (!output.includeUrls && /\bresult titles visible\b[^.]*\btitles only\b/i.test(goal)),
      includeUrls: output.includeUrls,
      includeSnippets: output.includeSnippets,
      exactTitles: output.exactTitles,
      requestedCount,
      maxResults: requestedCount || 8,
    }
  }
  // Dotted terms are terms, not domains/sentences: Array.prototype.map
  // must survive whole (splitting on '.' searched "Array" and failed).
  const search = /\bsearch\s+(?:for\s+)?(.+)$/i.exec(goal)?.[1]
  // "type alphatekx into the search box" names the exact term even
  // with no "search" verb — without this the exact EX-48 prompt
  // returned null and fell to the agent loop (search-only/refuse).
  const typed = /\b(?:type|enter|fill(?:\s+in)?)\s+["“']?(.+?)["”']?\s+(?:into|in)\s+(?:the\s+)?.{0,30}?\bsearch\s*(?:box|bar|field)\b/i.exec(goal)?.[1]
  let term = stripInstructionClauses(typed) ||
    stripInstructionClauses(clean(step?.query || step?.entity)) ||
    stripInstructionClauses(search).replace(/^(?:the\s+)/i, '')
  if (!term && topic === 'mdn') {
    // "Open MDN page for Array.prototype.map, tell syntax" has no
    // "search" verb; the dotted API name anywhere is the term.
    term = /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(goal)?.[0]?.replace(/\(\)$/,'')
      || stripInstructionClauses(/\b(?:mdn|documentation|docs?)\s+(?:page\s+)?(?:for|on|about)\s+(.+)$/i.exec(goal)?.[1] || '')
  }
  if (!term && topic === 'github') {
    term = stripInstructionClauses(/\bgithub\s+(?:repository|repo)?\s*(?:for\s+)?(.+)$/i.exec(goal)?.[1] || '')
      .replace(/\s+(?:repository|repo)$/i,'')
  }
  if (topic === 'mdn') {
    const dotted = /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(term)?.[0]
    if (dotted) term = dotted.replace(/\(\)$/,'')
    else if (/^(?:javascript\s+|js\s+)?array\s+map(?:\(\))?$/i.test(term) || /\b(?:callbackFn|thisArg)\b/.test(goal)) term = 'Array.prototype.map'
    else if (/^(?:javascript\s+|js\s+)?Map(?:\s+(?:object|constructor|class))?(?:\(\))?$/.test(term)) term = 'Map'
    else if (/^map(?:\(\))?$/i.test(term)) term = 'Array.prototype.map'
    else term = term.replace(/\s+(?:syntax|documentation|docs?)$/i,'')
  }
  if (['jumia','konga','amazon','ebay','aliexpress','temu','shein'].includes(topic)) {
    term = term.replace(/\s+(?:prices?|cost)$/i,'')
  }
  const topics = ['youtube','wikipedia','github','mdn','jumia','konga','amazon','ebay','aliexpress','temu','shein']
  if (!term || !topics.includes(topic)) return null
  const section = clean(step?.section) ||
    /\bscroll\s+to\s+(?:the\s+)?([A-Za-z][A-Za-z -]{1,40}?)(?:\s+section)?(?:,| and\b| tell\b|$)/i.exec(goal)?.[1]
  return {
    topic, term, section: clean(section), goal,
    selection: step?.selection || (/\bfirst\s+(?:listed|result|repository|repo)\b/i.test(goal) ? 'first_result' : 'most_relevant'),
    actions: Array.isArray(step?.actions) ? step.actions : [],
    fields: Array.isArray(step?.fields) ? step.fields : [],
    outputFormat: step?.outputFormat || 'normal',
    ...(step?.count ? { count: step.count } : {}),
  }
}

export function deterministicSearchUrl(plan) {
  const q = encodeURIComponent(plan.term)
  if (plan.topic === 'web') return WEB_ENGINES[plan.engine || 'bing'].url(q)
  if (plan.topic === 'youtube') return `https://www.youtube.com/results?search_query=${q}`
  if (plan.topic === 'wikipedia') return `https://en.wikipedia.org/w/index.php?search=${q}&title=Special%3ASearch&fulltext=1`
  if (plan.topic === 'mdn') return `https://developer.mozilla.org/en-US/search?q=${q}`
  if (plan.topic === 'jumia') return `https://www.jumia.com.ng/catalog/?q=${q}`
  if (plan.topic === 'konga') return `https://www.konga.com/search?search=${q}`
  if (plan.topic === 'amazon') return `https://www.amazon.com/s?k=${q}`
  if (plan.topic === 'ebay') return `https://www.ebay.com/sch/i.html?_nkw=${q}`
  if (plan.topic === 'aliexpress') return `https://www.aliexpress.com/wholesale?SearchText=${q}`
  if (plan.topic === 'temu') return `https://www.temu.com/search_result.html?search_key=${q}`
  if (plan.topic === 'shein') return `https://www.shein.com/pdsearch/${q}/`
  return `https://github.com/search?q=${q}&type=repositories`
}

export function webSearchEngineUrls(plan, term = plan.term) {
  // Exact quoted terms: DuckDuckGo Lite is a light static page and
  // returns organic cards far faster than Bing's heavy JS page on the
  // 1-CPU VM. Exact-term filtering/evidence rules are unchanged, and
  // Bing remains the next road. An explicitly named engine still wins.
  const exactQuoted = /^"[^"]+"$/.test(String(term || '').trim())
  const order = exactQuoted && !plan.engineExplicit
    ? ['duckduckgo-lite', 'bing', 'duckduckgo', 'brave', 'mojeek']
    : [plan.engine || 'bing', 'bing', 'duckduckgo', 'duckduckgo-lite', 'brave', 'mojeek']
  return [...new Set(order)].map((engine) => ({
    engine, label: WEB_ENGINES[engine].label, term,
    url: WEB_ENGINES[engine].url(encodeURIComponent(term)),
  }))
}

// Count-recovery road order: exact query on the chosen engine, then
// the broadened query (quotes/operators removed) on that engine,
// then broadened on other engines, then exact elsewhere. Results
// merge across roads until the requested count is met.
export function webSearchRecoveryRoads(plan) {
  const variants = broadenWebSearchQueries(plan.term)
  const engines = webSearchEngineUrls(plan)
  const [primary, ...others] = engines
  const road = (engine, term) => ({
    engine: engine.engine, label: engine.label, term,
    url: WEB_ENGINES[engine.engine].url(encodeURIComponent(term)),
  })
  const roads = [road(primary, variants[0])]
  for (const term of variants.slice(1)) roads.push(road(primary, term))
  for (const term of variants.slice(1)) for (const engine of others) roads.push(road(engine, term))
  for (const engine of others) roads.push(road(engine, variants[0]))
  const seen = new Set()
  return roads.filter((r) => {
    const key = `${r.engine}|${r.term.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// One evaluate callback, switched by kind, so unit tests can fake it.
const extractGateContext = new WeakMap()
export function setExtractGateContext(page, context) {
  if (page && context) extractGateContext.set(page, context)
}
const MUTATING_EXTRACTS = new Set(['clickLink', 'dismissBanner', 'scroll', 'clickPopular', 'clickLatest', 'bindScreenshot', 'applySearchQuery', 'applyPriceFilter', 'selectEdition'])
async function extract(page, kind, arg = {}) {
  const gate = extractGateContext.get(page)
  if (gate?.control) {
    await waitWhileTakeover({ page, control: gate.control, signal: gate.signal, onProgress: gate.onProgress })
    throwIfStopped(gate.signal, gate.control)
  }
  const snapshot = takeoverSnapshot(gate?.control)
  const result = await page.evaluate(({ kind: k, arg: a, extractSource }) => {
    const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim()
    // Subscriber count in every live header shape: "531M subscribers",
    // aria "531 million subscribers", metadata row "@MrBeast 531M 1K"
    // (second number = videos) or "@handle • 531M • 992 videos".
    // Mirrors subscriberEvidence() on the Node side; header-bound
    // callers only, never whole-page text.
    const subsFrom = (value) => {
      const v = String(value || '')
      const explicit = /\d[\d.,]*\s*[KMB]?\s+subscribers/i.exec(v)?.[0]
      if (explicit) return explicit.replace(/\s+/g, ' ')
      const longForm = /(\d[\d.,]*)\s*(thousand|million|billion)\s+subscribers/i.exec(v)
      if (longForm) return `${longForm[1]}${{ thousand: 'K', million: 'M', billion: 'B' }[longForm[2].toLowerCase()]} subscribers`
      const metadata = /@[\w.-]+\s*[•·]?\s*(\d[\d.,]*\s*[KMB])\s*[•·]?\s*[\d.,]+\s*[KMB]?\s*(?:videos)?\b/i.exec(v)
        || /@[\w.-]+\s*[•·]\s*(\d[\d.,]*\s*[KMB]?)\s*[•·]/i.exec(v)
      return metadata ? `${metadata[1].replace(/\s+/g, '')} subscribers` : ''
    }
    const links = [...document.querySelectorAll('a[href]')].map((el) => {
      const card = el.closest('li.b_algo, .b_algo, .result, .result__body, article, li, [data-type="web"], .snippet, .g')
      return { href: el.href, text: text(el), aria: el.getAttribute('aria-label') || '',
        snippet: text(card?.querySelector?.('.b_caption p, .b_snippet, .result__snippet, .snippet-description, p')).slice(0, 500),
        cardText: text(card).slice(0, 800) }
    })
    if (k === 'links') return { title: document.title, url: location.href, links, text: document.body?.innerText || '' }
    if (k === 'page') {
      const meta = document.querySelector('meta[name="description"], meta[property="og:description"]')?.content || ''
      const header = [...document.querySelectorAll('yt-page-header-renderer, #channel-header, ytd-channel-name, #subscriber-count')]
        .map((el) => text(el)).join(' ')
      const aria = [...document.querySelectorAll('[aria-label]')].slice(0, 200)
        .map((el) => el.getAttribute('aria-label')).join(' ')
      const html = document.documentElement?.innerHTML || ''
      const initial = /subscriberCountText[^}]{0,120}/i.exec(html)?.[0] || ''
      return { title: document.title, url: location.href, text: `${header} ${meta} ${aria} ${initial} ${document.body?.innerText || ''}` }
    }

    if (k === 'webSearch') {
      const visible = (el) => { const r=el?.getBoundingClientRect?.(); const st=el?getComputedStyle(el):null; return Boolean(r && r.width>0 && r.height>0 && st.visibility!=='hidden' && st.display!=='none') }
      const navTitle = /^(?:all|web|videos?|images?|news|maps?|shopping|more|search|settings|sign in|log in|privacy|terms|about|advertise|business|how search works|next|previous|related searches|people also ask|featured snippets?)$/i
      const engineHost = /(?:^|\.)(?:bing\.com|google\.[a-z.]+|duckduckgo\.com|search\.brave\.com|search\.yahoo\.com|ecosia\.org|mojeek\.com|startpage\.com)$/i
      const unwrap = (href) => {
        try {
          const u = new URL(href, location.href)
          if (engineHost.test(u.hostname)) {
            const raw = u.searchParams.get('uddg') || u.searchParams.get('u') || u.searchParams.get('url') || u.searchParams.get('q') || ''
            if (raw && u.pathname.startsWith('/ck/')) {
              const payload = raw.startsWith('a1') ? raw.slice(2) : raw
              try { return new URL(atob(payload.replace(/-/g,'+').replace(/_/g,'/'))).href } catch {}
            }
            if (/^https?:\/\//i.test(raw)) return new URL(raw).href
            return ''
          }
          return u.href
        } catch { return '' }
      }
      const cardOf = (a) => a.closest('li.b_algo, .b_algo, .result, .result__body, .dd.algo, .algo, article, li, [data-type="web"], [data-testid="result"], .snippet, .w-gl__result, .g, .tF2Cxc')
      const snippetOf = (a) => {
        const card = cardOf(a)
        const el = card?.querySelector?.('.b_caption p, .b_snippet, .result__snippet, .snippet-description, .snippet-content, .compText, .VwiC3b, p')
        return text(el).slice(0, 500)
      }
      const candidates = []
      const domOrder = new Map([...document.querySelectorAll('a[href]')].map((el, index) => [el, index]))
      const add = (a, titleEl, source) => {
        if (!a || !visible(a)) return
        if (a.closest('header, nav, footer, aside, form, [role="navigation"], .b_scopebar, .b_header, #b_header, #searchform, .searchbox, .related-searches, .b_rs')) return
        const title = text(titleEl || a)
        const href = unwrap(a.href || a.getAttribute('href') || '')
        if (!title || title.length < 3 || title.length > 2000 || navTitle.test(title) || !href) return
        let u; try { u = new URL(href) } catch { return }
        if (!/^https?:$/.test(u.protocol) || u.username || u.password || engineHost.test(u.hostname)) return
        if (/\/(?:videos?|images?|news|maps?|shopping)\/search\b/i.test(u.pathname)) return
        candidates.push({ title, href: u.href, snippet: snippetOf(a), source, domIndex: domOrder.get(a) ?? Number.MAX_SAFE_INTEGER })
      }
      // Engine-native organic cards first: title is the h2/h3 inside
      // the result card, never scope-bar/nav text ("Videos").
      const cardSelectors = [
        '#b_results li.b_algo h2 a[href], li.b_algo h2 a[href], .b_algo h2 a[href]',
        '.result a.result__a[href], a.result__a[href], a.result-link[href]',
        '#search .g a[href] h3, #rso .g a[href] h3, #rso a[href] h3',
        '#web .dd.algo h3 a[href], .dd.algo h3 a[href], #web ol li h3 a[href]',
        '[data-type="web"] h2 a[href], [data-type="web"] a[href] h2, .snippet h2 a[href]',
        '.result h2 a[href], .result h3 a[href], ul.results-standard li h2 a[href]',
        '.w-gl__result h2 a[href], .w-gl__result a[href] h2',
        'main article h2 a[href], main article h3 a[href], main li h2 a[href], main li h3 a[href]',
        '#results h2 a[href], #results h3 a[href], #search h2 a[href], #search h3 a[href]',
      ]
      for (const selector of cardSelectors) {
        for (const el of document.querySelectorAll(selector)) {
          const a = el.tagName === 'A' ? el : el.closest('a[href]')
          add(a, el.tagName === 'A' ? (el.querySelector('h2,h3') || el) : el, selector)
        }
        if (candidates.length >= 10) break
      }
      // Selector groups discover cards; DOM position decides order.
      candidates.sort((a, b) => a.domIndex - b.domIndex)
      const seen = new Set(); const results = []
      for (const item of candidates) {
        const key = `${item.title.toLowerCase().replace(/[^a-z0-9]+/g,'')}|${item.href.replace(/[?#].*$/,'')}`
        if (seen.has(key) || seen.has(item.title.toLowerCase())) continue
        seen.add(key); seen.add(item.title.toLowerCase()); const { domIndex, ...result } = item; results.push(result)
        if (results.length >= 10) break
      }
      const body = document.body?.innerText || ''
      const wall = /captcha|verify (?:that )?you are (?:not a robot|human)|unusual traffic|are you a human|bots use duckduckgo|complete the following challenge|just a moment|access denied/i
        .test(`${document.title} ${body.slice(0, 3000)}`)
      return { title: document.title, url: location.href, results, wall, text: body.slice(0, 4000) }
    }
    if (k === 'youtube') {
      const visible = (el) => { const r=el?.getBoundingClientRect?.(); const st=el?getComputedStyle(el):null; return Boolean(r && r.width>0 && r.height>0 && st.visibility!=='hidden' && st.display!=='none') }
      const firstText = (root, selectors) => { for (const sel of selectors) { const el=root?.querySelector?.(sel); const t=cleanTitle(el?.getAttribute?.('title') || text(el)); if (t) return t } return '' }
      function cleanTitle(v){ return String(v||'').replace(/\s+/g,' ').trim() }
      const boundSubs = (root) => {
        if (!root) return ''
        const direct = firstText(root, ['#subscriber-count','[id="subscriber-count"]','yt-formatted-string#subscriber-count'])
        if (/subscribers/i.test(direct)) return direct
        // Header-bound only (never whole page): modern headers render
        // "@handle • 531M subscribers • 992 videos" as one metadata
        // row, sometimes without the word subscribers in a child node.
        const rootText = text(root)
        const fromText = subsFrom(rootText)
        if (fromText) return fromText
        const aria = [...root.querySelectorAll('[aria-label]')]
          .map(el=>el.getAttribute('aria-label')||'').join(' ')
        const ariaSubs = subsFrom(aria)
        if (ariaSubs) return ariaSubs
        const candidates=[...root.querySelectorAll('span,yt-formatted-string,div,p')]
          .map(el=>text(el)).filter(t=>t.length<=120 && /\d[\d.,]*\s*[KMB]?\s+subscribers/i.test(t))
          .sort((a,b)=>a.length-b.length)
        return candidates[0] || ''
      }
      const headerRoot=document.querySelector('yt-page-header-renderer, ytd-c4-tabbed-header-renderer, #channel-header, ytd-channel-header-renderer')
      const header=headerRoot ? {
        name:firstText(headerRoot,['h1','#channel-name #text','ytd-channel-name #text','.yt-page-header-view-model__page-header-title','[class*="page-header-title"]']),
        handle:firstText(headerRoot,['#channel-handle','[class*="channel-handle"]','yt-formatted-string[class*="handle"]']) || (/@[\w.-]+/.exec(text(headerRoot))?.[0]||''),
        subscribers:boundSubs(headerRoot), href:location.href,
      } : null
      const channels=[...document.querySelectorAll('ytd-channel-renderer, yt-channel-renderer, ytd-mini-channel-renderer')]
        .filter(visible).map(card=>{
          const a=card.querySelector('a[href*="/@"],a[href*="/channel/"]')
          return { name:firstText(card,['#channel-title','#text','ytd-channel-name #text','h3','a[href*="/@"]']),
            handle:firstText(card,['#channel-handle','[class*="handle"]']) || (/@[\w.-]+/.exec(text(card))?.[0]||''),
            subscribers:boundSubs(card), href:a?.href||'' }
        }).filter(c=>c.href && c.name)
      const cardSel='ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-rich-grid-media'
      const videos=[...document.querySelectorAll(cardSel)].filter(visible).map(card=>{
        const titleEl=card.querySelector('#video-title, a#video-title-link, h3 a[href*="/watch"], h3 a[href*="/shorts/"], .yt-lockup-metadata-view-model__title, a.yt-lockup-metadata-view-model__title, [class*="lockup-metadata"] a[href*="/watch"]')
        const a=titleEl?.closest?.('a') || card.querySelector('a[href*="/watch?v="],a[href*="/shorts/"]')
        const meta=firstText(card,['#metadata-line','#metadata','[class*="metadata"]'])
        return { title:cleanTitle(titleEl?.getAttribute?.('title') || text(titleEl)), href:a?.href||'',
          channel:firstText(card,['#channel-name a','ytd-channel-name a','[class*="channel-name"] a']),
          views:(/([\d.,]+\s*[KMB]?\s+views)/i.exec(`${meta} ${text(card)}`)?.[1]||''),
          age:(/([\d.,]+\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago)/i.exec(`${meta} ${text(card)}`)?.[1]||'') }
      }).filter(v=>v.title && /\/(?:watch\?|shorts\/)/.test(v.href))
      return { title:document.title, url:location.href, header, channels, videos }
    }
    if (k === 'bindYouTubeHeader') {
      const root=document.querySelector('yt-page-header-renderer, yt-page-header-view-model, ytd-c4-tabbed-header-renderer, #channel-header, ytd-channel-header-renderer, [class*="page-header-view-model"]')
        || [...document.querySelectorAll('div,section')].find((el)=>{const t=text(el);return Boolean(subsFrom(t))&&el.getBoundingClientRect().height<420&&el.getBoundingClientRect().height>0})
      if (!root) return { bound:false, headerVisible:false, subscribers:'', name:'' }
      root.scrollIntoView({ block:'start' })
      let r=root.getBoundingClientRect()
      if (!(r.bottom>0 && r.top<window.innerHeight)) {
        // Sticky masthead / late layout can leave the header just
        // outside the frame after scrollIntoView; align its top
        // under the masthead and re-read before declaring unbound.
        window.scrollTo(0, Math.max(0, r.top + window.scrollY - 64))
        r=root.getBoundingClientRect()
      }
      const headerVisible=r.bottom>0 && r.top<window.innerHeight && r.right>0 && r.left<window.innerWidth
      const rootText=text(root)
      const ariaText=[...root.querySelectorAll('[aria-label]')].map((el)=>el.getAttribute('aria-label')||'').join(' ')
      const subscribers=subsFrom(rootText) || subsFrom(ariaText)
      const name=text(root.querySelector('h1,#channel-name #text,ytd-channel-name #text,[class*="page-header-title"]'))
      return { bound:headerVisible && Boolean(subscribers), headerVisible, subscribers, name, title:document.title, url:location.href }
    }
    if (k === 'youtubePopular') {
      const chips = [...document.querySelectorAll('yt-chip-cloud-chip-renderer, button, [role="tab"]')]
      const popular = chips.find((el) => /^popular$/i.test(text(el)))
      const holder = popular?.closest('yt-chip-cloud-chip-renderer') || popular
      const selected = Boolean(popular && (popular.hasAttribute('selected') ||
        holder?.hasAttribute('selected') ||
        popular.getAttribute('aria-selected') === 'true' ||
        holder?.getAttribute('aria-selected') === 'true' ||
        popular.getAttribute('aria-pressed') === 'true' ||
        holder?.getAttribute('aria-pressed') === 'true' ||
        popular.className.includes('selected') ||
        holder?.className.includes('selected') ||
        popular.closest('[selected]')))
      const videos = [...document.querySelectorAll('ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer')]
      const first = videos.map((el) => ({
        title: text(el.querySelector('#video-title, a#video-title-link, h3 a')),
        meta: text(el.querySelector('#metadata-line, .inline-metadata-item, #metadata')),
        all: text(el),
      })).find((v) => v.title)
      return {
        title: document.title, url: location.href, selected,
        firstTitle: first?.title || '',
        views: /([\d.,]+\s*[KMB]?\s+views)/i.exec(`${first?.meta || ''} ${first?.all || ''}`)?.[1] ||
          /([\d.,]+\s*[KMB]?\s+views)/i.exec(links.map((l) => `${l.text} ${l.aria}`).join(' '))?.[1] ||
          /([\d.,]+\s*[KMB]?\s+views)/i.exec(document.body?.innerText || '')?.[1] || '',
        text: document.body?.innerText || '',
      }
    }
    if (k === 'clickPopular') {
      const chip = [...document.querySelectorAll('yt-chip-cloud-chip-renderer, button, [role="tab"]')]
        .find((el) => /^popular$/i.test(text(el)))
      if (chip) { chip.scrollIntoView({ block: 'center' }); chip.click() }
      return { clicked: Boolean(chip), url: location.href }
    }
    if (k === 'youtubeSort') {
      // Videos-tab ordering state: which sort chip is actually
      // selected and whether the Videos tab itself is selected.
      // "Latest" claimed from a Popular-sorted grid (or channel-home
      // shelves) was the ordering failure — never infer it.
      const chipSelected = (el) => {
        if (!el) return false
        const holder = el.closest('yt-chip-cloud-chip-renderer') || el
        return el.hasAttribute('selected') || holder.hasAttribute('selected') ||
          el.getAttribute('aria-selected') === 'true' || holder.getAttribute('aria-selected') === 'true' ||
          el.getAttribute('aria-pressed') === 'true' || holder.getAttribute('aria-pressed') === 'true' ||
          /\bselected\b/i.test(el.className || '') || /\bselected\b/i.test(holder.className || '') ||
          Boolean(el.closest('[selected]'))
      }
      const chips = [...document.querySelectorAll('yt-chip-cloud-chip-renderer, button, [role="tab"]')]
      const byLabel = (label) => chips.find((el) => new RegExp(`^${label}$`, 'i').test(text(el)))
      const latest = byLabel('latest'); const popularChip = byLabel('popular'); const oldest = byLabel('oldest')
      const selectedSort = chipSelected(latest) ? 'latest'
        : chipSelected(popularChip) ? 'popular'
        : chipSelected(oldest) ? 'oldest' : ''
      const videosTab = [...document.querySelectorAll('a[href], [role="tab"], yt-tab-shape, tp-yt-paper-tab')]
        .find((el) => /^videos$/i.test(text(el)) &&
          (/\/videos(?:[/?#]|$)/.test(el.href || '') || el.getAttribute('role') === 'tab' || /tab/i.test(el.tagName)))
      const videosTabSelected = Boolean(videosTab && (
        videosTab.getAttribute('aria-selected') === 'true' ||
        videosTab.closest('[aria-selected="true"]') ||
        /\bselected\b/i.test(videosTab.className || '') ||
        /\/videos(?:[/?#]|$)/.test(location.pathname)))
      return { title: document.title, url: location.href, selectedSort,
        latestSelected: selectedSort === 'latest', popularSelected: selectedSort === 'popular',
        hasLatestChip: Boolean(latest), hasPopularChip: Boolean(popularChip),
        videosTabSelected }
    }
    if (k === 'clickLatest') {
      const chip = [...document.querySelectorAll('yt-chip-cloud-chip-renderer, button, [role="tab"]')]
        .find((el) => /^latest$/i.test(text(el)))
      if (chip) { chip.scrollIntoView({ block: 'center' }); chip.click() }
      return { clicked: Boolean(chip), url: location.href }
    }
    if (k === 'bindYouTubeVideo') {
      // Evidence frame must show the claimed first video title.
      const wanted = String(a.title || '').replace(/\s+/g, ' ').trim().toLowerCase()
      const visibleEl = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return r.width>1 && r.height>1 && st.visibility!=='hidden' && st.display!=='none' && Number(st.opacity)!==0 && parseFloat(st.fontSize)>1 && st.color!=='transparent' && !el.closest('[hidden], [aria-hidden="true"]') }
      const el = wanted ? [...document.querySelectorAll('#video-title, a#video-title-link, h3 a[href*="/watch"], .yt-lockup-metadata-view-model__title, a[href*="/watch?v="]')]
        .filter((node) => visibleEl(node) && text(node).length >= 4)
        .find((node) => {
          const shown = text(node).toLowerCase()
          const titled = String(node.getAttribute?.('title') || '').replace(/\s+/g, ' ').trim().toLowerCase()
          return shown === wanted || titled === wanted ||
            shown.includes(wanted.slice(0, 80)) || titled.includes(wanted.slice(0, 80)) ||
            (shown.length >= 24 && wanted.includes(shown))
        }) : null
      let videoVisible = false
      if (el) {
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        videoVisible = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
      }
      return { videoVisible, title: document.title, url: location.href, scrollY: window.scrollY }
    }
    if (k === 'wikiSection') {
      const wanted = String(a.section || '').toLowerCase()
      const heading = [...document.querySelectorAll('h2, h3')].find((el) =>
        text(el).toLowerCase().replace(/\[edit\]/g, '').trim() === wanted)
      if (!heading) return { title: document.title, url: location.href, heading: '', fact: '' }
      heading.scrollIntoView({ block: 'start' })
      const parts = []
      let node = heading.closest('.mw-heading')?.nextElementSibling || heading.nextElementSibling
      while (node && !/^(H2|H3)$/.test(node.tagName) && !node.querySelector?.(':scope > h2, :scope > h3')) {
        if (/^(P|UL|OL)$/.test(node.tagName)) parts.push(text(node))
        node = node.nextElementSibling
        if (parts.join(' ').length > 1200) break
      }
      const joined = parts.join(' ').replace(/\[[0-9]+\]/g, '').trim()
      const fact = (joined.match(/[^.!?]+[.!?]/g) || [joined]).map((s) => s.trim())
        .find((s) => s.length > 40) || ''
      return { title: document.title, url: location.href, heading: text(heading), fact }
    }
    if (k === 'wikiLead') {
      const paras=[...document.querySelectorAll('#mw-content-text p, .mw-parser-output > p')].map(el=>text(el)).filter(t=>t.length>40)
      const lead=(paras[0]||'').replace(/\[[0-9]+\]/g,'')
      const sentence=(lead.match(/[^.!?]+[.!?]/g)||[lead]).map(x=>x.trim()).find(x=>x.length>30)||''
      return {title:document.title,url:location.href,lead,sentence}
    }
    if (k === 'scroll') {
      const before = window.scrollY
      const delta = Math.round(window.innerHeight * 0.8) * (a.direction === 'up' ? -1 : 1)
      window.scrollBy(0, delta)
      return { url: location.href, title: document.title, before, after: window.scrollY,
        moved: window.scrollY !== before,
        atEdge: a.direction === 'up' ? window.scrollY === 0
          : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4 }
    }
    if (k === 'dismissBanner') {
      const visible = (el) => {
        const r = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      const labelOf = (el) => text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || el.value || (/collapse|minimi[sz]e|chevron/i.test(`${el.getAttribute('data-testid')||''} ${el.className||''}`) ? 'Collapse banner' : '')
      const blockingBanner = (el)=>{const r=el.getBoundingClientRect();const st=getComputedStyle(el);if(!(r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'))return false;if(/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`))return false;const appeal=/fundrais|support.*appeal|appeal/i.test(`${el.className} ${el.id}`)||/fundrais|year-end|support us|support the guardian|not for sale|maybe later|support our|reader[- ]funded|independent journalism/i.test((el.innerText||'').slice(0,500));if(el.closest('header,nav,[role="navigation"],[role="banner"]')&&!appeal)return false;const overlay=st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true'||appeal;const big=r.width>=window.innerWidth*(appeal?0.35:0.5)&&r.height>=(appeal?36:80);const inView=r.bottom>0&&r.top<window.innerHeight;return overlay&&big&&inView}
      const bannerContainers=()=>[...document.querySelectorAll('div,section,aside')].filter((el)=>{const t=(el.innerText||'').slice(0,900);return /fundrais|year-end fundraiser|support the guardian/i.test(t)&&/\bcontinue\b/i.test(t)&&el.querySelector('button,a[href],[role="button"]')}).concat([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i], [class*="support" i][class*="banner" i], [data-testid*="banner" i], [data-testid*="fundrais" i], [data-testid*="support" i], [class*="epic" i], [id*="epic" i], [data-testid*="epic" i], [class*="appeal" i], [id*="appeal" i], [data-testid*="appeal" i]')]).filter(blockingBanner)
      const bannerPresent = bannerContainers().length>0
      // Reject/close only — never Accept/Agree/Allow-all on the
      // owner's behalf (consent is consequential). Candidates are
      // scoped to the banner container first so a bare "Close"
      // elsewhere on the page (or a Read more) is never clicked.
      const safe = /^(?:reject(?:\s+(?:all|cookies?|additional\s+cookies?|non-essential\s+cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|essential\s+only|(?:close|dismiss|hide|collapse)(?:\s+(?:the|this|that))?(?:\s+[\w-]+){0,3}?\s*(?:banner|popup|dialog|overlay|message|appeal|fundrais\w*|support|cookie)?|close|dismiss|no\s+thanks|not\s+now|maybe\s+later|continue\s+(?:reading|without(?:\s+accepting)?)|×|✕)$/i
      const unsafe = /accept|agree|allow\s+all|sign\s*in|log\s*in|subscribe|buy|checkout|submit|read more/i
      const rank=(label)=>(/reject|decline|only necessary|necessary only/i.test(label)?2:/close|dismiss/i.test(label)?1:0)
      const pickFrom=(roots)=>roots
        .flatMap((root)=>[...root.querySelectorAll('button, a[href], [role="button"], input[type="button"], input[type="submit"]')])
        .filter(visible)
        .map((el)=>({el,label:labelOf(el).trim()}))
        .filter(({label})=>label && safe.test(label) && !unsafe.test(label))
        .sort((x,y)=>rank(y.label)-rank(x.label))[0]
      let pick = pickFrom(bannerContainers())
      if (!pick && bannerPresent) {
        // Banner detected but its controls live outside the matched
        // container: only unambiguous reject/decline/banner-close
        // labels outside header/nav/footer may be used.
        const strong=/^(?:reject(?:\s+(?:all|cookies?|additional\s+cookies?|non-essential\s+cookies?))?|decline(?:\s+all)?|only\s+necessary|necessary\s+only|essential\s+only|(?:close|dismiss|collapse|hide)\s+(?:the\s+)?(?:banner|popup|dialog|cookie\w*|consent\w*|fundrais\w*|support\w*|appeal)|no\s+thanks|not\s+now|maybe\s+later)$/i
        pick=[...document.querySelectorAll('button, a[href], [role="button"]')]
          .filter((el)=>visible(el) && !el.closest('header, nav, [role="navigation"]'))
          .map((el)=>({el,label:labelOf(el).trim()}))
          .filter(({el,label})=>strong.test(label) && !unsafe.test(label) && (!el.closest('footer') || /^(?:maybe later|no thanks|not now)$/i.test(label)))
          .sort((x,y)=>rank(y.label)-rank(x.label))[0]
      }
      if (!pick) {
        // Fundraiser Continue banner: collapse chevron is icon-only
        // (no text/aria). An svg-only button inside a fundraiser/
        // appeal container is its collapse control, never Support.
        pick = bannerContainers()
          .flatMap((root)=>[...root.querySelectorAll('button, [role="button"]')])
          .filter(visible)
          .map((el)=>({el,label:labelOf(el).trim()||'Collapse banner'}))
          .find(({el})=>!text(el) && el.querySelector('svg') && !/support|continue|contribute/i.test(labelOf(el)))
      }
      let overlayDismiss = false
      if (!pick) {
        // Guardian epic/appeal banners can render without banner-ish
        // class names ("The Guardian is not for sale" + Maybe later).
        // A visible Maybe later/No thanks inside a fixed/sticky or
        // bottom-anchored overlay is a safe dismiss, never consent.
        pick = [...document.querySelectorAll('button, a[href], [role="button"]')]
          .filter(visible)
          .map((el) => ({ el, label: labelOf(el).trim() }))
          .filter(({ label }) => /^(?:maybe later|no thanks|not now)$/i.test(label))
          .find(({ el }) => {
            let node = el
            for (let i = 0; node && i < 10; i += 1, node = node.parentElement) {
              const st = getComputedStyle(node); const r = node.getBoundingClientRect()
              const appealText = /not for sale|support us|support the guardian|fundrais|reader[- ]funded|independent journalism|maybe later/i.test((node.innerText || '').slice(0, 600))
              if (r.width >= window.innerWidth * 0.3 && r.height >= 32 && r.bottom > 0 && r.top < window.innerHeight &&
                  (appealText || ((st.position === 'fixed' || st.position === 'sticky' || node.getAttribute?.('role') === 'dialog') && r.bottom > window.innerHeight * 0.5))) return true
            }
            return false
          })
        overlayDismiss = Boolean(pick)
      }
      if (pick) { pick.el.scrollIntoView({ block: 'center' }); pick.el.click() }
      return { clicked: Boolean(pick), label: pick?.label || '', bannerPresent: bannerPresent || overlayDismiss,
        bannerPresentAfter: bannerContainers().length>0,
        title: document.title, url: location.href }
    }
    if (k === 'selectEdition') {
      const want = String(a.edition || '').toLowerCase()
      const codes = { international: 'int', uk: 'uk', us: 'us', australia: 'au', europe: 'eu' }
      const code = codes[want] || want
      const visible = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' }
      const labelOf = (el) => (text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim()
      const prefRe = new RegExp(`/preference/edition/${code}(?:[/?#]|$)`, 'i')
      const labelRe = new RegExp(`^${want}(\\s+edition)?$`, 'i')
      const pref = [...document.querySelectorAll('a[href]')].find((el) => visible(el) && prefRe.test(el.href))
        || [...document.querySelectorAll('a[href], button')].find((el) => visible(el) && labelRe.test(labelOf(el)))
      if (pref) { pref.scrollIntoView({ block: 'center' }); pref.click(); return { clicked: true, label: labelOf(pref) || `${want} edition`, href: pref.href || '', url: location.href } }
      const picker = [...document.querySelectorAll('header button, header a, [role="banner"] button, [role="banner"] a')]
        .find((el) => visible(el) && (/^(int|us|uk|au|eu|international|australia|europe)(\s+edition)?$/i.test(labelOf(el)) || /edition/i.test(el.getAttribute('aria-label') || '')))
      if (picker) {
        picker.click()
        const choice = [...document.querySelectorAll('a[href], button, [role="menuitem"], [role="option"]')]
          .find((el) => visible(el) && (prefRe.test(el.href || '') || labelRe.test(labelOf(el))))
        if (choice) { choice.click(); return { clicked: true, label: labelOf(choice) || `${want} edition`, href: choice.href || '', url: location.href } }
        return { clicked: false, pickerOpened: true, label: labelOf(picker), href: `${location.origin}/preference/edition/${code}`, url: location.href }
      }
      return { clicked: false, label: '', href: `${location.origin}/preference/edition/${code}`, url: location.href }
    }
    if (k === 'clickLink') {
      const wanted = String(a.label || '').trim().toLowerCase()
      const wantedHref = String(a.href || '').trim()
      const visible = (el) => {
        const r = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      const labelOf = (el) => (text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim()
      const score = (el) => {
        const label = labelOf(el).toLowerCase()
        // Exact nav label wins; a long article title merely
        // containing the word (BBC travel "world's best…") must
        // never outrank the World section link.
        let value = label === wanted ? 100
          : (label.startsWith(`${wanted} `) || label.endsWith(` ${wanted}`)) && label.length <= wanted.length + 12 ? 40
          : label.includes(wanted) && label.length <= wanted.length + 20 ? 10 : 0
        if (wantedHref && el.href === wantedHref) value += 1000
        if (!value) return 0
        if (el.closest('header, nav, [role="navigation"]')) value += 25
        if (el.tagName === 'A' && el.href) {
          try { if (new URL(el.href).origin === location.origin) value += 15 } catch { /* ignore */ }
          if (new URL(el.href, location.href).pathname.toLowerCase().includes(wanted.replace(/\s+/g, '-'))) value += 20
        }
        return value
      }
      const candidates = [...document.querySelectorAll('a[href], button, [role="link"], [role="tab"], [role="menuitem"]')]
        .filter(visible).map((el) => ({ el, score: score(el) }))
        .filter((c) => c.score > 0).sort((x, y) => y.score - x.score)
      const pick = candidates[0]?.el
      const href = pick?.href || ''
      const label = pick ? labelOf(pick) : ''
      if (pick) { pick.scrollIntoView({ block: 'center' }); pick.click() }
      return { clicked: Boolean(pick), label, href, title: document.title, url: location.href }
    }
    if (k === 'reportPage') {
      const metaDescription = document.querySelector('meta[name="description"], meta[property="og:description"]')?.content || ''
      const standfirst = (() => {
        const direct = text(document.querySelector('[class*="standfirst" i], [data-testid*="standfirst" i], [data-gu-name*="standfirst" i], [class*="dek" i], [data-testid="standfirst"]'))
        if (direct) return direct
        // Guardian renders the standfirst as a plain block under the
        // h1 with generated class names. Take the first short,
        // non-byline/date/share block after the h1 in the article
        // header — that is the visible deck.
        const h1 = document.querySelector('h1')
        const scope = h1?.closest('article, main, [role="main"]') || document
        const h1Rect = h1?.getBoundingClientRect()
        const cand = [...scope.querySelectorAll('p, h2, div')]
          .map((el) => ({ el, t: text(el), r: el.getBoundingClientRect() }))
          .filter(({ t, r }) => t.length >= 20 && t.length <= 240 && r.width > 0 && r.height > 0 &&
            (!h1Rect || r.top >= h1Rect.bottom - 4) &&
            !/^(?:by\s|share|sign up|subscribe|support|published|last modified)/i.test(t) &&
            !/\b(?:GMT|BST)\b/.test(t) && t !== text(h1))
          .sort((a, b) => a.r.top - b.r.top || a.t.length - b.t.length)[0]
        if (cand) return cand.t
        // Meta description only when it is visibly on the page.
        const body = (document.body?.innerText || '').replace(/\s+/g, ' ')
        const meta = metaDescription.replace(/\s+/g, ' ').trim()
        return meta && body.includes(meta) ? meta : ''
      })()
      const paragraphs = [...document.querySelectorAll('article p, main p, p')]
        .map((el) => text(el)).filter((t) => t.length >= 60 && t.length <= 600 && !/^(?:share|sign up|subscribe|support the guardian)\b/i.test(t))
      const visibleEl = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return r.width>0 && r.height>0 && st.visibility!=='hidden' && st.display!=='none' }
      const inViewport = (el) => { const r=el.getBoundingClientRect(); return r.bottom>0 && r.top<window.innerHeight && r.right>0 && r.left<window.innerWidth }
      // Context flags so top-story/headline selection can stay in the
      // section main content and never follow Read more / related /
      // most-viewed / live-update rails away from the top story.
      const railOf = (el) => {
        const root = el.closest('aside, [class*="most-viewed" i], [class*="most_viewed" i], [class*="related" i], [class*="more-on" i], [class*="more_on" i], [class*="popular" i], [class*="trending" i], [class*="opinion" i], [class*="live-blog" i], [data-testid*="most-viewed" i], [data-testid*="related" i], [data-testid*="popular" i]')
        if (root) return true
        const labelled = el.closest('[aria-label], [data-testid]')
        return Boolean(labelled && /most viewed|most popular|related|more on this story|opinion|live updates/i
          .test(`${labelled.getAttribute('aria-label') || ''} ${labelled.getAttribute('data-testid') || ''}`))
      }
      const headlineLinks = [...document.querySelectorAll('a[href]')]
        .filter((el)=>visibleEl(el) && !el.closest('header, nav, footer, [role="navigation"]'))
        .map((el)=>{ const r=el.getBoundingClientRect(); const card=el.closest('li, article, section, [data-component], [data-testid]'); return { text:text(el), href:el.href, inViewport:inViewport(el),
          inMain:Boolean(el.closest('main, article, [role="main"]')), rail:railOf(el),
          top:r.top+window.scrollY, left:r.left+window.scrollX, width:r.width, height:r.height,
          fontSize:parseFloat(getComputedStyle(el).fontSize)||0,
          context:`${card?.getAttribute?.('data-component')||''} ${card?.getAttribute?.('data-testid')||''} ${card?.getAttribute?.('aria-label')||''} ${card?.className||''}`.slice(0,300) } })
        .filter((l)=>l.text.length>=25 && l.text.length<=220)
      const bodyText = document.body?.innerText || ''
      const articleDate = (() => {
        // Article metadata/header only — never the first date anywhere
        // in body text (related rails / section cards carry other
        // dates; that leak reported 2026-12-15 for a Dec 18 story).
        const iso = (v) => (String(v || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0]
        const meta = document.querySelector('meta[property="article:published_time"], meta[name="article:published_time"], meta[itemprop="datePublished"], meta[property="og:article:published_time"]')?.content
        let published = iso(meta)
        if (!published) {
          for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
            try {
              const walk = (v) => {
                if (!v || published) return
                if (Array.isArray(v)) return v.forEach(walk)
                if (typeof v === 'object') {
                  if (v.datePublished) published = iso(v.datePublished)
                  Object.values(v).forEach(walk)
                }
              }
              walk(JSON.parse(script.textContent || 'null'))
            } catch { /* ignore malformed JSON-LD */ }
            if (published) break
          }
        }
        const h1 = document.querySelector('h1')
        const scope = h1?.closest('article, main, [role="main"]') || document
        const times = [...scope.querySelectorAll('time[datetime]')]
          .filter((el) => !el.closest('aside, footer, [class*="related" i], [class*="most-viewed" i], [class*="popular" i]'))
        const headerTime = times.find((el) => {
          const r = el.getBoundingClientRect(); const hr = h1?.getBoundingClientRect()
          return !hr || (r.top >= hr.top - 80 && r.top <= hr.bottom + 600)
        }) || times[0]
        const headerIso = iso(headerTime?.getAttribute?.('datetime'))
        const visibleDate = text(headerTime)
        const dateRe = /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)?\s*\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\b/
        const visibleMatch = dateRe.exec(visibleDate)?.[0] || ''
        if (published) {
          // Prefer the visible dateline only when it agrees with the
          // article metadata date; otherwise metadata wins.
          const months = { january:'01', february:'02', march:'03', april:'04', may:'05', june:'06', july:'07', august:'08', september:'09', october:'10', november:'11', december:'12' }
          const vm = /(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/i.exec(visibleMatch)
            || /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})/i.exec(visibleMatch)
          const visibleIso = vm ? (vm[2] && months[vm[2].toLowerCase()]
            ? `${vm[3]}-${months[vm[2].toLowerCase()]}-${vm[1].padStart(2,'0')}`
            : `${vm[3]}-${months[vm[1].toLowerCase()]}-${vm[2].padStart(2,'0')}`) : ''
          return visibleIso === published ? visibleMatch : published
        }
        if (headerIso) return visibleMatch || headerIso
        // No metadata/header time: only text in the article header
        // zone after the h1, never whole-body first date.
        const scopeText = (scope.innerText || '').replace(/\s+/g, ' ')
        const h1Text = text(h1)
        const start = h1Text ? scopeText.indexOf(h1Text) : 0
        return dateRe.exec(scopeText.slice(Math.max(0,start), Math.max(0,start) + 2500))?.[0] || ''
      })()
      const bannerPresent = Boolean([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i], [class*="support" i][class*="banner" i], [data-testid*="banner" i], [data-testid*="fundrais" i], [data-testid*="support" i], [class*="epic" i], [id*="epic" i], [data-testid*="epic" i], [class*="appeal" i], [id*="appeal" i], [data-testid*="appeal" i]')].some((el)=>{const r=el.getBoundingClientRect();const st=getComputedStyle(el);if(!(r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'))return false;if(/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`))return false;const appeal=/fundrais|support.*appeal|appeal/i.test(`${el.className} ${el.id}`)||/fundrais|year-end|support us|support the guardian|not for sale|maybe later|support our|reader[- ]funded|independent journalism/i.test((el.innerText||'').slice(0,500));if(el.closest('header,nav,[role="navigation"],[role="banner"]')&&!appeal)return false;const overlay=st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true'||appeal;const big=r.width>=window.innerWidth*(appeal?0.35:0.5)&&r.height>=(appeal?36:80);const inView=r.bottom>0&&r.top<window.innerHeight;return overlay&&big&&inView}))
      const visibleHeadings = (() => {
        try {
          const extractVisible = new Function(`return (${extractSource})`)()
          return extractVisible({ limit: 60 })
        } catch { return { headings: [], h1: '' } }
      })()
      return {
        title: document.title, url: location.href,
        h1: visibleHeadings.h1,
        metaDescription, standfirst,
        summary: metaDescription || paragraphs[0] || '',
        paragraphs: paragraphs.slice(0, 5),
        text: bodyText,
        headings: visibleHeadings.headings,
        links: links.map((l) => ({ text: l.text, href: l.href })),
        headlineLinks,
        visibleHeadlines: headlineLinks.filter((l)=>l.inViewport).map((l)=>l.text),
        dateText: articleDate,
        publishedTime: (() => {
          const meta = document.querySelector('meta[property="article:published_time"], meta[name="article:published_time"], meta[itemprop="datePublished"]')?.content || ''
          const timeEl = document.querySelector('article time[datetime], main time[datetime], time[datetime]')
          const iso = meta || timeEl?.getAttribute?.('datetime') || ''
          const visible = text(timeEl)
          const m = /\b\d{1,2}[.:]\d{2}\s*(?:GMT|BST|UTC|am|pm)?\b/i.exec(visible)
          return m ? m[0] : (iso.includes('T') ? iso : '')
        })(),
        sectionName: (() => {
          const meta = document.querySelector('meta[property="article:section"], meta[name="article:section"], meta[property="og:section"]')?.content
          if (meta) return meta.trim()
          const crumb = text(document.querySelector('[aria-label*="breadcrumb" i] a, nav[aria-label*="breadcrumb" i] a'))
          if (crumb) return crumb
          const parts = document.title.split('|').map((x)=>x.trim()).filter(Boolean)
          return parts.length >= 3 ? parts[parts.length-2] : ''
        })(),
        byline: text(document.querySelector('[rel="author"], [class*="byline" i] a, [data-testid*="byline" i] a, [class*="byline" i], [data-testid*="byline" i], address a, address')).replace(/^by\s+/i, '').slice(0, 120),
        edition: (() => {
          // Current edition only, from a VISIBLE indicator. The old
          // read scanned hidden picker-menu items (every edition is
          // in the DOM) and any aria-current/active nav control
          // ("US news" section), so it could "verify" an edition the
          // header never showed. Rules: visible only; exact edition
          // label only; preference links are choices, not current;
          // menu/listbox/dialog items are choices, not current; if
          // several distinct editions are visibly offered with none
          // marked current, the edition is ambiguous -> ''.
          const editionOf = (value) => {
            const raw = String(value || '').replace(/\s+/g, ' ').trim()
              .replace(/\s*[▾▼⌄›»]+\s*$/i, '')
            const m = /^(?:(?:current\s+)?edition[:\s]+|select\s+edition[:\s,]+(?:current(?:ly)?[:\s]+)?|change\s+edition\s*\(?\s*)?(international|int|uk|us|australia|europe)(?:\s+edition)?\s*\)?$/i.exec(raw)
              || /\bcurrent(?:ly)?\s+(?:edition\s+)?(international|int|uk|us|australia|europe)\b/i.exec(raw)
            if (!m) return ''
            const v = m[1].toLowerCase(); return v === 'int' ? 'international' : v
          }
          const inMenu = (el) => Boolean(el.closest('[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]'))
          const isChoiceLink = (el) => /\/preference\/edition\//i.test(el.href || '')
          // Section links named Europe/Australia/US live in the same
          // header as the edition picker; treating every exact label
          // as an edition made the read "ambiguous" and blank live.
          // Edition controls are strong evidence (the word edition,
          // an edition picker/button, marked current); bare section
          // links are not edition evidence at all.
          const isSectionLink = (el) => {
            if (el.tagName !== 'A' || !el.href) return false
            try {
              const path = new URL(el.href).pathname.replace(/\/+$/, '').toLowerCase()
              return /^\/(?:(?:world|news)\/)?(?:europe|australia|us|uk|americas|asia|middle-east|africa)(?:-news)?$/.test(path) || /^\/(?:world|us-news|uk-news)$/.test(path)
            } catch { return false }
          }
          const candidates = [...document.querySelectorAll('header *, [role="banner"] *, [data-testid*="masthead" i] *, [class*="masthead" i] *, [data-component*="header" i] *')]
            .filter((el) => visibleEl(el) && !inMenu(el) && !isChoiceLink(el) && !isSectionLink(el))
            .map((el) => {
              const label = text(el)
              const aria = el.getAttribute('aria-label') || ''
              const edition = editionOf(label) || editionOf(aria)
              if (!edition) return null
              const context = `${label} ${aria} ${el.getAttribute('data-testid') || ''} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`
              const marked = Boolean(el.getAttribute('aria-current') ||
                el.getAttribute('aria-selected') === 'true' ||
                el.getAttribute('aria-pressed') === 'true')
              // Live Guardian: picker button is a bare label ("US"/"Int",
              // data-testid dropdown-button) with no "edition" word;
              // bare Europe/Australia section links share the header.
              // A picker control is strong evidence; nav links never are.
              const control = el.closest('button, label, select, [role="button"], [role="combobox"], [aria-haspopup]') ||
                (el.querySelector?.('button, label, select, [role="button"]') ? el : null)
              const strong = /\bedition\b/i.test(context) || Boolean(control) ||
                (marked && el.tagName !== 'A')
              const navLink = el.tagName === 'A' || Boolean(el.querySelector?.('a[href]'))
              return { el, edition, strong, marked, navLink }
            })
            .filter(Boolean)
          const markedStrong = candidates.find((c) => c.marked && c.strong)
          if (markedStrong) return markedStrong.edition
          const strongDistinct = [...new Set(candidates.filter((c) => c.strong).map((c) => c.edition))]
          if (strongDistinct.length === 1) return strongDistinct[0]
          if (strongDistinct.length > 1) return ''
          const distinct = [...new Set(candidates.filter((c) => !c.navLink).map((c) => c.edition))]
          return distinct.length === 1 ? distinct[0] : ''
        })(),
        bannerPresent,
      }
    }
    if (k === 'bindScreenshot') {
      // Final proof must show the claimed headline, the claimed
      // edition indicator, and the claimed banner state in ONE
      // frame. Headline matching is visible + scored (exact h1
      // first): the old first-substring match could bind to a nav
      // label, a hidden node, or a related-rail headline whose text
      // merely overlapped the claim.
      const visibleEl2 = (el) => { const r=el.getBoundingClientRect(); const st=getComputedStyle(el); return r.width>1 && r.height>1 && st.visibility!=='hidden' && st.display!=='none' && Number(st.opacity)!==0 && parseFloat(st.fontSize)>1 && st.color!=='transparent' && !el.closest('[hidden], [aria-hidden="true"]') }
      const normText = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
        .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^a-z0-9]+/g, ' ').trim()
      const wanted = normText(a.headline)
      const wantedTokens = new Set(wanted.split(' ').filter((t) => t.length > 3))
      let headlineEl = null
      if (wanted) {
        headlineEl = [...document.querySelectorAll('h1, h2, h3, a[href]')]
          .filter((node) => visibleEl2(node) && text(node).length >= 12 &&
            !node.closest('header, nav, footer, [role="navigation"]'))
          .map((node) => {
            const nodeNorm = normText(node.innerText)
            const nodeTokens = new Set(nodeNorm.split(' '))
            const hits = wantedTokens.size
              ? [...wantedTokens].filter((t) => nodeTokens.has(t)).length / wantedTokens.size : 0
            const exact = nodeNorm === wanted ? 3
              : nodeNorm.includes(wanted) || (wanted.includes(nodeNorm) && nodeNorm.length >= wanted.length * 0.85) ? 2 : 0
            const tagRank = node.tagName === 'H1' ? 0.3 : node.tagName === 'H2' ? 0.2 : node.tagName === 'H3' ? 0.1 : 0
            const rail = node.closest('aside, [class*="most-viewed" i], [class*="related" i], [class*="more-on" i], [class*="popular" i], [class*="trending" i]') ? -1 : 0
            return { node, score: exact + hits + tagRank + rail, exact }
          })
          .filter(({ exact }) => exact > 0)
          .sort((x, y) => y.score - x.score)[0]?.node || null
      }
      // Edition indicator: same visible/exact/non-menu rules as the
      // reportPage edition read, so binding and claim cannot drift.
      const editionOf = (value) => {
        const raw = String(value || '').replace(/\s+/g, ' ').trim()
          .replace(/\s*[▾▼⌄›»]+\s*$/i, '')
        const m = /^(?:(?:current\s+)?edition[:\s]+|select\s+edition[:\s,]+(?:current(?:ly)?[:\s]+)?|change\s+edition\s*\(?\s*)?(international|int|uk|us|australia|europe)(?:\s+edition)?\s*\)?$/i.exec(raw)
          || /\bcurrent(?:ly)?\s+(?:edition\s+)?(international|int|uk|us|australia|europe)\b/i.exec(raw)
        if (!m) return ''
        const v = m[1].toLowerCase(); return v === 'int' ? 'international' : v
      }
      const isSectionLink2 = (el) => {
        if (el.tagName !== 'A' || !el.href) return false
        try {
          const path = new URL(el.href).pathname.replace(/\/+$/, '').toLowerCase()
          return /^\/(?:(?:world|news)\/)?(?:europe|australia|us|uk|americas|asia|middle-east|africa)(?:-news)?$/.test(path) || /^\/(?:world|us-news|uk-news)$/.test(path)
        } catch { return false }
      }
      const editionCandidates = [...document.querySelectorAll('header *, [role="banner"] *, [data-testid*="masthead" i] *, [class*="masthead" i] *, [data-component*="header" i] *')]
        .filter((el) => visibleEl2(el) &&
          !el.closest('[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]') &&
          !/\/preference\/edition\//i.test(el.href || '') && !isSectionLink2(el))
        .map((el) => {
          const label = text(el)
          const aria = el.getAttribute('aria-label') || ''
          const edition = editionOf(label) || editionOf(aria)
          if (!edition) return null
          const context = `${label} ${aria} ${el.getAttribute('data-testid') || ''} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`
          const marked = Boolean(el.getAttribute('aria-current') ||
            el.getAttribute('aria-selected') === 'true' ||
            el.getAttribute('aria-pressed') === 'true')
          const control = el.closest('button, label, select, [role="button"], [role="combobox"], [aria-haspopup]') ||
            (el.querySelector?.('button, label, select, [role="button"]') ? el : null)
          const strong = /\bedition\b/i.test(context) || Boolean(control) ||
            (marked && el.tagName !== 'A')
          const navLink = el.tagName === 'A' || Boolean(el.querySelector?.('a[href]'))
          return { el, edition, strong, marked, navLink }
        })
        .filter(Boolean)
      const markedEdition = editionCandidates.find((c) => c.marked && c.strong)
      const strongDistinct = [...new Set(editionCandidates.filter((c) => c.strong).map((c) => c.edition))]
      const distinctEditions = [...new Set(editionCandidates.filter((c) => !c.navLink).map((c) => c.edition))]
      const edition = markedEdition?.edition ||
        (strongDistinct.length === 1 ? strongDistinct[0]
          : strongDistinct.length > 1 ? ''
          : distinctEditions.length === 1 ? distinctEditions[0] : '')
      const editionEl = edition
        ? (markedEdition?.el ||
          editionCandidates.find((c) => c.edition === edition && c.strong)?.el ||
          editionCandidates.find((c) => c.edition === edition)?.el || null)
        : null
      // Choose a scroll position showing headline AND edition when
      // one exists (article top usually does); headline wins if the
      // two can never share a frame, and editionVisible says so.
      const inFrame = (el) => {
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth
      }
      const docTop = (el) => el.getBoundingClientRect().top + window.scrollY
      if (headlineEl || editionEl) {
        const candidates = [0]
        if (headlineEl) candidates.push(Math.max(0, docTop(headlineEl) - 90),
          Math.max(0, docTop(headlineEl) - window.innerHeight * 0.45))
        if (editionEl) candidates.push(Math.max(0, docTop(editionEl) - 10))
        let best = null
        for (const y of candidates) {
          window.scrollTo(0, y)
          const score = (inFrame(headlineEl) ? 2 : 0) + (inFrame(editionEl) ? 1 : 0)
          if (!best || score > best.score) best = { y, score }
          if (score === 3) break
        }
        if (best) window.scrollTo(0, best.y)
      }
      const headlineVisible = headlineEl ? (() => {
        const r = headlineEl.getBoundingClientRect()
        return r.top >= -4 && r.top < window.innerHeight * 0.85 && r.bottom > 0
      })() : false
      const editionVisible = editionEl ? inFrame(editionEl) : false
      const bannerPresent = Boolean([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i], [class*="fundrais" i], [id*="fundrais" i], [class*="support" i][class*="banner" i], [data-testid*="banner" i], [data-testid*="fundrais" i], [data-testid*="support" i], [class*="epic" i], [id*="epic" i], [data-testid*="epic" i], [class*="appeal" i], [id*="appeal" i], [data-testid*="appeal" i]')].some((el)=>{const r=el.getBoundingClientRect();const st=getComputedStyle(el);if(!(r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'))return false;if(/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`))return false;const appeal=/fundrais|support.*appeal|appeal/i.test(`${el.className} ${el.id}`)||/fundrais|year-end|support us|support the guardian|not for sale|maybe later|support our|reader[- ]funded|independent journalism/i.test((el.innerText||'').slice(0,500));if(el.closest('header,nav,[role="navigation"],[role="banner"]')&&!appeal)return false;const overlay=st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true'||appeal;const big=r.width>=window.innerWidth*(appeal?0.35:0.5)&&r.height>=(appeal?36:80);const inView=r.bottom>0&&r.top<window.innerHeight;return overlay&&big&&inView}))
      return { headlineVisible, edition, editionVisible, bannerPresent,
        matchedHeadline: headlineEl ? text(headlineEl) : '',
        title:document.title, url:location.href, scrollY:window.scrollY }
    }
    if (k === 'docsSyntax') {
      const rawText=(el)=>(el?.textContent||'').replace(/\s+/g,' ').trim()
      // MDN code blocks live in <mdn-code-example> shadow DOM; a
      // plain querySelectorAll('pre') sees none of them.
      const allPres=(root=document)=>{
        const out=[...root.querySelectorAll('pre')]
        for(const el of root.querySelectorAll('*')){
          if(el.shadowRoot) out.push(...allPres(el.shadowRoot))
        }
        return out
      }
      const mainScope=document.querySelector('main article, article, main') || document.body
      const heads=[...mainScope.querySelectorAll('h1,h2,h3')]
      const syn=heads.find((el)=>/^syntax\b/i.test(rawText(el)))
      let code=''
      if(syn){
        syn.scrollIntoView({block:'start'})
        code=rawText(allPres(syn.closest('section') || mainScope)[0])
        let n=code ? null : (syn.closest('section')?.querySelector('pre,code') || syn.nextElementSibling)
        while(n && !/^(H2|H3)$/.test(n.tagName) && !code){
          code=rawText(n.matches?.('pre,code') ? n : n.querySelector?.('pre,code'))
          n=n.nextElementSibling
        }
      }
      if(!code) code=rawText(document.querySelector('section#syntax pre, #syntax pre'))
      if(!code){
        // Fallback signatures only: empty/known parameter names.
        // Example code like Map(kvArray) is never syntax evidence.
        const leaf=String(a.term||'').split('.').pop()
        const known=/^(?:callbackFn|thisArg|iterable|options|element|index|array|value|key|initialValue|accumulator|currentValue|currentIndex|separator|limit|start|end|depth|source|target|object|properties|descriptor|prototype|name|message|cause)$/
        const pres=allPres(mainScope).map(el=>rawText(el)).filter(Boolean)
        code=pres.find((t)=>{
          const m=leaf && new RegExp(`^(?:new\\s+)?${leaf}\\s*\\(([^)]*)\)`).exec(t)
          if(!m || t.length>=500) return false
          const params=m[1].split(',').map((x)=>x.trim().replace(/[\[\]]/g,'')).filter(Boolean)
          return params.every((x)=>known.test(x))
        }) || ''
      }
      if(!code){
        const lines=(document.body?.innerText||document.body?.textContent||'').split('\n').map(x=>x.trim()).filter(Boolean)
        const i=lines.findIndex(x=>/^syntax$/i.test(x))
        if(i>=0) code=lines.slice(i+1,i+5).filter(x=>x.includes('(')).join(' ')
      }
      const h1=rawText(document.querySelector('h1'))
      const mainRoot=document.querySelector('main article, article, main') || document.body
      const synTop=syn ? syn.getBoundingClientRect().top + window.scrollY : Infinity
      const leadParas=[...mainRoot.querySelectorAll('p')]
        .filter((el)=>!el.closest('nav,aside,header,footer,[class*="sidebar" i],[class*="breadcrumb" i]'))
        .filter((el)=>(el.getBoundingClientRect().top + window.scrollY) < synTop)
        .map((el)=>rawText(el))
        .filter((t)=>t.length>=50 && t.length<=900 && !/^(?:skip to|in this article|see also|browser compatibility)/i.test(t))
      const termLeaf=String(a.term||'').split('.').pop()
      const explanation=(leadParas.find((t)=>termLeaf && t.toLowerCase().includes(termLeaf.toLowerCase())) || leadParas[0] ||
        document.querySelector('meta[name="description"],meta[property="og:description"]')?.content || '').slice(0,900)
      const retHead=heads.find((el)=>/^return value\b/i.test(rawText(el)))
      let returnValue=''
      if(retHead){
        let n=retHead.closest('section')?.querySelector('p') || retHead.nextElementSibling
        while(n && !/^(H2|H3)$/.test(n.tagName) && !returnValue){
          returnValue=rawText(n.matches?.('p') ? n : n.querySelector?.('p'))
          n=n.nextElementSibling
        }
      }
      // Parameters section: structured dt/dd (MDN) incl. nested
      // callback parameters (element/index/array under callbackFn).
      const parameters=[]
      const paramHead=heads.find((el)=>/^parameters\b/i.test(rawText(el)))
      const paramRoot=paramHead?.closest('section') || mainScope
      for(const dt of paramRoot.querySelectorAll('dt')){
        if(dt.closest('nav,aside,header,footer')) continue
        const name=rawText(dt).replace(/\s+Optional$/i,'')
        let dd=dt.nextElementSibling
        const desc=dd && dd.tagName==='DD' ? rawText(dd) : ''
        // Real parameters are identifiers with prose descriptions;
        // mega-menu dt/dd categories are nav junk, never parameters.
        if(/^[A-Za-z_$][\w$]*$/.test(name) && desc.length>=20 &&
           !/^(?:HTML|CSS|JavaScript|Markup|Layout|Web APIs?)\b.*(?:reference|guides?|See all)/i.test(desc))
          parameters.push({name, description:desc.slice(0,600)})
      }
      // First example with its output: example section pre blocks;
      // output is the console/result comment or following pre.
      let example='', exampleOutput=''
      const exHead=heads.find((el)=>/^examples?\b/i.test(rawText(el)))
      const exRoot=exHead?.closest('section')
      let pres=(exRoot?allPres(exRoot):allPres())
        .map((el)=>({raw:(el.textContent||'').trim(), text:rawText(el)}))
        .filter((x)=>x.text.length>10 && x.text.length<1500)
      if(!pres.length){
        pres=allPres()
          .map((el)=>({raw:(el.textContent||'').trim(), text:rawText(el)}))
          .filter((x)=>x.text.length>10 && x.text.length<1500)
      }
      const leaf2=String(a.term||'').split('.').pop()
      const notSyntax=(x)=>!(leaf2 && new RegExp(`^${leaf2}\\s*\\(`).test(x.text) && x.text.length<200)
      const pick=pres.find((x)=>notSyntax(x) && leaf2 && x.text.includes(leaf2) && /console\.log|\/\//.test(x.raw))
        || pres.find((x)=>notSyntax(x) && leaf2 && x.text.includes(leaf2)) || pres.find(notSyntax) || pres[0]
      if(pick){
        example=pick.raw.slice(0,900)
        const outMatch=/\/\/\s*expected output:?\s*(.+)$/im.exec(pick.raw)
          || /console\.log\([^)]*\)[^\n]*\/\/\s*(.+)$/im.exec(pick.raw)
          || /\/\/\s*(\[[^\]]*\]|\{[^}]*\}|\d[\d., ]*)$/im.exec(pick.raw)
        exampleOutput=(outMatch?.[1]||'').trim().slice(0,300)
        if(!exampleOutput){
          const idx=pres.indexOf(pick)
          const next=pres[idx+1]
          if(next && !/\b(?:const|let|var|function)\b/.test(next.text)) exampleOutput=next.raw.slice(0,300)
        }
      }
      return {title:document.title,url:location.href,h1,explanation,syntax:code.slice(0,1200),returnValue:returnValue.slice(0,500),parameters,example,exampleOutput,text:document.body?.innerText||document.body?.textContent||''}
    }
    if (k === 'price') {
      const body=document.body?.innerText||''
      const wall=/just a moment|captcha|robot check|verify (?:you are|your identity|yourself)|are you a human|unusual traffic|access denied|pardon our interruption|security measure|checking your browser/i.test(`${document.title} ${body.slice(0,3000)}`)
      const priceRe=/(?:₦|NGN|US\$|\$|£|€)\s?[\d,]+(?:\.\d{2})?/g
      const prices=[...body.matchAll(priceRe)].map(m=>m[0]).slice(0,8)
      // Structured product data (JSON-LD / meta) is the most reliable
      // title+price+seller evidence on a product page.
      let structured=null
      try{
        const nodes=[...document.querySelectorAll('script[type="application/ld+json"]')]
          .flatMap(el=>{try{const j=JSON.parse(el.textContent);return Array.isArray(j)?j:[j]}catch{return[]}})
          .flatMap(j=>[j,...(Array.isArray(j?.['@graph'])?j['@graph']:[])])
        const prod=nodes.find(j=>/product/i.test(String(j?.['@type']||'')) && j?.name)
        if(prod){
          const offer=Array.isArray(prod.offers)?prod.offers[0]:prod.offers
          const amount=offer?.price ?? offer?.lowPrice
          const currency=offer?.priceCurrency||''
          const symbol=currency==='NGN'?'₦':currency==='USD'?'$':currency==='GBP'?'£':currency==='EUR'?'€':currency?`${currency} `:''
          structured={title:String(prod.name).slice(0,240),
            price:amount!=null?`${symbol}${Number(amount).toLocaleString('en-NG')}`:'',
            seller:String(offer?.seller?.name||'').slice(0,120),brand:String(prod.brand?.name||prod.brand||'').slice(0,80),
            availability:String(offer?.availability||'').replace(/^https?:\/\/schema\.org\//i,''),
            href:location.href}
        }
      }catch{}
      if(!structured?.price){
        const metaPrice=document.querySelector('meta[property="product:price:amount"],meta[property="og:price:amount"]')?.content
        const metaCurrency=document.querySelector('meta[property="product:price:currency"],meta[property="og:price:currency"]')?.content||''
        const ogTitle=document.querySelector('meta[property="og:title"]')?.content||''
        if(metaPrice && ogTitle) structured={title:ogTitle.slice(0,240),
          price:`${metaCurrency==='NGN'?'₦':metaCurrency?metaCurrency+' ':''}${Number(metaPrice).toLocaleString('en-NG')}`,
          seller:'',availability:document.querySelector('meta[property="product:availability"],meta[property="og:availability"]')?.content||'',href:location.href}
      }
      const sellerMatch=/(?:sold by[:\s]+|seller:\s*)([^\n|•]{2,60})/i.exec(body)
      const rawSeller=structured?.seller || (sellerMatch?sellerMatch[1].trim():'')
      const seller=/^(?:information|details|info|name)$/i.test(rawSeller)?'':rawSeller
      // Pair title+price inside the same product card; the first price
      // on a page may belong to an unrelated banner/recommendation.
      const rendered=(el)=>{const r=el?.getBoundingClientRect?.();const st=el?getComputedStyle(el):null;return Boolean(r&&r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none')}
      const cards=[]
      const seen=new Set()
      const availabilityOf=(t)=>/out of stock|sold out|unavailable/i.test(t||'')?'Out of stock':/in stock|available/i.test(t||'')?'In stock':''
      const sellerOf=(cardText,el)=>{
        const own=text(el?.querySelector?.('[class*="seller" i],[data-seller],[class*="sold-by" i]'))
          .replace(/^(?:sold by|seller)[:\s]*/i,'').trim()
        if(own && own.length<=60 && !/^(?:information|details|info|name)$/i.test(own)) return own
        const m=/(?:sold by[:\s]+|seller:\s*)([^\n|•]{2,60})/i.exec(cardText||'')
        const v=m?m[1].trim():''
        return /^(?:information|details|info|name)$/i.test(v)?'':v
      }
      const pushCard=(title,price,href,cardText='',brand='',cardSeller='')=>{
        title=(title||'').replace(/\s+/g,' ').trim()
        if(!title||title.length<8||!price) return
        const key=`${href||''}|${title.toLowerCase()}|${price}`; if(seen.has(key)) return; seen.add(key)
        cards.push({title:title.slice(0,240),price,href:href||location.href,
          seller:cardSeller||seller,brand:String(brand||'').slice(0,80),availability:availabilityOf(cardText)})
      }
      const productHref=(el)=>{
        const anchors=[...el.querySelectorAll('a[href]')].filter(rendered)
        return anchors.find((a)=>/\/product\/|\/item\/|\/dp\/|\/itm\/|\.html(?:[?#]|$)/i.test(a.href)) || anchors[0] || null
      }
      for(const el of document.querySelectorAll('article,li,[data-component-type="s-search-result"],[class*="product"],[class*="item"],[class*="card"],[class*="prd"]')){
        if(!rendered(el)) continue
        const t=text(el); if(t.length<20||t.length>1200) continue
        const price=t.match(priceRe)?.[0]; if(!price) continue
        const link=productHref(el)
        const title=text(el.querySelector('h2,h3,[class*="title"],[class*="name"]')) || link?.getAttribute('aria-label') || el.querySelector('img')?.alt || text(link)
        pushCard(title,price,link?.href,t,el.getAttribute?.('data-brand')||text(el.querySelector('[class*="brand"],[data-brand]')),sellerOf(t,el))
        if(cards.length>=30) break
      }
      // Anchor-ancestor road ALWAYS merged: hashed class names
      // (Konga) defeat card selectors, but a product link's near
      // ancestors hold its price. Five generic cards must not
      // suppress the road that finds the genuine card.
      for(const link of document.querySelectorAll('a[href]')){
        if(cards.length>=30) break
        if(!rendered(link)) continue
        if(!/\.html(?:[?#]|$)|\/product\/|\/item\/|\/dp\/|\/itm\//i.test(link.href)) continue
        let node=link, price='', title=link.getAttribute('aria-label')||link.querySelector('img')?.alt||text(link)
        for(let depth=0; depth<5 && node; depth+=1){
          const t=text(node)
          if(t.length>1500) break
          price=price||t.match(priceRe)?.[0]||''
          if(!title || title.length<8) title=text(node.querySelector?.('h2,h3,[class*="title"],[class*="name"]'))||title
          if(price && title && title.length>=8) break
          node=node.parentElement
        }
        pushCard(title,price,link.href,text(node),'',sellerOf(text(node),node))
      }
      const h1=text(document.querySelector('h1'))
      const heading=h1 || text(document.querySelector('[class*="result" i] h2, [class*="search" i] h2, h2'))
      const searchInputs=[...document.querySelectorAll('input[type="search"], input[name*="search" i], input[name="q"], input[name="query"], input[placeholder*="search" i], form[role="search"] input, input[type="text"]')]
        .filter(rendered)
      const searchValue=(searchInputs.find((el)=>el.value)?.value || '').trim()
      const bannerPresent=Boolean([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="popup" i], [class*="banner" i]')]
        .some((el)=>{const r=el.getBoundingClientRect();const st=getComputedStyle(el);if(!(r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'))return false;if(/ad-slot|banner-ad|top-banner-ad|dfp-ad/i.test(`${el.className} ${el.id}`))return false;if(el.closest('header,nav,[role="navigation"],[role="banner"]'))return false;const overlay=st.position==='fixed'||st.position==='sticky'||el.getAttribute('role')==='dialog'||el.getAttribute('aria-modal')==='true';return overlay&&r.width>=window.innerWidth*0.5&&r.height>=40&&r.bottom>0&&r.top<window.innerHeight}))
      return {title:document.title,url:location.href,wall,prices,cards,h1,heading,searchValue,bannerPresent,seller,structured,text:body}
    }
    if (k === 'applySearchQuery') {
      // Re-apply the query through the shop's own search box when the
      // URL query was dropped/redirected to generic results. Native
      // setter + input/change events for React-controlled inputs,
      // then form submit or the search button — never buy/checkout.
      const query=String(a.query||'').trim()
      const rendered=(el)=>{const r=el?.getBoundingClientRect?.();const st=el?getComputedStyle(el):null;return Boolean(r&&r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none'&&!el.disabled&&!el.readOnly)}
      const inputs=[...document.querySelectorAll('input[type="search"], input[name*="search" i], input[name="q"], input[name="query"], input[placeholder*="search" i], form[role="search"] input, input[type="text"]')]
        .filter(rendered)
        .sort((x,y)=>(/search/i.test(`${y.type} ${y.name} ${y.id} ${y.placeholder}`)?1:0)-(/search/i.test(`${x.type} ${x.name} ${x.id} ${x.placeholder}`)?1:0))
      const input=inputs[0]
      if(!input||!query) return {applied:false,value:'',submitted:false,url:location.href}
      input.scrollIntoView({block:'center'})
      input.focus()
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set
      if(setter) setter.call(input,query); else input.value=query
      input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:query}))
      input.dispatchEvent(new Event('change',{bubbles:true}))
      let submitted=false
      const form=input.closest('form')
      const button=[...(form||document).querySelectorAll('button, input[type="submit"], [role="button"]')]
        .filter(rendered)
        .find((el)=>{const label=(text(el)||el.getAttribute('aria-label')||el.value||'').trim()
          return /^(?:search|go|find)$/i.test(label) || el.type==='submit'})
      if(button && !/buy|checkout|cart|pay/i.test(text(button)||button.getAttribute('aria-label')||'')){
        button.click(); submitted=true
      } else if(form){
        if(typeof form.requestSubmit==='function') form.requestSubmit(); else form.submit()
        submitted=true
      } else {
        input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
        input.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',bubbles:true}))
      }
      return {applied:input.value===query,value:input.value,submitted,url:location.href}
    }
    if (k === 'applyPriceFilter') {
      // Apply the shop's own price sort/filter where it exists.
      const rendered=(el)=>{const r=el?.getBoundingClientRect?.();const st=el?getComputedStyle(el):null;return Boolean(r&&r.width>0&&r.height>0&&st.visibility!=='hidden'&&st.display!=='none')}
      for(const select of document.querySelectorAll('select')){
        if(!rendered(select)) continue
        const option=[...select.options].find((o)=>/price.*(?:low|asc)|lowest|cheapest/i.test(`${o.text} ${o.value}`))
        if(option){
          select.focus(); select.value=option.value
          select.dispatchEvent(new Event('input',{bubbles:true}))
          select.dispatchEvent(new Event('change',{bubbles:true}))
          return {clicked:true,label:text(option)||option.value,url:location.href}
        }
      }
      const control=[...document.querySelectorAll('button, a[href], [role="button"], [role="option"], label')]
        .filter(rendered)
        .find((el)=>{const label=(text(el)||el.getAttribute('aria-label')||'').trim()
          return label.length<=60 && /^(?:price\s*:\s*)?(?:low(?:est)?\s*(?:to\s*high)?|sort(?:\s*by)?\s*price|price\s*low|cheapest(?:\s*first)?)$/i.test(label)
            && !/buy|checkout|cart|pay/i.test(label)})
      if(control){ control.scrollIntoView({block:'center'}); control.click()
        return {clicked:true,label:(text(control)||control.getAttribute('aria-label')||'').trim(),url:location.href} }
      return {clicked:false,label:'',url:location.href}
    }
    if (k === 'githubSearch') {
      const reserved = new Set(['search','login','join','features','topics','explore','marketplace','sponsors','enterprise','pricing','solutions','resources','open-source','security','settings','notifications','orgs','users','about','contact','apps','collections','events','pulls','issues','codespaces','dashboard','new','organizations','account','customer-stories','readme','why-github','team','business','nonprofit','education','personal','mobile','desktop','cli','actions','packages','code-review','issues-home'])
      const domOrder = new Map([...document.querySelectorAll('a[href]')].map((el,i)=>[el,i]))
      const seen=new Set(); const repos=[]
      const add=(a,card)=>{
        if(!a || a.closest('header, nav, footer, [role="navigation"]')) return
        let u; try{u=new URL(a.href)}catch{return}
        if(u.hostname!=='github.com') return
        const parts=u.pathname.split('/').filter(Boolean)
        if(parts.length!==2 || reserved.has(parts[0].toLowerCase()) || reserved.has(parts[1].toLowerCase())) return
        const full=`${parts[0]}/${parts[1]}`
        if(seen.has(full.toLowerCase())) return
        const label=text(a)
        const cardText=text(card||a)
        // A repository result names owner/repo (or repo) inside a
        // result card; marketing links (enterprise/startups) never do.
        if(!card && normLabel(label)!==normLabel(full) && normLabel(label)!==normLabel(parts[1])) return
        seen.add(full.toLowerCase())
        const stars=(/(\d[\d,.]*\s*[kKmM]?)\s*(?:stars?\b|★)/.exec(cardText)?.[1]||'').trim()
        repos.push({href:u.href, fullName:full, owner:parts[0], name:parts[1], text:label, description:cardText.slice(0,500), stars, domIndex:domOrder.get(a)??0})
      }
      function normLabel(v){return String(v||'').toLowerCase().replace(/[^a-z0-9/]+/g,'')}
      const cardSel='[data-testid="results-list"] > div, [data-testid="results-list"] li, ul.repo-list li, .repo-list-item, main li, main article, [class*="Box-row"]'
      for(const card of document.querySelectorAll(cardSel)){
        for(const a of card.querySelectorAll('a[href]')) add(a,card)
      }
      if(!repos.length){
        for(const a of document.querySelectorAll('main a[href], a[href]')) add(a,null)
      }
      repos.sort((x,y)=>x.domIndex-y.domIndex)
      return {title:document.title,url:location.href,repos:repos.map(({domIndex,...r})=>r),links,text:document.body?.innerText||''}
    }
    if (k === 'githubRepo' || k === 'githubLanguage') {
      const body = document.body?.innerText || ''
      const match = /Languages\s+([A-Za-z#+.]+)\s+([\d.]+%)/i.exec(body) ||
        /([A-Za-z#+.]+)\s+([\d.]+%)\s*(?:\n|$)/.exec(body)
      const starEl=document.querySelector('#repo-stars-counter-star, a[href$="/stargazers"] span, a[href$="/stargazers"]')
      let stars=text(starEl)
      if(!/\d/.test(stars)) stars=starEl?.getAttribute?.('aria-label')||starEl?.getAttribute?.('title')||''
      const starMatch=/(\d[\d,.]*\s*[kKmM]?)/.exec(stars||'')
      stars=starMatch?starMatch[1].trim():''
      if(!stars){
        const m=/(\d[\d,.]*\s*[kKmM]?)\s+stars?\b/i.exec(body); stars=m?m[1].trim():''
      }
      const commitLinks=[...document.querySelectorAll('a[href*="/commit/"]')]
      const commitEl=commitLinks.find(el=>text(el).length>=4 && !/^[0-9a-f]{7,40}$/i.test(text(el))) || commitLinks[0]
      const timeEl=document.querySelector('relative-time[datetime], time[datetime]')
      const lastCommit={
        message: commitEl?text(commitEl).slice(0,240):'',
        href: commitEl?.href||'',
        date: timeEl?.getAttribute?.('datetime')||timeEl?.getAttribute?.('title')||'',
        relative: timeEl?text(timeEl):'',
      }
      const forkEl=document.querySelector('#repo-network-counter, a[href$="/forks"] span, a[href$="/forks"]')
      let forks=text(forkEl)
      if(!/\d/.test(forks)) forks=forkEl?.getAttribute?.('aria-label')||forkEl?.getAttribute?.('title')||''
      forks=(/(\d[\d,.]*\s*[kKmM]?)/.exec(forks||'')?.[1]||'').trim()
      if(!forks){ const m=/(\d[\d,.]*\s*[kKmM]?)\s+forks?\b/i.exec(body); forks=m?m[1].trim():'' }
      const licenceLink=[...document.querySelectorAll('a[href]')]
        .find((el)=>/\/blob\/[^/]+\/LICENSE/i.test(el.href) || /licen[cs]e/i.test(text(el)) && text(el).length<80)
      let licence=licenceLink?text(licenceLink):''
      if(!licence){ const m=/\b(MIT|Apache(?: License)?(?: 2\.0)?|GPL(?:-3\.0|-2\.0)?|BSD(?:-3-Clause|-2-Clause)?|MPL(?:-2\.0)?|AGPL(?:-3\.0)?|Unlicense|ISC)\b[^\n]{0,20}licen[cs]e/i.exec(body); licence=m?m[0].trim():'' }
      licence=licence.replace(/^licen[cs]e:?\s*/i,'').slice(0,80)
      const pathParts=location.pathname.split('/').filter(Boolean)
      const fullName=pathParts.length>=2?`${pathParts[0]}/${pathParts[1]}`:''
      const aboutEl=[...document.querySelectorAll('h2')].find((el)=>/^about$/i.test(text(el)))
      const aboutRoot=aboutEl?.closest('div')?.parentElement
      const aboutP=aboutRoot ? [...aboutRoot.querySelectorAll('p')].map((el)=>text(el)).find((t)=>t.length>=10) : ''
      const aboutText=aboutRoot ? text(aboutRoot) : ''
      const description=(aboutP || (aboutText.replace(/^About\s*/i,'').split(/\b(?:Topics|Resources|Readme|License|Code of conduct|Security policy|Activity|Custom properties|Stars|Watchers|Forks)\b/i)[0]||'').trim()).slice(0,500)
        || document.querySelector('meta[name="description"]')?.content || ''
      return {
        title: document.title, url: location.href, fullName,
        language: match?.[1] || '', percent: match?.[2] || '',
        stars, forks, licence, lastCommit, description, text: body,
      }
    }
    return {}
  }, { kind, arg, extractSource: EXTRACT_VISIBLE_HEADINGS_SOURCE })
  if (gate?.control && (takeoverHappenedSince(gate.control, snapshot) || gate.control.mode === 'takeover')) {
    // Freeze until hand-back. Read extracts re-read the owner's page
    // (the in-flight read is stale); mutating extracts already acted
    // before takeover began, so they freeze and return — the caller
    // re-observes fresh before claiming anything.
    await waitWhileTakeover({ page, control: gate.control, signal: gate.signal, onProgress: gate.onProgress })
    throwIfStopped(gate.signal, gate.control)
    if (!MUTATING_EXTRACTS.has(kind)) return extract(page, kind, arg)
  }
  return result
}

const partial = (answer, steps) => ({
  state: 'partial', verified: false, answer, steps, stepsTaken: steps.length, elapsedMs: 0,
})
const done = (answer, steps) => ({
  state: 'done', verified: true, answer, steps, stepsTaken: steps.length, elapsedMs: 0,
})

const tokens = (v) => clean(v).toLowerCase().split(/[^a-z0-9]+/).filter((t)=>t.length>1)

// Exact channel entity selection: "MrBeast" is the main channel, not
// "MrBeast Gaming" (and vice versa when Gaming is requested). Exact
// name/handle wins absolutely; qualified siblings are penalised for
// every extra qualifier word, subscriber size only breaks exact ties.
export function isExactYouTubeChannel(channel, term) {
  const wanted = norm(term)
  if (!wanted || !channel) return false
  const hrefHandle = (() => { try { return decodeURIComponent(new URL(channel.href).pathname.split('/').filter(Boolean)[0] || '').replace(/^@/, '') } catch { return '' } })()
  return [channel.name, clean(channel.handle).replace(/^@/, ''), hrefHandle]
    .some((identity) => identity && norm(identity) === wanted)
}
export function selectYouTubeChannel(channels, term) {
  const wanted = norm(term)
  const wantedWords = clean(term).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const subsValue = (value) => {
    const m = /([\d.,]+)\s*([KMB])?/i.exec(String(value || ''))
    if (!m) return 0
    return Number(m[1].replace(/,/g, '')) * ({ K: 1e3, M: 1e6, B: 1e9 }[String(m[2] || '').toUpperCase()] || 1)
  }
  const score = (channel) => {
    const name = clean(channel?.name)
    const handle = clean(channel?.handle).replace(/^@/, '')
    const hrefHandle = (() => { try { return decodeURIComponent(new URL(channel?.href).pathname.split('/').filter(Boolean)[0] || '').replace(/^@/, '') } catch { return '' } })()
    const identities = [name, handle, hrefHandle].filter(Boolean)
    let best = -Infinity
    for (const identity of identities) {
      const compact = norm(identity)
      const words = identity.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
      const extra = Math.max(0, words.length - wantedWords.length)
      let value = overlapScore(term, identity) * 100 - extra * 35
      if (compact === wanted) value = 1000
      else if (compact.startsWith(wanted)) value = Math.max(value, 520 - extra * 60 - Math.max(0, compact.length - wanted.length))
      else if (compact.includes(wanted)) value = Math.max(value, 320 - extra * 40)
      best = Math.max(best, value)
    }
    return best + Math.min(20, Math.log10(subsValue(channel?.subscribers) + 1))
  }
  const ranked = [...(channels || [])].map((channel) => ({ channel, score: score(channel) }))
    .sort((a, b) => b.score - a.score)
  return ranked[0]?.score > 0 ? ranked[0].channel : null
}
function overlapScore(term, candidate) {
  const wanted=tokens(term); if(!wanted.length) return 0
  const hay=new Set(tokens(candidate))
  return wanted.filter((t)=>hay.has(t)).length / wanted.length
}

// ---- Genuine brand/model identity for price selection ----
// Overlap alone crowned "Calus Airpods Pro" for an AirPods Pro ask:
// it shares every model token. Identity is stricter and general:
// a specific branded model keeps its brand/model/variant, an unknown
// or different leading brand is a lookalike, and accessories /
// replicas / "compatible with" listings are not the product itself
// unless that is what was asked for. A model-only genuine title
// ("AirPods Pro With Wireless Charging Case", no Apple word) still
// passes; a different brand in front of the model never does.
const KNOWN_BRANDS = new Set(('apple samsung google microsoft sony lg hp dell lenovo asus acer msi nvidia amd intel bose jbl beats sennheiser anker soundcore oraimo tecno infinix itel xiaomi huawei honor oppo vivo realme nokia motorola nothing dyson philips panasonic toshiba hisense tcl canon nikon gopro dji logitech razer corsair steelseries hyperx calus generic unbranded').split(' '))
const BRAND_SIGNATURES = [
  [/\b(?:airpods?|iphone|ipad|macbook|imac|homepod)\b|\bapple\s+watch\b/, ['apple']],
  [/\bgalaxy\s*(?:buds|watch|tab|z\b|s\d|a\d)|\bgalaxybuds/, ['samsung']],
  [/\bpixel\b/, ['google']],
  [/\b(?:surface|xbox)\b/, ['microsoft']],
  [/\b(?:playstation|ps5|ps4)\b|\bw[hf]-?1000xm/, ['sony']],
  [/\bthinkpad\b/, ['lenovo']],
  [/\b(?:rog|zenbook|vivobook)\b/, ['asus']],
  [/\b(?:omen|pavilion)\b/, ['hp']],
  [/\b(?:inspiron|xps|alienware)\b/, ['dell']],
  [/\b(?:redmi|poco)\b/, ['xiaomi']],
]
const PRODUCT_CATEGORIES = new Set(('headphones headphone earbuds earbud earphones earphone phone smartphone laptop tablet watch speaker charger cable adapter case cover shoes shoe sneaker sneakers tv television monitor keyboard mouse console camera printer fridge freezer washing machine microwave blender kettle fan router modem drone bicycle').split(' '))
const ACCESSORY_TOKENS = new Set(('case cover pouch sleeve strap band protector film glass holder stand dock mount skin bumper shell eartips tips cushion cushions pad pads').split(' '))
const VARIANT_TOKENS = new Set(('pro max ultra plus mini lite fe xl xs xr se air neo prime edge fold flip note').split(' '))
const PREFIX_DESCRIPTORS = new Set(('new latest genuine original authentic premium official wireless bluetooth smart portable rechargeable noise cancelling canceling anc tws true stereo buy shop best top quality high free shipping sale deal offer imported uk used refurbished sealed boxed electronics electronic gadget gadgets jumia konga amazon ebay aliexpress temu shein nigeria ng store shop mall the a an with and for in on of by').split(' '))
const productTokens = (v) => clean(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((t) => ({
  airpod: 'airpods', earbud: 'earbuds', earphone: 'earphones', headphone: 'headphones',
  second: '2', third: '3', fourth: '4', fifth: '5', ii: '2', iii: '3', '1st': '1', '2nd': '2', '3rd': '3', '4th': '4', '5th': '5',
}[t] || t))
export function expectedProductBrands(term) {
  const raw = clean(term).toLowerCase()
  const brands = new Set(productTokens(term).filter((t) => KNOWN_BRANDS.has(t) && t !== 'generic' && t !== 'unbranded'))
  for (const [re, found] of BRAND_SIGNATURES) if (re.test(raw)) found.forEach((b) => brands.add(b))
  return [...brands]
}
export function productIdentityScore(term, title) {
  const queryRaw = clean(term)
  const titleRaw = clean(title)
  if (!queryRaw || !titleRaw) return 0
  const q = productTokens(queryRaw).filter((t) => !['genuine','original','authentic','the','a','an','buy','price','listing','product','item','generation','gen'].includes(t))
  const t = productTokens(titleRaw)
  if (!q.length || !t.length) return 0
  const brands = expectedProductBrands(queryRaw)
  const queryAccessory = q.some((x) => ACCESSORY_TOKENS.has(x) || ['charger','cable','adapter'].includes(x))
  const titleText = ` ${t.join(' ')} `
  if (!/\b(?:replica|clone|copy)\b/i.test(queryRaw) &&
      /\b(?:replica|clone|imitation|lookalike|look alike|inspired by|compatible with|compatible for|replacement for|generic)\b/i.test(titleRaw)) return 0
  if (!queryAccessory && /\bfor\b/i.test(titleRaw)) {
    const beforeFor = productTokens(titleRaw.split(/\bfor\b/i)[0])
    if (beforeFor.some((x) => ACCESSORY_TOKENS.has(x) || ['replacement','compatible','charger','cable','adapter','earbuds','earphones'].includes(x))) return 0
  }
  let core = q.filter((x) => !brands.includes(x))
  const coreWithoutCategory = core.filter((x) => !PRODUCT_CATEGORIES.has(x))
  if (coreWithoutCategory.length) core = coreWithoutCategory
  const titleSet = new Set(t)
  // Spec identity is hard: 65W USB-C is not a 20W or USB-A charger,
  // and a cable is not a charger. Generic overlap must never crown
  // a different-spec listing as the same product (EX-08).
  const specRe = /^(\d+(?:\.\d+)?)(w|mah|gb|tb|hz|mp|inch|in)$/
  for (const token of q) {
    const m = specRe.exec(token)
    if (m && !titleSet.has(token)) return 0
    if (m && t.some((x) => { const n = specRe.exec(x); return n && n[2] === m[2] && n[1] !== m[1] })) return 0
  }
  const usbType = (tokens) => {
    const joined = tokens.join(' ')
    if (/\busb c\b|\btype c\b/.test(joined)) return 'c'
    if (/\busb a\b|\btype a\b/.test(joined)) return 'a'
    return ''
  }
  const wantedUsb = usbType(q)
  if (wantedUsb && usbType(t) !== wantedUsb) return 0
  if (q.includes('charger') && t.includes('cable') && !t.includes('charger') && !t.includes('adapter')) return 0
  const corePresent = core.filter((x) => titleSet.has(x) ||
    t.join('').includes(x) ||
    x.split(/(?<=\D)(?=\d)|(?<=\d)(?=\D)/).every((part) => titleSet.has(part)))
  const distinctive = /[a-z][A-Z]/.test(queryRaw) ||
    q.some((x) => /[a-z]\d|\d[a-z]/.test(x) && !/^\d+(?:w|mah|gb|tb|hz|mp|inch)$/.test(x) && !/^usb\d?$/.test(x)) ||
    brands.length > 0 ||
    (core.length >= 2 && VARIANT_TOKENS.has(core[core.length - 1]) && !PRODUCT_CATEGORIES.has(core[0])) ||
    (core.length >= 2 && /^\d+$/.test(core[core.length - 1]) && !PRODUCT_CATEGORIES.has(core[0]))
  if (distinctive && corePresent.length < core.length) return 0
  if (!distinctive && corePresent.length / core.length < 0.5) return 0
  const modelHead = core.find((x) => !VARIANT_TOKENS.has(x) && !/^\d+$/.test(x)) || core[0]
  const headIndex = t.findIndex((x) => x === modelHead || x.startsWith(modelHead) || modelHead.startsWith(x))
  if (distinctive && headIndex > 0) {
    const prefix = t.slice(0, headIndex).filter((x) =>
      !PREFIX_DESCRIPTORS.has(x) && !brands.includes(x) && !PRODUCT_CATEGORIES.has(x) &&
      !/^\d+$/.test(x) && !/^(?=.*\d)(?=.*[a-z])[a-z0-9]{4,}$/.test(x))
    if (prefix.length) return 0
  }
  if (brands.length && headIndex >= 0) {
    const foreign = t.slice(0, headIndex + 1)
      .filter((x) => KNOWN_BRANDS.has(x) && !brands.includes(x))
    if (foreign.length) return 0
  }
  if (headIndex >= 0) {
    const queryVariants = new Set(q.filter((x) => VARIANT_TOKENS.has(x)))
    const variantRun = []
    for (const x of t.slice(headIndex + core.length, headIndex + core.length + 4)) {
      if (/^\d+$/.test(x) && !variantRun.length) continue
      if (!VARIANT_TOKENS.has(x)) break
      variantRun.push(x)
    }
    if (variantRun.some((v) => !queryVariants.has(v))) return 0
    if (queryVariants.size && ![...queryVariants].every((v) => titleSet.has(v))) return 0
    if (!queryAccessory) {
      const headAfterCore = t[headIndex + core.length]
      if (headAfterCore && ACCESSORY_TOKENS.has(headAfterCore)) return 0
      if (t.slice(0, headIndex).some((x) => ACCESSORY_TOKENS.has(x))) return 0
    }
  }
  const coverage = corePresent.length / core.length
  const exactPhrase = titleText.includes(` ${core.join(' ')} `) ? 0.2 : 0
  const brandBonus = brands.some((b) => titleSet.has(b)) ? 0.15 : 0
  const leadBonus = headIndex <= 1 ? 0.1 : 0
  return Math.min(1, 0.45 + coverage * 0.25 + exactPhrase + brandBonus + leadBonus)
}
async function waitExtract(session, kind, predicate, attempts=4, arg={}, delayMs=900) {
  throwIfStopped(session.__bizSignal, session.__bizControl)
  let result=await raceCancellation(() => extract(session.page,kind,arg), session.__bizSignal, session.__bizControl).catch((error) => { if (isCancellationError(error, session.__bizSignal)) throw error; return {} })
  const signature=(r)=>JSON.stringify([r?.url,r?.title,r?.wall,r?.heading,r?.searchValue,(r?.cards||[]).length,(r?.prices||[]).length,(r?.links||[]).length,String(r?.text||'').length])
  let lastSignature=signature(result); let stableRounds=0
  for(let i=0; i<attempts && !predicate(result); i+=1){
    await gateTakeover({ page: session.page, control: session.__bizControl, signal: session.__bizSignal, onProgress: session.__bizOnProgress })
    await abortableDelay(delayMs, session.__bizSignal, session.__bizControl)
    await gateTakeover({ page: session.page, control: session.__bizControl, signal: session.__bizSignal, onProgress: session.__bizOnProgress })
    throwIfStopped(session.__bizSignal, session.__bizControl)
    // Shops lazy-render product grids on scroll; scroll every round.
    await extract(session.page,'scroll').catch(()=>{})
    result=await extract(session.page,kind,arg).catch(()=>result)
    const sig=signature(result)
    stableRounds=sig===lastSignature?stableRounds+1:0
    lastSignature=sig
    // Settled page that is not changing: stop burning the full
    // relevance budget on every alternate road.
    if(stableRounds>=2) break
  }
  return result
}
function mdnCanonicalUrl(term) {
  const parts=term.split('.')
  if(parts.length<2) return /^[A-Z][A-Za-z0-9_$]*$/.test(term)
    ? `https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/${encodeURIComponent(term)}` : null
  const [root,...rest]=parts
  const leaf=rest[rest.length-1]
  const owner=rest.includes('prototype') ? root : (rest.length>1 ? rest[rest.length-2] : root)
  // Verified after opening by exact H1/title; this is only a fallback
  // road when MDN search results have not rendered.
  return `https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/${encodeURIComponent(owner)}/${encodeURIComponent(leaf)}`
}
const SHOP_DOMAINS={jumia:'jumia.com.ng',konga:'konga.com',amazon:'amazon.com',ebay:'ebay.com',aliexpress:'aliexpress.com',temu:'temu.com',shein:'shein.com'}
function productQueryVariants(term) {
  const variants = new Set([clean(term)])
  const withoutGeneration = clean(term).replace(/\([^)]*\)/g, ' ').replace(/\b\d+(?:st|nd|rd|th)\s+generation\b/gi, ' ').replace(/\s+/g, ' ').trim()
  if (withoutGeneration) variants.add(withoutGeneration)
  const brands = expectedProductBrands(term)
  for (const brand of brands) {
    if (!new RegExp(`\\b${brand}\\b`, 'i').test(term)) variants.add(`${brand} ${withoutGeneration || term}`)
    variants.add(clean(term).replace(new RegExp(`\\b${brand}\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim())
  }
  return [...variants].filter(Boolean).slice(0, 4)
}
// Was the search query actually applied by the shop? Evidence: the
// URL search parameter, the on-page search box value, or the results
// heading/title naming the term. Generic recommendation pages (the
// Konga failure) satisfy none of these and must keep settling /
// re-apply, never be accepted as "searched".
export function priceQueryApplied(result, term) {
  if (!result || !term) return false
  const wanted = productTokens(term).filter((t) => t.length > 1)
  if (!wanted.length) return false
  const matches = (value) => {
    const hay = new Set(productTokens(value))
    return wanted.every((t) => hay.has(t) || [...hay].some((h) => h.startsWith(t) || t.startsWith(h)))
  }
  const cards = result.cards || []
  const relevant = cards.filter((c) => matches(c.title || '')).length
  // Rendered relevance is the proof. Konga kept ?query= and the typed
  // search value while rendering 42,093 generic results (chat
  // 82bfc811): URL/search-box/heading alone must never count when
  // the rendered cards are generic. A lone lookalike naming the
  // model also does not prove a genuine search applied.
  if (cards.length >= 4) return relevant >= 2 && relevant / cards.length >= 0.2
  if (relevant >= 1) return true
  if (cards.length) return false
  return Boolean((result.heading && matches(result.heading)) ||
    (result.title && /results?|search/i.test(result.title) && matches(result.title)))
}

function alternateSearchUrls(plan) {
  const q=encodeURIComponent(plan.term)
  const variantUrls = productQueryVariants(plan.term).slice(1).flatMap((variant) => {
    const v = encodeURIComponent(variant)
    return {
      jumia:[`https://www.jumia.com.ng/catalog/?q=${v}`],
      konga:[`https://www.konga.com/search?query=${v}`],
      amazon:[`https://www.amazon.com/s?k=${v}`],
      ebay:[`https://www.ebay.com/sch/i.html?_nkw=${v}`],
      aliexpress:[`https://www.aliexpress.com/wholesale?SearchText=${v}`],
      temu:[`https://www.temu.com/search_result.html?search_key=${v}`],
      shein:[`https://www.shein.com/pdsearch/${v}/`],
    }[plan.topic] || []
  })
  const base = {
    jumia:[`https://www.jumia.com.ng/?q=${q}`,`https://www.jumia.com.ng/catalog/?q=${q}&sort=price_low_to_high`,`https://jumia.com.ng/catalog/?q=${q}`],
    konga:[`https://www.konga.com/search?search=${q}`,`https://konga.com/search?query=${q}`,`https://www.konga.com/search?query=${q}&sort=price_low_to_high`,`https://www.konga.com/catalogsearch/result/?q=${q}`],
    amazon:[`https://www.amazon.com/s?k=${q}&ref=nb_sb_noss`],
    ebay:[`https://www.ebay.com/sch/i.html?_nkw=${q}&_sop=12`,`https://www.ebay.co.uk/sch/i.html?_nkw=${q}`],
    aliexpress:[`https://www.aliexpress.com/wholesale?SearchText=${q}&SortType=price_asc`],
    temu:[`https://www.temu.com/search_result.html?search_key=${q}&search_method=user`],
    shein:[`https://www.shein.com/pdsearch/${q}/?ici=s1`],
  }[plan.topic]||[]
  // Brand-qualified variants first (genuine identity), then base
  // roads; deduped. Konga's legacy catalogsearch/sort roads are last
  // because they can reset the query to generic results.
  return [...new Set([...variantUrls, ...base])]
}
// Subscriber count evidence in every shape the live header uses
// (2026-12-20 Oracle probe, MrBeast): visible metadata row
// "@MrBeast 531M 1K" (no "subscribers", no bullet separators — the
// second number is the video count), aria-label "531 million
// subscribers, 1K videos", plus the older "@handle • 531M
// subscribers • 992 videos" and plain "531M subscribers". All
// normalise to compact "<n> subscribers" so header, search-card and
// screenshot-binding claims compare equal. Header-bound callers only:
// never run this over whole-page text (other channels leak in).
export function subscriberEvidence(text) {
  const value = String(text || '')
  const explicit = /(\d[\d.,]*\s*[KMB]?)\s+subscribers/i.exec(value)?.[0]
  if (explicit) return explicit.replace(/\s+/g, ' ')
  const longForm = /(\d[\d.,]*)\s*(thousand|million|billion)\s+subscribers/i.exec(value)
  if (longForm) {
    const suffix = { thousand: 'K', million: 'M', billion: 'B' }[longForm[2].toLowerCase()]
    return `${longForm[1]}${suffix} subscribers`
  }
  const metadata = /@[\w.-]+\s*[•·]?\s*(\d[\d.,]*\s*[KMB])\s*[•·]?\s*[\d.,]+\s*[KMB]?\s*(?:videos)?\b/i.exec(value)
    || /@[\w.-]+\s*[•·]\s*(\d[\d.,]*\s*[KMB]?)\s*[•·]/i.exec(value)
  return metadata ? `${metadata[1].replace(/\s+/g, '')} subscribers` : null
}

export function normalizeYouTubeObservation(raw = {}) {
  const subs = (v) => subscriberEvidence(clean(v)) || ''
  const seenV = new Set(); const videos = []
  for (const v of raw.videos || []) {
    let title = clean(v.title).replace(/^(?:now playing\s+)?\d{1,2}:\d{2}(?::\d{2})?\s+/i,'').replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/,'')
    const href = clean(v.href); if (!title || !/\/(?:watch\?|shorts\/)/.test(href)) continue
    let id = href; try { const u=new URL(href); id=u.searchParams.get('v') || u.pathname } catch {}
    const key = `${id}|${norm(title)}`; if (seenV.has(key) || seenV.has(norm(title))) continue
    seenV.add(key); seenV.add(norm(title))
    videos.push({ title, href, channel: clean(v.channel), views: clean(v.views), age: clean(v.age) })
  }
  const seenC = new Set(); const channels = []
  for (const c of raw.channels || []) {
    const href=clean(c.href).replace(/\/$/,''); if (!href || seenC.has(norm(href))) continue; seenC.add(norm(href))
    channels.push({ name:clean(c.name), handle:clean(c.handle), subscribers:subs(c.subscribers), href })
  }
  const header = raw.header ? { name:clean(raw.header.name), handle:clean(raw.header.handle), subscribers:subs(raw.header.subscribers), href:clean(raw.header.href||raw.url) } : null
  return { title:clean(raw.title), url:clean(raw.url), header, channels, videos }
}
export function verifyYouTubeEvidence(answer, observation, selectedChannel = null) {
  const allowedSubs = [observation?.header?.subscribers, selectedChannel?.subscribers].filter(Boolean).map(norm)
  const claims = [...String(answer||'').matchAll(/\d[\d.,]*\s*[KMB]?\s+subscribers/gi)].map(m=>norm(m[0]))
  if (claims.some(c=>!allowedSubs.includes(c))) return false
  const titles = new Set((observation?.videos||[]).map(v=>norm(v.title)))
  // Numbered items under a Latest/Visible/results heading only;
  // trailing report lines (most viewed, screenshot notes) are not
  // list items and must not fail or enter the verification.
  const listed = /(?:Latest videos[^\n:]*|Visible videos|YouTube results[^\n:]*):\s*\n([\s\S]+)$/i.exec(answer||'')?.[1] || ''
  const items = listed.split(/\n/)
    .map(x=>/^\s*\d+\.\s+(.+)$/.exec(x)?.[1] || '')
    .map(x=>clean(x).replace(/\s+\((?:[\d.,]+\s*[KMB]?\s+views|[\d.,]+\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago)\)$/i, ''))
    .filter(Boolean)
  if (items.some(t=>!titles.has(norm(t)))) return false
  // Latest ordering: listed titles must appear in the observation's
  // own order (the Videos-tab grid order), never re-sorted.
  if (/^Latest videos/im.test(answer || '') && items.length > 1) {
    const order = (observation?.videos || []).map(v => norm(v.title))
    const positions = items.map(t => order.indexOf(norm(t)))
    if (positions.some((p, i) => p < 0 || (i > 0 && p <= positions[i - 1]))) return false
  }
  const channelClaim = /^Channel:\s*([^\n(]+)/im.exec(answer||'')?.[1]
  if (channelClaim) {
    const allowed=[observation?.header?.name, selectedChannel?.name].filter(Boolean).map(norm)
    if (allowed.length && !allowed.includes(norm(channelClaim))) return false
  }
  return true
}


const GITHUB_RESERVED = new Set(['search','login','join','features','topics','explore','marketplace','sponsors','enterprise','pricing','solutions','resources','open-source','security','settings','notifications','orgs','users','about','contact','apps','collections','events','pulls','issues','codespaces','dashboard','new','organizations','account','customer-stories','readme','why-github','team','business','nonprofit','education','personal','mobile','desktop','cli','actions','packages'])
export function normalizeGitHubSearchObservation(raw = {}) {
  const seen = new Set(); const repos = []
  const candidates = [...(raw.repos || []), ...(raw.links || []).map((l) => ({ href: l.href, text: l.text }))]
  for (const item of candidates) {
    let url; try { url = new URL(item.href) } catch { continue }
    if (url.hostname !== 'github.com') continue
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 2) continue
    const [owner, name] = parts
    if (GITHUB_RESERVED.has(owner.toLowerCase()) || GITHUB_RESERVED.has(name.toLowerCase())) continue
    const fullName = `${owner}/${name}`
    const label = clean(item.text || item.fullName)
    const fromCard = Boolean(item.fullName || item.owner)
    // Bare links must name owner/repo or the repo itself; a nav or
    // marketing link that merely contains the term is not a result.
    if (!fromCard && norm(label) !== norm(fullName) && norm(label) !== norm(name)) continue
    if (seen.has(norm(fullName))) continue
    seen.add(norm(fullName))
    repos.push({ href: url.href, fullName, owner, name, text: label, description: clean(item.description).slice(0,500), stars: clean(item.stars) })
  }
  return { title: clean(raw.title), url: clean(raw.url), repos }
}
export function parseDocsSyntaxFromText(textValue, term) {
  const text = String(textValue || '').replace(/\\n/g, '\n').replace(/\\"/g, '"')
  const leaf = String(term || '').split('.').pop()
  // MDN index.json: syntax prose block id="syntax" with HTML code.
  const syntaxBlock = /"id":"syntax"[\s\S]{0,2000}?<code>([\s\S]{0,1000}?)<\/code>/.exec(text)?.[1]
  if (syntaxBlock) {
    const code = syntaxBlock.replace(/<[^>]+>/g, '')
    const cleaned = cleanDocsSyntax(code, term)
    if (cleaned) {
      const retBlock = /"id":"return_value"[\s\S]{0,1500}?<p>([\s\S]{0,500}?)<\/p>/.exec(text)?.[1]
      const retText = clean((retBlock || '').replace(/<[^>]+>/g, '')) || clean(/"id":"return_value"[\s\S]{0,2000}?"value":"([^"]{10,500})"/.exec(text)?.[1] || '')
      return { syntax: cleaned, returnValue: retText.slice(0, 500) }
    }
  }
  const lines = text.split('\n').map((x) => x.trim()).filter(Boolean)
  const syntaxAt = lines.findIndex((x) => /^#{0,3}\s*syntax$/i.test(x))
  let syntax = ''
  if (syntaxAt >= 0) {
    const section = []
    for (const line of lines.slice(syntaxAt + 1, syntaxAt + 12)) {
      if (/^#{0,3}\s*(parameters|return value|description|examples?|specifications|browser compatibility)$/i.test(line)) break
      if (line.includes('(') && line.length < 500) section.push(line)
      if (section.length >= 4) break
    }
    syntax = [...new Set(section)].join(' ')
  }
  if (!syntax && leaf) {
    const esc = leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = [...text.matchAll(new RegExp(`((?:[A-Za-z_$][\\w$]*\\.)*)\\b${esc}\\s*\\(([^)]{1,200})\\)`, 'g'))]
      .map((m) => `${m[1] || ''}${leaf}(${m[2].trim()})`)
      .filter((x) => !/\b(?:if|while|for|return)\b/.test(x))
    syntax = [...new Set(found)].slice(0, 4).join(' ')
  }
  let returnValue = ''
  const retAt = lines.findIndex((x) => /^#{0,3}\s*return value$/i.test(x))
  if (retAt >= 0) returnValue = lines.slice(retAt + 1, retAt + 4).find((x) => x.length >= 10) || ''
  return { syntax: (cleanDocsSyntax(syntax, term) || clean(syntax)).slice(0, 1200), returnValue: clean(returnValue).slice(0, 500) }
}
export function parseDocsExplanationFromText(textValue, term) {
  const text = String(textValue || '').replace(/\\n/g, '\n').replace(/\\"/g, '"')
  const leaf = String(term || '').split('.').pop()
  const strip = (html) => clean(String(html || '').replace(/<[^>]+>/g, ' '))
  for (const id of ['summary', 'description']) {
    const block = new RegExp(`"id":"${id}"[\\s\\S]{0,3000}?<p>([\\s\\S]{40,1200}?)</p>`).exec(text)?.[1]
    const value = strip(block)
    if (value.length >= 40) return value.slice(0, 900)
  }
  const meta = /"summary"\s*:\s*"([^"]{40,900})"/.exec(text)?.[1]
  if (meta && (!leaf || meta.toLowerCase().includes(leaf.toLowerCase()))) return clean(meta).slice(0, 900)
  const beforeSyntax = text.split(/\n\s*Syntax\s*\n/i)[0]
  const paras = beforeSyntax.split(/\n+/).map((x) => clean(x))
    .filter((t) => t.length >= 60 && t.length <= 900 &&
      !/^(?:skip to|mdn|references|guides|learn|about|blog|sign in|get mdn|in this article)/i.test(t))
  return (paras.find((t) => leaf && t.toLowerCase().includes(leaf.toLowerCase())) || '').slice(0, 900)
}
export function parseDocsParametersFromText(textValue, names = []) {
  const text = String(textValue || '')
  const wanted = [...new Set((names || []).filter(Boolean))]
  if (!wanted.length) return []
  // index.json / page text: parameter name followed by its prose.
  const out = []
  for (const name of wanted) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const patterns = [
      new RegExp(`\\b${esc}\\b(?:\\s+Optional)?[^A-Za-z0-9]{0,12}((?:A|An|The|Value|Function|Object)[^\\n]{20,420})`, 'i'),
      new RegExp(`"id":"parameters"[\\s\\S]{0,6000}?\\b${esc}\\b[\\s\\S]{0,80}?<p>([\\s\\S]{20,420}?)</p>`, 'i'),
    ]
    for (const re of patterns) {
      const m = re.exec(text)
      const desc = clean((m?.[1] || '').replace(/<[^>]+>/g, ' '))
      if (desc.length >= 20 && /^[A-Z]/.test(desc) && !/syntax|return value/i.test(desc.slice(0, 40)) && !/"isH3"|"content"|<\/?[a-z]+>|\\n|console\.log|const\s+\w+\s*=/.test(desc)) { out.push({ name, description: desc.slice(0, 420) }); break }
    }
  }
  return out
}
export function cleanDocsSyntax(value, term) {
  const qualified = String(term || '').trim()
  const leaf = qualified.split('.').pop()
  if (!leaf) return clean(value)
  const owner = qualified.slice(0, Math.max(0, qualified.length - leaf.length - 1))
  const esc = leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Verbatim rule (EX-07): quote the syntax exactly as the page shows
  // it. MDN writes bare `reduce(callbackFn)` and
  // `replaceAll(pattern, replacement)` but qualified
  // `Promise.allSettled(iterable)` — never invent a prefix the page
  // did not show, and never strip one it did. An observed prefix is
  // kept only when it is the term's own owner chain (Promise,
  // Array.prototype); any other receiver (arr.reduce(...)) is
  // example code, not the Syntax section.
  const found = [...String(value || '').matchAll(new RegExp(`(\\bnew\\s+)?((?:[A-Za-z_$][\\w$]*\\.)*)\\b${esc}\\s*\\(([^()]{0,200})\\)`, 'g'))]
    .map((m) => ({ prefix: (m[2] || '').replace(/\.$/, ''), full: `${m[1] ? 'new ' : ''}${m[2] || ''}${leaf}(${m[3].trim()})`, params: m[3].trim() }))
    .filter(({ prefix }) => !prefix || prefix === owner)
    // Signature params are identifiers/options, never example code:
    // reject arrows, statements, and nested-call example fragments.
    .filter(({ full, params }) => {
      if (params && !/^[A-Za-z_$][\w$,\s.\[\]=]*$/.test(params)) return false
      if (/=>|;/.test(params)) return false
      const names = params.split(',').map((x) => x.trim().replace(/[\[\]]/g, '').replace(/\s*=.*$/, '')).filter(Boolean)
      const known = /^(?:callbackFn|thisArg|iterable|options|element|index|array|value|key|initialValue|accumulator|currentValue|currentIndex|separator|limit|start|end|depth|source|target|object|properties|descriptor|prototype|name|message|cause|searchValue|fromIndex|position|replacement|pattern|flags|locale|locales|digit|radix|exponent|base|function|context|event|listener|type|selector|attributeName|node|child|parent|text|data|url|method|headers|body|signal|timeout|delay|duration|count|length|size|capacity|seed|input|output|result|error|reason|promise|executor|resolve|reject|replacerFunction|substr|newSubstr|searchString|compareFn|mapFn|predicate|onFulfilled|onRejected|arrayLike|entries|iterator|algorithm|arguments|character|codePoint|date|digits|encoding|entry|factor|fillValue|fractionDigits|handler|indexOrKey|keyOrIndex|matcher|max|min|needle|newValue|offset|oldValue|operand|path|prefix|receiver|reducer|regex|remainder|startIndex|endIndex|string|substring|suffix|symbol|threshold|values|initial|init|transformFn|asyncCallback|baseURI|eventType|sourceObject|targetObject|objectOrArray)$/
      const isSignatureName = (x) => known.test(x) || /(?:Function|Fn|Callback|Handler)$/.test(x)
      // Example variables (kvArray, myMap, pairs) are not signatures
      // unless the form is a constructor call with known/empty params.
      return names.every(isSignatureName) || (/^new\s/.test(full) && names.length <= 2 && names.every((x) => !/^(?:kvArray|myMap|pairs|arr|array1|items1)$/.test(x)))
    })
  const unique = [...new Set(found.map((x) => x.full))]
  return unique.slice(0, 4).join('\n')
}
export function oneSentence(value) {
  const text = clean(value)
  if (!text) return ''
  return (text.match(/[^.!?]+[.!?]/g) || [text]).map((x) => x.trim()).find((x) => x.length >= 30) || text.slice(0, 300)
}

// --- Requested-field ledger renderers (pure, unit-tested) ---
// Every field the goal asked for renders from structured evidence,
// or as an explicit not-shown line. Missing fields make the step
// Partial; they are never silently dropped.
export function renderGitHubRepoReport(goal, repo, result = {}) {
  const fields = requestedReportFields(goal)
  const wants = (key) => fields.some((f) => f.key === key)
  const fullName = clean(result.fullName || repo?.fullName)
  const url = clean(result.url || repo?.href)
  const description = clean(result.description)
    .replace(/\s*Contribute to .*? development by creating an account on GitHub\.?$/i, '')
    .replace(new RegExp(`\\s*-\\s*${fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '')
  const commit = result.lastCommit || {}
  const commitDate = commit.date ? String(commit.date).slice(0, 10) : (commit.relative || '')
  const values = {
    first_result: repo?.fullName ? `First repository in the results: ${repo.fullName} — selected from the first structured repository card and opened live (${repo.href || url})` : '',
    full_name: fullName ? `Repository full name: ${fullName}` : '',
    description: description ? `Description: ${description}` : '',
    primary_language: result.language ? `Primary language: ${result.language}${result.percent ? ` (${result.percent})` : ''}` : '',
    stars: result.stars ? `Star count: ${result.stars}` : '',
    forks: result.forks ? `Fork count: ${result.forks}` : '',
    licence: result.licence ? `Licence: ${result.licence}` : '',
    last_commit: commit.message ? `Last commit: ${commit.message}${commitDate ? ` (${commitDate})` : ''}${commit.href ? ` — ${commit.href}` : ''}` : '',
    url: url ? `URL: ${url}` : '',
    final_page: url ? `Final title/URL: ${clean(result.title) || fullName} (${url})` : '',
  }
  const lines = [`Repository: ${fullName} (${url}).`]
  const missing = []
  for (const field of fields) {
    if (!(field.key in values)) continue
    if (values[field.key]) lines.push(values[field.key])
    else { lines.push(`${field.label}: not shown on the repository page, so it is not claimed.`); missing.push(field.label.toLowerCase()) }
  }
  if (!fields.length && result.language) lines.push(values.primary_language)
  return { lines, missing, fullName, url }
}

export function parseDocsExampleFromText(textValue) {
  const text = String(textValue || '')
  // Try every "example" anchor plus the whole text: the first mention
  // is usually sidebar/intro, far from the actual code block.
  const scopes = [text]
  for (const m of text.matchAll(/\bexamples?\b/gi)) scopes.push(text.slice(m.index, m.index + 6000))
  for (const scope of scopes) {
    const code = /(?:const|let|var|function)\s+[\s\S]{20,900}?(?:console\.log\([^)]*\)[^\n]*)/.exec(scope)?.[0]
      || /\[[^\]]{0,200}\]\s*\.[A-Za-z]+\([\s\S]{10,500}?(?:console\.log\([^)]*\)[^\n]*)/.exec(scope)?.[0]
    if (!code) continue
    const out = /\/\/\s*expected output:?\s*(.+)$/im.exec(code)?.[1]
      || /console\.log\([^)]*\)[^\n]*\/\/\s*(.+)$/im.exec(code)?.[1] || ''
    const cleanCode = clean(code).split(/<\/code>|"isH3"|"content"\s*:/)[0].trim()
    return { example: cleanCode.slice(0, 900), exampleOutput: clean(out).slice(0, 300) }
  }
  return { example: '', exampleOutput: '' }
}

export function renderDocsReport(goal, term, target, result = {}) {
  const fields = requestedReportFields(goal)
  const wants = (key) => fields.some((f) => f.key === key)
  const params = (result.parameters || []).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x.name || '') && String(x.description || '').length >= 20)
  const paramByName = (name) => params.find((x) => norm(x.name) === norm(name))
  const callback = paramByName('callbackFn')
  const callbackAt = params.findIndex((x) => norm(x.name) === 'callbackfn')
  const nested = callbackAt >= 0
    ? params.slice(callbackAt + 1).filter((x) => !/^(thisArg|initialValue|options)$/i.test(x.name))
    : params.filter((x) => /^(element|index|array|value|key|map|set|accumulator|currentValue|currentIndex)$/i.test(x.name))
  const callbackLine = callback || nested.length
    ? `Callback parameters: callbackFn${callback?.description ? ` — ${oneSentence(callback.description)}` : ''}${nested.length ? `; called with ${nested.map((x) => `${x.name}${x.description ? ` (${oneSentence(x.description)})` : ''}`).join(', ')}` : ''}`
    : ''
  const thisArg = paramByName('thisArg')
  const example = String(result.example || '').replace(/\\n/g, '\n').replace(/\\"/g, '"').trim()
  const values = {
    explanation: result.explanation ? `Explanation: ${oneSentence(result.explanation)}` : '',
    final_page: `Page title: ${clean(result.title)} (${target})`,
    syntax: result.syntax ? `Syntax:\n${String(result.syntax).split('\n').map((x) => x.trim()).filter(Boolean).join('\n')}` : '',
    callback_parameters: callbackLine,
    parameter_meanings: params.length
      ? `Parameter meanings:\n${params.slice(0, 6).map((x) => `${x.name}: ${oneSentence(x.description)}`).join('\n')}` : '',
    thisarg: thisArg?.description ? `thisArg: ${oneSentence(thisArg.description)}` : '',
    return_value: result.returnValue ? `Return value: ${oneSentence(result.returnValue)}` : '',
    example: example ? `Example: ${example}` : '',
    example_output: result.exampleOutput ? `Example output: ${clean(result.exampleOutput)}` : '',
    url: `URL: ${target}${result.constructorUrl ? `\nConstructor URL: ${result.constructorUrl}` : ''}`,
  }
  const lines = []
  const missing = []
  const ordered = fields.length ? fields : [{ key: 'syntax', label: 'Syntax' }]
  for (const field of ordered) {
    if (!(field.key in values)) continue
    if (values[field.key]) lines.push(values[field.key])
    else { lines.push(`${field.label}: not shown on the opened MDN page, so it is not claimed.`); missing.push(field.label.toLowerCase()) }
  }
  if (!wants('syntax') && result.syntax) lines.unshift(values.syntax)
  return { lines, missing }
}

export function renderPriceReport(goal, topic, card, result = {}) {
  const fields = requestedReportFields(goal)
  const values = {
    listing_title: card?.title ? `Listing title: ${card.title}` : '',
    price: card?.price ? `Price: ${card.price}` : '',
    seller: card?.seller ? `Seller: ${card.seller}` : '',
    availability: card?.availability ? `Availability: ${card.availability}` : '',
    url: (card?.href || result.url) ? `URL: ${card?.href || result.url}` : '',
    final_page: result.title ? `Final title/URL: ${result.title} (${card?.href || result.url || ''})` : '',
  }
  const lines = []
  const missing = []
  const ordered = [...fields]
  for (const key of ['listing_title', 'price', ...(card?.seller ? ['seller'] : []), ...(card?.availability ? ['availability'] : []), 'url']) {
    if (card && !ordered.some((f) => f.key === key)) {
      ordered.push({ key, label: key.replace(/_/g, ' ') })
    }
  }
  for (const field of ordered) {
    if (!(field.key in values) || field.key === 'verdict') continue
    if (values[field.key]) lines.push(values[field.key])
    else { lines.push(`${field.label}: not shown on the ${topic} page, so it is not claimed.`); if (!card || !['seller','availability'].includes(field.key)) missing.push(field.label.toLowerCase()) }
  }
  if (card?.source) lines.push(`Price evidence: ${card.source}.`)
  if (!lines.length && card) lines.push(values.listing_title, values.price, values.url)
  return { lines: lines.filter(Boolean), missing }
}

const NON_STORY_TEXT = /^(?:read more|continue reading|more on this story|related(?: stories| articles)?|most viewed|most popular|popular|trending|opinion|live updates?|all stories|latest news|sign up|subscribe)\b/i
const NON_STORY_PATH = /\/(?:live|opinion|analysis|commentisfree|most-viewed|most-popular|related|more-on|all|latest|series|profile|video|videos|gallery|audio|podcasts?|newsletters?)(?:\/|$)/i
export function isNonStoryLink(textValue, href, context = '') {
  const text = clean(textValue)
  if (NON_STORY_TEXT.test(text)) return true
  if (/\b(?:opinion|analysis|commentisfree|most viewed|most popular|related stories|more on this story)\b/i.test(clean(context))) return true
  try {
    const url = new URL(href)
    if (NON_STORY_PATH.test(url.pathname)) return true
  } catch { return true }
  return false
}

function storyCandidateOrder(a, b) {
  const rank = (x) => x.item?.rail ? 2 : x.item?.inMain ? 0 : 1
  if (rank(a) !== rank(b)) return rank(a) - rank(b)
  const top = (x) => Number.isFinite(x.item?.top) ? x.item.top : null
  const left = (x) => Number.isFinite(x.item?.left) ? x.item.left : 0
  const font = (x) => Number(x.item?.fontSize) || 0
  const area = (x) => (Number(x.item?.width) || 0) * (Number(x.item?.height) || 0)
  if (top(a) !== null && top(b) !== null) {
    // First main lead = visually highest card; same visual row ->
    // leftmost, then largest headline type/card. DOM order is only
    // the final tie-break, never a licence to pick a later lead.
    const rowA = Math.round(top(a) / 48); const rowB = Math.round(top(b) / 48)
    if (rowA !== rowB) return rowA - rowB
    if (Math.abs(left(a) - left(b)) > 24) return left(a) - left(b)
    if (font(a) !== font(b)) return font(b) - font(a)
    if (area(a) !== area(b)) return area(b) - area(a)
  }
  return a.index - b.index
}
export function headlineLinksFromObservation(observation, count = 5) {
  const seen = new Set()
  const out = []
  const candidates = [...(observation?.headlineLinks || []),
    ...(observation?.links || []).map((l) => ({ text: l.text || l.title, href: l.href }))]
    .map((item, index) => ({ item, index }))
    .sort(storyCandidateOrder)
    .map(({ item }) => item)
  for (const item of candidates) {
    const text = clean(item?.text)
    const href = clean(item?.href)
    if (text.length < 25 || text.length > 220 || !href) continue
    if (item?.rail) continue
    if (isNonStoryLink(text, href, item?.context)) continue
    if (/^(?:home|world|news|sport|business|sign in|menu|search|cookie|privacy|back to home)(?:\s+(?:section|news|home|page))?$/i.test(text)) continue
    if (/^all\b.*\bstories$/i.test(text)) continue
    let url
    try { url = new URL(href) } catch { continue }
    if (url.pathname.split('/').filter(Boolean).length < 3 && !/\/\d{4}\//.test(url.pathname)) continue
    const key = norm(text)
    if (seen.has(key) || seen.has(norm(href))) continue
    seen.add(key); seen.add(norm(href))
    out.push({ text, href, inMain: item?.inMain, rail: item?.rail, top: item?.top, left: item?.left, width: item?.width, height: item?.height, fontSize: item?.fontSize, context: item?.context })
    if (out.length >= count) break
  }
  return out
}

const WEB_NAV_TITLE = /^(?:all|web|videos?|images?|news|maps?|shopping|more|search|settings|sign in|log in|privacy|terms|about|advertise|business|how search works|next|previous|related searches|people also ask)$/i
const WEB_ENGINE_HOST = /(?:^|\.)(?:bing\.com|google\.[a-z.]+|duckduckgo\.com|search\.brave\.com|search\.yahoo\.com|ecosia\.org|mojeek\.com|startpage\.com)$/i
function unwrapWebHref(href) {
  try {
    const url = new URL(href)
    if (WEB_ENGINE_HOST.test(url.hostname)) {
      const raw = url.searchParams.get('uddg') || url.searchParams.get('u') || url.searchParams.get('url') || ''
      if (raw && url.pathname.startsWith('/ck/')) {
        const payload = raw.startsWith('a1') ? raw.slice(2) : raw
        try { return new URL(Buffer.from(payload.replace(/-/g,'+').replace(/_/g,'/'), 'base64').toString('utf8')).href } catch {}
      }
      if (/^https?:\/\//i.test(raw)) return new URL(raw).href
      return ''
    }
    return url.href
  } catch { return '' }
}
export function normalizeWebSearchObservation(raw = {}) {
  const seen = new Set(); const results = []
  for (const item of raw.results || []) {
    const title = clean(item?.title)
    const href = unwrapWebHref(clean(item?.href || item?.url))
    if (!title || title.length < 3 || title.length > 2000 || WEB_NAV_TITLE.test(title) || !href) continue
    let url; try { url = new URL(href) } catch { continue }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || WEB_ENGINE_HOST.test(url.hostname)) continue
    if (/\/(?:videos?|images?|news|maps?|shopping)\/search\b/i.test(url.pathname)) continue
    const key = `${norm(title)}|${url.href.replace(/[?#].*$/, '')}`
    if (seen.has(key) || seen.has(norm(title))) continue
    seen.add(key); seen.add(norm(title))
    results.push({ title, href: url.href, snippet: clean(item?.snippet).slice(0, 500) })
    if (results.length >= 10) break
  }
  return { title: clean(raw.title), url: clean(raw.url), wall: raw.wall === true, results }
}
export function verifyWebSearchEvidence(answer, observation, { titlesOnly = false } = {}) {
  const titles = new Set((observation?.results || []).map((r) => norm(r.title)))
  const items = String(answer || '').split('\n').map((line) => clean(line))
    .filter((line) => /^\d+\.\s+/.test(line))
    .map((line) => clean(line.replace(/^\d+\.\s+/, '').split(/\s+—\s+https?:\/\//)[0]))
  if (!items.length || items.some((title) => !titles.has(norm(title)) || WEB_NAV_TITLE.test(title))) return false
  if (titlesOnly && String(answer || '').split('\n').filter(Boolean)
    .some((line) => !/^\d+\.\s+.+/.test(line.trim()))) return false
  return true
}

function headlineCandidates(observation) {
  const seen = new Set()
  return [...(observation?.headings || []), ...(observation?.links || []).map((l) => l.text)]
    .map(clean)
    .filter((t) => {
      if (t.length < 25 || t.length > 220) return false
      if (NON_STORY_TEXT.test(t)) return false
      if (/^(?:home|world|news|sport|business|sign in|menu|search|cookie|privacy)(?:\s+(?:section|news|home|page))?$/i.test(t)) return false
      const key = norm(t)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

// Top-story link: a real article link, never the logo/home/edition
// link (BBC "British Broadcasting Corporation" and Guardian "Back to
// home" both carry long aria text and hijacked the story click).
export function pickStoryLinks(links, beforeUrl) {
  const all = (links || [])
    .map((link, index) => ({ item: link, link, index }))
    .filter(({ link }) => storyLinkOk(link, beforeUrl))
    .sort(storyCandidateOrder)
    .map(({ link }) => link)
  const seen = new Set()
  return all.filter((l) => { const k = norm(l.href); if (seen.has(k)) return false; seen.add(k); return true })
}
function storyLinkOk(link, beforeUrl) {
  let before = null
  try { before = new URL(beforeUrl) } catch { /* no base */ }
  {
    const text = clean(link?.text)
    if (text.length < 40 || text.length > 220 || !link?.href) return false
    if (link?.rail) return false
    // Never follow Read more / related / most-viewed / live-update /
    // opinion rails away from the section's top story.
    if (isNonStoryLink(text, link.href, link.context)) return false
    if (/^(?:home|world|news|sport|business|sign in|menu|search|cookie|privacy)(?:\s+(?:section|news|home|page))?$/i.test(text)) return false
    if (/back to home|broadcasting corporation|\blogo\b|homepage/i.test(text)) return false
    if (/^all\b.*\bstories$/i.test(text) || /\bsection$/i.test(text)) return false
    let url
    try { url = new URL(link.href, beforeUrl || undefined) } catch { return false }
    if (before && url.origin !== before.origin) return false
    const path = url.pathname.replace(/\/+$/, '')
    if (!path || path === '/home') return false
    if (before && path === before.pathname.replace(/\/+$/, '')) return false
    // Article paths are deeper than a section/edition root.
    return path.split('/').filter(Boolean).length >= 2
  }
}
export function pickStoryLink(links, beforeUrl) {
  return pickStoryLinks(links, beforeUrl)[0] || null
}

// Biz's own one-sentence summary: grounded in the article's own
// paragraphs/headline, never the meta description or standfirst
// copied back. Falls back to a headline-only summary rather than
// inventing detail the page did not show.
export function ownStorySummary({ h1 = '', storyText = '', paragraphs = [], metaDescription = '', standfirst = '' } = {}) {
  const headline = clean(h1 || storyText)
  const banned = new Set([norm(metaDescription), norm(standfirst)].filter(Boolean))
  const headlineTokens = new Set(tokens(headline).filter((t) => t.length > 3))
  const sentences = []
  for (const paragraph of paragraphs || []) {
    for (const raw of String(paragraph || '').match(/[^.!?]+[.!?]/g) || []) {
      const sentence = clean(raw)
        .replace(/^(?:[A-Z][A-Za-z .'-]{1,30}\s+[-–—]\s+)/, '')
        .replace(/\[[0-9]+\]/g, '').trim()
      if (sentence.length < 60 || sentence.length > 280) continue
      if (!/^[A-Z“"]/.test(sentence)) continue
      if (/\b(?:and|or|but|to|of|the|a|an|in|on|for|with|that|which|who|as|at|by|from)[.!?]?$/i.test(sentence)) continue
      if ((sentence.match(/["“”]/g) || []).length % 2 === 1) continue
      if ((sentence.match(/\(/g) || []).length !== (sentence.match(/\)/g) || []).length) continue
      if (/^(?:share|sign up|subscribe|support|photograph|image|getty|reuters|ap photo)\b/i.test(sentence)) continue
      if (banned.has(norm(sentence))) continue
      if ([...banned].some((b) => b && (norm(sentence).includes(b) || b.includes(norm(sentence))))) continue
      if (norm(sentence) === norm(headline)) continue
      const overlap = tokens(sentence).filter((t) => headlineTokens.has(t)).length
      sentences.push({ sentence, score: overlap * 2 + (/\d/.test(sentence) ? 1 : 0) })
    }
  }
  sentences.sort((a, b) => b.score - a.score)
  const best = sentences[0]?.sentence
  if (best) {
    // Keep original capitalisation: proper nouns (Egypt, Beijing)
    // must not be lowercased into errors.
    return `In short, ${best}`
  }
  if (headline) {
    const focus = headline.replace(/[.!?]+$/, '')
    return `In short, the story focuses on this: ${focus}.`
  }
  return ''
}

async function runNavigationStep({ plan, session, onProgress, signal = null, control = null }) {
  throwIfStopped(signal, control)
  const started = Date.now()
  const steps = []
  const history = []
  const progress = async (message, extra = {}) => {
    steps.push(message)
    await onProgress({ message, current_action: message, steps: [...steps], ...extra })
  }
  setExtractGateContext(session.page, { control, signal, onProgress })
  registerTakeoverPage(control, session.page)
  const gate = () => waitWhileTakeover({ page: session.page, control, signal, onProgress })
  const wait = async (ms = 900) => { await gate(); await abortableDelay(ms, signal, control); await gate() }
  const nav = async (url) => {
    await gate(); throwIfStopped(signal, control)
    const snapshot = takeoverSnapshot(control)
    const result = await raceCancellation(() => session.navigate(url), signal, control)
    if (takeoverHappenedSince(control, snapshot) || control?.mode === 'takeover') await gate()
    throwIfStopped(signal, control)
    return result
  }
  await gate()
  if (plan.url && session.navigate) {
    await progress(`Opening ${plan.topic} live`, { current_url: plan.url })
    await nav(plan.url)
  }
  // Evidence-completion loop: every ordered action must verify
  // against the page; unfinished actions retry (banner again after
  // scroll/click, section via its real href) before honest Partial.
  const state = plan.actions.map((action) => ({ ...action, done: false, evidence: '' }))
  let capturedHeadlines = []
  let capturedHeadlineLinks = []
  let storyObservation = null
  let sectionObservation = null
  let bannerLabel = ''
  let bannerSeen = false
  let lockedStoryLink = null
  for (let pass = 0; pass < 3 && state.some((a) => !a.done); pass += 1) {
    for (const action of state) {
      await waitWhileTakeover({ page: session.page, control, signal, onProgress })
      throwIfStopped(signal, control)
      if (action.done) continue
      if (action.kind === 'edition') {
        await progress(`Selecting the ${action.edition} edition`)
        let page = await extract(session.page, 'reportPage').catch(() => ({}))
        // Header hydrates late on heavy news pages: a blank first
        // read is not proof the edition is wrong. Re-read briefly
        // before touching preference/picker roads.
        for (let attempt = 0; attempt < 3 && !clean(page.edition); attempt += 1) {
          await wait(800)
          page = await extract(session.page, 'reportPage').catch(() => page)
        }
        const laterDone = state.some((a) => (a.kind === 'click' || a.kind === 'story') && a.done)
        if (clean(page.edition).toLowerCase() !== action.edition && laterDone) {
          // Never navigate back home for edition after the section/
          // story is already opened — that abandons the story frame.
          // Final-page binding below decides honestly.
          action.evidence = `requested ${action.edition} edition but the page header still showed ${clean(page.edition) || 'no verified edition'}`
        } else if (clean(page.edition).toLowerCase() !== action.edition) {
          // Direct preference navigation FIRST. The edition picker
          // button is labelled with the CURRENT edition ("UK"/"US"),
          // so clicking it to reach International recorded a bogus
          // click "UK" in the action list and could be read as
          // selecting the wrong edition. The preference endpoint is
          // the host-owned road; picker clicks are fallback only and
          // only an exact requested-edition choice is ever recorded.
          const codes = { international: 'int', uk: 'uk', us: 'us', australia: 'au', europe: 'eu' }
          let prefUrl = ''
          try { prefUrl = `${new URL(page.url || plan.url).origin}/preference/edition/${codes[action.edition] || action.edition}` } catch { /* no origin */ }
          if (prefUrl && session.navigate) {
            await nav(prefUrl).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
            await wait(900)
            if (plan.url) { await nav(plan.url).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error }); await wait(900) }
            page = await extract(session.page, 'reportPage').catch(() => page)
            for (let attempt = 0; attempt < 3 && clean(page.edition).toLowerCase() !== action.edition; attempt += 1) {
              await wait(800)
              page = await extract(session.page, 'reportPage').catch(() => page)
            }
          }
          if (clean(page.edition).toLowerCase() !== action.edition) {
            const sel = await extract(session.page, 'selectEdition', { edition: action.edition }).catch(() => ({}))
            await wait(1200)
            page = await extract(session.page, 'reportPage').catch(() => page)
            for (let attempt = 0; attempt < 2 && clean(page.edition).toLowerCase() !== action.edition; attempt += 1) {
              await wait(800)
              page = await extract(session.page, 'reportPage').catch(() => page)
            }
            if (sel.clicked) {
              history.push({ action: 'click', label: `${action.edition} edition`, verified: clean(page.edition).toLowerCase() === action.edition })
            }
          } else {
            history.push({ action: 'select', label: `${action.edition} edition`, verified: true })
          }
        }
        action.done = clean(page.edition).toLowerCase() === action.edition
        action.evidence = action.done ? `verified ${action.edition} edition in the page header` : `requested ${action.edition} edition but the page header still showed ${clean(page.edition) || 'no verified edition'}`
      } else if (action.kind === 'banner') {
        await progress(pass ? 'Checking again for a banner or popup' : 'Checking for a banner or popup')
        const result = await extract(session.page, 'dismissBanner').catch(() => ({}))
        bannerSeen = bannerSeen || result.bannerPresent === true || result.clicked === true
        if (result.clicked) {
          bannerLabel = result.label || bannerLabel
          history.push({ action: 'click', label: result.label, verified: true })
          await wait()
          // A second banner can replace the first; clear it too.
          const again = await extract(session.page, 'dismissBanner').catch(() => ({}))
          if (again.clicked) {
            bannerLabel = again.label || bannerLabel
            history.push({ action: 'click', label: again.label, verified: true })
            await wait()
          }
          const stillThere = again.bannerPresentAfter === true ||
            (again.clicked !== true && result.bannerPresentAfter === true)
          action.done = !stillThere
          action.evidence = stillThere
            ? `dismissed one banner by clicking "${bannerLabel}", but another banner still blocked the page`
            : `dismissed by clicking "${bannerLabel}" and re-verified no banner blocked the page`
        } else if (!result.bannerPresent) {
          action.done = true
          action.evidence = 'none blocked the page; no dismissal was needed'
        } else {
          action.evidence = 'a banner was present but no safe reject/close control was visible, so nothing was accepted on your behalf'
        }
      } else if (action.kind === 'scroll') {
        await progress(`Scrolling ${action.direction} on ${plan.topic}`)
        const result = await extract(session.page, 'scroll', { direction: action.direction }).catch(() => ({}))
        await wait(500)
        if (result.moved || result.atEdge) {
          action.done = true
          action.evidence = result.moved ? `scrolled ${action.direction}` : `already at the ${action.direction === 'up' ? 'top' : 'bottom'} of the page`
          history.push({ action: 'scroll', label: action.direction, verified: true })
        } else {
          action.evidence = `scrolling ${action.direction} could not be verified`
        }
      } else if (action.kind === 'click') {
        await progress(`Clicking ${action.label}`)
        // Banner recovery first if one appeared mid-task.
        const banner = await extract(session.page, 'dismissBanner').catch(() => ({}))
        if (banner.clicked) {
          bannerSeen = true
          bannerLabel = banner.label || bannerLabel
          history.push({ action: 'click', label: banner.label, verified: true })
          const bannerAction = state.find((a) => a.kind === 'banner')
          if (bannerAction && !bannerAction.done) {
            bannerAction.done = true
            bannerAction.evidence = `dismissed by clicking "${bannerLabel}"`
          }
          await wait()
        }
        const before = await extract(session.page, 'reportPage').catch(() => ({}))
        const clicked = await extract(session.page, 'clickLink', { label: action.label }).catch(() => ({}))
        await wait(1400)
        let page = await extract(session.page, 'reportPage').catch(() => ({}))
        // Exact section href the page itself offers, even when the
        // nav link is hidden behind a menu/banner and cannot be
        // clicked visibly (Guardian World live failure: story was
        // then picked from the international home page instead).
        const sectionSlug = clean(action.label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
        const offeredHref = clicked.href || (before.links || []).find((link) => {
          if (norm(link.text) === norm(action.label)) return true
          try { return new URL(link.href, before.url).pathname.replace(/\/+$/, '').toLowerCase() === `/${sectionSlug}` } catch { return false }
        })?.href || ''
        const reached = (p) => {
          if (!p?.url) return false
          if (offeredHref && norm(p.url) === norm(offeredHref)) return true
          try {
            const segments = new URL(p.url).pathname.toLowerCase().split('/').filter(Boolean)
            if (segments[0] === sectionSlug && segments.length === 1) return true
          } catch { /* fall through to title */ }
          return norm(p.title).startsWith(norm(action.label))
        }
        if (!reached(page) && offeredHref && session.navigate &&
            norm(offeredHref) !== norm(before.url)) {
          // Click did not move the page: follow the exact href the
          // page itself offered for that label — never a guessed URL.
          await progress(`Opening the ${action.label} section directly`)
          await nav(offeredHref).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
          await wait(900)
          page = await extract(session.page, 'reportPage').catch(() => page)
        }
        if (reached(page)) {
          action.done = true
          action.evidence = `reached "${page.title}" (${page.url})`
          history.push({ action: clicked.clicked ? 'click' : 'open', label: `${action.label} section`, verified: true })
          capturedHeadlines = headlineCandidates(page)
          capturedHeadlineLinks = headlineLinksFromObservation(page, 10)
          sectionObservation = page
        } else {
          action.evidence = clicked.clicked
            ? `clicked ${action.label} but reaching it could not be verified on the final page`
            : `no visible ${action.label} link could be found to click`
        }
      } else if (action.kind === 'headline') {
        await progress('Reading the top headline on this page')
        const page = await extract(session.page, 'reportPage').catch(() => ({}))
        sectionObservation = sectionObservation || page
        if (!capturedHeadlines.length) capturedHeadlines = headlineCandidates(page)
        if (!capturedHeadlineLinks.length) capturedHeadlineLinks = headlineLinksFromObservation(page, 10)
        const top = capturedHeadlineLinks[0]?.text || capturedHeadlines[0] || ''
        action.done = Boolean(top)
        action.evidence = top ? `read \"${top}\" from the index page without opening the article` : 'no top headline could be verified on the index page'
      } else if (action.kind === 'story') {
        // Top story means top of the requested section only. Never
        // pick a story from the home/edition page while the section
        // action is still unverified (live: US-news story crowned
        // as the World top story).
        const sectionAction = state.find((a) => a.kind === 'click')
        if (sectionAction && !sectionAction.done && !sectionObservation?.url) {
          action.evidence = `waiting for the ${sectionAction.label} section to be reached before choosing its top story`
          continue
        }
        await progress('Opening a top story')
        const before = await extract(session.page, 'reportPage').catch(() => ({}))
        if (!capturedHeadlines.length) capturedHeadlines = headlineCandidates(before)
        if (!capturedHeadlineLinks.length) capturedHeadlineLinks = headlineLinksFromObservation(before, 10)
        sectionObservation = sectionObservation || before
        const candidates = lockedStoryLink ? [lockedStoryLink] : pickStoryLinks([...(before.headlineLinks || []), ...capturedHeadlineLinks, ...(before.links || [])], before.url).slice(0, 1)
        if (candidates[0]) lockedStoryLink = candidates[0]
        if (!candidates.length) {
          action.evidence = 'no top story link could be verified on the section page'
        }
        for (const storyLink of candidates) {
          if (action.done) break
          const clicked = await extract(session.page, 'clickLink', { label: clean(storyLink.text), href: clean(storyLink.href) }).catch(() => ({}))
          await wait(1600)
          let page = await extract(session.page, 'reportPage').catch(() => ({}))
          if ((!page.url || norm(page.url) === norm(before.url)) && storyLink.href && session.navigate) {
            // The exact href the section page itself offered — direct
            // navigation in the same live Chrome, never a guessed URL.
            await progress('Opening the top story link directly')
            await nav(storyLink.href).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
            await wait(1200)
            page = await extract(session.page, 'reportPage').catch(() => page)
          }
          let pathDepth = 0
          try { pathDepth = new URL(page.url).pathname.split('/').filter(Boolean).length } catch {}
          const summary = ownStorySummary({
            h1: page.h1, storyText: clean(storyLink.text),
            paragraphs: page.paragraphs, metaDescription: page.metaDescription,
            standfirst: page.standfirst,
          })
          const identityOk = (() => {
            try {
              const want = new URL(storyLink.href, before.url)
              const got = new URL(page.url)
              if (want.origin === got.origin && want.pathname.replace(/\/+$/, '') === got.pathname.replace(/\/+$/, '')) return true
            } catch {}
            const wantTokens = new Set(clean(storyLink.text).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3))
            const gotTokens = new Set(clean(`${page.h1 || ''} ${page.title || ''}`).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
            const hits = [...wantTokens].filter((t) => gotTokens.has(t)).length
            return wantTokens.size > 0 && hits / wantTokens.size >= 0.6
          })()
          if (identityOk && page.url && norm(page.url) !== norm(before.url) && pathDepth >= 2 && clean(page.text).length > 200) {
            action.done = true
            storyObservation = { ...page, summary, summarySource: 'own', storyText: clean(storyLink.text), storyHref: clean(storyLink.href) }
            action.evidence = `opened "${clean(storyLink.text)}" — final page "${page.title}" (${page.url})`
            history.push({ action: 'click', label: clean(storyLink.text), verified: true })
          } else {
            action.evidence = clicked.clicked
              ? 'clicked the top story but opening it could not be verified on the final page'
              : 'no visible top story link could be found to click'
            // Only try the next candidate if the click never left the
            // section. If it opened a different article, following
            // another link would leave the top story behind — stop
            // and report honestly instead.
            const stillOnSection = !page.url || norm(page.url) === norm(before.url)
            if (!stillOnSection) break
            if (before.url && session.navigate && norm(page.url || '') !== norm(before.url)) {
              await nav(before.url).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
              await wait(700)
            }
          }
        }
      }
    }
  }
  await gate()
  let observation = await extract(session.page, 'reportPage').catch(() => ({}))
  // Headline-only work must finish ON the index: if anything moved
  // the page into an article, return before screenshot/report.
  if (state.some((a) => a.kind === 'headline') && sectionObservation?.url &&
      observation.url && norm(observation.url) !== norm(sectionObservation.url) && session.navigate) {
    await nav(sectionObservation.url).catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
    await wait(700)
    observation = await extract(session.page, 'reportPage').catch(() => observation)
  }
  // Final identity recovery: if a banner click / takeover left the
  // page somewhere else, return to the exact top-story URL the
  // section offered before claiming anything about the final page.
  if (storyObservation?.url && observation.url &&
      norm(observation.url) !== norm(storyObservation.url) && session.navigate) {
    await nav(storyObservation.storyHref || storyObservation.url)
      .catch((error) => { if (isCancellationError(error, signal) || control?.stopped) throw error })
    await wait(700)
    observation = await extract(session.page, 'reportPage').catch(() => observation)
    if (norm(observation.url || '') === norm(storyObservation.url)) {
      storyObservation = { ...storyObservation, ...observation,
        summary: storyObservation.summary, summarySource: 'own',
        storyText: storyObservation.storyText, storyHref: storyObservation.storyHref }
    }
  }
  // Screenshot binding: claimed headlines/banner state must be what
  // the retained frame shows. Clear any safe reject/close banner,
  // scroll the claimed story headline into the viewport, re-verify
  // banner absence AFTER binding, and only then let the caller take
  // the final screenshot. Headlines claimed are the section's, in
  // DOM order — never the article's related/most-viewed rails.
  const headlineCount = requestedCountBefore(plan.goal, 'headlines?') || 3
  if (!capturedHeadlineLinks.length && sectionObservation) {
    capturedHeadlineLinks = headlineLinksFromObservation(sectionObservation, 10)
  }
  if (!capturedHeadlineLinks.length && !storyObservation) {
    capturedHeadlineLinks = headlineLinksFromObservation(observation, 10)
  }
  const claimedHeadlines = capturedHeadlineLinks.slice(0, headlineCount)
  let screenshotBinding = null
  const dismissFinalBanners = async () => {
    let dismissed = false
    for (let i = 0; i < 4; i += 1) {
      await gate()
      const banner = await extract(session.page, 'dismissBanner').catch(() => ({}))
      if (!banner.clicked) break
      dismissed = true
      bannerSeen = true
      bannerLabel = banner.label || bannerLabel
      history.push({ action: 'click', label: banner.label, verified: true })
      const bannerAction = state.find((a) => a.kind === 'banner')
      if (bannerAction && !bannerAction.done && banner.bannerPresentAfter !== true) {
        bannerAction.done = true
        bannerAction.evidence = `dismissed by clicking "${bannerLabel}" and re-verified no banner blocked the page`
      }
      await wait(600)
      if (banner.bannerPresentAfter !== true) break
    }
    return dismissed
  }
  {
    const firstHeadline = clean(storyObservation?.h1 || storyObservation?.storyText || '') ||
      claimedHeadlines[0]?.text || capturedHeadlines[0] || ''
    // Fundraiser/support banners often surface late or on the
    // binding scroll, after an earlier "no banner" read. Settle,
    // collapse, bind, then settle and collapse AGAIN immediately
    // before the caller screenshots — the retained frame must not
    // show a banner the answer claims is gone.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await dismissFinalBanners()
      if (firstHeadline || plan.requestedEdition) {
        screenshotBinding = await extract(session.page, 'bindScreenshot', { headline: firstHeadline, edition: plan.requestedEdition || '' }).catch(() => screenshotBinding)
      }
      await wait(900)
      observation = await extract(session.page, 'reportPage').catch(() => observation)
      const lateBanner = observation.bannerPresent === true || screenshotBinding?.bannerPresent === true
      if (!lateBanner && attempt >= 1) break
      if (!lateBanner) continue
      if (!(await dismissFinalBanners())) break
      observation = await extract(session.page, 'reportPage').catch(() => observation)
      if (firstHeadline || plan.requestedEdition) {
        screenshotBinding = await extract(session.page, 'bindScreenshot', { headline: firstHeadline, edition: plan.requestedEdition || '' }).catch(() => screenshotBinding)
        await wait(300)
        observation = await extract(session.page, 'reportPage').catch(() => observation)
      }
      if (observation.bannerPresent !== true && screenshotBinding?.bannerPresent !== true) break
    }
    // Last collapse attempt right before return/screenshot, even
    // if the previous read said clear.
    if (await dismissFinalBanners()) {
      observation = await extract(session.page, 'reportPage').catch(() => observation)
      if (firstHeadline || plan.requestedEdition) {
        screenshotBinding = await extract(session.page, 'bindScreenshot', { headline: firstHeadline, edition: plan.requestedEdition || '' }).catch(() => screenshotBinding)
        observation = await extract(session.page, 'reportPage').catch(() => observation)
      }
    }
  }
  await gate()
  const wall = /sign in to confirm|are you a human|captcha|verify you are|access denied|just a moment/i
    .test(`${observation.title || ''} ${String(observation.text || '').slice(0, 2000)}`)
  const bannerStillPresent = observation.bannerPresent === true || screenshotBinding?.bannerPresent === true
  const finalIdentityOk = !storyObservation?.url ||
    norm(observation.url || '') === norm(storyObservation.url)
  const usable = !wall && !bannerStillPresent && finalIdentityOk && clean(observation.text).length > 200 &&
    ((observation.headings || []).length > 0 || (observation.links || []).length > 3)
  const sectionLabel = state.find((a) => a.kind === 'click')?.label || ''
  // Never claim a front-page heading as the section top story: the
  // fallback headline is only allowed when the section was actually
  // reached (report-only form) or no section/story action was asked.
  const sectionReached = !state.some((a) => a.kind === 'click') ||
    state.some((a) => a.kind === 'click' && a.done)
  const story = clean(storyObservation?.h1 || storyObservation?.storyText || '') ||
    (state.some((a) => a.kind === 'headline') ? clean(claimedHeadlines[0]?.text || capturedHeadlines[0] || '') : '') ||
    (sectionReached && !state.some((a) => a.kind === 'story' && !a.done)
      ? [...(observation.headings || []), ...(observation.links || []).map((l) => l.text)]
    .map(clean).filter((t) => t.length >= 25 && t.length <= 220 &&
      !NON_STORY_TEXT.test(t) &&
      norm(t) !== norm(sectionLabel) &&
      !/^(?:home|world|news|sport|business|sign in|menu|search|cookie|privacy)(?:\s+(?:section|news|home|page))?$/i.test(t))[0]
      : '') || ''
  const storyUrl = clean(storyObservation?.url || '')
  const storySummary = storyObservation
    ? ownStorySummary({
        h1: storyObservation.h1 || story, storyText: storyObservation.storyText,
        paragraphs: observation.paragraphs?.length ? observation.paragraphs : storyObservation.paragraphs,
        metaDescription: storyObservation.metaDescription,
        standfirst: storyObservation.standfirst,
      }) || storyObservation.summary || ''
    : ''
  const fields = plan.fields || []
  const wants = (key) => fields.some((f) => f.key === key ||
    (key === 'usability' && /usab/i.test(f.label || '')) ||
    (key === 'story' && /\b(?:top|first|main|latest|lead)\s+(?:story|headline|article)/i.test(f.label || '')) ||
    (key === 'banner' && /banner|popup|consent/i.test(f.label || '')))
  const lines = []
  const missing = []
  // Edition claim binds to the FINAL page/frame only. Falling back
  // to the section page's edition masked a final article page that
  // showed a different (or no) edition in the screenshot. The
  // binding read is the same visible-indicator rules; a section
  // value only counts when the final page IS the section page.
  const finalIsSection = sectionObservation?.url && observation.url &&
    norm(observation.url) === norm(sectionObservation.url)
  const edition = clean(observation.edition || screenshotBinding?.edition ||
    (finalIsSection ? sectionObservation?.edition : '') || '')
  const editionClaimed = wants('edition') || /\bedition\b/i.test(plan.goal) || Boolean(plan.requestedEdition)
  if (editionClaimed) {
    lines.push(edition ? `Edition shown: ${edition}` : 'Edition shown: not verified from the page header.')
    if (!edition) missing.push('edition shown')
    else if (plan.requestedEdition && edition.toLowerCase() !== plan.requestedEdition) missing.push(`${plan.requestedEdition} edition (page showed ${edition})`)
    // The retained screenshot itself must show the claimed edition
    // indicator (explicit false only: legacy fakes without the
    // field do not demote, the real extractor always returns it).
    if (edition && screenshotBinding?.editionVisible === false) {
      missing.push('screenshot showing the claimed edition')
    }
    if (edition && screenshotBinding?.edition &&
        clean(screenshotBinding.edition).toLowerCase() !== edition.toLowerCase()) {
      missing.push('screenshot showing the claimed edition')
    }
  }
  // Claimed story/headline must be visible in the bound frame even
  // when a story was opened (previously only section-headline
  // claims were checked, so an article screenshot scrolled past
  // its own headline still verified).
  if ((storyObservation || claimedHeadlines.length) &&
      screenshotBinding?.headlineVisible === false) {
    missing.push('screenshot showing the claimed headline')
  }
  // Matched text must be the claimed headline itself, not a similar
  // neighbour the binder scrolled to.
  const claimedForFrame = clean(storyObservation?.h1 || storyObservation?.storyText || '') || claimedHeadlines[0]?.text || ''
  if (claimedForFrame && screenshotBinding?.matchedHeadline) {
    const normFrame = (v) => clean(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const wantFrame = normFrame(claimedForFrame); const gotFrame = normFrame(screenshotBinding.matchedHeadline)
    if (!(gotFrame === wantFrame || gotFrame.includes(wantFrame) ||
        (wantFrame.includes(gotFrame) && gotFrame.length >= wantFrame.length * 0.85))) {
      missing.push('screenshot showing the claimed headline')
    }
  }
  if (wants('banner') || state.some((a) => a.kind === 'banner')) {
    const bannerAction = state.find((a) => a.kind === 'banner')
    // One consistent final observation: an earlier dismissal never
    // overrides a banner still blocking the retained final frame.
    lines.push(bannerStillPresent
      ? `Banner/popup: ${bannerLabel ? `Biz dismissed one banner by clicking "${bannerLabel}", but ` : ''}a banner still blocked the final page in the retained screenshot, so banner recovery is not claimed complete.`
      : bannerLabel
        ? `Banner/popup: appeared and Biz dismissed it by clicking "${bannerLabel}"; no banner blocked the final page.`
        : bannerAction?.done
          ? 'Banner/popup: none blocked the page; no dismissal was needed.'
          : `Banner/popup: ${bannerAction?.evidence || 'recovery could not be verified'}.`)
    if ((bannerAction && !bannerAction.done) || bannerStillPresent) missing.push('banner recovery')
  }
  const verifiedActions = history.map((h) => `${h.action} "${h.label}"`)
  if (wants('action') || verifiedActions.length) {
    lines.push(`Action taken: ${verifiedActions.length ? verifiedActions.join('; ') : 'no verified action was recorded'}.`)
  }
  for (const action of state.filter((a) => a.kind === 'scroll')) {
    lines.push(`Scroll: ${action.evidence}.`)
    if (!action.done) missing.push(`scroll ${action.direction}`)
  }
  for (const action of state.filter((a) => a.kind === 'click')) {
    lines.push(`${action.label} section: ${action.evidence}.`)
    if (!action.done) missing.push(`${action.label} section`)
  }
  for (const action of state.filter((a) => a.kind === 'headline')) {
    lines.push(`Top headline on the page: ${action.evidence}.`)
    if (!action.done) missing.push('top headline')
  }
  for (const action of state.filter((a) => a.kind === 'story')) {
    lines.push(`Top story opened: ${action.evidence}.`)
    if (!action.done) missing.push('top story opening')
  }
  if (wants('final_page') || wants('url')) {
    const sectionUrl = clean(sectionObservation?.url || '')
    if (sectionLabel && sectionUrl) lines.push(`${sectionLabel} section URL: ${sectionUrl}`)
    const finalUrl = clean(storyObservation?.url || observation.url)
    lines.push(`Final URL: ${finalUrl}`)
    if (!finalUrl) missing.push('final URL')
    if (state.some((a) => a.kind === 'story') && (!storyObservation?.url || norm(finalUrl) === norm(sectionUrl))) {
      missing.push('final article URL')
    }
  }
  if (wants('standfirst')) {
    const standfirst = clean(observation.standfirst || storyObservation?.standfirst || '')
    lines.push(standfirst ? `Standfirst: ${standfirst}` : 'Standfirst: not shown / not verified from the final page evidence.')
    if (!standfirst) missing.push('standfirst')
  }
  if (wants('byline')) {
    const byline = clean(observation.byline || storyObservation?.byline || '')
    lines.push(byline ? `Byline: ${byline}` : 'Byline: not shown / not verified from the final page evidence.')
    if (!byline) missing.push('byline')
  }
  if (wants('date')) {
    const dateText = clean(observation.dateText || storyObservation?.dateText || (storyObservation ? '' : sectionObservation?.dateText) || '')
    lines.push(dateText ? `Date shown: ${dateText}` : 'Date shown: no explicit calendar date was verified on the page.')
    if (!dateText && !/\bif any\b/i.test(plan.goal)) missing.push('date shown')
  }
  if (wants('publication_time') || /publication time|published time|time published/i.test(plan.goal)) {
    const t = clean(observation.publishedTime || storyObservation?.publishedTime || '')
    lines.push(t ? `Publication time: ${t}` : 'Publication time: not shown / not verified from the final page evidence.')
    if (!t) missing.push('publication time')
  }
  if (wants('article_section') || /article section|section\/category|category/i.test(plan.goal)) {
    const sec = clean(observation.sectionName || storyObservation?.sectionName || '')
    lines.push(sec ? `Article section: ${sec}` : 'Article section: not shown / not verified from the final page evidence.')
    if (!sec) missing.push('article section')
  }
  if (wants('headlines')) {
    const wantUrls = /\burls?\b/i.test(plan.goal)
    const links = claimedHeadlines.length ? claimedHeadlines
      : headlineLinksFromObservation(sectionObservation || (storyObservation ? {} : observation), headlineCount)
    const headlines = links.length ? links
      : (capturedHeadlines.length ? capturedHeadlines : (storyObservation ? [] : headlineCandidates(observation)))
        .slice(0, headlineCount).map((text) => ({ text, href: '' }))
    lines.push(headlines.length
      ? `Headlines:\n${headlines.map((h, i) => `${i + 1}. ${h.text}${wantUrls && h.href ? ` — ${h.href}` : ''}`).join('\n')}`
      : 'Headlines: no headlines could be verified on the page.')
    if (headlines.length < headlineCount) missing.push(`${headlineCount} headlines`)
    if (wantUrls && headlines.some((h) => !h.href)) missing.push('headline URLs')
    if (screenshotBinding && headlines.length && !storyObservation && !screenshotBinding.headlineVisible) {
      missing.push('screenshot showing the claimed headlines')
    }
  }
  if (wants('story') || storyObservation) {
    lines.push(story ? `Top story: ${story}` : 'Top story: no story headline could be verified on the final page.')
    if (wants('headline') && story) lines.push(`Headline: ${story}`)
    if (!story) missing.push('top story')
    if (storyUrl) lines.push(`Story URL: ${storyUrl}`)
    else if (state.some((a) => a.kind === 'story')) missing.push('story URL')
    if (storySummary) lines.push(`One-sentence summary: ${storySummary}`)
    else if (state.some((a) => a.kind === 'story')) missing.push('story summary')
  }
  if (wants('usability')) {
    lines.push(usable
      ? 'Page usable: yes — no usability issues verified on the final article; content, headings and links were readable live and no banner blocked the final screenshot.'
      : `Page usable: not fully — ${bannerStillPresent ? 'a banner still blocked the final page' : !finalIdentityOk ? 'the final page was not the opened top story' : 'final page evidence was limited or blocked'}, so usability is not claimed.`)
    if (!usable) missing.push('page usability')
  }
  lines.push(`Final page: ${clean(observation.title) || 'title unavailable'} (${clean(observation.url)}).`)
  const answer = lines.join('\n')
  const uniqueMissing = [...new Set(missing)]
  const result = uniqueMissing.length
    ? partial(story && storyUrl
      ? `Partial — headline and story link verified live; ${uniqueMissing.join(', ')} could not be verified.\n${answer}`
      : `Partial — ${uniqueMissing.join(', ')} could not be verified live.\n${answer}`, steps)
    : done(answer, steps)
  // Evidence ledger: headlines were captured live on the section page
  // before the story opened; keep them in the observation so report
  // completion / semantic verification can prove those claims.
  const evidenceObservation = {
    ...observation,
    summary: storySummary,
    summarySource: storySummary ? 'own' : '',
    structuredFields: {
      ...(story ? { story, headline: story } : {}),
      ...(storyUrl ? { story_url: storyUrl, url: storyUrl, final_url: clean(observation.url || storyUrl) } : {}),
      ...(storyObservation ? {
        story_opened: `opened "${story}" at ${storyUrl}`,
        action: verifiedActions.join('; '),
      } : {}),
      ...(sectionLabel ? { section: `${sectionLabel} section${sectionObservation?.url ? ` (${sectionObservation.url})` : ''}` } : {}),
      ...(storySummary ? { summary: storySummary } : {}),
      ...(claimedHeadlines.length ? {
        headlines: claimedHeadlines.map((h, i) => `${i + 1}. ${h.text}${h.href ? ` — ${h.href}` : ''}`).join('\n'),
      } : {}),
      ...(edition ? { edition } : {}),
      ...(story ? { headline: story } : {}),
      ...(clean(observation.standfirst || storyObservation?.standfirst) ? { standfirst: clean(observation.standfirst || storyObservation?.standfirst) } : {}),
      ...(clean(observation.byline || storyObservation?.byline) ? { byline: clean(observation.byline || storyObservation?.byline) } : {}),
      ...(clean(observation.dateText || storyObservation?.dateText || (storyObservation ? '' : sectionObservation?.dateText)) ? { date: clean(observation.dateText || storyObservation?.dateText || (storyObservation ? '' : sectionObservation?.dateText)) } : {}),
      ...(clean(observation.publishedTime || storyObservation?.publishedTime) ? { publication_time: clean(observation.publishedTime || storyObservation?.publishedTime) } : {}),
      ...(clean(observation.sectionName || storyObservation?.sectionName) ? { article_section: clean(observation.sectionName || storyObservation?.sectionName) } : {}),
      usability: usable ? 'yes — no usability issues verified on the final article; no banner blocked the final screenshot' : '',
      banner: bannerStillPresent ? '' : bannerLabel
        ? `appeared and Biz dismissed it by clicking "${bannerLabel}"; no banner blocked the final page`
        : 'none blocked the page; no dismissal was needed',
      final_page: `${clean(observation.title)} (${clean(observation.url)})`,
    },
    headlineLinks: capturedHeadlineLinks,
    dateText: observation.dateText || storyObservation?.dateText || (storyObservation ? '' : sectionObservation?.dateText) || '',
    screenshotBinding,
    ...(capturedHeadlines.length ? {
      headings: [...new Set([...capturedHeadlines, ...(observation.headings || [])])],
      links: [
        ...capturedHeadlineLinks.map((h) => ({ text: h.text, href: h.href })),
        ...(observation.links || []),
      ],
    } : {}),
  }
  return { ...result, history, observation: evidenceObservation, elapsedMs: Date.now() - started }
}


const UI_STOPWORDS = new Set(['what','which','does','offer','offers','give','gives','have','with','from','that','this','official','help','current','currently','exact','options','option','choices','choice','durations','duration','limits','limit','settings','setting','available','feature','features','please','tell','show','report','verify','app','research','search','find','look','check','compare','investigate','android','iphone','ipad','windows','macos','web','browser'])
function uiTokens(value, fact = null) {
  const excluded = new Set([
    ...UI_STOPWORDS,
    ...clean(fact?.app || '').toLowerCase().split(/[^a-z0-9]+/),
    ...(Array.isArray(fact?.platforms) ? fact.platforms.flatMap((platform) => clean(platform).toLowerCase().split(/[^a-z0-9]+/)) : []),
  ])
  return [...new Set(clean(value).toLowerCase().split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !excluded.has(token)))]
}
function hostMatchesDomain(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '')
  const expected = String(domain || '').toLowerCase().replace(/^www\./, '')
  return Boolean(expected && (host === expected || host.endsWith(`.${expected}`)))
}
const UI_VARIANTS = ['desktop', 'web', 'community', 'communities', 'channel', 'channels', 'business', 'broadcast']
function variantPenalty(text, fact) {
  const question = `${fact?.question || ''} ${fact?.query || ''}`.toLowerCase()
  const platforms = (Array.isArray(fact?.platforms) ? fact.platforms : []).join(' ').toLowerCase()
  let penalty = 0
  for (const variant of UI_VARIANTS) {
    if (question.includes(variant) || platforms.includes(variant)) continue
    if (new RegExp(`\\b${variant}\\b`).test(String(text || '').toLowerCase())) penalty += 6
  }
  return penalty
}
export function selectOfficialUiResults(results, fact) {
  const wanted = uiTokens(`${fact?.question || ''} ${fact?.query || ''}`, fact)
  return (Array.isArray(results) ? results : [])
    .map((result, index) => {
      let url
      try { url = new URL(result.href || result.url) } catch { return null }
      if (url.protocol !== 'https:') return null
      const official = fact?.domain
        ? hostMatchesDomain(url.hostname, fact.domain)
        : /(?:help|support|faq)/i.test(`${url.hostname} ${url.pathname} ${result.title || ''}`) &&
          uiTokens(fact?.app).some((token) => `${url.hostname} ${result.title || ''}`.toLowerCase().includes(token))
      if (!official) return null
      const haystack = `${result.title || ''} ${result.snippet || ''} ${url.pathname}`.toLowerCase()
      let score = wanted.reduce((total, token) => total + (haystack.includes(token) ? 2 : 0), 0) - index / 100
      if (/\b\d+(?:\.\d+)?\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|mb|gb|people|members?|characters?)\b/i.test(haystack)) score += 3
      if (/\b(?:choose|options?|always|forever|unlimited|maximum|minimum)\b/i.test(haystack)) score += 2
      score -= variantPenalty(haystack, fact)
      return { ...result, href: url.href, score }
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
}
export function relevantOfficialUiLines(text, fact) {
  const wanted = uiTokens(`${fact?.question || ''} ${fact?.query || ''}`, fact)
  const sentences = clean(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => clean(line))
    .filter((line) => line.length >= 12 && line.length <= 420)
  const scored = sentences.map((line, index) => {
    const lower = line.toLowerCase()
    const context = `${sentences[index - 1] || ''} ${line} ${sentences[index + 1] || ''}`.toLowerCase()
    let score = wanted.reduce((total, token) => total + (lower.includes(token) ? 3 : context.includes(token) ? 1 : 0), 0)
    if (/\b(?:choose|select|tap|options?|durations?|limits?|maximum|minimum|always|forever|permanently)\b/i.test(line)) score += 3
    if (/\b\d+(?:\.\d+)?\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|mb|gb|people|members?|characters?)\b/i.test(line)) score += 4
    if (/\b(?:privacy|terms|cookies?|sign in|log in|download the app|get the app)\b/i.test(line)) score -= 4
    score -= variantPenalty(line, fact)
    return { line, index, score }
  }).filter((item) => item.score >= 5)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 8)
    .sort((a, b) => a.index - b.index)
  const seen = new Set()
  return scored.map((item) => item.line).filter((line) => {
    const key = line.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key); return true
  })
}

export function officialUiLinesAnswerQuestion(lines, fact) {
  const text = (Array.isArray(lines) ? lines : []).join(' ')
  if (!text) return false
  const question = `${fact?.question || ''} ${fact?.query || ''}`
  const quantity = /\b\d[\d,]*(?:\.\d+)?\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|mb|gb|tb|people|members?|characters?|messages?|chats?|groups?|devices?|files?)\b/i
  if (/\b(?:durations?|how\s+long|for\s+how\s+long|lengths?)\b/i.test(question)) {
    const quantities = new Set([...text.matchAll(new RegExp(quantity.source, 'gi'))]
      .map((match) => match[0].toLowerCase().replace(/\s+/g, ' ')))
    const openEnded = /\b(?:always|forever|permanently|until\s+you\s+turn\s+it\s+off)\b/i.test(text)
    // Plural durations/options asks need the full option set, not one
    // stray quantity from a wrong-variant page. Singular asks may
    // legitimately have one answer.
    if (/\b(?:durations|options|choices|lengths)\b/i.test(question)) {
      return quantities.size >= 2 || (quantities.size >= 1 && openEnded)
    }
    return quantities.size >= 1 || openEnded
  }
  if (/\b(?:limits?|maximum|minimum|max|min|how\s+many)\b/i.test(question)) {
    return quantity.test(text) || /\b(?:unlimited|no\s+limit|maximum|minimum|up\s+to\s+\d|at\s+least\s+\d)\b/i.test(text)
  }
  if (/\b(?:available|availability|still\s+(?:have|support|allow)|does\b[^?]{0,80}\b(?:have|support|allow))\b/i.test(question)) {
    return /\b(?:available|not\s+available|supported|not\s+supported|you\s+can|you\s+cannot|isn't\s+available)\b/i.test(text)
  }
  if (/\bexact\s+(?:steps?|menu|setting|button|label|name|wording)\b/i.test(question)) {
    return /\b(?:tap|click|select|open|go\s+to|settings?|menu|button)\b/i.test(text)
  }
  return true
}

export async function runDeterministicStep({ step, session, onProgress = async () => {}, signal = null, control = null, fetchImpl = undefined, resolveHost = undefined, allowExactFallback = false }) {
  // Freeze wrapper: progress, step completion and the final return
  // never advance while the owner holds control. If the owner moved
  // the page during the final freeze, the read-only step re-runs
  // once from their page instead of finalising stale evidence.
  const plan0 = parseDeterministicStep(step)
  if (!plan0 || !session?.page || !session?.navigate) return null
  registerTakeoverPage(control, session.page)
  const frozenProgress = async (progress) => {
    if (control?.mode === 'takeover' && progress?.agent_state !== 'takeover' && !control.stopped) {
      await gateTakeover({ page: session.page, control, signal, onProgress })
    }
    return onProgress(progress)
  }
  session.__bizOnProgress = frozenProgress
  await gateTakeover({ page: session.page, control, signal, onProgress })
  throwIfStopped(signal, control)
  let result = await runDeterministicStepInner({ step, session, onProgress: frozenProgress, signal, control, fetchImpl, resolveHost, allowExactFallback })
  const urlBeforeFreeze = typeof session.page.url === 'function' ? session.page.url() : ''
  const froze = await gateTakeover({ page: session.page, control, signal, onProgress })
  throwIfStopped(signal, control)
  const urlAfterFreeze = typeof session.page.url === 'function' ? session.page.url() : ''
  if (froze && urlBeforeFreeze && urlAfterFreeze && norm(urlBeforeFreeze) !== norm(urlAfterFreeze)) {
    result = await runDeterministicStepInner({ step, session, onProgress: frozenProgress, signal, control, fetchImpl, resolveHost, allowExactFallback })
    await gateTakeover({ page: session.page, control, signal, onProgress })
    throwIfStopped(signal, control)
  }
  return result
}

async function runDeterministicStepInner({ step, session, onProgress = async () => {}, signal = null, control = null, fetchImpl = undefined, resolveHost = undefined, allowExactFallback = false }) {
  throwIfStopped(signal, control)
  const plan = parseDeterministicStep(step)
  if (!plan || !session?.page || !session?.navigate) return null
  session.__bizSignal = signal
  session.__bizControl = control
  setExtractGateContext(session.page, { control, signal, onProgress })
  if (plan.navigation) return runNavigationStep({ plan, session, onProgress, signal, control })
  const started = Date.now()
  const steps = []
  const go = async (url, action, options = {}) => {
    await waitWhileTakeover({ page: session.page, control, signal, onProgress })
    throwIfStopped(signal, control)
    steps.push(action)
    await onProgress({ message: action, current_url: url, current_action: action, steps: [...steps] })
    try { await raceCancellation(() => session.navigate(url, options.navigateOptions || {}), signal, control) } catch (error) {
      if (isCancellationError(error, signal) || control?.stopped) throw error
      if (!/interrupted by another navigation|ERR_TUNNEL|ERR_CONNECTION|ERR_NETWORK/i.test(error.message||'')) throw error
      await abortableDelay(1500, signal, control)
      throwIfStopped(signal, control)
      await raceCancellation(() => session.navigate(url, options.navigateOptions || {}), signal, control)
    }
    throwIfStopped(signal, control)
    await gateTakeover({ page: session.page, control, signal, onProgress })
    const page = options.skipPageExtract ? { title: '', url } : await extract(session.page, 'page').catch(() => ({}))
    await gateTakeover({ page: session.page, control, signal, onProgress })
    await onProgress({
      message: `Opened ${page.title || url}`, current_url: page.url || url,
      current_title: page.title || '', current_action: action, steps: [...steps],
    })
    return page
  }
  try {
    if (plan.exactUrl) {
      // Exact destination road: navigate the supplied address
      // literally and read THAT page. No site search, no homepage
      // substitution; a redirect back to the homepage is reported
      // partial instead of claiming the requested terms.
      const requested = new URL(plan.url)
      const currentUrl = (() => { try { return session.page.url() } catch { return '' } })()
      const sameAddress = (() => {
        try { return new URL(currentUrl).href === requested.href } catch { return false }
      })()
      if (sameAddress) {
        steps.push(`Opened the exact URL ${plan.url}`)
        await onProgress({
          message: `Opened ${plan.url}`, current_url: plan.url,
          current_action: `Opening the exact URL ${plan.url}`, steps: [...steps],
        })
      } else {
        await go(plan.url, `Opening the exact URL ${plan.url}`, { skipPageExtract: true })
      }
      const banner = await extract(session.page, 'dismissBanner').catch(() => ({}))
      if (banner?.clicked) {
        steps.push(`Dismissed a banner (${banner.label || 'close'})`)
        await abortableDelay(500, signal, control)
      }
      const redirectedHome = (finalUrl) => {
        try {
          const final = new URL(finalUrl)
          const requestedDeep = (requested.pathname && requested.pathname !== '/') || requested.search
          return Boolean(requestedDeep && final.hostname === requested.hostname &&
            (!final.pathname || final.pathname === '/') && !final.search)
        } catch { return false }
      }
      const homePartial = (observation) => ({
        ...partial(
          `The exact URL ${plan.url} redirected to the ${requested.hostname} homepage (${observation?.url || requested.origin}/), so the requested page terms were not verified and none are claimed.`,
          steps,
        ),
        observation, elapsedMs: Date.now() - started,
      })
      const readWithRetry = async (kind, predicate, arg = {}) => {
        let result = await extract(session.page, kind, arg).catch(() => ({}))
        for (let attempt = 0; attempt < 3 && !predicate(result) && !redirectedHome(result?.url); attempt += 1) {
          await abortableDelay(700, signal, control)
          const again = await extract(session.page, kind, arg).catch(() => result)
          if (kind === 'youtube') {
            const before = normalizeYouTubeObservation(result)
            const after = normalizeYouTubeObservation(again)
            result = {
              ...again,
              channels: [...before.channels, ...after.channels.filter((c) =>
                !before.channels.some((b) => norm(b.href) === norm(c.href)))],
              videos: after.videos.length >= before.videos.length ? after.videos : before.videos,
              header: after.header?.subscribers || after.header?.name ? after.header : before.header,
            }
          } else {
            result = again
          }
        }
        return result
      }
      const count = plan.count || requestedCountBefore(plan.goal, '(?:video\\s+)?(?:titles?|videos?|headlines?|results?)') || 8

      if (plan.topic === 'youtube') {
        const found = normalizeYouTubeObservation(await readWithRetry('youtube',
          (r) => (r.videos?.length || r.channels?.length || r.header?.name)))
        if (redirectedHome(found.url)) return homePartial(found)
        const wantsChannelOpen = plan.actions?.includes('open_channel') ||
          /\b(?:open\s+(?:the\s+)?(?:exact\s+)?(?:matching\s+)?channel|subscriber|latest\s+(?:videos?|titles?)|most\s+viewed|popular\s+videos?)\b/i.test(plan.goal) ||
          (plan.fields || []).some((field) => field.key === 'subscriber_count')
        const isResults = requested.pathname.replace(/\/$/, '') === '/results'
        const isChannelPage = /^\/(@|channel\/)/.test(requested.pathname)
        if ((isResults && wantsChannelOpen) || (isChannelPage && /\b(?:latest|most\s+viewed|popular)\b/i.test(plan.goal))) {
          let channel = isChannelPage
            ? { name: found.header?.name || plan.term, handle: found.header?.handle || '', subscribers: found.header?.subscribers || '', href: plan.url.replace(/\/(videos|shorts|streams|playlists|community|about)\/?$/, '') }
            : selectYouTubeChannel(found.channels, plan.term)
          if (!channel?.href) {
            return { ...partial(`The exact YouTube page ${plan.url} opened, but no matching channel was visible on it, so no channel or subscriber claim is made.`, steps), observation: found, elapsedMs: Date.now() - started }
          }
          if (isResults && plan.term && !isExactYouTubeChannel(channel, plan.term) &&
              /\bexact\b/i.test(plan.goal)) {
            return { ...partial(`The exact YouTube results page for ${plan.term} opened, but the exact matching channel was not shown (only "${channel.name || 'a different channel'}"), so it was not substituted.`, steps), observation: found, elapsedMs: Date.now() - started }
          }
          let channelObs = found
          if (isResults) {
            await go(channel.href, `Opening the ${channel.name || plan.term} channel`, { skipPageExtract: true })
            channelObs = normalizeYouTubeObservation(await readWithRetry('youtube',
              (r) => Boolean(r.header?.subscribers || r.videos?.length)))
          }
          const chanName = channelObs.header?.name || channel.name || plan.term
          const subs = channelObs.header?.subscribers || channel.subscribers || ''
          const wantsLatest = /\blatest\b|\bnewest\b|\bvideos?\s+tab\b/i.test(plan.goal)
          const wantsPopular = /\bmost\s+viewed\b|\bpopular\b/i.test(plan.goal)
          let titlesObs = channelObs
          let heading = 'Visible videos'
          if (wantsLatest || wantsPopular) {
            const base = new URL(channel.href).pathname.replace(/\/$/, '')
            const videosUrl = wantsPopular
              ? `https://www.youtube.com${base}/videos?view=0&sort=p&flow=grid`
              : `https://www.youtube.com${base}/videos`
            await go(videosUrl, wantsPopular ? `Opening the ${chanName} Videos tab (Popular)` : `Opening the ${chanName} Videos tab (Latest)`, { skipPageExtract: true })
            titlesObs = normalizeYouTubeObservation(await readWithRetry('youtube',
              (r) => (r.videos || []).some((v) => /\/watch\?/.test(v.href))))
            heading = wantsPopular ? 'Most viewed videos (Videos tab, Popular order)' : 'Latest videos (Videos tab, Latest order)'
          }
          const titles = titlesObs.videos.filter((v) => /\/watch\?/.test(v.href)).slice(0, Math.min(count, 8))
          if (!subs && !titles.length) {
            return { ...partial(`Channel ${chanName} opened from the exact URL, but its subscriber count and video titles were not visible, so none are claimed.`, steps), observation: titlesObs, elapsedMs: Date.now() - started }
          }
          const answer = [
            `Channel: ${chanName} (${channel.href}).`,
            subs ? `Subscriber count: ${subs}.` : 'Subscriber count was not visible in the channel header, so it is not claimed.',
            titles.length ? `${heading}:\n${titles.map((v, i) => `${i + 1}. ${v.title}`).join('\n')}` : 'No video titles were visible on the channel page.',
          ].join('\n')
          const observation = {
            ...titlesObs,
            structuredFields: {
              channel: chanName, subscriber_count: subs,
              ...(titles.length ? { video_titles: titles.map((v, i) => `${i + 1}. ${v.title}`).join('\n') } : {}),
            },
          }
          return { ...done(answer, steps), observation, elapsedMs: Date.now() - started }
        }
        const titles = found.videos.slice(0, count)
        const channelNames = [...new Set([
          ...found.channels.map((c) => c.name),
          ...found.videos.map((v) => v.channel),
          ...(found.header?.name ? [found.header.name] : []),
        ].filter(Boolean))]
        if (!titles.length && !channelNames.length) {
          // Consent/bot wall on the exact page: YouTube's public
          // results road (same fallback the agent loop uses),
          // honestly partial — titles real, page not verified live.
          // Tool-enabled only, so unit fakes never hit the network.
          if (allowExactFallback && plan.term) {
            const fallback = await fetchYouTubeFallback({
              url: plan.url, query: plan.term, fetchImpl, resolveHost, signal,
            }).catch(() => null)
            if (fallback?.results?.length) {
              const fbChannels = [...new Set(fallback.results
                .map((item) => item.kind === 'channel' ? item.title : item.channel).filter(Boolean))]
              const fbTitles = fallback.results.filter((item) => item.kind === 'video').map((item) => item.title)
              const answer = [
                `Opened the exact YouTube page ${plan.url}, but it showed a consent/bot wall in Biz Browser, so Biz read YouTube's public results road for ${plan.term} instead. These titles are real; the page itself was not verified live.`,
                ...(fbChannels.length ? [`Channel: ${fbChannels.slice(0, 3).join(', ')}`] : []),
                ...(fbTitles.length ? [`Video titles:\n${fbTitles.slice(0, count).map((title, i) => `${i + 1}. ${title}`).join('\n')}`] : []),
              ].join('\n')
              return {
                ...partial(answer, steps),
                fallbackRoad: fallback.road,
                observation: {
                  title: found.title || `${plan.term} - YouTube`, url: plan.url,
                  text: answer, headings: fbChannels,
                  links: fallback.results.map((item) => ({ title: item.title, url: item.url })),
                },
                elapsedMs: Date.now() - started,
              }
            }
          }
          return { ...partial(`The exact YouTube page ${plan.url} opened (title: ${found.title || 'unknown'}), but no channel or video titles were visible on it, so none are claimed.`, steps), observation: found, elapsedMs: Date.now() - started }
        }
        const answer = [
          isResults
            ? `YouTube results for ${plan.term || 'the exact URL'} (${found.url || plan.url}):`
            : `Page: ${found.title || plan.url} (${found.url || plan.url})`,
          ...(channelNames.length ? [`Channel: ${channelNames.slice(0, 3).join(', ')}`] : []),
          ...(found.header?.subscribers ? [`Subscriber count: ${found.header.subscribers}.`] : []),
          ...(titles.length ? [`Video titles:\n${titles.map((v, i) => `${i + 1}. ${v.title}`).join('\n')}`] : []),
        ].join('\n')
        const observation = {
          ...found,
          structuredFields: {
            ...(channelNames.length ? { channel: channelNames[0] } : {}),
            ...(found.header?.subscribers ? { subscriber_count: found.header.subscribers } : {}),
            ...(titles.length ? { video_titles: titles.map((v, i) => `${i + 1}. ${v.title}`).join('\n') } : {}),
          },
        }
        if (titles.length && !verifyYouTubeEvidence(answer, found)) {
          return { ...partial(`The exact YouTube page opened, but the visible titles could not be verified against the page cards, so none are claimed.`, steps), observation, elapsedMs: Date.now() - started }
        }
        return { ...done(answer, steps), observation, elapsedMs: Date.now() - started }
      }

      if (plan.topic === 'wikipedia') {
        if (plan.section) {
          const result = await readWithRetry('wikiSection',
            (r) => Boolean(r.heading && r.fact), { section: plan.section })
          if (redirectedHome(result.url)) return homePartial(result)
          if (!result.heading || !result.fact) {
            return { ...partial(`The exact Wikipedia page ${plan.url} opened, but the ${plan.section} section fact could not be verified on it, so nothing is quoted.`, steps), observation: result, elapsedMs: Date.now() - started }
          }
          const answer = `One fact from the ${result.heading} section (${result.title}; ${result.url || plan.url}): ${result.fact}`
          return { ...done(answer, steps), observation: result, elapsedMs: Date.now() - started }
        }
        const isSearch = /\/w\/index\.php$/.test(requested.pathname) || requested.searchParams.has('search')
        if (isSearch) {
          const found = await readWithRetry('links',
            (r) => (r.links || []).some((l) => /\/wiki\//.test(l.href)))
          if (redirectedHome(found.url)) return homePartial(found)
          const articles = (found.links || [])
            .filter((l) => /^https:\/\/[^/]*wikipedia\.org\/wiki\/[^:?#]+$/.test(l.href))
            .slice(0, count)
          if (!articles.length) {
            return { ...partial(`The exact Wikipedia search page ${plan.url} opened, but no article results were visible, so none are claimed.`, steps), observation: found, elapsedMs: Date.now() - started }
          }
          const answer = `Wikipedia results for ${plan.term || 'the exact URL'} (${found.url || plan.url}):\n${articles.map((l, i) => `${i + 1}. ${clean(l.text) || decodeURIComponent(new URL(l.href).pathname.split('/').pop()).replace(/_/g, ' ')} — ${l.href}`).join('\n')}`
          return { ...done(answer, steps), observation: found, elapsedMs: Date.now() - started }
        }
        const lead = await readWithRetry('wikiLead', (r) => Boolean(r.sentence || r.lead))
        if (redirectedHome(lead.url)) return homePartial(lead)
        const wantsFirst = /\bfirst sentence\b|\bopening sentence\b/i.test(plan.goal)
        const quote = wantsFirst ? lead.sentence : (lead.sentence || lead.lead)
        // Server redirect to the canonical article (USA -> United
        // States) is still the exact destination resolving; only a
        // homepage bounce (handled above) or an unreadable lead fails.
        const finalIsArticle = (() => {
          try { return /^\/wiki\/[^:?#]+$/.test(new URL(lead.url || plan.url).pathname) } catch { return false }
        })()
        const titleOk = !plan.term || finalIsArticle ||
          norm(lead.title).includes(norm(plan.term)) ||
          norm(plan.term).includes(norm(String(lead.title || '').replace(/\s*-\s*Wikipedia\s*$/i, '')))
        if (!quote || !titleOk) {
          return { ...partial(`The exact Wikipedia page ${plan.url} opened (title: ${lead.title || 'unknown'}), but its article lead could not be verified for ${plan.term || 'that page'}, so nothing is quoted.`, steps), observation: lead, elapsedMs: Date.now() - started }
        }
        const answer = `${wantsFirst ? 'First sentence' : 'From the article'} (${lead.title}; ${lead.url || plan.url}): ${quote}`
        const observation = { ...lead, structuredFields: { first_sentence: quote } }
        return { ...done(answer, steps), observation, elapsedMs: Date.now() - started }
      }

      if (plan.topic === 'github') {
        const segments = requested.pathname.split('/').filter(Boolean)
        if (segments[0] === 'search') {
          const found = normalizeGitHubSearchObservation(await readWithRetry('githubSearch',
            (r) => (r.repos || []).length > 0))
          if (redirectedHome(found.url)) return homePartial(found)
          if (!found.repos?.length) {
            return { ...partial(`The exact GitHub search page ${plan.url} opened, but no repository results were visible, so none are claimed.`, steps), observation: found, elapsedMs: Date.now() - started }
          }
          const answer = `GitHub results for ${plan.term || 'the exact URL'} (${found.url || plan.url}):\n${found.repos.slice(0, count).map((r, i) => `${i + 1}. ${r.fullName} — ${r.href}`).join('\n')}`
          return { ...done(answer, steps), observation: found, elapsedMs: Date.now() - started }
        }
        if (segments.length === 2) {
          const repo = { href: `https://github.com/${segments[0]}/${segments[1]}`, fullName: `${segments[0]}/${segments[1]}` }
          let result = await readWithRetry('githubRepo',
            (r) => Boolean(r.stars || r.lastCommit?.message || r.language))
          if (redirectedHome(result.url)) return homePartial(result)
          if (!result.fullName) result = { ...result, fullName: repo.fullName }
          if (!result.url) result = { ...result, url: plan.url }
          const rendered = renderGitHubRepoReport(plan.goal, repo, result)
          const observation = {
            ...result,
            structuredFields: {
              full_name: result.fullName, description: result.description,
              stars: result.stars,
              last_commit: result.lastCommit?.message
                ? `${result.lastCommit.message}${result.lastCommit.date ? ` (${String(result.lastCommit.date).slice(0, 10)})` : ''}` : '',
              url: result.url,
            },
          }
          if (rendered.missing.length) {
            return { ...partial(`Opened the exact repository ${rendered.fullName}, but ${rendered.missing.join(', ')} could not be verified on the page.\n${rendered.lines.join('\n')}`, steps), observation, elapsedMs: Date.now() - started }
          }
          return { ...done(rendered.lines.join('\n'), steps), observation, elapsedMs: Date.now() - started }
        }
      }

      if (plan.topic === 'mdn') {
        const result = await readWithRetry('docsSyntax', (r) => Boolean(r.syntax), { term: plan.term })
        if (redirectedHome(result.url)) return homePartial(result)
        if (result.syntax) {
          const rendered = renderDocsReport(plan.goal, plan.term, plan.url, result)
          const answer = rendered.lines.join('\n')
          if (rendered.missing.length) {
            return { ...partial(answer, steps), observation: result, elapsedMs: Date.now() - started }
          }
          return { ...done(answer, steps), observation: result, elapsedMs: Date.now() - started }
        }
      }

      if (['jumia', 'konga', 'amazon', 'ebay', 'aliexpress', 'temu', 'shein'].includes(plan.topic)) {
        const result = await readWithRetry('price',
          (r) => Boolean(r.structured?.price || (r.cards || []).some((c) => c.price) || r.prices?.length))
        if (redirectedHome(result.url)) return homePartial(result)
        const card = result.structured?.price
          ? result.structured
          : (result.cards || []).find((c) => c.price) || null
        const price = card?.price || result.prices?.[0] || ''
        if (price) {
          const lines = [
            `Page: ${result.title || card?.title || plan.url} (${result.url || plan.url})`,
            ...(card?.title ? [`Listing title: ${card.title}`] : []),
            `Price: ${price}`,
            ...(card?.seller ? [`Seller: ${card.seller}`] : []),
            ...(card?.availability ? [`Availability: ${card.availability}`] : []),
            'Nothing was bought or added to a cart.',
          ]
          const observation = {
            ...result,
            structuredFields: {
              listing_title: card?.title || '', price,
              seller: card?.seller || '', availability: card?.availability || '',
              url: result.url || plan.url,
            },
          }
          return { ...done(lines.join('\n'), steps), observation, elapsedMs: Date.now() - started }
        }
        if (result.wall) {
          return { ...partial(`${plan.topic} showed a bot check/CAPTCHA on the exact page ${plan.url}; please take over in the live view to clear it — no price is guessed.`, steps), observation: result, takeover: true, reason: 'bot_check', elapsedMs: Date.now() - started }
        }
      }

      // Generic exact page: title, headline, summary and visible
      // text from that page only.
      const page = await readWithRetry('reportPage',
        (r) => Boolean(clean(r.title) && (clean(r.text).length > 80 || clean(r.summary) || clean(r.h1))))
      if (redirectedHome(page.url)) return homePartial(page)
      const text = clean(page.text)
      if (!clean(page.title) || (!text && !clean(page.summary) && !clean(page.h1))) {
        return { ...partial(`The exact page ${plan.url} opened, but no readable title or page text was visible on it, so nothing from it is claimed.`, steps), observation: page, elapsedMs: Date.now() - started }
      }
      const headlines = [...new Set((page.headlineLinks || []).map((l) => clean(l.text)).filter(Boolean))].slice(0, count)
      const wantsHeadlines = /\bheadlines?\b/i.test(plan.goal)
      const lines = [
        `Page: ${clean(page.title)} (${page.url || plan.url})`,
        // Explicit claim even when H1 == <title>: final screenshot
        // binding keys off the Headline label, and a heading only
        // mentioned inside Page:/Visible text was never bound to
        // the final frame (EX-14 fixture: title == visible H1).
        ...(clean(page.h1) ? [`Headline: ${clean(page.h1)}`] : []),
        ...(clean(page.standfirst) ? [`Standfirst: ${clean(page.standfirst)}`] : []),
        ...(clean(page.summary) && norm(page.summary) !== norm(page.standfirst)
          ? [`Summary: ${clean(page.summary).slice(0, 600)}`] : []),
        ...(clean(page.byline) ? [`Byline: ${clean(page.byline)}`] : []),
        ...(clean(page.dateText) ? [`Date shown: ${clean(page.dateText)}`] : []),
        ...(clean(page.sectionName) ? [`Article section: ${clean(page.sectionName)}`] : []),
        ...(wantsHeadlines && headlines.length
          ? [`Headlines:\n${headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}`] : []),
        ...(text ? [`Visible text: ${text.slice(0, 1100)}`] : []),
      ]
      const observation = {
        ...page,
        structuredFields: {
          // Visible H1 only: <title> metadata is not a visible
          // heading and must never be claimed as one.
          headline: clean(page.h1),
          summary: clean(page.summary),
          byline: clean(page.byline),
          date: clean(page.dateText),
          article_section: clean(page.sectionName),
          url: page.url || plan.url,
        },
      }
      return { ...done(lines.join('\n'), steps), observation, elapsedMs: Date.now() - started }
    }
    if (plan.topic === 'official-ui') {
      const fact = plan.currentUiFact
      const searchQuery = fact.domain ? `site:${fact.domain} ${fact.query}` : `${fact.query} official help center`
      const engines = [
        { label: 'Bing', url: `https://www.bing.com/search?q=${encodeURIComponent(searchQuery)}` },
        { label: 'DuckDuckGo', url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(searchQuery)}` },
      ]
      const candidates = []
      const candidateUrls = new Set()
      const triedUrls = new Set()
      const roads = []
      let lastObservation = null
      for (const engine of engines) {
        try {
          await go(engine.url, `Searching official ${fact.app} help`)
          let found = normalizeWebSearchObservation(await extract(session.page, 'webSearch').catch(() => ({})))
          for (let attempt = 0; attempt < 3 && !found.results.length && !found.wall; attempt += 1) {
            await abortableDelay(1000, signal, control)
            found = normalizeWebSearchObservation(await extract(session.page, 'webSearch').catch(() => found))
          }
          const selected = selectOfficialUiResults(found.results, fact)
          roads.push(`${engine.label}: ${selected.length} official result${selected.length === 1 ? '' : 's'}`)
          for (const candidate of selected) {
            if (candidateUrls.has(candidate.href)) continue
            candidateUrls.add(candidate.href)
            candidates.push(candidate)
          }
          candidates.sort((a, b) => (b.score || 0) - (a.score || 0))
        } catch (error) {
          if (isCancellationError(error, signal) || control?.stopped) throw error
          roads.push(`${engine.label}: ${error.message}`)
        }
        // Relevant official steps are not enough when the user asked
        // for a duration/limit: keep trying official candidates and
        // the second engine until the extracted lines actually
        // answer the requested detail, or honestly say unverified.
        for (const candidate of candidates.filter((item) => !triedUrls.has(item.href)).slice(0, 3)) {
          triedUrls.add(candidate.href)
          const page = await go(candidate.href, `Opening official ${fact.app} help: ${candidate.title || fact.app}`)
          const observation = { title: page.title || candidate.title, url: page.url || candidate.href, text: page.text || '' }
          lastObservation = observation
          let host = ''
          try { host = new URL(observation.url).hostname } catch {}
          if (fact.domain && !hostMatchesDomain(host, fact.domain)) continue
          const lines = relevantOfficialUiLines(observation.text, fact)
          if (!officialUiLinesAnswerQuestion(lines, fact)) continue
          const answer = [
            `Verified from official ${fact.app} help:`,
            ...lines.map((line) => `- ${line}`),
            ...(fact.platforms?.length
              ? [`Platform note: checked for ${fact.platforms.join(' and ')} on official ${fact.app} help; only platform differences shown in the lines above are claimed.`]
              : []),
            `Source: ${observation.url}`,
          ].join('\n')
          return { ...done(answer, steps), observation, elapsedMs: Date.now() - started }
        }
      }
      if (!candidates.length) {
        return partial(`I could not verify that current ${fact.app} UI fact from official help (${roads.join('; ')}), so I will not list guessed options.`, steps)
      }
      return {
        ...partial(`I opened official ${fact.app} help, but it did not show the exact current options/durations/limits asked for, so I could not verify them and will not list guessed options.${lastObservation?.url ? ` Source checked: ${lastObservation.url}` : ''}`, steps),
        ...(lastObservation ? { observation: lastObservation } : {}),
        elapsedMs: Date.now() - started,
      }
    }
    if (plan.topic === 'web') {
      const requested = plan.requestedCount || null
      const target = requested || plan.maxResults || 8
      // Without an explicit count, one good engine answer is enough
      // (fallback only on zero/wall, as before). With an explicit
      // count, insufficient organic titles trigger recovery: broaden
      // the query, try other engines, merge/dedupe to the count.
      const roadsToTry = requested ? webSearchRecoveryRoads(plan) : webSearchEngineUrls(plan)
      const roads = []
      let merged = []
      let lastFound = null
      const enginesUsed = []
      for (const road of roadsToTry) {
        if (merged.length >= target) break
        let found
        try {
          await go(road.url, `Searching ${road.label} for ${road.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } })
          found = normalizeWebSearchObservation(await extract(session.page, 'webSearch').catch(() => ({})))
          for (let attempt = 0; attempt < 3 && !found.results.length && !found.wall; attempt += 1) {
            await abortableDelay(1000, signal, control)
            found = normalizeWebSearchObservation(await extract(session.page, 'webSearch').catch(() => found))
          }
          // Lazy-rendered cards: one re-read when short of the count.
          if (requested && found.results.length && merged.length + found.results.length < target && !found.wall) {
            await abortableDelay(1000, signal, control)
            const again = normalizeWebSearchObservation(await extract(session.page, 'webSearch').catch(() => found))
            if (again.results.length > found.results.length) found = again
          }
        } catch (error) {
          roads.push(`${road.label} (${road.term}): ${error.message}`)
          continue
        }
        if (!found.results.length) {
          roads.push(found.wall ? `${road.label} showed a bot check` : `${road.label} showed no organic result cards`)
          if (!requested) continue
          continue
        }
        lastFound = found
        const before = merged.length
        // Count recovery broadens the query, so relevance must be
        // judged against the broadened subject (synonyms included),
        // not the exact quoted phrase that starved the first engine.
        merged = mergeWebSearchResults(merged, found.results, target,
          requested ? (broadenWebSearchQueries(plan.term).at(-1) || plan.term) : plan.term)
        if (merged.length > before && !enginesUsed.includes(road.label)) enginesUsed.push(road.label)
        roads.push(`${road.label} (${road.term}): ${found.results.length} organic title${found.results.length === 1 ? '' : 's'}`)
        if (!requested) break
      }
      if (!merged.length) {
        return partial(`Web search for ${plan.term} could not verify organic result titles (${roads.join('; ')}), so no titles are claimed.`, steps)
      }
      const results = merged.slice(0, target)
      const exactFields = plan.titlesOnly || plan.exactTitles || plan.includeUrls || requested
      const list = plan.titlesOnly || (plan.exactTitles && !plan.includeUrls)
        ? results.map((r, i) => `${i + 1}. ${r.title}`).join('\n')
        : results.map((r, i) => `${i + 1}. ${r.title} — ${r.href}${r.snippet && plan.includeSnippets ? `\n   ${r.snippet}` : ''}`).join('\n')
      const observation = {
        title: lastFound?.title || `Web search results for ${plan.term}`,
        url: lastFound?.url || roadsToTry[0].url, results,
        headings: results.map((r) => r.title),
        links: results.map((r) => ({ text: r.title, href: r.href })),
        text: results.map((r) => `${r.title}\n${r.snippet}`).join('\n'),
      }
      if (!verifyWebSearchEvidence(list, observation, { titlesOnly: plan.titlesOnly })) {
        return { ...partial(`Web search titles for ${plan.term} did not verify against organic result cards, so none are claimed.`, steps), observation, elapsedMs: Date.now() - started }
      }
      if (requested && results.length < requested) {
        const note = `Only ${results.length} of the ${requested} requested result titles could be verified after broadening the query and trying ${enginesUsed.join(', ') || 'other engines'} (${roads.join('; ')}), so this is partial — no titles were invented to fill the count.`
        const answer = exactFields ? `${list}\n${note}` : `Web results for ${plan.term} (${enginesUsed.join(', ')}):\n${list}\n${note}`
        return { ...partial(answer, steps), observation, elapsedMs: Date.now() - started }
      }
      const answer = exactFields ? list
        : `Web results for ${plan.term} (${enginesUsed.join(', ')}):\n${list}`
      return { ...done(answer, steps), observation, elapsedMs: Date.now() - started }
    }
    if (plan.topic === 'youtube') {
      const visibleType = /\btype\b[^.]*\bsearch box\b/i.test(plan.goal || '')
      const firstChannel = /\bfirst channel(?:\s+result)?\b|\b(?:click|open|tap)\s+(?:the\s+)?first\s+channel\b/i.test(plan.goal || '')
      let typedVisibly = false
      if (visibleType && session.page?.locator && session.page?.keyboard) {
        try {
          await go('https://www.youtube.com/', 'Opening YouTube live', { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } })
          await extract(session.page, 'dismissBanner').catch(() => ({}))
          const input = session.page.locator('input[name="search_query"], input#search').first()
          const box = await input.boundingBox().catch(() => null)
          if (box && session.page.mouse?.move) {
            await session.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 }).catch(() => {})
            await session.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {})
          } else await input.click().catch(() => {})
          await session.page.keyboard.type(plan.term, { delay: 90 })
          const typedValue = await input.inputValue().catch(() => '')
          if (clean(typedValue) !== clean(plan.term)) {
            await session.page.keyboard.press('Control+A').catch(() => {})
            await session.page.keyboard.type(plan.term, { delay: 90 })
          }
          await abortableDelay(600, signal, control)
          await session.page.keyboard.press('Enter')
          await abortableDelay(1500, signal, control)
          typedVisibly = true
          steps.push(`Typed "${plan.term}" into the YouTube search box visibly`)
        } catch { typedVisibly = false }
      }
      if (!typedVisibly) {
        await go(deterministicSearchUrl(plan), `Searching YouTube for ${plan.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } })
      }
      await extract(session.page, 'dismissBanner').catch(() => ({}))
      let found = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => ({})))
      // First-attempt reliability: channel cards lazy-render after
      // video shelves. Merge every read and scroll for more cards
      // until the EXACT channel appears — one early read that only
      // rendered a qualified sibling (MrBeast Gaming) must never
      // settle the entity.
      for (let attempt=0; attempt<5 && (!found.videos.length || !found.channels.some((c) => isExactYouTubeChannel(c, plan.term))); attempt+=1) {
        if (found.channels.length && attempt >= 1 && found.videos.length) {
          // Exact card may be below the fold; scroll once, then stop
          // burning time and use direct-handle recovery below.
          await extract(session.page, 'scroll').catch(() => {})
        }
        await abortableDelay(700, signal, control)
        const again = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => found))
        const seen = new Set(found.channels.map((c) => norm(c.href)))
        found = { ...again,
          channels: [...found.channels, ...again.channels.filter((c) => !seen.has(norm(c.href)))],
          videos: again.videos.length >= found.videos.length ? again.videos : found.videos }
        if (found.videos.length && found.channels.some((c) => isExactYouTubeChannel(c, plan.term))) break
        // Videos present but no exact channel: two reads + scroll is
        // enough before direct-handle recovery. No videos yet means
        // cards are still rendering — keep reading (EX-01/03).
        if (attempt >= 1 && found.videos.length) break
      }
      let channel=firstChannel && found.channels.length ? found.channels[0] : selectYouTubeChannel(found.channels, plan.term)
      const fieldKeys = new Set((plan.fields || []).map((f) => f.key))
      const wantsChannel = firstChannel || plan.actions?.includes('open_channel') || fieldKeys.has('subscriber_count') ||
        /\b(?:open (?:the )?channel|subscriber|most viewed|popular|latest videos?)\b/i.test(plan.goal)
      const conditionalExactChannel = /if no exact channel is shown, report the verified search-result video titles/i.test(plan.goal)
      const searchResultsFallback = () => {
        const titles = found.videos.slice(0, plan.count || 8).map((v) => v.title)
        if (!titles.length) return null
        const chanNames = [...new Set(found.videos.map((v) => v.channel).filter(Boolean))].slice(0, 3)
        const answer = `YouTube results for ${plan.term} (no exact channel was shown, so no channel was substituted):${chanNames.length ? `\nChannel: ${chanNames.join(', ')}` : ''}\n${titles.map((t, i) => `${i + 1}. ${t}`).join('\n')}`
        if (!verifyYouTubeEvidence(answer, found)) return null
        return { ...done(answer, steps), observation: found, elapsedMs: Date.now() - started }
      }
      if (!wantsChannel) {
        const titles=found.videos.slice(0, plan.count || 8).map(v=>v.title)
        const exactChannel = found.channels.find((c) => isExactYouTubeChannel(c, plan.term))
        if (!titles.length && exactChannel) {
          const answer=`YouTube results for ${plan.term}: channel ${exactChannel.name} shown live (${exactChannel.href}); no video titles were extractable, so none are claimed.`
          return { ...partial(answer, steps), observation: found, elapsedMs: Date.now()-started }
        }
        if (!titles.length) return partial(`YouTube search for ${plan.term} did not show video titles, so none are claimed.`, steps)
        const channelLine = exactChannel ? `Channel: ${exactChannel.name} (${exactChannel.href})\n` : ''
        const answer=`YouTube results for ${plan.term} (search only; no video or channel opened):\n${channelLine}${titles.map((t,i)=>`${i+1}. ${t}`).join('\n')}`
        if (!verifyYouTubeEvidence(answer, found, exactChannel)) return partial(`YouTube result titles could not be verified against the visible video cards, so none are claimed.`, steps)
        return { ...done(answer, steps), observation: found, elapsedMs: Date.now()-started }
      }
      // Exact-entity recovery: a qualified sibling is not a
      // substitute. Try the compact handle directly and accept it
      // only when the opened header name/handle exactly matches.
      let directChannelObs = null
      if (!firstChannel && !isExactYouTubeChannel(channel, plan.term)) {
        const handle = clean(plan.term).replace(/[^A-Za-z0-9._-]/g, '')
        const qualifiedSibling = channel && norm(channel.name).startsWith(norm(plan.term))
        if (handle && handle.length >= 3) {
          const directHref = `https://www.youtube.com/@${handle}`
          await go(directHref, `Opening the exact ${plan.term} channel`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } }).catch(() => {})
          const directObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => ({})))
          directChannelObs = directObs
          // Never synthesize the handle we guessed: exactness must be
          // observed in the opened header name/handle itself, or a
          // nonexistent @handle page would verify against itself.
          const direct = { name: directObs.header?.name || '', handle: directObs.header?.handle || '',
            subscribers: directObs.header?.subscribers || '', href: directHref }
          if (isExactYouTubeChannel({ ...direct, href: '' }, plan.term)) channel = direct
          else if (conditionalExactChannel) {
            const fallback = searchResultsFallback()
            if (fallback) return fallback
            return partial(`YouTube search for ${plan.term} did not verify an exact channel or search-result titles, so none are claimed.`, steps)
          } else if (qualifiedSibling || /exact matching channel/i.test(plan.goal)) {
            return partial(`YouTube search for ${plan.term} did not verify the exact matching channel${channel?.name ? ` (only the qualified sibling "${channel.name}" was shown, so it was not substituted)` : ''}; no subscriber or video claim is made.`, steps)
          } else {
            // Topic search (EX-04): the phrase names a subject, not a
            // channel. A guessed handle 404ing must never discard the
            // verified search-results evidence already on screen.
            const fallback = searchResultsFallback()
            if (fallback) return fallback
          }
        } else if (conditionalExactChannel) {
          const fallback = searchResultsFallback()
          if (fallback) return fallback
          return partial(`YouTube search for ${plan.term} did not verify an exact channel or search-result titles, so none are claimed.`, steps)
        } else if (qualifiedSibling) {
          return partial(`YouTube search for ${plan.term} only verified the qualified sibling "${channel.name}", so it was not substituted for the exact channel; no subscriber or video claim is made.`, steps)
        }
      }
      if (!channel && firstChannel && session.page?.locator) {
        // Extraction missed channel cards: take the first channel
        // renderer link the results page itself offers, in DOM order.
        try {
          const href = await session.page.locator('ytd-channel-renderer a[href*="/@"], ytd-channel-renderer a[href*="/channel/"]').first().getAttribute('href')
          if (href) channel = { name: '', handle: '', subscribers: '', href: new URL(href, 'https://www.youtube.com').href }
        } catch { /* honest partial below */ }
      }
      if (!channel) {
        if (conditionalExactChannel) {
          const fallback = searchResultsFallback()
          if (fallback) return fallback
        }
        return partial(`YouTube search for ${plan.term} showed no matching channel to open; no subscriber or most-viewed claim is made.`, steps)
      }
      // Direct-handle recovery already opened this exact channel:
      // reopening the same URL was pure latency (live guest proof).
      let channelObs
      if (directChannelObs && norm(channel.href) === norm(`https://www.youtube.com/@${clean(plan.term).replace(/[^A-Za-z0-9._-]/g, '')}`)) {
        channelObs = directChannelObs
      } else {
        let clickedVisibly = false
        if (firstChannel && session.page?.locator) {
          try {
            const link = session.page.locator(`ytd-channel-renderer a[href*="${new URL(channel.href).pathname}"], a#main-link[href*="${new URL(channel.href).pathname}"], a[href*="${new URL(channel.href).pathname}"]`).first()
            await link.scrollIntoViewIfNeeded().catch(() => {})
            const box = await link.boundingBox().catch(() => null)
            if (box && session.page.mouse?.move) {
              await session.page.mouse.move(box.x + Math.min(80, box.width / 2), box.y + box.height / 2, { steps: 12 }).catch(() => {})
              await session.page.mouse.click(box.x + Math.min(80, box.width / 2), box.y + box.height / 2)
              await abortableDelay(1500, signal, control)
              // A click that stayed on /results is not completion:
              // verify navigation, retry the link, then follow the
              // exact href the page offered. Never settle search-only.
              const onChannel = () => {
                try { return new URL(session.page.url()).pathname.replace(/\/$/, '') === new URL(channel.href).pathname.replace(/\/$/, '') } catch { return false }
              }
              if (!onChannel()) {
                await link.click().catch(() => {})
                await abortableDelay(1500, signal, control)
              }
              clickedVisibly = onChannel()
              if (clickedVisibly) steps.push('Clicked the first channel result visibly')
            }
          } catch { clickedVisibly = false }
        }
        if (!clickedVisibly) await go(channel.href, `Opening the ${channel.name || plan.term} channel`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } })
        channelObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => ({})))
      }
      for (let attempt=0; attempt<4 && !channelObs.header?.subscribers && !channelObs.videos.length; attempt+=1) {
        await abortableDelay(700, signal, control)
        channelObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => channelObs))
      }
      if (firstChannel && /\/results\b/.test(channelObs.url || '')) {
        await go(channel.href, `Opening the ${channel.name || plan.term} channel`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } })
        channelObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => channelObs))
      }
      // Header-bound only. Search-card count is fallback only for the
      // exact selected channel href; whole-page/other-channel text never.
      let subs = channelObs.header?.subscribers || channel.subscribers || ''
      let chanName = channelObs.header?.name || channel.name || plan.term
      // Screenshot/DOM binding: retained evidence must show THIS
      // channel header with THIS count. Scroll it into view, verify
      // in the DOM, capture that exact frame.
      const evidenceScreenshots = []
      // Header renders after the video shelves on slow pages; one
      // early bind read demoted a correct count to a screenshot
      // caveat. Retry binding (and the header read) until bound.
      let headerBinding = await extract(session.page, 'bindYouTubeHeader').catch(() => null)
      for (let attempt = 0; attempt < 4 && !(headerBinding?.bound && headerBinding?.subscribers); attempt += 1) {
        await abortableDelay(650, signal, control)
        const againObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => channelObs))
        if (againObs.header?.subscribers) {
          channelObs = againObs
          subs = againObs.header.subscribers
          chanName = againObs.header.name || chanName
        }
        headerBinding = await extract(session.page, 'bindYouTubeHeader').catch(() => headerBinding)
      }
      if (headerBinding?.bound && headerBinding?.subscribers) {
        // Trust only the bound (visible) header count/name.
        subs = headerBinding.subscribers
        chanName = headerBinding.name || chanName
        channelObs = { ...channelObs, header: { ...(channelObs.header || {}), subscribers: subs, name: chanName } }
      }
      if (session.screenshot) {
        const shot = await session.screenshot().catch(() => null)
        if (shot) evidenceScreenshots.push({
          label: `Channel header: ${chanName}${subs ? ` — ${subs}` : ''}`,
          url: channel.href,
          screenshot: `data:image/jpeg;base64,${shot.toString('base64')}`,
        })
      }
      let screenshotBound = Boolean(headerBinding?.bound && subs &&
        norm(headerBinding.subscribers) === norm(subs))
      const wantsPopular = /\b(?:most viewed|most popular|popular)\b/i.test(plan.goal)
      // Latest means the Videos tab in Latest order — never the
      // channel-home shelves (featured/popular mixes) and never a
      // Popular-sorted grid left over from an earlier sort.
      const wantsLatest = /\blatest\b[^.;]{0,40}\b(?:videos?|titles?|uploads?)\b|\b(?:videos?|titles?|uploads?)\b[^.;]{0,40}\blatest\b|\bnewest\s+(?:videos?|uploads?)\b|\bvideos?\s+tab\b/i.test(plan.goal)
      if (!wantsPopular && !wantsLatest) {
        const titles=channelObs.videos.slice(0,5).map(v=>v.title)
        if (!subs && !titles.length) return partial(`Channel ${chanName} opened live, but its header subscriber count and video titles were not visible, so none are claimed.`, steps)
        const answer=[`Channel: ${chanName} (${channel.href}).`, subs?`Subscriber count: ${subs}.`:'Subscriber count was not visible in the channel header, so it is not claimed.', titles.length?`Visible videos:\n${titles.map((t,i)=>`${i+1}. ${t}`).join('\n')}`:'No video titles were visible on the channel page.'].join('\n')
        if (!verifyYouTubeEvidence(answer, channelObs, channel)) return partial(`Channel ${chanName} opened live, but the report did not match the page, so inconsistent claims are withheld.`, steps)
        const observation = { ...channelObs, structuredFields: { subscriber_count: subs, channel: chanName }, screenshotBinding: { bound: screenshotBound, headerVisible: headerBinding?.headerVisible === true } }
        if (subs && !screenshotBound) return { ...partial(`${answer}\nScreenshot check: the final screenshot could not be checked against the channel header subscriber count, so this is partial.`, steps), observation, evidenceScreenshots, elapsedMs: Date.now()-started }
        return { ...done(answer, steps), observation, evidenceScreenshots, elapsedMs: Date.now()-started }
      }
      const base = new URL(channel.href).pathname.replace(/\/$/, '')
      const lines = [`Channel: ${chanName} (${channel.href}).`,
        subs ? `Subscriber count: ${subs}.` : 'Subscriber count was not visible in the channel header, so it is not claimed.']
      let evidenceObs = { ...channelObs }
      let latestOk = !wantsLatest
      let popularOk = !wantsPopular
      let latestTitles = []
      let mostViewed = null
      let latestVideoBinding = null
      let popularVideoBinding = null
      if (wantsLatest) {
        const videosUrl = `https://www.youtube.com${base}/videos`
        const wantedCount = plan.count || requestedCountBefore(plan.goal, '(?:video\\s+)?(?:titles?|videos?)') || 5
        await go(videosUrl, `Opening the ${chanName} Videos tab (Latest)`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 4000 } })
        // If a Popular/Oldest sort is active, select Latest and let
        // the grid reorder before reading anything.
        let sort = await extract(session.page, 'youtubeSort').catch(() => ({}))
        if (sort.selectedSort && sort.selectedSort !== 'latest') {
          await extract(session.page, 'clickLatest').catch(() => {})
          await abortableDelay(1500, signal, control)
          sort = await extract(session.page, 'youtubeSort').catch(() => sort)
        }
        const readLatest = async () => {
          const obs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => ({})))
          // Videos tab uploads only: Shorts shelves never enter a
          // latest-videos list.
          return { ...obs, videos: obs.videos.filter((v) => /\/watch\?/.test(v.href)) }
        }
        let latestObs = await readLatest()
        // Ordering must be stable across two reads: a grid still
        // re-sorting/lazy-loading can hand back Popular order first.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const enough = latestObs.videos.length >= Math.min(wantedCount, 1)
          await abortableDelay(650, signal, control)
          const again = await readLatest()
          const sameOrder = JSON.stringify(again.videos.slice(0, wantedCount).map((v) => v.title)) ===
            JSON.stringify(latestObs.videos.slice(0, wantedCount).map((v) => v.title))
          latestObs = again.videos.length >= latestObs.videos.length ? again : latestObs
          sort = await extract(session.page, 'youtubeSort').catch(() => sort)
          if (enough && sameOrder && latestObs.videos.length) break
        }
        const onVideosTab = (() => {
          try { return new URL(sort.url || latestObs.url || videosUrl).pathname.replace(/\/$/, '') === `${base}/videos` } catch { return false }
        })()
        const latestSortVerified = onVideosTab &&
          sort.selectedSort !== 'popular' && sort.selectedSort !== 'oldest' &&
          (sort.latestSelected === true || sort.selectedSort === 'latest' ||
            // No sort chips rendered at all: plain /videos with no
            // sort parameter is YouTube's Latest order by default.
            (!sort.hasLatestChip && !sort.hasPopularChip &&
              !/[?&]sort=/.test(sort.url || latestObs.url || '')))
        latestTitles = latestSortVerified ? latestObs.videos.slice(0, wantedCount) : []
        latestOk = Boolean(latestSortVerified && latestTitles.length >= Math.min(wantedCount, latestObs.videos.length) && latestTitles.length)
        if (latestTitles.length) {
          lines.push(`Latest videos (Videos tab, Latest order):\n${latestTitles.map((v, i) => `${i + 1}. ${v.title}`).join('\n')}`)
          latestVideoBinding = await extract(session.page, 'bindYouTubeVideo', { title: latestTitles[0].title }).catch(() => null)
          for (let attempt = 0; attempt < 3 && latestVideoBinding?.videoVisible !== true; attempt += 1) {
            await abortableDelay(900, signal, control)
            latestVideoBinding = await extract(session.page, 'bindYouTubeVideo', { title: latestTitles[0].title }).catch(() => latestVideoBinding)
          }
          if (latestVideoBinding?.videoVisible !== true) latestOk = false
          if (session.screenshot) {
            const shot = await session.screenshot().catch(() => null)
            if (shot) evidenceScreenshots.push({
              label: `Latest videos (Videos tab): ${latestTitles[0].title}`,
              url: videosUrl,
              screenshot: `data:image/jpeg;base64,${shot.toString('base64')}`,
            })
          }
        } else {
          lines.push('Latest videos: the Videos tab Latest order could not be verified, so no latest titles are claimed.')
        }
        evidenceObs = { ...latestObs, header: channelObs.header }
      }
      if (wantsPopular) {
        const popularUrl = `https://www.youtube.com${base}/videos?view=0&sort=p&flow=grid`
        await go(popularUrl, 'Opening Videos sorted by Popular')
        await extract(session.page, 'clickPopular').catch(() => {})
        await abortableDelay(2000, signal, control)
        let popular = await extract(session.page, 'youtubePopular')
        let popularObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => ({})))
        for (let attempt = 0; attempt < 3 && !popularObs.videos.length; attempt += 1) {
          await abortableDelay(1500, signal, control)
          popular = await extract(session.page, 'youtubePopular').catch(()=>popular)
          popularObs = normalizeYouTubeObservation(await extract(session.page, 'youtube').catch(() => popularObs))
        }
        const first=popularObs.videos[0]
        const sortVerified = popular.selected || /[?&]sort=p(?:&|$)/.test(popular.url || popularObs.url || '')
        mostViewed = sortVerified && first ? first : null
        popularOk = Boolean(mostViewed)
        lines.push(mostViewed
          ? `Most viewed video (Videos tab, Popular order): ${first.title}${first.views ? ` (${first.views})` : ''}.`
          : 'Popular order or the first video could not be verified, so no most-viewed claim is made.')
        if (mostViewed) {
          popularVideoBinding = await extract(session.page, 'bindYouTubeVideo', { title: first.title }).catch(() => null)
          if (popularVideoBinding?.videoVisible !== true) popularOk = false
        }
        if (session.screenshot && first) {
          const shot = await session.screenshot().catch(() => null)
          if (shot) evidenceScreenshots.push({
            label: `Most viewed (Popular order): ${first.title}`,
            url: popularUrl,
            screenshot: `data:image/jpeg;base64,${shot.toString('base64')}`,
          })
        }
        // Keep latest titles verifiable alongside the popular read.
        evidenceObs = { ...popularObs, header: channelObs.header,
          videos: [...latestTitles, ...popularObs.videos.filter((v) => !latestTitles.some((l) => norm(l.title) === norm(v.title)))] }
      }
      const answer = lines.join('\n')
      // Final screenshot must show the claimed title itself, not
      // only the channel header: stay/return to the Videos tab and
      // bind the first latest (or most-viewed) title in-frame.
      // Header identity/subs were bound on the channel page and are
      // re-checked in the Videos-tab header root before scrolling
      // to the title.
      const finalTitle = latestTitles[0]?.title || mostViewed?.title || ''
      if (finalTitle) {
        const finalUrl = latestTitles.length
          ? `https://www.youtube.com${base}/videos`
          : `https://www.youtube.com${base}/videos?view=0&sort=p&flow=grid`
        // Already on the Videos tab after the latest read: reloading
        // the same URL was pure latency. Only navigate when the
        // current frame is genuinely elsewhere (Popular road).
        const currentPath = (() => {
          try { return new URL(session.page.url()).pathname.replace(/\/$/, '') } catch { return '' }
        })()
        if (currentPath !== `${base}/videos`) {
          await go(finalUrl, `Returning to the ${chanName} Videos tab for the final frame`, { skipPageExtract: true }).catch(() => {})
        }
        let finalHeader = await extract(session.page, 'bindYouTubeHeader').catch(() => null)
        const headerProof = screenshotBound || Boolean(finalHeader?.bound && finalHeader?.subscribers &&
          norm(finalHeader.subscribers) === norm(subs) &&
          (!finalHeader.name || norm(finalHeader.name) === norm(chanName)))
        let finalVideo = await extract(session.page, 'bindYouTubeVideo', { title: finalTitle }).catch(() => null)
        for (let attempt = 0; attempt < 3 && finalVideo?.videoVisible !== true; attempt += 1) {
          await abortableDelay(900, signal, control)
          finalVideo = await extract(session.page, 'bindYouTubeVideo', { title: finalTitle }).catch(() => finalVideo)
        }
        if (latestTitles.length) latestVideoBinding = finalVideo
        else popularVideoBinding = finalVideo
        screenshotBound = Boolean(headerProof && finalVideo?.videoVisible === true)
        if (latestTitles.length && finalVideo?.videoVisible !== true) latestOk = false
        if (!latestTitles.length && mostViewed && finalVideo?.videoVisible !== true) popularOk = false
        evidenceObs = { ...evidenceObs, url: finalUrl, title: `${chanName} - YouTube` }
      } else {
        await go(channel.href, `Returning to the ${chanName} channel header`).catch(() => {})
        let finalBinding = await extract(session.page, 'bindYouTubeHeader').catch(() => null)
        for (let attempt = 0; attempt < 3 && !(finalBinding?.bound && finalBinding?.subscribers); attempt += 1) {
          await abortableDelay(1000, signal, control)
          finalBinding = await extract(session.page, 'bindYouTubeHeader').catch(() => finalBinding)
        }
        if (finalBinding?.bound && finalBinding?.subscribers &&
            norm(finalBinding.subscribers) === norm(subs)) {
          screenshotBound = true
          headerBinding = finalBinding
        }
      }
      const observation = { ...evidenceObs, structuredFields: {
          subscriber_count: subs, channel: chanName,
          ...(mostViewed ? { most_viewed: mostViewed.title } : {}),
          ...(latestTitles.length ? { latest_videos: latestTitles.map((v, i) => `${i + 1}. ${v.title}`).join('\n'), video_titles: latestTitles.map((v, i) => `${i + 1}. ${v.title}`).join('\n') } : {}),
        }, screenshotBinding: { bound: screenshotBound, headerVisible: headerBinding?.headerVisible === true,
          videoVisible: (latestVideoBinding || popularVideoBinding)?.videoVisible === true,
          matchedTitle: latestTitles[0]?.title || mostViewed?.title || '' } }
      if (!subs || !latestOk || !popularOk || !screenshotBound || !verifyYouTubeEvidence(answer, evidenceObs, channel)) {
        return { ...partial(screenshotBound ? answer : `${answer}\nScreenshot check: the final screenshot could not be checked against the claimed channel/title, so this is partial.`, steps), observation, evidenceScreenshots, elapsedMs: Date.now() - started }
      }
      return { ...done(answer, steps), observation, evidenceScreenshots, elapsedMs: Date.now() - started }
    }
    if (plan.topic === 'wikipedia') {
      await go(deterministicSearchUrl(plan), `Searching Wikipedia for ${plan.term}`)
      await extract(session.page, 'dismissBanner').catch(() => ({}))
      let found = await extract(session.page, 'links').catch(() => ({ links: [] }))
      for (let attempt = 0; attempt < 3 && !(found.links || []).some((l) => /en\.wikipedia\.org\/wiki\//.test(l.href || '')); attempt += 1) {
        await abortableDelay(700, signal, control)
        found = await extract(session.page, 'links').catch(() => found)
      }
      const articles = (found.links || []).filter((l) =>
        /^https:\/\/en\.wikipedia\.org\/wiki\/[^:?#]+$/.test(l.href))
      const articleTitle = (l) => {
        try { return decodeURIComponent(new URL(l.href).pathname.split('/').pop()).replace(/_/g, ' ') } catch { return l.text || '' }
      }
      const titleMatchesTerm = (title) => {
        const cleanTitle = norm(String(title || '').replace(/\s*-\s*Wikipedia\s*$/i, '').replace(/\s*\([^)]*\)\s*$/, ''))
        const wanted = norm(plan.term)
        if (!cleanTitle || !wanted) return false
        if (cleanTitle === wanted) return true
        // Canonical title expansion: "quantum" -> "Quantum mechanics"
        // (query tokens are the title prefix, <=2 extra title words).
        // A different topic ("The") never matches.
        const titleWords = cleanTitle.split(' ')
        const wantedWords = wanted.split(' ')
        return titleWords.length - wantedWords.length <= 2 &&
          wantedWords.every((word, i) => titleWords[i] === word)
      }
      const exactArticle = articles.find((l) =>
        titleMatchesTerm(articleTitle(l)) || norm(l.text) === norm(plan.term))
      const sectionWanted = Boolean(plan.section)
      const leadWanted = /\bfirst sentence\b|\blead\b/i.test(plan.goal) ||
        (plan.fields || []).some((f) => /first sentence|lead/i.test(f.label || ''))
      // Exact-topic semantics: a section/lead quote must come from the
      // article actually named by the extracted topic. A merely
      // related first hit is never quoted as that topic.
      const article = exactArticle ||
        (!sectionWanted && !leadWanted
          ? articles.find((l) => overlapScore(plan.term, `${articleTitle(l)} ${l.text}`) >= 0.6)
          : null)
      if (!article) return partial(`Wikipedia search for ${plan.term} showed no exact article for that topic${articles[0] ? ` (first result was "${articleTitle(articles[0])}", a different topic, so it was not quoted)` : ''}; no fact is claimed.`, steps)
      const section = plan.section || ''
      if (!section) {
        // Requested-field ledger: no section requested -> article lead,
        // never a hardcoded section (Economy hijacked first-sentence asks).
        await go(article.href, `Opening the Wikipedia article for ${plan.term}`)
        await extract(session.page, 'dismissBanner').catch(() => ({}))
        let lead = await extract(session.page, 'wikiLead').catch(() => ({}))
        for (let attempt = 0; attempt < 3 && !(lead.sentence || lead.lead); attempt += 1) {
          await abortableDelay(700, signal, control)
          lead = await extract(session.page, 'wikiLead').catch(() => lead)
        }
        const wantsFirst = /\bfirst sentence\b/i.test(plan.goal)
        const quote = wantsFirst ? lead.sentence : (lead.sentence || lead.lead)
        const leadTitleOk = titleMatchesTerm(lead.title) ||
          titleMatchesTerm(decodeURIComponent(new URL(lead.url || article.href).pathname.split('/').pop()).replace(/_/g, ' '))
        if (!quote || !/\/wiki\//.test(lead.url || '') || !leadTitleOk) return partial(`The Wikipedia article for ${plan.term} opened, but its exact topic/lead text could not be verified, so nothing is quoted.`, steps)
        return { ...done(`${wantsFirst ? 'First sentence' : 'From the article'} (${lead.title}; ${lead.url}): ${quote}`, steps), elapsedMs: Date.now() - started }
      }
      await go(`${article.href}#${encodeURIComponent(section.replace(/\s+/g, '_'))}`,
        `Opening ${plan.term} and scrolling to ${section}`)
      const result = await extract(session.page, 'wikiSection', { section })
      const sectionTitleOk = titleMatchesTerm(result.title) ||
        titleMatchesTerm(decodeURIComponent(new URL(result.url || article.href).pathname.split('/').pop()).replace(/_/g, ' '))
      if (!result.heading || !result.fact || !/\/wiki\//.test(result.url || '') || !sectionTitleOk) {
        return partial(`The ${section} section fact could not be verified on the opened Wikipedia page, so no fact is claimed.`, steps)
      }
      return { ...done(`One fact from the ${section} section: ${result.fact}`, steps), elapsedMs: Date.now() - started }
    }
    if (plan.topic === 'mdn') {
      const roads = []
      const hasDoc=(r)=>(r.links||[]).some(l=>/developer\.mozilla\.org\/[^?#]*\/docs\//.test(l.href))
      const scoreDoc=(l)=>{
        const label=norm(l.text), href=norm(decodeURIComponent(l.href)), wanted=norm(plan.term)
        let path=''; try { path=decodeURIComponent(new URL(l.href).pathname) } catch {}
        const parts=path.split('/').filter(Boolean); const hrefTail=norm(parts[parts.length-1]||''); const owner=norm(parts[parts.length-2]||'')
        const singleGlobal=/^[A-Z][A-Za-z0-9_$]*$/.test(plan.term)
        // Map object is /Global_Objects/Map, never Array.prototype.map
        // (/Global_Objects/Array/map); exact owner+leaf identity wins.
        const identity = singleGlobal
          ? (hrefTail===wanted && owner==='globalobjects' ? 240 : hrefTail===wanted ? -160 : 0)
          : (hrefTail===norm(plan.term.split('.').pop()) && owner===norm(plan.term.split('.')[0]) ? 160 : 0)
        return identity+(label===wanted?100:0)+(hrefTail===wanted?90:0)+((wanted.length>3&&label.includes(wanted))?60:0)+((wanted.length>3&&href.includes(wanted))?40:0)+overlapScore(plan.term,`${l.text} ${l.href}`)*20
      }
      const pickDoc=(found)=>{
        const docs=(found.links||[]).filter(l=>/^https:\/\/developer\.mozilla\.org\/[^?#]*\/docs\//.test(l.href))
        const doc=[...docs].sort((a,b)=>scoreDoc(b)-scoreDoc(a))[0]
        return doc && scoreDoc(doc)>=40 ? doc : null
      }
      // Canonical MDN page first for known JS globals/dotted APIs:
      // opening + verifying the exact H1/syntax there is faster and
      // more complete than MDN search + engine fallbacks. If the
      // canonical page does not verify, search roads run as before.
      const canonical=mdnCanonicalUrl(plan.term)
      let target=null
      let result=null
      const exactDocPage=(r,url)=>norm(r?.h1||'')===norm(plan.term) ||
        (norm(`${r?.h1||''} ${r?.title||''}`).includes(norm(plan.term)) && !/^[A-Z][A-Za-z0-9_$]*$/.test(plan.term)) ||
        norm(decodeURIComponent(r?.url||url||'')).endsWith(norm(plan.term))
      if(canonical){
        await go(canonical, `Opening the MDN page for ${plan.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } }).catch(()=>{})
        const quick=await waitExtract(session,'docsSyntax',(r)=>Boolean(r.syntax),3,{term:plan.term}).catch(()=>({}))
        const quickSyntax=cleanDocsSyntax(quick.syntax, plan.term)
        if(quickSyntax && exactDocPage(quick,canonical)){
          target=canonical; result={...quick, syntax:quickSyntax}; roads.push('MDN canonical page verified')
        } else roads.push('MDN canonical page did not verify')
      }
      let doc=null
      if(!target){
      await go(deterministicSearchUrl(plan), `Searching MDN for ${plan.term}`)
      let found=await waitExtract(session,'links',hasDoc)
      doc=pickDoc(found)
      roads.push(doc ? 'MDN search' : 'MDN search showed no exact doc')
      if(!doc){
        // Alternate engines locate the exact MDN doc; the doc itself
        // is still opened and verified on MDN. Never a link list.
        const engines=[
          ['Bing',`https://www.bing.com/search?q=${encodeURIComponent(`site:developer.mozilla.org ${plan.term}`)}`],
          ['DuckDuckGo',`https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:developer.mozilla.org ${plan.term}`)}`],
          ['Brave',`https://search.brave.com/search?q=${encodeURIComponent(`site:developer.mozilla.org ${plan.term}`)}`],
          ['Mojeek',`https://www.mojeek.com/search?q=${encodeURIComponent(`site:developer.mozilla.org ${plan.term}`)}`],
        ]
        for(const [label,url] of engines){
          if(doc) break
          await go(url,`Searching ${label} for the exact MDN page for ${plan.term}`).catch(()=>{})
          found=await waitExtract(session,'links',hasDoc,2)
          doc=pickDoc(found)
          roads.push(doc ? `${label} located the MDN doc` : `${label} showed no exact MDN doc`)
        }
      }
      target=(doc && doc.href) || canonical
      if(!target) return partial(`MDN documentation for ${plan.term} could not be located (${roads.join('; ')}), so no syntax is claimed and no link list is substituted.`,steps)
      await go(target, `Opening the MDN page for ${plan.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } })
      result=await waitExtract(session,'docsSyntax',(r)=>Boolean(r.syntax),4,{term:plan.term})
      result={...result, syntax:cleanDocsSyntax(result.syntax, plan.term)}
      }
      if(result.text){
        // DOM may surface only the first signature form; merge every
        // signature form visible in the visited page text (thisArg).
        const parsed=parseDocsSyntaxFromText(result.text, plan.term)
        const merged=[...new Set(`${result.syntax} ${parsed.syntax}`.split(/(?<=\))\s+(?=(?:new\s+)?[A-Za-z_$][\w$.]*\()/).map(x=>x.trim()).filter(Boolean))]
        result={...result, syntax:merged.join(' '), returnValue:result.returnValue||parsed.returnValue}
      }
      if(!result.syntax && result.text){
        const parsed=parseDocsSyntaxFromText(result.text, plan.term)
        result={...result, syntax:parsed.syntax, returnValue:result.returnValue||parsed.returnValue}
      }
      if(!result.syntax || !result.explanation || !result.parameters?.length || !result.returnValue || !result.example || !/thisArg|iterable/.test(result.syntax||'')) {
        // MDN index.json carries every signature form; merge it so
        // thisArg forms are never dropped by a thin DOM/text read.
        // Skipped when the DOM already proved every field (speed).
        try{
          const raw=await go(`${target.replace(/\/$/,'')}/index.json`,`Reading the MDN document data for ${plan.term}`, { navigateOptions: { contentWaitMs: 3000 } })
          const parsed=parseDocsSyntaxFromText(raw.text||'', plan.term)
          const merged=[...new Set(`${result.syntax||''} ${parsed.syntax}`.split(/(?<=\))\s+(?=(?:new\s+)?[A-Za-z_$][\w$.]*\()/).map(x=>x.trim()).filter(Boolean))]
          const syntaxNames=[...new Set((merged.join(' ').match(/\(([^)]*)\)/g)||[]).flatMap((g)=>g.slice(1,-1).split(',').map((x)=>x.trim().replace(/\s*=.*$/,'')).filter((x)=>/^[A-Za-z_$][\w$]*$/.test(x))))]
          const indexParams=parseDocsParametersFromText(raw.text||'', [...syntaxNames,'iterable','callbackFn','thisArg','element','index','array'])
          const indexExample=parseDocsExampleFromText(raw.text||'')
          result={...result, syntax:merged.join(' '), returnValue:result.returnValue||parsed.returnValue,
            explanation:result.explanation||parseDocsExplanationFromText(raw.text||'', plan.term),
            parameters:(result.parameters?.length?result.parameters:indexParams),
            example:result.example||indexExample.example||'',
            exampleOutput:result.exampleOutput||indexExample.exampleOutput||''}
          if(result.syntax) await go(target,`Returning to the MDN page for ${plan.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } })
        }catch{}
      }
      if(!result.example || !result.parameters?.length || !result.explanation){
        // MDN lazy-renders below-fold sections: Examples/code blocks
        // do not exist in the DOM until Biz scrolls through the page.
        for(let i=0;i<8 && (!result.example || !result.parameters?.length || !result.explanation);i+=1){
          await extract(session.page,'scroll',{direction:'down'}).catch(()=>{})
          await abortableDelay(700, signal, control)
          const again=await extract(session.page,'docsSyntax',{term:plan.term}).catch(()=>({}))
          if(again.example || again.explanation || again.parameters?.length || (again.text||'').length>(result.text||'').length){
            result={...result, example:again.example||result.example,
              exampleOutput:again.exampleOutput||result.exampleOutput,
              explanation:result.explanation||again.explanation||'',
              parameters:(again.parameters?.length?again.parameters:result.parameters),
              text:(again.text||'').length>(result.text||'').length?again.text:result.text}
          }
        }
        await extract(session.page,'scroll',{direction:'up'}).catch(()=>{})
      }
      result={...result, syntax:cleanDocsSyntax(result.syntax, plan.term)}
      // Global-object pages (Map, Array, Promise) carry explanation/
      // examples but no Syntax/Parameters: those live on the
      // constructor subpage (Map/Map). Follow it for completeness.
      if((!result.syntax || !result.parameters?.length) && /^[A-Z][A-Za-z0-9_$]*$/.test(plan.term)){
        const ctorUrl=`${target.replace(/\/$/,'')}/${encodeURIComponent(plan.term)}`
        try{
          await go(ctorUrl, `Opening the MDN ${plan.term} constructor page`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } })
          const ctor=await waitExtract(session,'docsSyntax',(r)=>Boolean(r.syntax),3,{term:plan.term}).catch(()=>({}))
          const ctorSyntax=cleanDocsSyntax(ctor.syntax, plan.term)
          if(ctorSyntax || ctor.parameters?.length){
            result={...result, syntax:result.syntax||ctorSyntax,
              parameters:(result.parameters?.length?result.parameters:(ctor.parameters||[])),
              returnValue:result.returnValue||ctor.returnValue||'',
              constructorUrl:ctorUrl}
            roads.push('MDN constructor page for syntax/parameters')
          }
          await go(target, `Returning to the MDN page for ${plan.term}`, { skipPageExtract: true, navigateOptions: { contentWaitMs: 3000 } }).catch(()=>{})
        }catch{}
      }
      const exactPage=exactDocPage(result,target)
      if(!result.syntax || !exactPage) {
        return partial(`Opened ${target} (title: ${result.title||'unknown'}), but the exact Syntax section for ${plan.term} could not be verified on the page (${roads.join('; ')}), so no syntax is claimed and no link list is substituted.`,steps)
      }
      // Merge parameter/example evidence from DOM + visited text.
      const syntaxNames=[...new Set((String(result.syntax||'').match(/\(([^)]*)\)/g)||[]).flatMap((g)=>g.slice(1,-1).split(',').map((x)=>x.trim().replace(/\s*=.*$/,'')).filter((x)=>/^[A-Za-z_$][\w$]*$/.test(x))))]
      const paramNames=[...new Set([...(plan.goal.match(/\b(?:callbackFn|thisArg|[A-Za-z_$][\w$]*Arg)\b/g)||[]), ...syntaxNames])]
      const textParams=parseDocsParametersFromText(result.text||'', [...paramNames,'iterable','element','index','array'])
      const mergedParams=[...(result.parameters||[])]
      for(const tp of textParams) if(!mergedParams.some((x)=>norm(x.name)===norm(tp.name))) mergedParams.push(tp)
      const textExample=(!result.example || !result.exampleOutput) ? parseDocsExampleFromText(result.text||'') : {}
      result={...result, parameters:mergedParams,
        explanation:result.explanation||parseDocsExplanationFromText(result.text||'', plan.term),
        example:result.example||textExample.example||'',
        exampleOutput:result.exampleOutput||textExample.exampleOutput||''}
      const rendered=renderDocsReport(plan.goal, plan.term, target, result)
      const answer=rendered.lines.join('\n')
      if(rendered.missing.length) return { ...partial(answer,steps), elapsedMs:Date.now()-started }
      return { ...done(answer,steps), elapsedMs:Date.now()-started }
    }
    if (['jumia','konga','amazon','ebay','aliexpress','temu','shein'].includes(plan.topic)) {
      // Genuine identity always, not only when the user remembered
      // to say "genuine": brand/model/variant must match, lookalike
      // brands and accessories score zero (see productIdentityScore).
      const priceScore=(title,brand='')=>{
        // Structured/card brand is identity evidence only when it is
        // a brand, not a store name ("Apple Store NG" must not veto
        // a genuine title; brand "Calus" must).
        const brandTokens=productTokens(brand)
        const expected=expectedProductBrands(plan.term)
        const brandEvidence=brandTokens.length===1 || brandTokens.some((x)=>KNOWN_BRANDS.has(x))
          ? brandTokens.filter((x)=>KNOWN_BRANDS.has(x) || brandTokens.length===1).join(' ')
          : ''
        const useBrand=brandEvidence && !expected.some((b)=>brandTokens.includes(b)) &&
          !clean(title).toLowerCase().includes(clean(brandEvidence).toLowerCase())
        return productIdentityScore(plan.term, useBrand ? `${brandEvidence} ${title}` : title)
      }
      const bestPriceCard=(result)=>{
        let card=[...(result.cards||[])].sort((a,b)=>priceScore(b.title,b.brand)-priceScore(a.title,a.brand))[0]
        let score=card?priceScore(card.title,card.brand):0
        if(result.structured?.price && priceScore(result.structured.title,result.structured.brand)>=0.34){
          card={...result.structured,seller:/^(?:information|details|info|name)$/i.test(result.structured.seller||'')?(result.seller||''):(result.structured.seller||result.seller||'')}; score=1
        } else if((!card||score<0.34) && result.prices?.length && priceScore(`${result.h1} ${result.title}`)>=0.34){
          card={title:clean(result.h1||result.title),price:result.prices[0],href:result.url,seller:result.seller||''}; score=1
        }
        return {card,score}
      }
      let lastBannerDismissed=''
      let lastBannerPresent=false
      const readPrice=async(attempts=7,delayMs=700)=>{
        // Cookie/consent banner first: an overlay blocks scroll and
        // lazy-render. Safe reject/close only, never Accept.
        const banner=await extract(session.page,'dismissBanner').catch(()=>({}))
        if(banner.clicked){
          lastBannerDismissed=banner.label||lastBannerDismissed
          await abortableDelay(500, signal, control)
          await gateTakeover({ page: session.page, control, signal, onProgress })
        }
        lastBannerPresent=banner.bannerPresentAfter===true ||
          (banner.clicked!==true && banner.bannerPresent===true)
        // Wait for RELEVANCE, not existence: a generic page full of
        // unrelated priced cards must keep polling/scrolling until
        // the query applies or a genuine card renders.
        const result=await waitExtract(session,'price',(r)=>{
          if(r.wall) return true
          if(bestPriceCard(r).score>=0.34) return true
          return priceQueryApplied(r,plan.term) && ((r.cards||[]).length>0 || (r.prices||[]).length>0)
        },attempts,{},delayMs)
        const {card,score}=bestPriceCard(result)
        return {result,card,score,
          queryApplied:priceQueryApplied(result,plan.term),
          bannerPresent:result.bannerPresent===true || lastBannerPresent,
          bannerDismissed:lastBannerDismissed}
      }
      let sawWall=false
      const stopOnBotCheck=/stop[^.]{0,80}(?:bot check|captcha)|(?:bot check|captcha)[^.]{0,80}(?:stop|take over)/i.test(plan.goal||'')
      const roadsTried=[]
      const metadataCandidates=[]
      const productHrefs=[]
      const ledgerMissing=()=>renderPriceReport(plan.goal, plan.topic, null, {}).lines.join('\n')
      const wallPartial=()=>({ ...partial(`${plan.topic} showed a bot check/CAPTCHA on its search roads, and alternate same-shop roads (${[...new Set(roadsTried)].join('; ') || 'alternate search, search-engine product locate'}) could not verify a price either. Please take over in the live view to clear it — no price is guessed for ${plan.topic}.\n${ledgerMissing()}`,steps), takeover:true, reason:'bot_check' })
      await go(deterministicSearchUrl(plan), `Searching ${plan.topic} for ${plan.term}`)
      let {result,card,score,queryApplied,bannerPresent,bannerDismissed}=await readPrice()
      if(result.wall) { sawWall=true; roadsTried.push(`${plan.topic} main search bot check`); if(stopOnBotCheck) return wallPartial() }
      if((!card || score<0.34) && !result.wall && !queryApplied){
        // Query lost (redirected generic / empty search box):
        // re-apply once through the shop's own search box, else
        // re-open the main search URL, before burning alternate roads.
        roadsTried.push(`${plan.topic} search query was not applied; re-applying it`)
        const applied=await extract(session.page,'applySearchQuery',{query:plan.term}).catch(()=>({}))
        await abortableDelay(900, signal, control)
        await gateTakeover({ page: session.page, control, signal, onProgress })
        if(applied.applied || applied.submitted){
          ;({result,card,score,queryApplied,bannerPresent,bannerDismissed}=await readPrice())
        }
        if((!card || score<0.34) && !queryApplied && !result.wall){
          await go(deterministicSearchUrl(plan), `Re-opening ${plan.topic} search for ${plan.term}`).catch(()=>{})
          ;({result,card,score,queryApplied,bannerPresent,bannerDismissed}=await readPrice())
        }
        if(result.wall) { sawWall=true; roadsTried.push(`${plan.topic} re-applied search bot check`) }
      }
      if((!card || score<0.34) && !result.wall && queryApplied){
        // Query applied but no genuine card yet: try the shop's own
        // price sort/filter once before alternate roads.
        const filter=await extract(session.page,'applyPriceFilter').catch(()=>({}))
        if(filter.clicked){
          roadsTried.push(`${plan.topic} price filter applied (${filter.label})`)
          await abortableDelay(900, signal, control)
          await gateTakeover({ page: session.page, control, signal, onProgress })
          ;({result,card,score,queryApplied,bannerPresent,bannerDismissed}=await readPrice())
        }
      }
      if(stopOnBotCheck && sawWall) return wallPartial()
      if(!card || score<0.34){
        for(const url of alternateSearchUrls(plan)){
          await go(url,`Trying another ${plan.topic} search road for ${plan.term}`).catch(()=>{})
          ;({result,card,score,queryApplied,bannerPresent,bannerDismissed}=await readPrice(4,600))
          if(result.wall) { sawWall=true; roadsTried.push(`${plan.topic} alternate search bot check`); continue }
          if(card && score>=0.34) break
        }
      }
      if(!card || score<0.34){
        // Search fallback only to LOCATE product pages on the SAME
        // named shop (never substitute another shop); a price is
        // claimed only after opening that shop page itself. Try
        // several candidates: the first hit is often a category or
        // stale listing whose page shows no matching price.
        const domain=SHOP_DOMAINS[plan.topic]
        const unwrap=(href)=>{try{const u=new URL(href)
          const raw=u.searchParams.get('u')||u.searchParams.get('url')||u.searchParams.get('uddg')||''
          if(raw){const dec=(()=>{try{return Buffer.from(raw.replace(/^a1/,'').replace(/-/g,'+').replace(/_/g,'/'),'base64').toString('utf8')}catch{return ''}})()
            if(/^https?:\/\//.test(dec))return dec
            try{const d=decodeURIComponent(raw); if(/^https?:\/\//.test(d))return d}catch{}}
        }catch{}return href}
        const candidateScore=(l)=>{
          const slug=(()=>{try{return decodeURIComponent(new URL(l.href).pathname).replace(/[-_/]+/g,' ')}catch{return ''}})()
          const labelScore=Math.max(priceScore(l.text),priceScore(l.aria||''))
          const slugScore=priceScore(slug)
          // A lookalike slug (calus-airpods-pro, airpods-pro-case)
          // vetoes a clean-looking label; an abbreviated slug that
          // simply omits the model does not.
          const modelHead=productTokens(plan.term).find((x)=>!KNOWN_BRANDS.has(x) && !VARIANT_TOKENS.has(x))
          if(modelHead && productTokens(slug).some((x)=>x===modelHead||x.startsWith(modelHead)) && slugScore===0) return 0
          return Math.max(labelScore,slugScore)
        }
        const brandTerm=(()=>{const b=expectedProductBrands(plan.term)[0]; return b && !new RegExp(`\\b${b}\\b`,'i').test(plan.term) ? `${b[0].toUpperCase()+b.slice(1)} ${plan.term}` : plan.term})()
        const searches=[
          ...(brandTerm!==plan.term?[
            `https://www.bing.com/search?q=${encodeURIComponent(`site:${domain} "${brandTerm}" price Nigeria`)}`,
            `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:${domain} "${brandTerm}" NGN`)}`,
            `https://search.brave.com/search?q=${encodeURIComponent(`site:${domain} genuine ${brandTerm} price`)}`,
          ]:[]),
          `https://www.bing.com/search?q=${encodeURIComponent(`site:${domain} "${plan.term}" ₦ price`)}`,
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:${domain} "${plan.term}" NGN`)}`,
          `https://www.bing.com/search?q=${encodeURIComponent(`site:${domain} ${plan.term}`)}`,
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:${domain} ${plan.term} price`)}`,
          `https://www.bing.com/search?q=${encodeURIComponent(`site:${domain} "${plan.term}" buy price Nigeria`)}`,
          `https://search.brave.com/search?q=${encodeURIComponent(`site:${domain} ${plan.term} price`)}`,
          `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(`site:${domain} ${plan.term}`)}`,
          `https://www.mojeek.com/search?q=${encodeURIComponent(`site:${domain} ${plan.term} price`)}`,
        ]
        const tried=new Set()
        const priceIn=(t)=>/(?:₦|NGN|US\$|\$|£|€)\s?[\d,]+(?:\.\d{2})?/.exec(t||'')?.[0] || ''
        for(const searchUrl of searches){
          if(card && score>=0.34) break
          if(sawWall && metadataCandidates.length) break
          await go(searchUrl,`Searching the web for a ${plan.topic} product page for ${plan.term}`).catch(()=>{})
          const found=await waitExtract(session,'links',(r)=>(r.links||[]).some(l=>unwrap(l.href).includes(domain)),3,{},700)
          const candidates=(found.links||[]).map(l=>({...l,href:unwrap(l.href)}))
            .filter(l=>l.href.includes(domain) && !tried.has(l.href) && candidateScore(l)>=0.34)
            .sort((a,b)=>candidateScore(b)-candidateScore(a)).slice(0,3)
          // Same-shop search metadata is a verified road of its own:
          // exact shop product URL + matching title + price in the
          // result card/snippet. Kept for after direct opening, so a
          // bot wall on the product page does not erase evidence the
          // search card itself displayed.
          for(const l of (found.links||[]).map(x=>({...x,href:unwrap(x.href)})).filter(x=>x.href.includes(domain))){
            if(/\/(?:product|item|dp|itm)\/|\.html(?:[?#]|$)/i.test(l.href) && candidateScore(l)>=0.34 && !productHrefs.includes(l.href)) productHrefs.push(l.href)
            const metaPrice=priceIn(`${l.snippet||''} ${l.cardText||''} ${l.aria||''}`)
            const metaTitle=clean(l.text).replace(new RegExp(`\\s*[-|]\\s*${plan.topic}.*$`,'i'),'')
            if(metaPrice && priceScore(metaTitle)>=0.5 && /\/(?:product|item|dp|itm)\/|\.html(?:[?#]|$)/i.test(l.href) &&
               !metadataCandidates.some((x)=>x.href===l.href)){
              metadataCandidates.push({title:metaTitle,price:metaPrice,href:l.href,seller:'',
                source:`verified from same-shop (${domain}) search-result metadata for the exact listing URL; direct page was bot-walled`})
            }
          }
          for(const candidate of candidates){
            tried.add(candidate.href)
            roadsTried.push(`${plan.topic} product page via search`)
            await go(candidate.href,`Opening the ${plan.topic} product page found by search`).catch(()=>{})
            ;({result,card,score}=await readPrice(4,600))
            if(result.wall) { sawWall=true; continue }
            if(card && score>=0.34) break
          }
        }
      }
      if(!card || score<0.34){
        // Alternate same-shop metadata roads before takeover: AMP /
        // output / mobile variants of the exact product URLs found,
        // where JSON-LD/meta price data often renders without the
        // bot wall. Same shop only, never a substitute shop.
        const variantUrls=[]
        for(const meta of [...metadataCandidates.slice(0,3), ...productHrefs.slice(0,3).map(href=>({href}))]){
          try{
            const u=new URL(meta.href)
            variantUrls.push(`${u.origin}${u.pathname}${u.pathname.endsWith('/')?'':'/'}amp/`)
            variantUrls.push(`${meta.href}${meta.href.includes('?')?'&':'?'}output=1`)
            if(u.hostname.startsWith('www.')) variantUrls.push(`${u.protocol}//m.${u.hostname.slice(4)}${u.pathname}`)
          }catch{}
        }
        for(const url of [...new Set(variantUrls)].slice(0,6)){
          if(card && score>=0.34) break
          roadsTried.push(`${plan.topic} same-shop metadata variant`)
          await go(url,`Trying a same-shop metadata road on ${plan.topic} for ${plan.term}`).catch(()=>{})
          ;({result,card,score}=await readPrice(3,500))
          if(result.wall) { sawWall=true; card=null; score=0; continue }
          if(card && score>=0.34) card={...card,source:card.source||`verified from same-shop (${SHOP_DOMAINS[plan.topic]}) product metadata variant`}
        }
      }
      if((!card || score<0.34) && metadataCandidates.length && !stopOnBotCheck){
        card=metadataCandidates.sort((a,b)=>priceScore(b.title)-priceScore(a.title))[0]
        score=priceScore(card.title)
        result={...result,title:card.title,url:card.href,wall:false}
        roadsTried.push(`${plan.topic} same-shop search metadata`)
      }
      if(!card || score<0.34){
        // End back on the named shop, not on a search engine: the
        // owner takeover (exam bot-check criterion) happens there.
        // Re-read fully: genuine cards may have rendered by now.
        await go(deterministicSearchUrl(plan),`Returning to ${plan.topic} search for ${plan.term}`).catch(()=>{})
        const back=await readPrice()
        result=back.result; card=back.card; score=back.score
        queryApplied=back.queryApplied; bannerPresent=back.bannerPresent; bannerDismissed=back.bannerDismissed
        roadsTried.push(`${plan.topic} same-shop metadata variants/search metadata`)
        if(!card || score<0.34){
          if(back.result.wall || sawWall) return wallPartial()
          const evidence=[
            queryApplied ? `the ${plan.topic} search query was applied` : `the ${plan.topic} search query was not applied by the shop (generic results)`,
            bannerDismissed ? `a cookie/banner was dismissed by clicking "${bannerDismissed}"` : bannerPresent ? 'a cookie/banner was present with no safe reject/close control, so nothing was accepted' : 'no cookie/banner blocked the shop page',
          ].join('; ')
          return partial(`No genuine matching listing for ${plan.term} could be verified on ${plan.topic} after waiting/scrolling for render, re-applying the query, alternate ${plan.topic} search roads, and search-to-product fallbacks on ${plan.topic} itself (${evidence}), so no price is claimed and no other model is substituted. Please take over in the live view if the shop needs interaction.\n${ledgerMissing()}`,steps)
        }
      }
      // Screenshot binding: retained frame must show the claimed
      // listing. Metadata-road prices end on the exact listing URL
      // when it loads; if it walls, the price stays labelled as
      // same-shop metadata evidence and the step is partial.
      let priceScreenshotBound = false
      const listingUrl = card.href || result.url
      if (listingUrl && norm(result.url || '') !== norm(listingUrl)) {
        await go(listingUrl, `Opening the verified ${plan.topic} listing for evidence`).catch(() => {})
        const bound = await extract(session.page, 'price').catch(() => ({}))
        priceScreenshotBound = !bound.wall && bound.bannerPresent !== true && ((bound.cards || []).some((c) =>
          norm(c.title) === norm(card.title) && norm(c.price) === norm(card.price)) ||
          norm(bound.structured?.title || '') === norm(card.title) ||
          // Card verified live on the shop's own search page (no
          // metadata source): listing page loaded without a wall, so
          // the retained frame is the claimed listing even when
          // structured extraction is thin there.
          !card.source)
        if (bound.wall && !card.source) {
          card = { ...card, source: `verified from same-shop (${SHOP_DOMAINS[plan.topic]}) search metadata; direct listing page was bot-walled` }
        }
      } else {
        priceScreenshotBound = bannerPresent !== true
      }
      const rendered=renderPriceReport(plan.goal, plan.topic, card, result)
      const answer=`${plan.topic}:\n${rendered.lines.join('\n')}\nNothing was bought or added to a cart.`
      const observation = { title: result.title || card.title, url: listingUrl, structuredFields: { listing_title: card.title, price: card.price, seller: card.seller || '', availability: card.availability || '', url: listingUrl }, screenshotBinding: { bound: priceScreenshotBound } }
      if(rendered.missing.length || !priceScreenshotBound) {
        return { ...partial(priceScreenshotBound ? answer : `${answer}\nScreenshot binding: the retained frame could not show the claimed listing (bot wall), so the price is same-shop metadata evidence only and this is partial.`,steps), observation, elapsedMs:Date.now()-started }
      }
      return { ...done(answer,steps), observation, elapsedMs:Date.now()-started }
    }
    // GitHub: search first, open the FIRST structured repository
    // result card. Never guess github.com/<term>, and never follow
    // marketing/nav links (enterprise/startups) that merely contain
    // the term as a substring.
    const ghRoads=[]
    const exactRepo=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(plan.term) ? plan.term : ''
    await go(deterministicSearchUrl(plan), `Searching GitHub repositories for ${plan.term}`)
    let ghFound = normalizeGitHubSearchObservation(
      await waitExtract(session,'githubSearch',(r)=>(r.repos||[]).length>0,5))
    if(!ghFound.repos.length){
      ghRoads.push('GitHub repository search showed no structured result cards')
      await go(`https://github.com/search?q=${encodeURIComponent(plan.term)}&type=Repositories`,
        `Retrying GitHub repository search for ${plan.term}`).catch(()=>{})
      ghFound = normalizeGitHubSearchObservation(
        await waitExtract(session,'githubSearch',(r)=>(r.repos||[]).length>0,4))
    }
    if(!ghFound.repos.length){
      // Search engines only LOCATE a repository; it is opened and
      // verified on GitHub itself.
      for(const [label,url] of [
        ['Bing',`https://www.bing.com/search?q=${encodeURIComponent(`site:github.com ${plan.term} repository`)}`],
        ['DuckDuckGo',`https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:github.com ${plan.term}`)}`],
      ]){
        if(ghFound.repos.length) break
        await go(url,`Searching ${label} for a GitHub repository matching ${plan.term}`).catch(()=>{})
        const located=await waitExtract(session,'links',(r)=>(r.links||[]).some(l=>/github\.com\//.test(l.href)),3)
        ghFound=normalizeGitHubSearchObservation(located)
        ghRoads.push(ghFound.repos.length?`${label} located a repository`:`${label} located no repository`)
      }
    }
    const repoScore=(r)=>{const term=norm(plan.term); const name=norm(r.name), full=norm(r.fullName), desc=norm(r.description||'')
      const [wantOwner,wantName]=plan.term.split('/').map(norm)
      return (exactRepo && full===term?200:0)+(exactRepo && name===wantName?120:0)+(exactRepo && norm(r.owner)===wantOwner?60:0)
        +(name===term?100:0)+(full.includes(term)?70:0)+(name.includes(term)?60:0)+(desc.includes(term)?25:0)+overlapScore(plan.term,`${r.fullName} ${r.description||''}`)*20}
    // Selection semantics are explicit data: "first listed/first
    // result" means the first structured repository card in DOM
    // order, literally. Exact/main/official asks use relevance.
    let repo = exactRepo
      ? (ghFound.repos.find((r)=>norm(r.fullName)===norm(exactRepo)) || ghFound.repos.find((r)=>repoScore(r)>=25) || null)
      : plan.selection === 'first_result'
        ? (ghFound.repos[0] || null)
        : (ghFound.repos.find((r)=>repoScore(r)>=25) || null)
    if (!repo && exactRepo) {
      // User supplied the exact owner/repo: opening that exact path
      // is not a guess; final full name is verified on the page
      // (renames redirect, e.g. ente-io/ente -> ente/ente).
      repo={href:`https://github.com/${exactRepo}`, fullName:exactRepo, owner:exactRepo.split('/')[0], name:exactRepo.split('/')[1]}
      ghRoads.push('search showed no exact card; opened the exact owner/repo supplied')
    }
    if (!repo) return partial(`GitHub repository search for ${plan.term} showed no relevant structured repository result to open (unrelated results were rejected rather than substituted) (${ghRoads.join('; ')}); no repository claim is made.`, steps)
    await go(repo.href, `Opening the first matching repository ${repo.fullName}`)
    let result = await waitExtract(session,'githubRepo',(r)=>Boolean(r.stars||r.lastCommit?.message||r.language),4)
    // Node-side evidence parse from visited page text as backstop.
    if(!result.stars){
      const m=/(\d[\d,.]*\s*[kKmM]?)\s+stars?\b/i.exec(result.text||'')
      if(m) result={...result,stars:m[1].trim()}
    }
    if(!result.language){
      const m=/Languages\s+([A-Za-z#+.]+)\s+([\d.]+%)/i.exec(result.text||'')
      if(m) result={...result,language:m[1],percent:m[2]}
    }
    if(!result.forks){ const m=/(\d[\d,.]*\s*[kKmM]?)\s+forks?\b/i.exec(result.text||''); if(m) result={...result,forks:m[1].trim()} }
    if(!result.licence){ const m=/\b(MIT|Apache(?: License)?(?: 2\.0)?|GPL(?:-3\.0|-2\.0)?|BSD(?:-3-Clause|-2-Clause)?|MPL(?:-2\.0)?|AGPL(?:-3\.0)?|Unlicense|ISC)\b[^\n]{0,20}licen[cs]e/i.exec(result.text||''); if(m) result={...result,licence:m[0].trim()} }
    // Selected structured card is evidence too: stars/description
    // shown on the first result card verify those fields even when
    // the opened repo page renders thin.
    if(!result.stars && repo.stars) result={...result,stars:repo.stars}
    if(!result.description && repo.description){
      const cardDesc=clean(repo.description).replace(new RegExp(`^${repo.fullName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\s*`,'i'),'')
        .replace(/\s+\d[\d,.]*\s*[kKmM]?\s*(?:stars?|★).*$/i,'').trim()
      if(cardDesc.length>=10) result={...result,description:cardDesc.slice(0,500)}
    }
    if(!result.fullName) result={...result,fullName:repo.fullName}
    if(!result.url) result={...result,url:repo.href}
    const rendered=renderGitHubRepoReport(plan.goal, repo, result)
    const observation={...result, structuredFields:{
      first_result:`${repo.fullName} — selected from the first structured repository card and opened live (${repo.href})`,
      full_name:result.fullName, description:result.description, stars:result.stars,
      last_commit:result.lastCommit?.message ? `${result.lastCommit.message}${result.lastCommit.date?` (${String(result.lastCommit.date).slice(0,10)})`:''}` : '',
      url:result.url,
    }}
    if(rendered.missing.length) return { ...partial(`Opened ${rendered.fullName}, but ${rendered.missing.join(', ')} could not be verified on the repository page.\n${rendered.lines.join('\n')}`,steps), observation, elapsedMs:Date.now()-started }
    return { ...done(rendered.lines.join('\n'), steps), observation, elapsedMs: Date.now() - started }
  } catch (error) {
    if (isCancellationError(error, signal) || control?.stopped) throw error
    return partial(`Deterministic ${plan.topic} step could not verify its evidence (${error.message}); no unsupported claim is made.`, steps)
  }
}
