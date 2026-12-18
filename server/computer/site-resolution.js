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
