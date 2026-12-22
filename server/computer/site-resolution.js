// Shared known-site / domain resolution fountain.
//
// Owner failure (Hard Exam Task 9): "Open The Guardian international,
// recover banner, scroll, open World…" — Guardian was not a known
// site, so resolution fell to DuckDuckGo, DuckDuckGo challenged the
// search, and Biz dead-ended with "give me a simpler goal" instead
// of navigating directly. One resolver for every lane (intent
// parsing, agent task, plain browse): known names and editions
// resolve directly, unknown names get verified direct-domain
// candidates, and search is only one road among several.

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
  'jumia nigeria': 'https://www.jumia.com.ng/',
  'jumia ng': 'https://www.jumia.com.ng/',
  konga: 'https://www.konga.com/',
  'konga nigeria': 'https://www.konga.com/',
  'konga ng': 'https://www.konga.com/',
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
  guardian: 'https://www.theguardian.com/',
  'the guardian': 'https://www.theguardian.com/',
  'guardian international': 'https://www.theguardian.com/international',
  'the guardian international': 'https://www.theguardian.com/international',
  'nigerian guardian': 'https://guardian.ng/',
  'guardian nigeria': 'https://guardian.ng/',
  'bbc news': 'https://www.bbc.com/news',
  reuters: 'https://www.reuters.com/',
  'associated press': 'https://apnews.com/',
  'ap news': 'https://apnews.com/',
  'sky news': 'https://news.sky.com/',
  independent: 'https://www.independent.co.uk/',
  'the independent': 'https://www.independent.co.uk/',
  telegraph: 'https://www.telegraph.co.uk/',
  'the telegraph': 'https://www.telegraph.co.uk/',
  'new york times': 'https://www.nytimes.com/',
  nytimes: 'https://www.nytimes.com/',
  'washington post': 'https://www.washingtonpost.com/',
  bloomberg: 'https://www.bloomberg.com/',
  forbes: 'https://www.forbes.com/',
  techcrunch: 'https://techcrunch.com/',
  'the verge': 'https://www.theverge.com/',
  wired: 'https://www.wired.com/',
  'ars technica': 'https://arstechnica.com/',
  'daily trust': 'https://dailytrust.com/',
  premiumtimes: 'https://www.premiumtimesng.com/',
  'premium times': 'https://www.premiumtimesng.com/',
  channelstv: 'https://www.channelstv.com/',
  'channels tv': 'https://www.channelstv.com/',
}))


const EDITION_SUFFIXES = new Set([
  'international', 'us', 'usa', 'uk', 'world', 'news', 'sport', 'sports',
  'business', 'technology', 'politics', 'culture', 'opinion', 'live',
])
const NAME_FILLER = new Set([
  'the', 'official', 'website', 'site', 'homepage', 'home', 'page',
  'online', 'edition', 'international', 'us', 'usa', 'uk',
])

export function normalizeSiteName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/https?:\/\//g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function siteNameTokens(value) {
  return normalizeSiteName(value).split(' ')
    .filter((token) => token && !NAME_FILLER.has(token))
}

/**
 * Resolve a site NAME (not a domain) to its canonical URL, including
 * edition/section suffixes: "Guardian international" ->
 * theguardian.com/international, "BBC news" -> bbc.com/news.
 * Returns null for genuinely unknown names.
 */
export function resolveKnownSiteUrl(topic) {
  const name = normalizeSiteName(topic)
  if (!name) return null
  if (KNOWN_SITES.has(name)) return KNOWN_SITES.get(name)
  const withoutThe = name.replace(/^the\s+/, '')
  if (KNOWN_SITES.has(withoutThe)) return KNOWN_SITES.get(withoutThe)
  if (KNOWN_SITES.has(`the ${name}`)) return KNOWN_SITES.get(`the ${name}`)
  const words = name.split(' ')
  // Longest known prefix + edition/section suffix path.
  for (let length = words.length - 1; length >= 1; length -= 1) {
    const prefix = words.slice(0, length).join(' ')
    const suffix = words.slice(length)
    if (!suffix.every((word) => EDITION_SUFFIXES.has(word))) continue
    const base = KNOWN_SITES.get(prefix) || KNOWN_SITES.get(prefix.replace(/^the\s+/, '')) ||
      KNOWN_SITES.get(`the ${prefix}`)
    if (!base) continue
    const url = new URL(base)
    if (url.pathname !== '/') return url.href
    url.pathname = `/${suffix.join('/')}`
    return url.href
  }
  return null
}

/**
 * Direct-navigation candidates for an unknown site name, most likely
 * first. Callers MUST verify a candidate actually is the named site
 * (pageMatchesSiteName) before operating on it — a guessed domain
 * that loads is not proof it is the right site.
 */
export function candidateDirectUrls(topic) {
  const tokens = siteNameTokens(topic)
  if (!tokens.length || tokens.join('').length < 3) return []
  const joined = tokens.join('')
  const hyphen = tokens.join('-')
  const withThe = `the${joined}`
  const hosts = [
    `www.${joined}.com`,
    `${joined}.com`,
    ...(tokens.length > 1 ? [`www.${hyphen}.com`, `www.${withThe}.com`] : [`www.${withThe}.com`]),
    `www.${joined}.co.uk`,
    `www.${joined}.org`,
    `www.${joined}.ng`,
  ]
  const edition = normalizeSiteName(topic).split(' ')
    .filter((word) => EDITION_SUFFIXES.has(word) && word !== 'news')
  const urls = []
  for (const host of [...new Set(hosts)]) {
    urls.push(`https://${host}/`)
    if (edition.length && urls.length <= 2) urls.push(`https://${host}/${edition.join('/')}`)
  }
  return [...new Set(urls)].slice(0, 8)
}

/**
 * Does a loaded page actually belong to the named site? Host label or
 * title/text must carry the site's distinctive tokens. Parked/for-sale
 * pages never match.
 */
export function pageMatchesSiteName(topic, { title = '', url = '', text = '' } = {}) {
  const tokens = siteNameTokens(topic)
  if (!tokens.length) return false
  const haystack = normalizeSiteName(`${title} ${String(text).slice(0, 4000)}`)
  if (/\b(?:domain (?:is )?for sale|buy this domain|parked domain|domain parking)\b/i.test(haystack)) return false
  let hostLabel = ''
  try {
    hostLabel = new URL(url).hostname.toLowerCase().replace(/^www\./, '').split('.')[0]
  } catch { /* no url */ }
  const joined = tokens.join('')
  if (hostLabel && (hostLabel === joined || hostLabel === `the${joined}` ||
      tokens.every((token) => hostLabel.includes(token)))) {
    // Host alone is not enough when the page says nothing about the
    // site (parked/blank); require a title or some matching text.
    return haystack.includes(tokens[0]) || cleanLength(text) > 200
  }
  return tokens.every((token) => new RegExp(`\\b${token}\\b`).test(haystack))
}

function cleanLength(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().length
}

const COUNTRY_SUFFIXES = new Set(['nigeria', 'ng', 'ghana', 'kenya', 'uk', 'usa', 'us'])
/** Canonical topic for a named site: country/edition aliases collapse
 * to the shop/site identity every lane keys on ("Jumia Nigeria" is
 * the jumia price topic, never an unknown site). */
export function canonicalSiteTopic(value) {
  const name = normalizeSiteName(value).replace(/^the\s+/, '')
  if (!name) return ''
  if (KNOWN_SITES.has(name) && !name.includes(' ')) return name
  const words = name.split(' ')
  for (let length = words.length - 1; length >= 1; length -= 1) {
    const prefix = words.slice(0, length).join(' ')
    const suffix = words.slice(length)
    if ((KNOWN_SITES.has(prefix) || KNOWN_SITES.has(`the ${prefix}`)) &&
        suffix.every((word) => COUNTRY_SUFFIXES.has(word) || EDITION_SUFFIXES.has(word))) {
      return prefix
    }
  }
  return name
}

/**
 * Canonical-identity guard: bare "Guardian" is The Guardian
 * (theguardian.com). The Nigerian Guardian (guardian.ng) is a
 * different paper and is used ONLY when the user explicitly says
 * Nigerian Guardian / guardian.ng. A model/search-proposed
 * guardian.ng URL for a bare-Guardian request is rewritten.
 */
export function canonicalGuardianUrl(url, userWords = '') {
  const words = String(userWords || '').toLowerCase()
  const explicitNigerian = /guardian\.ng|nigerian guardian|guardian nigeria/.test(words)
  if (explicitNigerian) return url
  try {
    const parsed = new URL(url)
    if (/(^|\.)guardian\.ng$/i.test(parsed.hostname)) {
      return 'https://www.theguardian.com/'
    }
  } catch { /* not a URL */ }
  return url
}

export function mentionsBareGuardian(userWords = '') {
  const words = String(userWords || '').toLowerCase()
  return /\bguardian\b/.test(words) && !/guardian\.ng|nigerian guardian|guardian nigeria/.test(words)
}

/**
 * Exact URLs supplied by the user are host-owned ground truth.
 *
 * Regression (guest proof): "open https://en.wikipedia.org/wiki/
 * Quantum_computing …" and "open https://www.youtube.com/results?
 * search_query=mr+beast …" landed on the Wikipedia/YouTube homepages
 * with the requested terms missing. The deterministic intent parser
 * returned null for exact URLs, so semantic decomposition proposed
 * only a site name ("wikipedia"/"youtube"), resolveSite replaced it
 * with the known-site homepage, and the path/query the user actually
 * gave was silently dropped. Every lane therefore extracts exact
 * URLs here, once, and carries the full path + query + hash through
 * routing, decomposition validation, and navigation — a known-site
 * homepage is never a substitute for a user-supplied address.
 */
const BARE_DOMAIN_TLDS = new Set([
  'ai', 'app', 'blog', 'co', 'com', 'dev', 'edu', 'gov', 'info', 'io',
  'me', 'net', 'news', 'ng', 'org', 'shop', 'site', 'store', 'tech',
  'tv', 'uk', 'us', 'xyz',
])

function trimUrlCandidate(raw) {
  let candidate = String(raw || '').trim()
  // Sentence punctuation and markdown/link wrappers are not part of
  // the address; a balanced closing bracket inside the path is.
  for (;;) {
    const before = candidate
    candidate = candidate.replace(/[.,!?;:]+$/g, '')
    const last = candidate.at(-1)
    const pairs = { ')': '(', ']': '[', '}': '{', '>': '<' }
    if (pairs[last]) {
      const opens = candidate.split(pairs[last]).length - 1
      const closes = candidate.split(last).length - 1
      if (closes > opens) candidate = candidate.slice(0, -1)
    }
    if (candidate === before) return candidate
  }
}

export function exactUrlTopic(value) {
  let host = ''
  try { host = new URL(value).hostname.toLowerCase() } catch { return '' }
  // Exact known host first (mail.google.com is gmail, not google;
  // en.wikipedia.org is wikipedia, not a generic subdomain).
  for (const [name, knownUrl] of KNOWN_SITES) {
    try {
      if (new URL(knownUrl).hostname.toLowerCase() === host) {
        return canonicalSiteTopic(name)
      }
    } catch { /* known-site table is static */ }
  }
  const bareHost = host.replace(/^www\./, '')
  for (const [name, knownUrl] of KNOWN_SITES) {
    try {
      const knownHost = new URL(knownUrl).hostname.toLowerCase().replace(/^www\./, '')
      if (bareHost === knownHost || bareHost.endsWith(`.${knownHost}`)) {
        return canonicalSiteTopic(name)
      }
    } catch { /* known-site table is static */ }
  }
  // Language/regional subdomains of a known site (fr.wikipedia.org,
  // m.youtube.com): the registrable label is the site identity.
  const labels = bareHost.split('.')
  const registrable = labels.length >= 2 ? labels[labels.length - 2] : ''
  if (registrable && KNOWN_SITES.has(registrable) && !registrable.includes(' ')) {
    return registrable
  }
  return bareHost
}

const GITHUB_RESERVED_PATHS = new Set([
  'search', 'login', 'join', 'features', 'topics', 'explore',
  'marketplace', 'sponsors', 'enterprise', 'pricing', 'settings',
  'notifications', 'orgs', 'users', 'about', 'apps', 'collections',
  'events', 'pulls', 'issues', 'codespaces', 'dashboard', 'new',
  'organizations', 'account', 'readme',
])

/** Entity/query carried by an exact URL itself (search term, article
 * title, owner/repo, channel handle). Derived by the host from the
 * user's own address, so it is grounded by construction — a model
 * proposing "mr beast" for ?search_query=mr+beast is grounded even
 * though the words never appear separated in the message. */
export function exactUrlQuery(value, topic = exactUrlTopic(value)) {
  let url
  try { url = new URL(value) } catch { return '' }
  const param = (...names) => {
    for (const name of names) {
      const found = url.searchParams.get(name)
      if (found && found.trim()) return found.trim().slice(0, 200)
    }
    return ''
  }
  const segments = url.pathname.split('/').filter(Boolean)
    .map((segment) => {
      try { return decodeURIComponent(segment) } catch { return segment }
    })
  if (topic === 'youtube') {
    const search = param('search_query', 'q', 'query')
    if (search) return search
    const handle = segments.find((segment) => segment.startsWith('@'))
    return handle ? handle.slice(1) : ''
  }
  if (topic === 'wikipedia') {
    const search = param('search', 'q', 'query')
    if (search) return search
    const wikiIndex = segments.indexOf('wiki')
    const title = wikiIndex >= 0 ? segments[wikiIndex + 1] : ''
    return title && !title.includes(':') ? title.replace(/_/g, ' ') : ''
  }
  if (topic === 'github') {
    const search = param('q', 'query')
    if (search && segments[0] === 'search') return search
    if (segments.length >= 2 && !GITHUB_RESERVED_PATHS.has(segments[0].toLowerCase())) {
      return `${segments[0]}/${segments[1]}`
    }
    return ''
  }
  if (topic === 'mdn') {
    const globalIndex = segments.indexOf('Global_Objects')
    if (globalIndex >= 0 && segments[globalIndex + 1]) {
      const owner = segments[globalIndex + 1]
      const leaf = segments[globalIndex + 2]
      return leaf ? `${owner}.prototype.${leaf}` : owner
    }
    return param('q', 'query')
  }
  return param('q', 'query', 'search', 'search_query', 'keyword', 'keywords', 'p')
}

/**
 * Every exact public HTTPS address in the user's words, in order,
 * deduplicated, with full path/query/hash preserved. Explicit
 * https:// addresses always count; www./bare domains count when they
 * carry a path or query (a bare "muse.ai" mention is a site name
 * for the plain-open road, not an exact-page instruction, and dotted
 * code like Array.prototype.map is never a domain).
 */
export function extractExactUrls(message) {
  const text = String(message || '')
  const found = []
  const seen = new Set()
  const add = (rawCandidate, index, { bare = false } = {}) => {
    const candidate = trimUrlCandidate(rawCandidate)
    if (!candidate) return
    let url
    try {
      url = new URL(/^https:\/\//i.test(candidate) ? candidate : `https://${candidate}`)
    } catch { return }
    if (url.protocol !== 'https:' || !url.hostname.includes('.')) return
    if (bare) {
      const tld = url.hostname.split('.').at(-1)?.toLowerCase()
      const hasPathOrQuery = (url.pathname && url.pathname !== '/') || url.search || url.hash
      if (!BARE_DOMAIN_TLDS.has(tld) || !hasPathOrQuery) return
    }
    const href = url.href
    if (seen.has(href)) return
    seen.add(href)
    const topic = exactUrlTopic(href)
    found.push({
      url: href,
      hostname: url.hostname.toLowerCase(),
      topic,
      query: exactUrlQuery(href, topic),
      index,
      raw: candidate,
    })
  }
  for (const match of text.matchAll(/https:\/\/[^\s<>"'`]+/gi)) {
    add(match[0], match.index)
  }
  // www./bare domain with a path or query, not already inside an
  // explicit https:// match and not an email address.
  const barePattern = /(?<![\w@./-])((?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[^\s<>"'`]*)?(?:\?[^\s<>"'`]*)?(?:#[^\s<>"'`]*)?)/gi
  for (const match of text.matchAll(barePattern)) {
    const candidate = match[1]
    const insideExplicit = found.some((item) =>
      match.index >= item.index && match.index < item.index + item.raw.length)
    if (insideExplicit) continue
    // A www. address counts even at the root; a bare domain needs a
    // path/query so site-name mentions keep their existing road.
    if (/^www\./i.test(candidate)) add(candidate, match.index)
    else add(candidate, match.index, { bare: true })
  }
  return found.sort((a, b) => a.index - b.index)
}
