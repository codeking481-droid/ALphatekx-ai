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

export const KNOWN_SITES = new Map(Object.entries({
  youtube: 'https://www.youtube.com/',
  'you tube': 'https://www.youtube.com/',
  google: 'https://www.google.com/',
  wikipedia: 'https://en.wikipedia.org/',
  wiki: 'https://en.wikipedia.org/',
  github: 'https://github.com/',
  amazon: 'https://www.amazon.com/',
  ebay: 'https://www.ebay.com/',
  jumia: 'https://www.jumia.com.ng/',
  konga: 'https://www.konga.com/',
  twitter: 'https://x.com/',
  x: 'https://x.com/',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/',
  tiktok: 'https://www.tiktok.com/',
  linkedin: 'https://www.linkedin.com/',
  reddit: 'https://www.reddit.com/',
  stackoverflow: 'https://stackoverflow.com/',
  'stack overflow': 'https://stackoverflow.com/',
  mdn: 'https://developer.mozilla.org/',
  npm: 'https://www.npmjs.com/',
  pypi: 'https://pypi.org/',
  booking: 'https://www.booking.com/',
  airbnb: 'https://www.airbnb.com/',
  netflix: 'https://www.netflix.com/',
  spotify: 'https://www.spotify.com/',
  twitch: 'https://www.twitch.tv/',
  pinterest: 'https://www.pinterest.com/',
  quora: 'https://www.quora.com/',
  medium: 'https://medium.com/',
  bbc: 'https://www.bbc.com/',
  cnn: 'https://www.cnn.com/',
  aljazeera: 'https://www.aljazeera.com/',
  'al jazeera': 'https://www.aljazeera.com/',
  punch: 'https://punchng.com/',
  vanguard: 'https://www.vanguardngr.com/',
  chatgpt: 'https://chatgpt.com/',
  openai: 'https://openai.com/',
  claude: 'https://claude.ai/',
  anthropic: 'https://www.anthropic.com/',
  gemini: 'https://gemini.google.com/',
  duckduckgo: 'https://duckduckgo.com/',
  bing: 'https://www.bing.com/',
  yahoo: 'https://www.yahoo.com/',
  gmail: 'https://mail.google.com/',
  'whatsapp web': 'https://web.whatsapp.com/',
  whatsapp: 'https://web.whatsapp.com/',
  producthunt: 'https://www.producthunt.com/',
  'product hunt': 'https://www.producthunt.com/',
  hackernews: 'https://news.ycombinator.com/',
  'hacker news': 'https://news.ycombinator.com/',
  coursera: 'https://www.coursera.org/',
  udemy: 'https://www.udemy.com/',
  khanacademy: 'https://www.khanacademy.org/',
  'khan academy': 'https://www.khanacademy.org/',
  canva: 'https://www.canva.com/',
  figma: 'https://www.figma.com/',
  notion: 'https://www.notion.so/',
  vercel: 'https://vercel.com/',
  netlify: 'https://www.netlify.com/',
  cloudflare: 'https://www.cloudflare.com/',
  oracle: 'https://www.oracle.com/',
  microsoft: 'https://www.microsoft.com/',
  apple: 'https://www.apple.com/',
  samsung: 'https://www.samsung.com/',
  aliexpress: 'https://www.aliexpress.com/',
  temu: 'https://www.temu.com/',
  shein: 'https://www.shein.com/',
  hotels: 'https://www.hotels.com/',
  expedia: 'https://www.expedia.com/',
  tripadvisor: 'https://www.tripadvisor.com/',
  indeed: 'https://www.indeed.com/',
  glassdoor: 'https://www.glassdoor.com/',
  fiverr: 'https://www.fiverr.com/',
  upwork: 'https://www.upwork.com/',
  paystack: 'https://paystack.com/',
  flutterwave: 'https://flutterwave.com/',
  testdriller: 'https://www.testdriller.com/',
  myschool: 'https://myschool.ng/',
}))

const SITE_NAMES = [...KNOWN_SITES.keys()].sort((a, b) => b.length - a.length)
const SITE_PATTERN = SITE_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')

// Fillers that carry no intent: Nigerian + polite wrappers.
function stripFillers(message) {
  return String(message || '')
    .trim()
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

function siteIntent(siteName, goal) {
  const url = KNOWN_SITES.get(siteName.toLowerCase())
  if (!url) return null
  const cleanGoal = goal ? cleanQuery(goal) : ''
  return cleanGoal
    ? { action: 'task', topic: siteName.toLowerCase(), url, goal: cleanGoal.slice(0, 500) }
    : { action: 'open', topic: siteName.toLowerCase(), url }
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
    `\\b(?:start(?:ing)?\\s+(?:on|at|with)|open|go\\s+to|visit|browse|check(?:\\s+out)?|then\\s+(?:open|go\\s+to|visit|check))\\s+(?:the\\s+)?(${SITE_PATTERN})\\b`,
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
    const goal = [
      segment.slice(0, 300),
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
  if (!/\b(?:compare|comparison|cheapest|best price|price of|prices? (?:on|for|at)|how much)\b/i.test(text)) return null
  const named = SHOPPING_SITES.filter((site)=>new RegExp(`\\b${site}\\b`,'i').test(text))
  const twoSites = /\b(?:two|2|different|multiple|both)\b[^.]{0,40}\b(?:shopping\s+)?(?:sites?|stores?|shops?)\b/i.test(text) || named.length>=2
  if (!twoSites) return null
  let product = ''
  let m = /price of (?:the same |a |an |the )?(.+?)(?: on | at | in | across | between |\.|,| do not| don't|$)/i.exec(text)
    || /compare (?:the price of )?(?:the same |a |an |the )?(.+?)(?: on | at | in | across | between |\.|,| do not| don't|$)/i.exec(text)
    || /cheapest (.+?)(?: on | at | in |\.|,|$)/i.exec(text)
  product = cleanQuery(m?.[1]||'').replace(/\s+on\s+(?:two|2|different).*$/i,'')
  if (!product || /^(?:it|this|that|them)$/i.test(product)) return null
  const sites = (named.length>=2 ? named.slice(0,2) : ['jumia','konga'])
  const steps = sites.map((site)=>({
    topic: site, url: KNOWN_SITES.get(site),
    goal: `search for ${product}, report the first matching product title and its visible price exactly as shown; do not buy anything, do not add anything to a cart, do not check out; if a bot check or CAPTCHA appears, stop and ask the owner to take over — never guess a price`,
  }))
  return { action:'task', topic:sites[0], url:KNOWN_SITES.get(sites[0]),
    goal:`Compare the price of ${product} on ${sites.join(' and ')} in order, showing each page live. Report only prices visible on the pages; never guess a price. Do not buy anything or add anything to a cart.`,
    steps, priceCompare:true, product }
}
function searchGoal(site, query, extra='') {
  const q = cleanQuery(query)
  const tail = cleanQuery(extra)
  if (site==='mdn' || /docs?|documentation/i.test(tail)) {
    return `search for ${q}, open the matching documentation page, and quote the Syntax section exactly as shown${tail?`; ${tail}`:''}`
  }
  if (site==='youtube') {
    const wantsOpen = /\b(?:open|channel|subscriber|most viewed|popular|latest videos?|play|watch)\b/i.test(`${q} ${tail}`)
    return wantsOpen
      ? `search for ${q}${tail?` ${tail}`:''}, open the most relevant channel/result, and report only what is visible on the opened page`
      : `search for ${q} and report the channel and video titles visible on the results page; do not open or play any video or channel — search results only`
  }
  return `search for ${q}${tail?` ${tail}`:''}, open the most relevant result, and report what you find`
}

export function parseNaturalBrowserRequest(message, { history = [] } = {}) {
  if (typeof message !== 'string') return null
  const raw = message.trim()
  if (!raw || LOCAL_ONLY.test(raw) || NOT_BROWSER.test(raw)) return null
  const multi = parseBrowserOnlyMultiStep(raw)
  if (multi) return multi
  const text = stripFillers(raw)
  const lower = text.toLowerCase()
  const priceCompare = priceCompareIntent(text)
  if (priceCompare) return priceCompare

  // 1. "<verb> <site> (and) search/find/look for <query>" — the owner bug.
  let match = new RegExp(
    `^(?:open|go\\s+to|visit|browse|check(?:\\s+out)?|enter|load)?\\s*(?:the\\s+)?(${SITE_PATTERN})\\b[\\s,]+(?:and\\s+then\\s+|and\\s+|then\\s+|make\\s+you\\s+)?(?:search|find|look\\s+up|look\\s+for|check\\s+for)\\s+(?:for\\s+)?(.+)$`, 'i',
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
    if (query) return siteIntent(match[2], `search for ${query}, open the most relevant result, and report what you find`)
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
    return siteIntent(match[2], `search for ${cleanQuery(match[1])}, compare the top results with prices, and report the best options — do not buy anything`)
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
    if (query && site) return siteIntent(site, `search for ${query}, open the most relevant channel/profile result, and report the count shown on the page`)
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
        goal: `search for ${query}, open the most relevant result, and report what you find`,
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
