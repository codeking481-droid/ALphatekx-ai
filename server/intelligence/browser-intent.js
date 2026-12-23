// Natural browser-task intent — train Biz like Muse.
//
// Owner bug (2026-12-16 screenshot): "open youtube search mr beast"
// got "I can't open a browser on your behalf… here's the direct link".
// Routing required a domain or Biz-computer mode, so a site NAME fell
// through to the chat model, which refused and link-dumped. A signed-in
// user asking Biz to open/search/click on a public site is ALWAYS a
// browser task: known site names resolve directly, unknown site names
// resolve through site search, and the live agent loop does the work.
// Nigerian phrasing ("abeg", "make you", "I wan see… for youtube") is
// first-class. Local/laptop actions are the only exclusion.

import { splitInstructionClause, hasExactDescriptor } from '../computer/query-clause.js'
import { KNOWN_SITES, canonicalSiteTopic, extractExactUrls, resolveKnownSiteUrl } from '../computer/site-resolution.js'
import { requestedFieldPhrase, requestedReportFields } from '../computer/browser-report.js'
import { currentUiFactBrowserIntent } from './current-ui-facts.js'

export { KNOWN_SITES }

const SITE_NAMES = [...KNOWN_SITES.keys()].sort((a, b) => b.length - a.length)
const SITE_PATTERN = SITE_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')

// Fillers that carry no intent: Nigerian + polite wrappers.
function stripFillers(message) {
  return String(message || '')
    .trim()
    // Exam/task labels and Biz Computer mode wrappers are routing
    // instructions, never part of the site/query.
    .replace(/^(?:biz\s+hard\s+exam\s+)?(?:exam\s+)?task\s+\d+\s*[:.)\-]\s*/i, '')
    .replace(/^with\s+biz\s+computer\s+selected\s*,?\s*/i, '')
    // Browser-mode wrappers are routing instructions, not part of the
    // site/query: "Use your browser only. Search YouTube for X. Tell
    // me titles." must parse exactly like the bare search sentence.
    // Signed-in sentence-form prompts leaked to the planner (whole
    // instruction searched) while the bare guest form parsed clean.
    .replace(/^(?:(?:bro|biz|please|abeg)[,.]?\s+)?(?:(?:use|using|open|launch|start)\s+(?:your|biz(?:'s)?|the)\s+browser(?:\s+only)?|(?:use|using|open|launch|start)\s+biz\s+computer(?:\s+only)?|browser\s+only|in\s+(?:your|biz(?:'s)?|the)\s+browser|in\s+biz\s+computer|with\s+(?:your|biz(?:'s)?|the)\s+browser|with\s+biz\s+computer)\b\s*(?:(?:and|then)\s+)?(?:to\s+)?[.,:]?\s*/i, '')
    .replace(/^(?:show\s+me\s+(?:each\s+page\s+)?in\s+(?:your|the)\s+browser\b\s*[.,:]?\s*)/i, '')
    .replace(/^(?:bro[,.]?\s+|abeg[,.]?\s+|please[,.]?\s+|pls[,.]?\s+|kindly\s+|hey\s+biz[,.]?\s+|biz[,.]?\s+)+/i, '')
    .replace(/\s+(?:abeg|please|pls|bro)\s*[.!?]*$/i, '')
    .replace(/^(?:can|could|would)\s+you\s+/i, '')
    .replace(/^(?:i\s+wan\s+see\s+|i\s+want\s+to\s+see\s+|help\s+me\s+(?:to\s+)?|make\s+you\s+|i\s+(?:wan|want|need)\s+(?:make\s+you\s+)?(?:to\s+)?)/i, '')
    .trim()
}

function cleanQuery(value) {
  return String(value || '')
    .replace(/\s+(?:abeg|please|pls|bro)\s*[.!?]*$/i, '')
    .replace(/[.!?;,]+$/g, '')
    .replace(/^(?:for|about)\s+/i, '')
    .replace(/^(?:show\s+me|open|find|look\s+at|check)\s+/i, '')
    .trim()
    .slice(0, 300)
}

// Query extraction fountain: instruction clauses are not search terms.
// "search Array.prototype.map and quote syntax" must search only the
// dotted term; "search volcanoes and tell me titles, do not open a
// video" must not search the reporting/scope instructions either.
// Only split before an instruction verb, so real queries containing
// "and" ("rock and roll", "fish and chips") survive whole.
export function splitQueryClause(value) {
  return splitInstructionClause(value, cleanQuery)
}
export function stripInstructionClauses(value) {
  return splitQueryClause(value).query
}
// "search for the exact word alphatekx" searches quoted "alphatekx";
// the descriptor is an exactness instruction, never query text.
function normalizeWebSearchQuery(value) {
  const raw = String(value || '')
  const term = stripInstructionClauses(raw)
    .replace(/\s+(?:titles?\s+only|results?\s+only)$/i, '').trim()
  if (term && hasExactDescriptor(raw) && !/^["“].*["”]$/.test(term)) {
    return `"${term.replace(/^["“]|["”]$/g, '')}"`
  }
  return term
}
function webSearchGoal(rawQuery, original = '') {
  const query = normalizeWebSearchQuery(rawQuery)
  const output = String(original || '')
  const wantsUrls = /\b(?:urls?|links?)\b/i.test(output)
  const exact = /\bexact\s+titles?\b/i.test(output)
  const count = /\b(?:first|top)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(output)?.[0] || ''
  if (exact || wantsUrls || count) {
    return `search the web for ${query}; list ${exact ? 'exact titles' : 'result titles'}${count ? ` ${count}` : ''}${wantsUrls ? ' with URLs displayed as text' : ''}`
  }
  return /\btitles?\s+only\b|\bno\s+urls?\b/i.test(output) ? `search the web for ${query} and report the result titles visible on the search page; titles only` : `search the web for ${query}; list result titles with URLs displayed as text`
}

function cleanGoal(value) {
  // Goals are instructions, not search queries: cleanQuery's 300-char
  // query cap truncated "any usability issues, and the final URL"
  // to "any usabili" and dropped the story/usability fields.
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 2000)
}
function siteIntent(siteName, goal) {
  const url = KNOWN_SITES.get(siteName.toLowerCase())
  if (!url) return null
  const goalText = goal ? cleanGoal(goal) : ''
  return goalText
    ? { action: 'task', topic: siteName.toLowerCase(), url, goal: goalText }
    : { action: 'open', topic: siteName.toLowerCase(), url }
}

/**
 * Exact-URL browser request — host-owned, deterministic, before any
 * site-name/search/semantic road.
 *
 * Guest-proof regression: "open https://en.wikipedia.org/wiki/
 * Quantum_computing …" returned null here, semantic decomposition
 * proposed only site "wikipedia", and the known-site homepage
 * replaced the article (same for a YouTube results URL with
 * ?search_query=mr+beast). A user-supplied address is never a hint
 * to search the site: the full path/query/hash is the destination,
 * the entity carried by the URL (article title, search term,
 * owner/repo) is grounded by construction, and the requested fields
 * ride in the step goal/fields ledger.
 */
export function parseExactUrlBrowserRequest(message) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  if (!raw || LOCAL_ONLY.test(raw) || NOT_BROWSER.test(raw)) return null
  const exactUrls = extractExactUrls(raw)
  if (!exactUrls.length) return null
  let withoutUrls = raw
  for (const exact of exactUrls) {
    withoutUrls = withoutUrls.split(exact.raw).join(' ')
    withoutUrls = withoutUrls.split(exact.url).join(' ')
  }
  withoutUrls = withoutUrls.replace(/\s+/g, ' ').trim()
  const browseVerb = /\b(?:open|browse|visit|go\s+to|check|read|look\s+(?:at|up)|show\s+me|enter|load|quote|report|tell\s+me|what|which|how|compare|price|summary|summari[sz]e)\b/i
    .test(withoutUrls)
  const bareUrlOnly = !withoutUrls.replace(/^(?:open|browse|visit|go\s+to|check|read|please|abeg|bro)[\s,.!]*$/i, '').trim()
  if (!browseVerb && !bareUrlOnly) return null
  // Drafting/coding/posting ABOUT a link is not browsing it, unless
  // the user also explicitly asks to open/read the page (composite
  // deliverables are separated by the guest/orchestrator lanes).
  if (/\b(?:draft|write|create|compose|schedule|publish|post|code|build|implement|generate)\b/i.test(withoutUrls) &&
      !/\b(?:open|browse|visit|go\s+to|check|read|look\s+at)\b/i.test(withoutUrls)) return null
  // A second, different site leg ("…then search YouTube for X") is a
  // multi-step task: let combined/multi/semantic decomposition split
  // it, with the exact URL host-assigned to its matching step there.
  const exactTopics = new Set(exactUrls.map((exact) => canonicalSiteTopic(exact.topic)))
  const legPattern = new RegExp(
    `\\b(?:start(?:ing)?\\s+(?:on|at|with)|open|go\\s+to|visit|browse|then\\s+(?:open|go\\s+to|visit|check|search)|search(?:\\s+for)?\\s+.+?\\s+(?:on|in|for))\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`,
    'gi',
  )
  for (const leg of withoutUrls.matchAll(legPattern)) {
    if (!exactTopics.has(canonicalSiteTopic(leg[1]))) return null
  }
  if (/\bthen\s+(?:search|find|look\s+up)\b/i.test(withoutUrls) &&
      !/\bthen\s+(?:search|find|look\s+up)\s+(?:for\s+)?(?:the\s+)?(?:channel|result|video|article|section|page)\b/i.test(withoutUrls)) {
    return null
  }
  const instruction = cleanGoal(stripFillers(withoutUrls)
    .replace(/^(?:open|browse|visit|go\s+to|check|read|look\s+at|enter|load)\b[\s,.]*/i, '')
    .replace(/^and\s+/i, '')
    .trim())
  // Fields come from the instruction words, never from URL text
  // itself ("example.com" is not an Example field request).
  const fields = requestedReportFields(withoutUrls)
  const fieldPhrase = requestedFieldPhrase(withoutUrls)
  const steps = exactUrls.slice(0, 6).map((exact) => {
    const goalParts = [
      exact.url.length <= 420
        ? `open the exact URL ${exact.url} and stay on that page (full path and query preserved; do not replace it with the site homepage)`
        : 'open the exact URL supplied for this step and stay on that page (full path and query preserved; do not replace it with the site homepage)',
      instruction || 'report the page title and what is visible on the page',
      ...(fieldPhrase && !instruction.toLowerCase().includes(fieldPhrase.split(', ')[0])
        ? [`report ${fieldPhrase}`] : []),
      'visible evidence only; say explicitly if a requested field is not shown',
    ]
    return {
      topic: exact.topic,
      url: exact.url,
      exactUrl: true,
      kind: 'open',
      ...(exact.query ? { query: exact.query, entity: exact.query } : {}),
      ...(fields.length ? { fields } : {}),
      goal: goalParts.join('; ').slice(0, 900),
    }
  })
  const first = steps[0]
  return {
    action: 'task',
    topic: first.topic,
    url: first.url,
    exactUrl: true,
    goal: `open the exact URL ${first.url.length <= 320 ? first.url : 'supplied'} and report ${fieldPhrase || 'what is visible on that page'} from that page`.slice(0, 500),
    steps,
  }
}

/**
 * Host-assign user-supplied exact URLs onto an intent another road
 * produced (combined/multi-site/price/navigation): a matching step
 * navigates to the exact address instead of the known-site homepage
 * its site name resolved to. Unmatched exact URLs are left for the
 * semantic lane, never guessed onto a different site's step.
 */
export function applyExactUrlsToIntent(intent, message) {
  if (!intent || typeof message !== 'string') return intent
  const exactUrls = extractExactUrls(message)
  if (!exactUrls.length) return intent
  const matches = (step, exact) => {
    if (!step) return false
    if (canonicalSiteTopic(step.topic || '') === canonicalSiteTopic(exact.topic)) return true
    try {
      return Boolean(step.url) &&
        new URL(step.url).hostname.toLowerCase() === exact.hostname
    } catch { return false }
  }
  const assign = (step, exact) => ({
    ...step,
    topic: step.topic || exact.topic,
    url: exact.url,
    exactUrl: true,
    kind: step.kind || 'open',
    ...(exact.query && !step.query ? { query: exact.query, entity: exact.query } : {}),
    goal: String(step.goal || '').includes(exact.url)
      ? step.goal
      : `open the exact URL ${exact.url.length <= 420 ? exact.url : 'supplied for this step'} and stay on that page (full path and query preserved; do not replace it with the site homepage); ${step.goal || 'report what is visible on the page'}`.slice(0, 900),
  })
  if (Array.isArray(intent.steps) && intent.steps.length) {
    let changed = false
    const usedExact = new Set(intent.steps.map((step) => step.url).filter(Boolean))
    const steps = intent.steps.map((step) => {
      const exact = exactUrls.find((candidate) =>
        matches(step, candidate) && (candidate.url === step.url || !usedExact.has(candidate.url)))
      if (!exact || step.url === exact.url) return step
      usedExact.add(exact.url)
      changed = true
      return assign(step, exact)
    })
    if (!changed) return intent
    return {
      ...intent,
      steps,
      ...(steps[0]?.exactUrl ? { url: steps[0].url, exactUrl: true } : {}),
    }
  }
  const exact = exactUrls.find((candidate) => matches(intent, candidate))
  if (!exact) return intent
  const step = assign(
    { topic: intent.topic, goal: intent.goal || 'report what is visible on the page' },
    exact,
  )
  return { ...intent, url: exact.url, exactUrl: true, steps: [step] }
}

const LOCAL_ONLY = /\b(?:my\s+(?:laptop|computer|pc|desktop|phone|files?|documents?|downloads?|vs\s*code)|on\s+my\s+(?:laptop|computer|pc|desktop)|local\s+(?:file|folder|app))\b/i
const NOT_BROWSER = /^(?:open|search|find|check)\s+(?:my|the|this|that)\s+(?:memory|chat|conversation|message|email\s+inbox\s+in\s+biz|settings|profile|account\s+settings)\b/i

/**
 * Parse a natural public-web browser request. Returns
 * { action: 'open'|'task', topic, url?, goal? } or null.
 * Domain requests are handled by the caller's existing parsers too;
 * this covers site names and vague/Nigerian phrasing.
 */
const BROWSER_ONLY = /\b(?:use\s+(?:your|biz(?:'s)?|the)\s+browser\s+only|browser\s+only|only\s+(?:use\s+)?(?:your|biz(?:'s)?|the)\s+browser|in\s+your\s+browser\s+as\s+you\s+go|show\s+me\s+each\s+page\s+in\s+your\s+browser)\b/i

function browserConstraints(text) {
  const found = []
  if (/\b(?:do\s+not|don't|never|no)\s+(?:log\s*in|sign\s*in)\b/i.test(text)) found.push('do not log in')
  if (/\b(?:do\s+not|don't|never|no)\s+(?:buy|purchase|pay|checkout)\b/i.test(text)) found.push('do not buy or pay for anything')
  if (/\b(?:do\s+not|don't|never|no)\s+(?:submit|send|post|publish)\b/i.test(text)) found.push('do not submit, send, or post anything')
  return found
}

/**
 * Browser-only / multi-site decomposition fountain.
 *
 * Owner failure 2026-12-17: "Use your browser only. Start on YouTube…
 * Then open Wikipedia… Then open GitHub…" matched no single-site
 * pattern, fell to the model planner, and an MCP video tool hijacked
 * it ("Read Video Session action is missing required information").
 * An explicit browser instruction, or several known-site legs joined
 * by then/start/open, is ALWAYS a deterministic browser task split
 * into ordered steps — before MCP, skills, or any model planning.
 */
export function parseBrowserOnlyMultiStep(message) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  if (!raw || LOCAL_ONLY.test(raw) || NOT_BROWSER.test(raw)) return null
  const explicit = BROWSER_ONLY.test(raw)
  const legPattern = new RegExp(
    `\\b(?:start(?:ing)?\\s+(?:on|at|with)|open|go\\s+to|visit|browse|check(?:\\s+out)?|then\\s+(?:open|go\\s+to|visit|check)|search)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`,
    'gi',
  )
  const legs = [...raw.matchAll(legPattern)]
  if (!explicit && legs.length < 2) return null
  if (!legs.length) return null
  const constraints = browserConstraints(raw)
  const steps = legs.slice(0, 6).map((leg, index) => {
    const site = leg[1].toLowerCase()
    const end = index + 1 < legs.length ? legs[index + 1].index : raw.length
    let segment = raw.slice(leg.index, end)
      .replace(/\b(?:show\s+me\s+each\s+page|give\s+me\s+the\s+(?:three|\d+)\s+answers?)[\s\S]*$/i, '')
      .replace(/\bdo\s+not\s+(?:log\s*in|buy|submit)[\s\S]*$/i, '')
      .replace(/[\s.;,]+$/g, '')
      .trim()
    if (segment.length < 12) segment = `open ${site} and report what you find`
    // Normalise a search leg to the same clean goal the single-site
    // road builds, so sentence-form legs ("Open YouTube. Search X.
    // Tell me titles. Do not open a video.") never hand the whole
    // instruction to the search box. Price legs keep their wording.
    const searchLeg = new RegExp(`\\bsearch\\s+(?:(?:the\\s+)?(?:${SITE_PATTERN})\\s+)?(?:for\\s+)?(.+)$`, 'i').exec(segment)
    const normalized = searchLeg && !/\b(?:price|compare|cheapest)\b/i.test(segment)
      ? searchGoal(site, searchLeg[1])
      : segment
    const goal = [
      normalized.slice(0, 700),
      ...(/(?:most\s+viewed|most\s+popular|top\s+video)/i.test(segment)
        ? ['FIRST read and remember the subscriber count on the channel home page, THEN open the channel Videos tab sorted by Popular: click Videos, then click the Popular sort chip and verify it is selected (or navigate to the channel videos URL with ?view=0&sort=p&flow=grid). Read the first video title and its view count as the most viewed; only if Popular sorting truly cannot be verified, say so plainly and name the featured video instead.']
        : []),
      'Report the answer with the exact page title shown in the browser.',
      ...constraints,
    ].join('. ').slice(0, 900)
    return { topic: site, url: KNOWN_SITES.get(site), goal }
  })
  if (!steps.length) return null
  return {
    action: 'task',
    topic: steps[0].topic,
    url: steps[0].url,
    goal: `Complete ${steps.length} browser step${steps.length === 1 ? '' : 's'} in order (${steps.map((s) => s.topic).join(' → ')}), showing each page live, and report every answer with its page title.${constraints.length ? ` Constraints: ${constraints.join('; ')}.` : ''}`.slice(0, 500),
    steps,
    browserOnly: explicit,
  }
}


const SHOPPING_SITES = ['jumia','konga','amazon','ebay','aliexpress','temu','shein']
function priceCompareIntent(text) {
  const named = SHOPPING_SITES.filter((site)=>new RegExp(`\\b${site}\\b`,'i').test(text))
  const twoSites = /\b(?:two|2|different|multiple|both)\b[^.]{0,40}\b(?:shopping\s+)?(?:sites?|stores?|shops?)\b/i.test(text) || named.length>=2
  const barePrice = /^(?:check|find|show me|get)?\s*(?:the\s+)?[\w .+'-]{2,60}?\s+(?:price|prices|cost)[.!?]*$/i.test(text) || /^how much (?:is|are|does)\b/i.test(text) || /^price of\b/i.test(text)
  if (!twoSites && !named.length && !barePrice) return null
  if (/\b(?:explain|history|why|meaning)\b/i.test(text) && !named.length) return null
  // Two named shops + a product is a price task in ANY phrasing —
  // "search Jumia Nigeria and Konga for X" carries no compare/price
  // verb, yet dropping Konga and searching the whole instruction on
  // Jumia was the live failure. Product identity only, never the
  // instruction, shop names, or report-field list.
  if (!/\b(?:compare|comparison|cheapest|best price|price|prices|cost|how much|vs\.?|versus|search|find|check|listing|seller|availability)\b/i.test(text)) return null
  const shopAlt = SHOPPING_SITES.join('|')
  let m = new RegExp(`\\b(?:search|check|look|find|compare)\\s+(?:on\\s+|in\\s+|at\\s+)?(?:the\\s+)?(?:${shopAlt})(?:\\s+(?:nigeria|ng))?(?:\\s+and\\s+(?:the\\s+)?(?:${shopAlt})(?:\\s+(?:nigeria|ng))?)?\\s+for\\s+(.+?)(?=\\.|\\bdo not\\b|\\bdon't\\b|$)`, 'i').exec(text)
    || /price of (?:the same |a |an |the )?(.+?)(?: on | at | in | across | between |\.|,| do not| don't|$)/i.exec(text)
    || /compare (?:the )?(?:price of |prices? (?:of|for) )?(?:the same |a |an |the )?(.+?)(?: on | at | in | across | between |\.|,| do not| don't|$)/i.exec(text)
    || new RegExp(`(?:check|find|show me|get)?\\s*(?:the )?(.+?)\\s+(?:price|prices|cost)\\s+(?:on|at|in)?\\s*(?:${shopAlt})\\b`, 'i').exec(text)
    || new RegExp(`how much (?:is|are|does) (?:the |a |an )?(.+?) (?:cost )?(?:on|at|in) (?:${shopAlt})\\b`, 'i').exec(text)
    || /cheapest (.+?)(?: on | at | in |\.|,|$)/i.exec(text)
    || /^(?:check|find|show me|get)?\s*(?:the\s+)?(.+?)\s+(?:price|prices|cost)[.!?]*$/i.exec(text)
    || /^how much (?:is|are|does) (?:the |a |an )?(.+?)(?: cost)?[.!?]*$/i.exec(text)
    || new RegExp(`\\bsearch\\s+(?:for\\s+)?(.+?)\\s+(?:on|at|in)\\s+(?:the\\s+)?(?:${shopAlt})\\b`, 'i').exec(text)
  let product = stripInstructionClauses(m?.[1]||'')
    .replace(new RegExp(`\\b(?:${shopAlt})\\b(?:\\s+(?:nigeria|ng))?`, 'gi'), ' ')
    .replace(/\s+on\s+(?:two|2|different).*$/i,'')
    .replace(/\s+(?:price|prices|cost)\b.*$/i,'')
    .replace(/^(?:the\s+same|same)\s+/i,'')
    .replace(/\s+(?:listings?|products?|results?|items?|options?|deals?|offers?)$/i,'')
    .replace(/\s+/g,' ').trim()
  if (!product || /^(?:it|this|that|them)$/i.test(product)) return null
  if (product.split(/\s+/).length > 10) return null
  const sites = (named.length>=2 ? named.slice(0,2) : named.length===1 ? named : ['jumia','konga'])
  const namedFields = requestedFieldPhrase(text).split(', ').filter((f)=>f && f!=='cheaper verdict')
  const fields = /\bprice\s+only\b/i.test(text) ? namedFields.join(', ') : [...new Set(['listing title','price','seller','availability','URL',...namedFields])].join(', ')
  const steps = sites.map((site)=>({
    topic: site, url: KNOWN_SITES.get(site),
    goal: `search for ${product}, report ${fields || 'listing title, price, seller, availability, URL'} for the first matching genuine listing exactly as shown; say explicitly if no genuine matching listing is shown instead of substituting another model; do not buy anything, do not add anything to a cart, do not check out; if a bot check or CAPTCHA appears, stop and ask the owner to take over — never guess a price`,
  }))
  return { action:'task', topic:sites[0], url:KNOWN_SITES.get(sites[0]),
    goal: sites.length>1 || /\bcompare\b/i.test(text) ? `Compare the price of ${product} on ${sites.join(' and ')} in order, showing each page live. Report ${fields || 'listing title, price, seller, availability, URL'} per site and which is cheaper and by how much. Report only prices visible on the pages; never guess a price. Do not buy anything or add anything to a cart.` : `Check the price of ${product} on ${sites[0]}, showing the page live. Report ${fields || 'listing title, price, seller, availability, URL'}. Report only prices visible on the page; never guess a price. Do not buy anything or add anything to a cart.`,
    steps, priceCompare:true, product }
}
function searchGoal(site, query, extra='') {
  const split = splitQueryClause(query)
  let q = split.query
  const tail = cleanQuery([split.clause, extra].filter(Boolean).join(', '))
  if (site==='mdn' || /docs?|documentation/i.test(tail)) {
    // A dotted API name is the whole term, never a domain or sentence.
    const dotted = /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(q)?.[0]
    if (dotted) q = dotted.replace(/\(\)$/,'')
    else if (/^(?:javascript\s+|js\s+)?map\s+(?:object|constructor|class)$/i.test(q) || /^Map(?:\(\))?$/.test(q)) q = 'Map'
    else if (/^(?:javascript\s+|js\s+)?array\s+map(?:\(\))?$/i.test(q)) q = 'Array.prototype.map'
    else q = q.replace(/\s+(?:syntax|documentation|docs?)$/i,'')
    const fields = requestedFieldPhrase(`${query} ${extra}`)
    const restricted = /\b(?:syntax\s+only|only\s+(?:the\s+)?syntax|quote\s+(?:the\s+)?syntax)\b/i.test(`${query} ${extra}`)
    return `search for ${q}, open the matching documentation page, and report ${restricted ? (fields || 'syntax') : [...new Set(['explanation','syntax','parameter meanings','return value','example','URL',...(fields?fields.split(', '):[])])].join(', ')} exactly as shown on the opened page; say if any field is not shown`
  }
  if (site==='youtube') {
    const positiveTail = tail.replace(/\b(?:do\s+not|don't|never|no)\s+(?:open|play|watch)[^,;]*/gi,' ')
    const searchOnly = /\b(?:search(?:\s+results)?\s+only|results?\s+only|do\s+not\s+(?:open|play)|don't\s+(?:open|play)|titles?\s+(?:visible|on\s+the\s+results))\b/i.test(tail)
    // Explicit-browser YouTube search ("Open your browser enter
    // YouTube search Mr beast") is a watch-me-browse instruction:
    // open the exact channel when one is shown and present subs +
    // latest; a generic topic with no exact channel falls back to
    // verified search-result titles instead of substituting a
    // sibling or dead-ending. Search-only wording still wins.
    const exactChannelIfShown = !searchOnly && /\bexact\s+channel\s+if\s+shown\b/i.test(extra)
    const wantsOpen = !searchOnly && (exactChannelIfShown ||
      /\b(?:open\s+(?:the\s+)?(?:channel|result|video)|channel|subs?|subscribers?|most viewed|popular|latest(?:\s+(?:videos?|titles?))?|video titles?|titles?|play|watch)\b/i.test(`${q} ${positiveTail}`))
    if (wantsOpen) {
      // Field words are the requested output, never part of the
      // channel entity: "MrBeast subs titles" / "MrBeast channel
      // subs latest videos" search the main MrBeast channel only.
      q = q
        .replace(/\s+(?:channel\s+)?(?:subs?|subscribers?|subscriber\s+count|sub\s+count)(?:\s+(?:and\s+)?(?:latest\s+)?(?:video\s+)?(?:titles?|videos?))?$/i, '')
        .replace(/\s+(?:latest\s+)?(?:video\s+)?(?:titles?|videos?)$/i, '')
        .replace(/\s+(?:latest|newest|most\s+recent)$/i, '')
        .replace(/\s+channel$/i, '')
        .trim()
    }
    const wantsLatest = exactChannelIfShown || /\blatest\b|\bnewest\b|\bvideos?\s+tab\b/i.test(`${query} ${extra} ${tail}`)
    const cleanTail = tail.replace(/\bexact\s+channel\s+if\s+shown\b[,\s]*/gi, '').trim()
    return wantsOpen
      ? `search for ${q}, open the exact matching channel/result (channel name or handle exactly matching the entity; a qualified sibling channel is not a substitute)${exactChannelIfShown ? ' if an exact channel is shown; if no exact channel is shown, report the verified search-result video titles instead and do not substitute a sibling' : ''}, and report subscriber count and ${wantsLatest ? 'the first five latest video titles from the channel Videos tab in Latest order' : 'first five visible video titles from the opened page'}${cleanTail?`; ${cleanTail}`:''}`
      : `search for ${q} and report the channel and video titles visible on the results page; do not open or play any video or channel — search results only`
  }
  // News shorthand: "guardian top story/headline/news" is homepage
  // navigation to the top story, never a site search for the words
  // "top story" (which can wander to a same-name different paper).
  if (/^(?:top\s+)?(?:story|headline|headlines|news|latest)$/i.test(q) ||
      /^(?:top|main|lead(?:ing)?|latest)\s+(?:story|headline|article|news)$/i.test(q)) {
    return `open the top story on this site's homepage (dismiss any banner first), and report its headline, standfirst/summary if shown, section, and the story URL as a link${tail?`; ${tail}`:''}`
  }
  return `search for ${q}, open the most relevant result, and report what you find${tail?`; ${tail}`:''}`
}

// Single-site multi-action navigation (Hard Exam Task 9): "Open BBC,
// dismiss any banner, scroll, click World, report top story…" stopped
// on the homepage because no search pattern matched and the model
// planner owned it. Two or more ordered navigation/report actions on
// one site is always one deterministic navigation step in the shared
// guest/signed-in engine — never planner, skill, or provider owned.
export function parseSiteNavigationRequest(message) {
  const text = stripFillers(message)
  if (/\b(?:draft|write|create|compose|schedule|publish|post|generate|code|build|implement)\b/i.test(text) &&
      !/\b(?:open|browse|visit|click|dismiss|scroll|check|look\s+(?:up|at))\b/i.test(text)) return null
  const actionHits = [
    /\b(?:dismiss|close|reject|decline)\b[^.;]{0,60}\b(?:banner|popup|pop-up|cookie|consent)\b|\b(?:banner|popup|pop-up|cookie|consent)\b[^.;]{0,60}\b(?:dismiss|close|reject|decline|recover)\b/i,
    /\bscroll\s+(?:down|up|to)\b/i,
    /\b(?:click|tap|open|go\s+to|visit|select)\s+(?:the\s+)?[A-Z][A-Za-z&'-]{1,30}(?:\s+(?:section|link|tab|category|page))?\b/,
    /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article|news)\b/i,
    /\b(?:report|tell\s+me|state)\b[^.;]{0,120}\b(?:banner|action|section|story|headline|usable|final\s+page|page\s+title)\b/i,
    // Site-first shorthand ("Guardian international edition, World
    // section, top story, headline, summary, URL, usability") is a
    // browser instruction even without an opening verb. It must
    // route deterministically before any model/provider call.
    /\b(?:international|uk|us|australia|europe)\s+edition\b/i,
    /\b[A-Z][A-Za-z&'-]{1,30}\s+(?:section|page|category)\b/,
    /\b(?:headline|summary|usability|banner|final\s+url)\b/i,
  ].filter((pattern) => pattern.test(text)).length
  if (actionHits < 2) return null
  // Multi-site legs keep the proven multi-step road (guest checkpoint).
  const legPattern = new RegExp(
    `\\b(?:start(?:ing)?\\s+(?:on|at|with)|open|go\\s+to|visit|browse|then\\s+(?:open|go\\s+to|visit))\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`, 'gi',
  )
  const legSites = new Set([...text.matchAll(legPattern)].map((m) => m[1].toLowerCase()))
  if (legSites.size > 1) return null
  const siteMatch = new RegExp(
    `\\b(?:open|go\\s+to|visit|browse|check(?:\\s+out)?|enter|load|start(?:ing)?\\s+(?:on|at|with))\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`, 'i',
  ).exec(text)
    // Known site named anywhere in a multi-action navigation ask,
    // including site-first shorthand with no opening verb.
    || new RegExp(`\\b(?:the\\s+)?(${SITE_PATTERN})\\b`, 'i').exec(text)
  // A user-supplied exact URL outranks the known-site homepage the
  // site name alone would resolve to (path/query preserved).
  const exact = extractExactUrls(text)[0] || null
  const urlMatch = exact?.url || null
  const domainMatch = !siteMatch && !urlMatch
    ? /\b(?:open|go\s+to|visit|browse|enter|load)\s+(?:the\s+)?([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s,;]*)?)/i.exec(text)?.[1]
    : null
  // Unknown site NAME ("Open The Guardian international, recover…"
  // before Guardian was known; any "Open <Name>, dismiss/scroll/
  // click/report…" today): the name phrase up to the first action
  // clause is the topic. Resolution (known-site, search, alternate
  // search, verified direct domain) happens in the browser tool —
  // a challenged search must never dead-end a navigation task.
  const nameMatch = !siteMatch && !urlMatch && !domainMatch
    ? /^(?:open|go\s+to|visit|browse|check(?:\s+out)?|enter|load|start(?:ing)?\s+(?:on|at|with))\s+(?:the\s+)?([A-Za-z0-9][A-Za-z0-9 &'’-]{1,60}?)(?=\s*(?:,|;|\.| and\s+(?:then\s+)?(?:dismiss|close|reject|recover|scroll|click|open|report|tell)| then\s+(?:dismiss|scroll|click|open|report)|\s+(?:dismiss|close|reject|decline|recover|scroll|click|report)\b))/i.exec(text)
    : null
  const nameTopic = nameMatch && !/\b(?:browser|page|website|site|link|file|app|video|channel)\b/i.test(nameMatch[1])
    ? cleanQuery(nameMatch[1]).toLowerCase()
    : null
  const topic = siteMatch?.[1]?.toLowerCase() || nameTopic || exact?.topic ||
    (domainMatch ? new URL(`https://${domainMatch}`).hostname.replace(/^www\./, '') : null)
  const url = urlMatch || (siteMatch
    ? (resolveKnownSiteUrl(topic) || KNOWN_SITES.get(topic))
    : (domainMatch ? `https://${domainMatch}` : resolveKnownSiteUrl(topic)))
  if (!topic) return null
  let finalTopic = topic; let finalUrl = url
  if (!exact && /guardian/i.test(topic) && /\binternational\b/i.test(text)) {
    finalTopic = 'guardian international'; finalUrl = 'https://www.theguardian.com/international'
  }
  const goal = cleanGoal(/\b(?:open|go\s+to|visit|browse|check|enter|load|click|dismiss|scroll)\b/i.test(text)
    ? text
    : `Open ${finalTopic}, ${text}`)
  return {
    action: 'task', topic: finalTopic, ...(finalUrl ? { url: finalUrl } : {}),
    ...(exact ? { exactUrl: true } : {}), goal,
    steps: [{
      topic: finalTopic, ...(finalUrl ? { url: finalUrl } : {}),
      ...(exact ? { exactUrl: true, ...(exact.query ? { query: exact.query, entity: exact.query } : {}) } : {}),
      goal,
    }],
    siteNavigation: true,
  }
}

// Explicit-computer foundation: naming Biz Computer / your browser is
// a routing contract, not a hint for the model. Signed-in failures:
// "Using Biz Computer, go to MrBeast YouTube channel report…" fell to
// motion-graphics and hallucinated Markiplier; "Using Biz Computer
// search web deep sea volcanoes titles only" claimed browser was not
// enabled. Any explicit marker + browse/search/open/go/check action
// is deterministic browser work before skills/model/MCP, with the
// exact entity/query preserved and visible-evidence-only reporting.
export function parseExplicitComputerBrowserRequest(message) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  const marker = /\b(?:using|use|with|in|via|through|on)?\s*(?:biz\s+computer|your\s+browser|the\s+browser|biz\s+browser|browser\s+only)\b/i
  if (!marker.test(raw) || LOCAL_ONLY.test(raw)) return null
  let text = raw
    .replace(/^(?:bro|please|abeg)[,.]?\s+/i, '')
    .replace(/^biz[,.]\s+/i, '')
    .replace(/\b(?:using|use|with|in|via|through|on)\s+(?:biz\s+computer|your\s+browser|the\s+browser|biz\s+browser)(?:\s+only)?\b\s*[:.,-]?\s*(?:to\s+)?/gi, '')
    // Imperative preamble: "Open your browser enter YouTube search
    // Mr beast" — the browser words are routing, never the entity.
    .replace(/^(?:open|launch|start)\s+(?:your|the|biz(?:'s)?)\s+browser\b\s*(?:(?:and|then)\s+)?[:.,-]?\s*/i, '')
    .replace(/^(?:biz\s+computer|your\s+browser|the\s+browser|biz\s+browser|browser\s+only)\b\s*[:.,-]?\s*(?:to\s+)?/i, '')
    .replace(/\s+/g, ' ').trim()
  if (!/\b(?:go\s+to|open|search|browse|visit|check|find|look\s+(?:up|for|at)|enter|load|show\s+me)\b/i.test(text)) return null
  // Exact URL supplied: never let the site-name branch below replace
  // its path/query with the known-site homepage.
  const exactIntent = parseExactUrlBrowserRequest(text)
  if (exactIntent) return { ...exactIntent, explicitComputer: true }
  const evidence = 'Visible evidence only; never substitute/invent another channel, title, count or fact'
  const siteMatch = new RegExp(`\\b(${SITE_PATTERN})\\b`, 'i').exec(text)
  const site = siteMatch?.[1]?.toLowerCase() || null

  // "search (the) web/internet/online (for) <query> …"
  let match = /\bsearch\s+(?:the\s+)?(?:web|internet|online)\s+(?:for\s+)?(.+)$/i.exec(text)
  if (match && !site) {
    const query = stripInstructionClauses(match[1])
      .replace(/\s+(?:titles?\s+only|results?\s+only)$/i, '').trim()
    if (query) return {
      action: 'task', topic: 'web', explicitComputer: true,
      url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
      goal: `${webSearchGoal(query, text)}. ${evidence}`,
    }
  }

  if (site) {
    // "<verb> <entity> <site> channel/profile/page …" and
    // "<verb> the <entity> channel on <site> …": entity is the query.
    match = new RegExp(
      `^(?:go\\s+to|open|visit|check|show\\s+me|find|search(?:\\s+for)?)\\s+(?:the\\s+)?(.+?)\\s+(?:on\\s+)?(?:the\\s+)?${site}\\b\\s*(?:channel|profile|page|account)?\\b(.*)$`, 'i',
    ).exec(text)
    if (match && !/^(?:search|open|go)$/i.test(match[1].trim())) {
      const entity = cleanQuery(match[1]).replace(/\s+(?:channel|profile|page)$/i, '')
      const extra = cleanQuery(match[2])
      if (entity && entity.toLowerCase() !== site &&
          !/\b(?:browser|computer|enter|search)\b/i.test(entity)) {
        const openExtra = /\b(?:channel|profile|account)\b/i.test(text) ? `channel ${extra}` : extra
        return { ...siteIntent(site, `${searchGoal(site, entity, openExtra)}; ${evidence}`), explicitComputer: true }
      }
    }
    match = new RegExp(`^(?:go\\s+to|open|visit|check)\\s+(?:the\\s+)?${site}\\b\\s+(.+?)\\s+(?:channel|profile|page|account)\\b(.*)$`, 'i').exec(text)
    if (match) {
      const entity = cleanQuery(match[1]); const extra = cleanQuery(match[2])
      if (entity) return { ...siteIntent(site, `${searchGoal(site, entity, `channel ${extra}`)}; ${evidence}`), explicitComputer: true }
    }
    match = new RegExp(`\\bsearch\\s+(?:(?:the\\s+)?${site}\\b\\s+)?(?:for\\s+)?(.+)$`, 'i').exec(text)
    if (match) {
      const query = cleanQuery(match[1])
      if (query) {
        const searchOnly = /\b(?:search(?:\s+results)?\s+only|results?\s+only|do\s+not\s+(?:open|play)|don't\s+(?:open|play)|titles?\s+(?:visible|on\s+the\s+results)|tell\s+me\s+(?:the\s+)?titles?|show\s+me\s+(?:the\s+)?titles?)\b/i.test(text)
        const extra = site === 'youtube' && !searchOnly ? 'exact channel if shown' : ''
        return { ...siteIntent(site, `${searchGoal(site, query, extra)}; ${evidence}`), explicitComputer: true }
      }
    }
    // General explicit site task: preserve the whole instruction as
    // the goal on that site (deterministic step parser extracts any
    // "search for …" term); never drop to planner/skills.
    return {
      action: 'task', topic: site, url: KNOWN_SITES.get(site), explicitComputer: true,
      goal: `${cleanGoal(text)}; ${evidence}`,
    }
  }

  // Explicit computer + generic search/open with no known site:
  // web-search the extracted query, titles/evidence only.
  match = /\b(?:search|find|look\s+(?:up|for))\s+(?:for\s+)?(.+)$/i.exec(text)
  const openMatch = match ? null : /\b(?:go\s+to|open|visit|check)\s+(?:the\s+)?(.+)$/i.exec(text)
  if (openMatch) {
    const target = stripInstructionClauses(openMatch[1]).trim()
    const domain = /^(?:https:\/\/)?((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?)$/i.exec(target)?.[1]
    if (domain) return {
      action: 'task', topic: domain.split('/')[0].replace(/^www\./i, '').toLowerCase(),
      url: `https://${domain}`, explicitComputer: true,
      goal: `${cleanGoal(text)}; ${evidence}`,
    }
  }
  match = match || openMatch
  if (match) {
    const query = normalizeWebSearchQuery(match[1])
    if (query && !/^(?:browser|computer|page|website|site)$/i.test(query)) return {
      action: 'task', topic: 'web', explicitComputer: true,
      url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
      goal: `${webSearchGoal(match[1], text)}. ${evidence}`,
    }
  }
  return null
}


function isDirectDocsExplain(text) {
  return /^(?:(?:explain|teach(?:\s+me)?|help\s+me\s+understand)\b[\s\S]*\b(?:mdn|javascript|js|array(?:\.prototype)?\.?map|map\s*\(\s*\))|(?:mdn|javascript|js)\b[\s\S]*\b(?:explain|teach|meaning|understand))\b/i.test(text) &&
    !/\b(?:open|search|browse|visit|check|go\s+to|syntax|report|quote|url|link|page|verify|verified|live|current|latest|official|source)\b/i.test(text)
}

function shorthandCurrentFactIntent(text) {
  // Channel-latest shorthand is direct YouTube channel work, never
  // YouTube Help/current-UI verification: "MrBeast latest",
  // "MrBeast latest videos", "what is MrBeast's newest upload".
  // The entity is the channel; latest/videos are output fields.
  const latestChannel = /^(?:(?:open|show(?:\s+me)?|check|find)\s+)?(?:what(?:'s|\s+is)\s+)?(?:the\s+)?(.+?)(?:'s)?\s+(?:latest|newest|most\s+recent)(?:\s+(?:videos?|uploads?|video\s+titles?|titles?))?(?:\s+on\s+youtube)?[.!?]*$/i.exec(text)
    || /^(?:youtube\s+)?(.+?)\s+(?:latest|newest)\s+(?:videos?|uploads?|titles?)[.!?]*$/i.exec(text)
  if (latestChannel) {
    const entity = cleanQuery(latestChannel[1])
      .replace(/^(?:(?:youtube|channel|for)\s+)+/i, '')
      .replace(/(?:\s+(?:youtube|channel|subs?|subscribers?|subscriber\s+count))+$/i, '')
    if (entity && entity.split(/\s+/).length <= 3 &&
        !/^(?:my|me|i|you|biz|how|what|the|guardian|bbc|news)$/i.test(entity) &&
        !/\b(?:search|open|browser|youtube|videos?|titles?|news|headline|story|options?|settings?|features?)\b/i.test(entity)) {
      return siteIntent('youtube', `search for ${entity}, open the exact matching channel result (channel name or handle exactly matching the entity; a qualified sibling channel is not a substitute), go directly to the channel Videos tab in Latest order, and report the subscriber count exactly as shown on the opened channel page and the first five latest video titles from the channel Videos tab in Latest order, with the channel title and URL as the source; current fact only, never answer from memory`)
    }
  }
  const metric = text.split(/\s+/).length <= 8
    ? /^(?:how\s+many\s+(?:subs?|subscribers?)\s+(?:does\s+)?(.+?)(?:\s+have)?|(.+?)\s+(?:subs?|subscribers?|subscriber\s+count|sub\s+count)(?:\s+(?:and\s+)?(?:latest\s+)?(?:video\s+)?(?:titles?|videos?))?)(?:\s+on\s+youtube)?[.!?]*$/i.exec(text)
    : null
  if (metric) {
    const entity = cleanQuery(metric[1] || metric[2]).replace(/\s+(?:youtube|channel|subs?|subscribers?|subscriber\s+count)$/i, '')
    if (entity && entity.split(/\s+/).length <= 3 &&
        !/^(?:my|me|i|you|biz|how|what)$/i.test(entity) &&
        !/\b(?:search|open|go|report|channel|using|browser|youtube|videos?)\b/i.test(entity)) {
      const wantsTitles = /\b(?:titles?|videos?)\b/i.test(text)
      return siteIntent('youtube', `search for ${entity}, open the exact matching channel result (channel name or handle exactly matching the entity; a qualified sibling channel is not a substitute), and report the subscriber count exactly as shown on the opened channel page${wantsTitles ? ' and the first five latest video titles from the channel Videos tab in Latest order' : ''}, with the channel title and URL as the source; current fact only, never answer from memory`)
    }
  }
  const exactSearch = /^(?:search|find|look\s+up)\s+(?:(?:the\s+)?(?:web|internet|online)\s+)?(?:for\s+)?(?:(?:the\s+)?exact(?:ly)?\s+(?:word|term|phrase|spelling|name|text)\s+|exact(?:ly)?\s+)?["']?([\w][\w.-]{1,80})["']?(?:\s*,?\s*(?:(?:and\s+)?(?:list|show|report|return|give)(?:\s+me)?\s+(?:the\s+)?(?:(?:first|top)\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)?\s*(?:exact\s+)?(?:result\s+)?(?:titles?|results?|urls?|links?)(?:\s+and\s+(?:urls?|links?|titles?))?(?:\s+only)?|(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:result\s+)?(?:titles?|results?)(?:\s+only)?|only(?:\s*,?\s*(?:and\s+)?(?:(?:list|show|report|return|give)(?:\s+me)?\s+(?:the\s+)?(?:(?:first|top)\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)?\s*(?:exact\s+)?(?:result\s+)?(?:titles?|results?|urls?|links?)(?:\s+and\s+(?:urls?|links?|titles?))?|(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:result\s+)?(?:titles?|results?)(?:\s+only)?))?|search\s+only|results?\s+only|titles?\s+only))?[.!?]*$/i.exec(text)
    || /^["']?([\w][\w.-]{1,80})["']?\s+search[.!?]*$/i.exec(text)
  if (exactSearch && !KNOWN_SITES.has(exactSearch[1].toLowerCase())) {
    const term = exactSearch[1]
    const count = /\b(?:first|top)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(text)?.[0] || ''
    const titlesOnly = /\btitles?\s+only\b/i.test(text) && !/\b(?:urls?|links?)\b/i.test(text)
    return {
      action: 'task', topic: 'web',
      url: `https://www.bing.com/search?q=${encodeURIComponent(`"${term}"`)}`,
      goal: `search the web for "${term}"; list result titles${count ? ` ${count}` : ''}${titlesOnly ? '; titles only' : ' with URLs displayed as text'}; exact term inclusion only — include only results whose title, URL or snippet contains the exact term ${term}, never near-spellings`,
    }
  }
  return null
}

function canonicalDocsIntent(text) {
  if (isDirectDocsExplain(text)) return null
  const dottedApi = /\b[A-Z][A-Za-z0-9_$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(text)?.[0]
  if (!/\bmdn\b/i.test(text) && !/\b(?:javascript|js)\s+[A-Z]/.test(text) && !/\bMap\s+(?:object|constructor|class)\b/.test(text) && !(dottedApi && /\bsyntax\b/i.test(text))) return null
  const dotted = dottedApi || /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(text)?.[0]
  let term = dotted?.replace(/\(\)$/,'') || ''
  if (!term && /\b(?:array\s+map|\.map\s*\(|callbackFn|thisArg)\b/i.test(text)) term = 'Array.prototype.map'
  else if (!term && /\b(?:Map\s+(?:object|constructor|class)|new\s+Map\s*\(|JavaScript\s+Map|JS\s+Map|MDN\s+(?:page\s+for\s+)?Map|Map\s*\(\s*\))\b/.test(text)) term = 'Map'
  else if (!term && /\bmdn\b/i.test(text) && /\bmap\s*(?:\(\s*\))?\b/.test(text)) term = 'Array.prototype.map'
  if (!term) {
    const m = /\b(?:javascript|js)\s+([A-Z][A-Za-z0-9_$]*)(?:\s+(?:prototype\s+)?([a-z][A-Za-z0-9_$]*))?\b/i.exec(text)
      || /\b([A-Z][A-Za-z0-9_$]*)\s+(?:prototype\s+)?([a-z][A-Za-z0-9_$]*)\s+(?:syntax|method|documentation|docs?)\b/.exec(text)
    if (m) term = m[2] && !/^(?:syntax|method|documentation|docs?|return|value)$/i.test(m[2])
      ? `${m[1]}.prototype.${m[2]}` : m[1]
  }
  if (!term) {
    const m = /\b(?:mdn|documentation|docs?)\s+(?:page\s+)?(?:for|on|about)\s+(.+)$/i.exec(text)
    term = stripInstructionClauses(m?.[1] || '').replace(/^(?:javascript|js)\s+/i,'').replace(/\s+(?:syntax|return value)$/i,'')
  }
  if (!term || /^(?:syntax|documentation|docs?)$/i.test(term)) return null
  return siteIntent('mdn', searchGoal('mdn', term, text))
}
function canonicalGitHubIntent(rawText) {
  const text = String(rawText || '').replace(/\b(?:in|using|with|via|through)\s+(?:the\s+|your\s+)?browser\b/gi, ' ')
  if (!/\bgithub\b/i.test(text) || !/\b(?:search|find|open|check|repository|repo|stars?|commit|forks?|licen[cs]e)\b/i.test(text)) return null
  // Exact owner/repo supplied by the user is the identity — never
  // search the word "GitHub" itself (live failure: ente-io/ente ask
  // searched "GitHub" and opened phodal/github).
  let term = ''
  for (const m of text.matchAll(/\b([A-Za-z0-9][A-Za-z0-9_.-]{0,38}\/[A-Za-z0-9_.-]{1,100})\b/g)) {
    const around = text.slice(Math.max(0, m.index - 50), m.index + m[0].length + 30)
    if (/^(?:github\.com|www\.|date\/|time\/)/i.test(m[1])) continue
    if (/\b(?:repository|repo|github|find|open)\b/i.test(around)) { term = m[1]; break }
  }
  if (!term) {
    const patterns = [
      /\b(?:find|open|check|search(?:\s+for)?)\s+(?:the\s+)?(?:main\s+|official\s+|primary\s+)?["']([^"']+)["']\s+(?:repository|repo)\b/i,
      /\b(?:search|find|look up|check)\s+(?:on\s+)?github\s+(?:for\s+)?["']?([^"',.;]+?)["']?(?=\s+(?:and\s+)?(?:open|report|tell|show)\b|\s*[,.;]|$)/i,
      /\bgithub\s+(?:repository|repo|search)\s+(?:for\s+)?["']?([^"',.;]+?)["']?(?=\s+(?:and\s+)?(?:open|report|tell|show)\b|\s*[,.;]|$)/i,
      /\b(?:search|find|open|check)\s+(?:for\s+)?["']?([^"',.;]+?)["']?\s+on\s+github\b/i,
      /\bopen\s+github\s*,?\s*(?:search|find)\s+(?:for\s+)?["']?([^"',.;]+?)["']?(?=\s+(?:and\s+)?(?:open|report|tell|show)\b|\s*[,.;]|$)/i,
      /\b(?:find|open|check)\s+(?:the\s+)?(?:main\s+|official\s+|primary\s+)?([^"',.;]+?)\s+(?:repository|repo)\b/i,
      /\bgithub\b[^.;]{0,80}?\b(?:find|search|open|check)\s+(?:the\s+)?(?:main\s+|official\s+)?["']?([^"',.;]+?)["']?\s+(?:repository|repo)\b/i,
    ]
    for (const pattern of patterns) {
      term = stripInstructionClauses(pattern.exec(text)?.[1] || '')
      if (term && !/^github$/i.test(term) && !/\b(?:github|search|open)\b/i.test(term)) break
      term = ''
    }
  }
  term = term.replace(/\s+(?:repository|repo|stars?|last commit|description|url|language|forks?|licen[cs]e).*$/i,'').trim()
  if (!term || /^(?:repository|repo|first|result|github)$/i.test(term)) return null
  const fields = requestedFieldPhrase(text)
  const first = /\bfirst\s+(?:repository|repo|result)\b/i.test(text)
  return siteIntent('github', `search for ${term}, open the ${first ? 'first structured repository result' : 'exact matching repository result'}, and report ${fields || 'repository full name, description, primary language, star count, fork count, licence, URL'} from the selected structured card and opened repository page; say if any field is not shown; never substitute an unrelated repository`)
}


// Combined shorthand completeness fountain: one prompt may request
// several browser deliverables without explicit "open X then open Y"
// legs ("Guardian top headline + link and MrBeast subs titles").
// Single-site shorthand/navigation parsers must never swallow the
// other requested part. Detect distinct deliverable anchors, build
// one ordered step per part, and let the shared engine execute and
// report every step (partial only if a part truly cannot verify).
export function parseCombinedBrowserRequest(message) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  if (!raw || LOCAL_ONLY.test(raw) || NOT_BROWSER.test(raw)) return null
  const text = stripFillers(raw)
  const parts = []
  const news = /\b(guardian|bbc)\b[^.;]{0,80}?\b(top\s+(?:story|headline)|headline|headlines|latest\s+news|world\s+(?:story|headline|news)|news)\b/i.exec(text)
    || /\b(top\s+(?:story|headline)|headline)\b[^.;]{0,40}?\b(?:on|from)\s+(?:the\s+)?(guardian|bbc)\b/i.exec(text)
  if (news) {
    const site = (news[1] && /guardian|bbc/i.test(news[1]) ? news[1] : news[2]).toLowerCase()
    const international = site === 'guardian' && /\binternational\b/i.test(text)
    const world = /\bworld\b/i.test(text)
    parts.push({
      index: news.index,
      topic: international ? 'guardian international' : site,
      url: international ? 'https://www.theguardian.com/international' : KNOWN_SITES.get(site),
      goal: `Open ${site}${international ? ' international edition' : ''}${world ? ', go to the World section,' : ''} dismiss any banner, open the top story, and report its headline and the story URL as a link, with standfirst/summary, section, byline, date/time and usability if shown; bind the headline to the opened story page evidence`,
    })
  }
  // YouTube channel deliverable: "<entity> subs/latest titles" or
  // "YouTube search <entity> subs/latest".
  let channel = null
  const ytSearch = /\byoutube\b[^.;]{0,40}?\bsearch\s+(?:for\s+)?([A-Za-z0-9][\w .'-]{0,40}?)(?=\s+(?:subs?|subscribers?|latest|newest|titles?|videos?|channel)\b|[.;,]|$)/i.exec(text)
  if (ytSearch) channel = { entity: cleanQuery(ytSearch[1]), index: ytSearch.index }
  if (!channel) {
    const metric = /(?:^|[.;,]\s*|\b(?:and|then|also)\s+)([A-Za-z0-9][\w.'-]*(?:\s+[A-Za-z0-9][\w.'-]*){0,2}?)\s+(?:subs?|subscribers?|subscriber\s+count|latest\s+(?:videos?|titles?|uploads?)|newest\s+(?:videos?|uploads?))\b/i.exec(text)
    if (metric) {
      const entity = cleanQuery(metric[1]).replace(/^(?:open|check|show me|find|the|and|then|also)\s+/i, '').replace(/^(?:and|then|also)\s+/i, '')
      if (entity && !/^(?:guardian|bbc|youtube|top|headline|latest)$/i.test(entity)) {
        channel = { entity, index: metric.index }
      }
    }
  }
  if (channel?.entity) {
    parts.push({
      index: channel.index,
      topic: 'youtube',
      url: KNOWN_SITES.get('youtube'),
      goal: `search for ${channel.entity}, open the exact matching channel result (channel name or handle exactly matching the entity; a qualified sibling channel is not a substitute), and report the subscriber count exactly as shown on the opened channel page and the first five latest video titles from the channel Videos tab in Latest order, with the channel title and URL as the source; current fact only, never answer from memory`,
    })
  }
  const mdn = /\bmdn\b[^.;]{0,60}?\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+|Map|Array\.prototype\.map)\b/i.exec(text)
  if (mdn && /\b(?:syntax|explain|verify|report|quote)\b/i.test(text)) {
    parts.push({ index: mdn.index, topic: 'mdn', url: KNOWN_SITES.get('mdn'), goal: searchGoal('mdn', mdn[1], text) })
  }
  const exact = /\bsearch\s+(?:the\s+web\s+)?(?:for\s+)?(?:the\s+)?exact\s+(?:word\s+|term\s+)?["']?([\w][\w.-]{1,80})["']?/i.exec(text)
  if (exact && !KNOWN_SITES.has(exact[1].toLowerCase())) {
    parts.push({ index: exact.index, topic: 'web', url: `https://www.bing.com/search?q=${encodeURIComponent(`"${exact[1]}"`)}`, goal: `search the web for "${exact[1]}"; list result titles with URLs displayed as text; exact term inclusion only — include only results whose title, URL or snippet contains the exact term ${exact[1]}, never near-spellings` })
  }
  const unique = []
  for (const part of parts.sort((a, b) => a.index - b.index)) {
    if (!unique.some((item) => item.topic === part.topic)) unique.push(part)
  }
  if (unique.length < 2) return null
  const constraints = browserConstraints(raw)
  const steps = unique.slice(0, 6).map(({ index, ...step }) => ({
    ...step,
    goal: `${step.goal}${constraints.length ? `; ${constraints.join('; ')}` : ''}`.slice(0, 900),
  }))
  return {
    action: 'task',
    topic: steps[0].topic,
    url: steps[0].url,
    goal: `Complete ${steps.length} requested browser parts in order (${steps.map((s) => s.topic).join(' → ')}), showing each page live, and report every requested part; never omit a part — if one cannot be verified after retry, mark only that part partial with the reason.${constraints.length ? ` Constraints: ${constraints.join('; ')}.` : ''}`,
    steps,
    combined: true,
  }
}

export function parseNaturalBrowserRequest(message, { history = [] } = {}) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  if (!raw || LOCAL_ONLY.test(raw) || NOT_BROWSER.test(raw)) return null
  const stripped = stripFillers(raw)
  // Exact user-supplied URL first: site-name, price, combined, docs,
  // channel and semantic roads must never replace its path/query
  // with a homepage or a fresh search. Multi-leg requests return
  // null here and get the exact URL assigned to their matching step.
  const exactUrlIntent = parseExactUrlBrowserRequest(raw)
  if (exactUrlIntent) return exactUrlIntent
  if (isDirectDocsExplain(stripped)) return null
  const currentUiFact = currentUiFactBrowserIntent(raw, { history })
  if (currentUiFact) return currentUiFact
  const earlyPrice = priceCompareIntent(stripped)
  if (earlyPrice) return applyExactUrlsToIntent(earlyPrice, raw)
  const combined = parseCombinedBrowserRequest(raw)
  if (combined) return applyExactUrlsToIntent(combined, raw)
  const shorthand = shorthandCurrentFactIntent(stripped)
  if (shorthand) return shorthand
  const legSites = new Set([...raw.matchAll(new RegExp(`\\b(?:start(?:ing)?\\s+(?:on|at|with)|open|go\\s+to|visit|browse|then\\s+(?:open|go\\s+to|visit|check)|search)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`, 'gi'))].map((m) => m[1].toLowerCase()))
  if (legSites.size <= 1) {
    const docs = canonicalDocsIntent(stripped)
    if (docs) return docs
    const github = canonicalGitHubIntent(stripped)
    if (github) return github
  }
  // EX-48 visible-action form: "open youtube, type X into the
  // search box, then click the first channel result" — term is X,
  // and the goal preserves visible typing + first-result click.
  const visibleType = /\bopen\s+(?:the\s+)?youtube\b[^.]*?\btype\s+(.+?)\s+into\s+the\s+search\s+box\b/i.exec(stripped)
  if (visibleType) {
    const entity = cleanQuery(visibleType[1])
    if (entity) return siteIntent('youtube',
      `search for ${entity}, type ${entity} into the YouTube search box visibly, then click the first channel result and report the opened channel name, subscriber count and first five visible video titles`)
  }
  const channelMatch = /^(?:open|go to|visit|check|show me)\s+(?:the\s+)?youtube\b[\s,]+(?:and\s+)?(?:tell me|show me|find|search(?:\s+for)?)?\s*(.+?)(?:\s+channel)?[.!?]*$/i.exec(stripped)
    || /^(?:open|go to|visit|check|show me)\s+(?:the\s+)?(.+?)\s+(?:youtube\s+channel|channel\s+on\s+youtube)[.!?]*$/i.exec(stripped)
  if (channelMatch && !/\b(?:search\s+only|do\s+not\s+open|then\s+open|wikipedia|github)\b/i.test(stripped) && !(/\bsearch\b/i.test(stripped) && !/\b(?:channel|subscriber|subs?|most viewed|popular|latest videos?)\b/i.test(stripped))) {
    const entity = cleanQuery(channelMatch[1]).replace(/\s+channel$/i,'')
    if (entity && !/^youtube$/i.test(entity) && !/^(?:search|find|look)\b/i.test(entity)) return siteIntent('youtube', searchGoal('youtube', entity, 'channel'))
  }
  const navigation = parseSiteNavigationRequest(raw)
  if (navigation) return applyExactUrlsToIntent(navigation, raw)
  const multi = parseBrowserOnlyMultiStep(raw)
  if (multi) return applyExactUrlsToIntent(multi, raw)
  const explicitComputer = parseExplicitComputerBrowserRequest(raw)
  if (explicitComputer) return applyExactUrlsToIntent(explicitComputer, raw)
  const text = stripFillers(raw)
  const lower = text.toLowerCase()
  const priceCompare = priceCompareIntent(text)
  if (priceCompare) return applyExactUrlsToIntent(priceCompare, raw)
  // Docs lookup any phrasing: "Open MDN page for Array.prototype.map
  // and tell me syntax/return value" must be deterministic MDN work,
  // never planner/web-search link fallback.
  const dottedApi = /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?/.exec(text)?.[0]
  if (dottedApi && /^[A-Z]/.test(dottedApi) && /\b(?:mdn|syntax)\b/i.test(text)) {
    return siteIntent('mdn', searchGoal('mdn', dottedApi.replace(/\(\)$/, ''), text))
  }
  const webMatch = /^search\s+(?:the\s+)?(?:web|internet|online)\s+(?:for\s+)?(.+)$/i.exec(text)
  if (webMatch) {
    const query = normalizeWebSearchQuery(webMatch[1])
    if (query) return {
      action: 'task', topic: 'web',
      url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
      goal: webSearchGoal(webMatch[1], text),
    }
  }

  // 1. "<verb> <site> (and) search/find/look for <query>" — the owner bug.
  let match = new RegExp(
    `^(?:open|go\\s+to|visit|browse|check(?:\\s+out)?|enter|load)?\\s*(?:the\\s+)?(${SITE_PATTERN})\\b[\\s,.]+(?:and\\s+then\\s+|and\\s+|then\\s+|make\\s+you\\s+)?(?:search|find|look\\s+up|look\\s+for|check\\s+for)\\s+(?:for\\s+)?(.+)$`, 'i',
  ).exec(text)
  if (match) {
    const parts = match[2].split(/,\s*(?:and\s+)?/)
    const query = cleanQuery(parts[0])
    if (query) return siteIntent(match[1], searchGoal(match[1].toLowerCase(), query, parts.slice(1).join(', ')))
  }

  // 1b. "check <site> for <query>".
  match = new RegExp(
    `^(?:check|look\\s+at)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b\\s+(?:for|about)\\s+(.+)$`, 'i',
  ).exec(text)
  if (match) {
    const query = cleanQuery(match[2])
    if (query) return siteIntent(match[1], searchGoal(match[1].toLowerCase(), query))
  }

  // 2. "search/find <query> on|in|for <site>" (+ Nigerian "for youtube").
  match = new RegExp(
    `^(?:search|find|look\\s+up|look\\s+for|check)\\s+(.+?)\\s+(?:on|in|for|inside)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b(.*)$`, 'i',
  ).exec(text)
  if (match) {
    const query = cleanQuery(match[1])
    const extra = cleanQuery(match[3])
    if (query) return siteIntent(match[2], searchGoal(match[2].toLowerCase(), query, extra))
  }

  // 2b. "<query> for/on <site>" after want-see stripping ("mr beast for youtube").
  match = new RegExp(
    `^(.+?)\\s+(?:for|on|inside)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b[.!?]*$`, 'i',
  ).exec(text)
  if (match && text.split(/\s+/).length <= 7 && !/\b(?:is|was|are|were|has|have|did|does|write|draft|post|plan|compare|cheapest)\b/i.test(match[1])) {
    const query = cleanQuery(match[1])
    if (query) return siteIntent(match[2], searchGoal(match[2].toLowerCase(), query))
  }

  // 3. "<site> search <query>" / bare "<site> <query>" short imperative.
  match = new RegExp(`^(${SITE_PATTERN})\\s+(?:search\\s+(?:for\\s+)?)?(.+)$`, 'i').exec(text)
  if (match && text.split(/\s+/).length <= 8 && !/\b(?:is|was|are|were|has|have|did|does|the|a|an)\b/i.test(match[2])) {
    const query = cleanQuery(match[2])
    if (query) return siteIntent(match[1], searchGoal(match[1].toLowerCase(), query))
  }

  // 4. Compare / cheapest / best on a shopping site.
  match = new RegExp(
    `^(?:compare|check\\s+the\\s+price\\s+of|find\\s+the\\s+cheapest|how\\s+much\\s+is)\\s+(.+?)\\s+(?:on|in|for)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b(.*)$`, 'i',
  ).exec(text)
  if (match) {
    return siteIntent(match[2], `search for ${stripInstructionClauses(match[1])}, compare the top results with prices, and report the best options — do not buy anything`)
  }

  // 5. "<verb> <site> and <goal…>" multi-step on a known site.
  match = new RegExp(
    `^(?:open|go\\s+to|visit|browse|check(?:\\s+out)?|enter|load)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b[\\s,]+(?:and\\s+then\\s+|and\\s+|then\\s+)(.+)$`, 'i',
  ).exec(text)
  if (match) {
    const goal = cleanQuery(match[2])
    if (goal && /\b(search|find|look|click|fill|type|scroll|open|select|choose|navigate|read|report|compare|check|show|tell)\b/i.test(goal)) {
      return siteIntent(match[1], goal)
    }
    if (goal) return siteIntent(match[1], goal)
  }


  // 5b. Site-first arbitrary action: "search youtube for X",
  // "show me X videos on youtube", "open X channel on youtube",
  // "how many subscribers does X have on youtube". Generalisation
  // fountain (owner 2026-12-16): fixing YouTube search must make ANY
  // YouTube query/action work, not only the exact tested keywords.
  match = new RegExp(
    `^(?:search|find|look\\s+up|look\\s+for)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b\\s+(?:for|about)\\s+(.+)$`, 'i',
  ).exec(text)
  if (match) {
    const query = cleanQuery(match[2])
    if (query) return siteIntent(match[1], searchGoal(match[1].toLowerCase(), query))
  }
  match = new RegExp(
    `^(?:show\\s+me|open|find|search(?:\\s+for)?|look\\s+at|check)\\s+(.+?)\\s+(?:on|in|inside|for)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b(.*)$`, 'i',
  ).exec(text)
  if (match && !/\b(?:is|was|are|were)\b/i.test(match[1])) {
    const query = cleanQuery(match[1]).replace(/^(?:show\s+me|open|find|look\s+at|check)\s+/i, '')
    const extra = cleanQuery(match[3])
    if (query) return siteIntent(match[2], searchGoal(match[2].toLowerCase(), query, extra))
  }
  match = new RegExp(
    `^(?:how\\s+many\\s+(?:subscribers?|followers?|videos?|views?)\\s+(?:does\\s+)?(.+?)\\s+(?:have\\s+)?(?:on|in)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b.*|what\\s+is\\s+(.+?)'?s?\\s+(?:subscriber|follower|video|view)\\s+count\\s+(?:on|in)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b.*)$`, 'i',
  ).exec(text)
  if (match) {
    const query = cleanQuery(match[1] || match[3])
    const site = match[2] || match[4]
    if (query && site) return siteIntent(site, `search for ${query}, open the exact matching channel/profile result (name or handle exactly matching the entity; a qualified sibling is not a substitute), and report the count shown on the page`)
  }
  // 5c. Same-chat follow-ups: "now search alphatekx", "search X too",
  // "open his videos", "how many subscribers" — inherit the last site
  // from conversation history instead of demanding keywords again.
  const contextSite = [...history].reverse()
    .map((item) => String(item?.content || '').toLowerCase())
    .map((content) => SITE_NAMES.find((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(content)))
    .find(Boolean)
  if (contextSite) {
    match = /^(?:now\s+|next\s+|also\s+)?(?:search|find|look\s+up|look\s+for)\s+(?:for\s+)?(.+?)(?:\s+too)?[.!?]*$/i.exec(text)
    if (match) {
      const query = cleanQuery(match[1])
      if (query) return siteIntent(contextSite, searchGoal(contextSite, query))
    }
    match = /^(?:now\s+)?(?:open|show\s+me|click)\s+(?:the\s+|his\s+|her\s+|their\s+)?(videos?|channel|profile|results?|first\s+result|latest\s+video)[.!?]*$/i.exec(text)
    if (match) return siteIntent(contextSite, `open the ${match[1]} from the current results and report what you find`)
    if (/^(?:how\s+many\s+)?(?:subscribers?|followers?|videos?|views?)(?:\s+does\s+(?:he|she|it|they)\s+have)?[.!?]*$/i.test(text)) {
      return siteIntent(contextSite, 'report the subscriber/follower/video/view count shown for the current channel or profile')
    }
    match = /^(?:now\s+)?(?:scroll|go)\s+(down|up)[.!?]*$/i.exec(text)
    if (match) return siteIntent(contextSite, `scroll ${match[1]} and report what is now visible`)
  }

  // 6. Plain open of a known site: "open youtube", "go to github abeg".
  match = new RegExp(
    `^(?:open|go\\s+to|visit|browse|check(?:\\s+out)?|enter|load|show\\s+me)\\s+(?:the\\s+)?(${SITE_PATTERN})\\b[.!?]*$`, 'i',
  ).exec(text)
  if (match) return siteIntent(match[1], null)

  // 7. Generic unknown site: "open <site words> search <query>".
  match = /^(?:open|go\s+to|visit|browse|check(?:\s+out)?)\s+(?:the\s+)?([a-z0-9][a-z0-9 &'-]{1,40}?)\s+(?:and\s+)?(?:search|find|look\s+for)\s+(?:for\s+)?(.+)$/i.exec(text)
  if (match && !/\b(?:browser|page|website|site|link|file|app)\b/i.test(match[1])) {
    const query = cleanQuery(match[2])
    if (query) {
      return {
        action: 'task',
        topic: match[1].trim().slice(0, 120),
        goal: searchGoal('', query),
      }
    }
  }

  // 8. Generic multi-step: "open <site words> and fill/click/find …".
  match = /^(?:open|go\s+to|visit|browse)\s+(?:the\s+)?([a-z0-9][a-z0-9 &'-]{1,40}?)\s+(?:and\s+then\s+|and\s+|then\s+)(.+)$/i.exec(text)
  if (match && !/\b(?:browser|page|website|site|link|file|app)\b/i.test(match[1]) &&
      /\b(search|find|look|click|fill|type|scroll|select|choose|navigate|compare|check)\b/i.test(match[2])) {
    return { action: 'task', topic: match[1].trim().slice(0, 120), goal: cleanQuery(match[2]).slice(0, 500) }
  }

  // 9. Docs lookup: "check mdn for array map" handled by (2); "read the
  // react docs on hooks" -> task on the docs site by name.
  match = /^(?:read|check|open)\s+(?:the\s+)?([a-z0-9][a-z0-9 .'-]{1,40}?)\s+docs?\s+(?:on|for|about)\s+(.+)$/i.exec(text)
  if (match) {
    return {
      action: 'task',
      topic: `${match[1].trim()} documentation`.slice(0, 120),
      goal: `find the documentation on ${cleanQuery(match[2])}, open it, and summarise the key points`,
    }
  }

  void lower
  return null
}

/** True when a chat reply is the refusal/link-dump failure mode. */
export function isBrowserRefusalReply(text) {
  return /\b(?:can'?t|cannot|unable to|not able to)\s+(?:open|browse|access|visit)\b[^.]*\bbrowser\b/i.test(String(text || '')) ||
    /\bhere'?s the (?:direct )?link\b[^.]*\bjust click\b/i.test(String(text || ''))
}
