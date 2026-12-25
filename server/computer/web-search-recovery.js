// Shared count-recovery rules for every web-search lane.
//
// A quoted/operator-heavy query can legitimately return one organic
// result on one engine while the user asked for five titles. That is
// not completion and it is not failure: broaden the query (quotes and
// restrictive operators removed), try other engines, and merge/dedupe
// until the requested count is met or every road is honestly partial.

import { hasExactDescriptor, stripExactDescriptor, stripInstructionClauses } from './query-clause.js'

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()
// Defence in depth for every search lane/provider: a polluted
// "the exact word alphatekx" query becomes quoted "alphatekx" before
// it reaches an engine or the relevance filter. Ordinary queries and
// already-quoted exact queries pass through unchanged.
export function normalizeWebSearchQuery(value) {
  const raw = clean(value)
  if (!hasExactDescriptor(raw)) return raw
  const term = stripInstructionClauses(stripExactDescriptor(raw, clean), clean)
    .replace(/^["“]|["”]$/g, '').trim()
  return term ? `"${term}"` : raw
}
const normTitle = (value) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '')

export function broadenWebSearchQueries(query) {
  const original = normalizeWebSearchQuery(query)
  if (!original) return []
  // Remove phrase quotes (double, smart, and paired single quotes)
  // while preserving apostrophes inside words such as "children's".
  const dequoted = clean(original
    .replace(/["“”«»]/g, ' ')
    .replace(/(^|[\s(])['‘]([^'’]+)['’](?=$|[\s),.;:!?])/g, '$1$2'))
  // Last broadening step: restrictive search operators often starve
  // smaller engines. Keep the subject words, drop the operators.
  const deoperated = clean(dequoted
    .replace(/\b(?:site|filetype|intitle|inurl|intext|ext|cache|related):\S+/gi, ' ')
    .replace(/(^|\s)-\S+/g, '$1')
    .replace(/(^|\s)\+(?=\S)/g, '$1')
    .replace(/\b(?:AND|OR)\b/g, ' ')
    .replace(/[()]/g, ' '))
  return [...new Set([original, dequoted, deoperated].filter(Boolean))]
}

export function canonicalWebResultUrl(value) {
  try {
    const url = new URL(value)
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref|ref_src|source)$/i.test(key)) {
        url.searchParams.delete(key)
      }
    }
    url.searchParams.sort()
    const path = url.pathname.replace(/\/+$/, '') || '/'
    return `${url.protocol}//${url.hostname}${path}${url.search}`
  } catch {
    return clean(value).toLowerCase()
  }
}

// Merge organic results from several engines/query variants. The same
// story found twice (same normalised title, or same canonical URL
// under a retitled card) counts once.
export function mergeWebSearchResults(existing = [], incoming = [], limit = 10, query = '') {
  const merged = []
  const seenTitles = new Set()
  const seenUrls = new Set()
  // Exact-order contract: the first engine's relevant results keep
  // their DOM/provider order. Recovery is append-only after them;
  // relevance is a gate, never a reranking/substitution pass.
  const candidates = query
    ? [
        ...filterWebSearchResults(existing, query, Math.max(limit * 3, limit)),
        ...filterWebSearchResults(incoming, query, Math.max(limit * 3, limit)),
      ]
    : [...existing, ...incoming]
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue
    const title = clean(item.title)
    const href = clean(item.href || item.url)
    if (!title || !href) continue
    const titleKey = normTitle(title)
    const urlKey = canonicalWebResultUrl(href)
    if ((titleKey && seenTitles.has(titleKey)) || (urlKey && seenUrls.has(urlKey))) continue
    if (titleKey) seenTitles.add(titleKey)
    if (urlKey) seenUrls.add(urlKey)
    merged.push(item)
    if (merged.length >= limit) break
  }
  return merged
}

// Output instructions are not subject terms. Every lane parses count
// and display format from the original request, then searches only
// the full noun phrase that remains.
export function parseWebSearchOutputRequest(value) {
  const text = clean(value)
  const words = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10 }
  const token = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)'
  const match = new RegExp(`\\b(?:first|top)\\s+${token}\\b`, 'i').exec(text) ||
    new RegExp(`\\b${token}\\s+(?:result\\s+)?(?:titles?|results?|urls?|links?)\\b`, 'i').exec(text) ||
    new RegExp(`\\b(?:give|list|show|report|return)\\s+(?:me\\s+)?(?:the\\s+)?(?:exact\\s+)?${token}\\b`, 'i').exec(text)
  const requestedCount = match
    ? Math.min(10, Math.max(1, Number(match[1]) || words[match[1].toLowerCase()] || 0)) || null
    : null
  const includeUrls = /\b(?:urls?|links?)\b/i.test(text)
  const includeSnippets = /\b(?:snippets?|descriptions?|summaries|summary|details?)\b/i.test(text) &&
    !/\b(?:no|without|not)\s+(?:snippets?|descriptions?|summaries|summary|details?)\b/i.test(text)
  return {
    requestedCount,
    includeUrls,
    includeSnippets,
    exactTitles: /\bexact(?:ly)?\b[^.]*\btitles?\b|\btitles?\b[^.]*\bexact(?:ly)?\b/i.test(text),
    titlesOnly: !includeUrls && !includeSnippets && /\btitles?\s+only\b|\bonly\s+(?:the\s+)?titles?\b/i.test(text),
  }
}

const STOP = new Set('a an the and or of for to in on at by with from about into over under is are was were be been being what which who whom whose when where why how best top first latest current new'.split(' '))
const SYNONYMS = {
  deep:['deep','submarine','underwater','undersea','oceanic'],
  sea:['sea','ocean','oceanic','submarine','underwater','undersea','marine'],
  ocean:['ocean','sea','oceanic','marine','submarine','underwater'],
  volcano:['volcano','volcanic','eruption','eruptive'],
  competitor:['competitor','alternative','rival'],
  price:['price','pricing','cost'],
  app:['app','application'],
  website:['website','site'],
  photo:['photo','photograph','image','picture'],
  image:['image','photo','photograph','picture'],
  child:['child','children','kid'],
  children:['children','child','kid'],
}
const stem = (word) => word.length > 4 && word.endsWith('ies') ? `${word.slice(0,-3)}y`
  : word.length > 4 && word.endsWith('oes') ? word.slice(0,-2)
  : word.length > 4 && /(?:ses|xes|zes|ches|shes)$/.test(word) ? word.slice(0,-2)
  : word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word) ? word.slice(0,-1) : word
const tokens = (value) => clean(value).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
  .split(/[^a-z0-9]+/).filter(Boolean).map(stem)
export function webSearchQueryTerms(query) {
  const subject = broadenWebSearchQueries(query).at(-1) || normalizeWebSearchQuery(query)
  return [...new Set(tokens(subject).filter((term) => term.length > 1 && !STOP.has(term)))]
}
function termVariants(term) {
  return new Set([term, ...(SYNONYMS[term] || []).map(stem)])
}
// Brand-like single terms: engines return near spellings (alphatekx ->
// AlphaTek/AlphaTech/AlphaTex). A long token sharing a 6+ char prefix
// or within edit distance 1 is the same brand family, not noise.
function nearBrandMatch(term, token) {
  if (term.length < 6 || token.length < 5) return false
  let prefix = 0
  while (prefix < Math.min(term.length, token.length) && term[prefix] === token[prefix]) prefix += 1
  if (prefix >= 6) return true
  if (Math.abs(term.length - token.length) > 1) return false
  let edits = 0; let i = 0; let j = 0
  while (i < term.length && j < token.length) {
    if (term[i] === token[j]) { i += 1; j += 1; continue }
    edits += 1; if (edits > 1) return false
    if (term.length > token.length) i += 1
    else if (token.length > term.length) j += 1
    else { i += 1; j += 1 }
  }
  return edits + (term.length - i) + (token.length - j) <= 1
}
export function scoreWebSearchResult(result, query) {
  const exactTerm = /^["“]([^"”]+)["”]$/.exec(normalizeWebSearchQuery(query))?.[1]
  if (exactTerm) {
    // Hyphenated/underscored forms are the same phrase: "Deep-sea
    // volcanoes" must satisfy the exact query "deep sea volcanoes",
    // especially on broadened recovery roads.
    const fold = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const needle = fold(exactTerm)
    const haystack = fold(`${result?.title || ''} ${result?.href || result?.url || ''} ${result?.snippet || result?.content || result?.description || ''}`)
    const included = ` ${haystack} `.includes(` ${needle} `)
    return { score: included ? 10 : 0, matched: included ? 1 : 0, terms: 1, relevant: included }
  }
  const terms = webSearchQueryTerms(query)
  if (!terms.length) return { score: 0, matched: 0, terms: 0, relevant: true }
  let urlText = clean(result?.href || result?.url)
  try { const u = new URL(urlText); urlText = `${u.hostname} ${decodeURIComponent(u.pathname)}` } catch {}
  const fields = [
    [new Set(tokens(result?.title)), 3],
    [new Set(tokens(urlText)), 2],
    [new Set(tokens(result?.snippet || result?.content || result?.description)), 1],
  ]
  let score = 0; let matched = 0
  const matchedTerms = terms.map((term) => {
    const variants = termVariants(term)
    let best = 0
    for (const [field, weight] of fields) if ([...variants].some((v) => field.has(v)) || (terms.length === 1 && [...field].some((token) => nearBrandMatch(term, token)))) best = Math.max(best, weight)
    if (best) matched += 1
    score += best
    return best > 0
  })
  const phrase = terms.join(' ')
  if (phrase && tokens(result?.title).join(' ').includes(phrase)) score += 6
  const required = terms.length === 1 ? 1 : terms.length === 2 ? 2 : Math.ceil(terms.length * 2 / 3)
  const generic = new Set(['ai','app','application','website','site','online','official','pricing','price','login'])
  const unmatched = terms.filter((term, i) => !matchedTerms[i])
  const brandWithGenericDescriptor = matched >= 1 && unmatched.length > 0 && unmatched.every((term) => generic.has(term))
  // Head noun is normally last: "deep sea fishing" must not satisfy
  // "deep sea volcanoes" merely by matching both modifiers.
  const relevant = brandWithGenericDescriptor || (matched >= required && matchedTerms.at(-1))
  return { score, matched, terms: terms.length, relevant }
}
export function filterWebSearchResults(results = [], query, limit = 10) {
  if (!webSearchQueryTerms(query).length) return [...results].slice(0, limit)
  // Preserve the engine's exact DOM/provider order among relevant
  // results. Score decides relevance only; it must not rerank the
  // first five or substitute a later, higher-scoring result.
  return results.filter((item) => scoreWebSearchResult(item, query).relevant).slice(0, limit)
}
