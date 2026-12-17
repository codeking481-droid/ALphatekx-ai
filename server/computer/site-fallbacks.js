// Site fallback roads — the never-dead-end answer to blank / consent /
// bot-wall interstitials (owner lesson: YouTube opened with host matched
// but 0 readable chars and Biz had nowhere to go).
//
// Generalisation rule: this is NOT a YouTube keyword patch. Any site that
// serves an interstitial gets the same road ladder:
//   1. classify the wall (blank / consent / bot-wall / login-wall),
//   2. consent gets a reject-first dismissal in the browser lane,
//   3. a site-native public road where one exists (YouTube: oEmbed for a
//      watch URL, consent-cookie results fetch parsed from ytInitialData,
//      youtube-nocookie embed metadata),
//   4. a generic web-search road scoped to the site + query,
//   5. honest needs-user/takeover wording naming every road tried.
// Fallback results are labelled as fallback evidence, never as "the page
// was opened and verified" — no fake ready.
import { lookup } from 'node:dns/promises'
import { assertPublicHttpsUrl } from './egress-guard.js'

const MAX_FETCH_BYTES = 3_000_000
const FETCH_TIMEOUT_MS = 12_000

const BOT_WALL = /(unusual traffic|are you a robot|verify (?:that )?you(?:'re| are) (?:not a robot|human)|complete the captcha|checking your browser|just a moment|attention required|access denied|sign in to confirm you(?:'re| are) not a bot|our systems have detected)/i
const CONSENT_WALL = /(before you continue|consent\.youtube|we use cookies|accept all cookies|reject all|cookie consent|your privacy choices)/i
const LOGIN_WALL = /(sign in to continue|log ?in to continue|you must (?:sign|log) in|please (?:sign|log) in to (?:view|continue))/i

// Classify what the browser actually landed on. Returns null for a real
// content page. Walls with some text (bot/consent pages are not empty)
// must be caught too — length alone let them pass as "ready".
export function classifyInterstitial({ title, text, url } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  const t = String(title || '').trim().toLowerCase()
  let host = ''
  try { host = new URL(url).hostname.toLowerCase() } catch { /* ignore */ }
  if (host.startsWith('consent.')) return { kind: 'consent', host }
  // Wall phrase must be in the page text, or in the title with almost
  // no text — a stale interstitial title over real content (consent
  // just dismissed) is not a wall.
  const textHead = clean.slice(0, 2_000)
  const wallIn = (pattern) => pattern.test(textHead) || (pattern.test(t) && clean.length < 300)
  if (wallIn(BOT_WALL) && clean.length < 3_000) return { kind: 'bot-wall', host }
  if (wallIn(CONSENT_WALL) && clean.length < 3_000) return { kind: 'consent', host }
  if (wallIn(LOGIN_WALL) && clean.length < 1_500) return { kind: 'login-wall', host }
  if (clean.length < 10) {
    const genericTitle = !t || t === host || t === host.replace(/^www\./, '') ||
      /^[a-z0-9.-]+\.[a-z]{2,}$/.test(t) ||
      /^(just a moment|attention required|access denied|verify|consent|before you continue)/.test(t)
    if (genericTitle || clean.length === 0) return { kind: 'blank', host }
  }
  return null
}

export function isYouTubeHost(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '')
  return h === 'youtube.com' || h === 'youtube-nocookie.com' || h.endsWith('.youtube.com')
}

// The query a search URL is carrying, whatever the site calls the param.
export function extractSiteSearchQuery(url) {
  try {
    const parsed = new URL(url)
    for (const key of ['search_query', 'q', 'query', 'search', 'keyword', 'term']) {
      const value = parsed.searchParams.get(key)
      if (value && value.trim()) return value.trim().slice(0, 200)
    }
    // /results/<query>, /search/<query> path forms.
    const pathMatch = /\/(?:results|search)\/([^/?#]+)/i.exec(parsed.pathname)
    if (pathMatch) return decodeURIComponent(pathMatch[1]).replace(/\+/g, ' ').trim().slice(0, 200)
  } catch { /* ignore */ }
  return ''
}

export function youTubeVideoId(url) {
  try {
    const parsed = new URL(url)
    if (!isYouTubeHost(parsed.hostname) && parsed.hostname !== 'youtu.be') return ''
    const fromQuery = parsed.searchParams.get('v')
    if (fromQuery && /^[\w-]{6,20}$/.test(fromQuery)) return fromQuery
    const pathMatch = /\/(?:embed|shorts|live|v)\/([\w-]{6,20})/.exec(parsed.pathname) ||
      (parsed.hostname === 'youtu.be' ? /^\/([\w-]{6,20})/.exec(parsed.pathname) : null)
    return pathMatch ? pathMatch[1] : ''
  } catch {
    return ''
  }
}

function decodeJsonString(value) {
  try { return JSON.parse(`"${value}"`) } catch { return value }
}

// Parse video/channel cards out of a YouTube results page's embedded
// ytInitialData. Regex-chunked (the blob is multi-MB; a full JSON parse
// of the page is wasteful and brittle), deduped, capped.
export function parseYouTubeResultsHtml(html, limit = 10) {
  const source = String(html || '')
  const results = []
  const seen = new Set()
  const push = (item) => {
    if (!item.title || seen.has(item.url)) return
    seen.add(item.url)
    results.push(item)
  }
  for (const match of source.matchAll(/"videoRenderer":\{"videoId":"([\w-]{6,20})"[\s\S]{0,1200}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g)) {
    if (results.length >= limit) break
    const chunk = source.slice(match.index, match.index + 4_000)
    const channel = /"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] ||
      /"longBylineText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] || ''
    const views = /"viewCountText":\{"simpleText":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] || ''
    push({
      kind: 'video',
      title: decodeJsonString(match[2]).slice(0, 200),
      channel: decodeJsonString(channel).slice(0, 120),
      views: decodeJsonString(views).slice(0, 60),
      url: `https://www.youtube.com/watch?v=${match[1]}`,
      thumbnailUrl: `https://i.ytimg.com/vi/${match[1]}/hqdefault.jpg`,
    })
  }
  for (const match of source.matchAll(/"channelRenderer":\{"channelId":"([\w-]{10,40})"[\s\S]{0,800}?"title":\{"simpleText":"((?:[^"\\]|\\.)*)"/g)) {
    if (results.length >= limit) break
    const chunk = source.slice(match.index, match.index + 4_000)
    const subs = /"subscriberCountText":\{"simpleText":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] ||
      /"videoCountText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1] || ''
    const avatar = /yt3\.(?:ggpht|googleusercontent)\.com[^"\\]*/.exec(chunk)?.[0] || ''
    push({
      kind: 'channel',
      title: decodeJsonString(match[2]).slice(0, 200),
      channel: decodeJsonString(match[2]).slice(0, 120),
      views: decodeJsonString(subs).slice(0, 60),
      url: `https://www.youtube.com/channel/${match[1]}`,
      ...(avatar ? { thumbnailUrl: `https://${avatar}` } : {}),
    })
  }
  return results.slice(0, limit)
}

async function guardedFetchText(url, { fetchImpl, resolveHost, signal, headers = {} }) {
  let requestUrl = new URL(url)
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    await assertPublicHttpsUrl(requestUrl.href, resolveHost)
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const response = await fetchImpl(requestUrl.href, {
      headers: {
        accept: 'text/html,application/json',
        'accept-language': 'en-US,en;q=0.9',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        ...headers,
      },
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || redirects === 3) throw new Error(`fallback fetch redirected too many times (${response.status})`)
      requestUrl = new URL(location, requestUrl)
      continue
    }
    if (!response.ok) throw new Error(`fallback fetch returned HTTP ${response.status}`)
    const body = await response.text()
    if (body.length > MAX_FETCH_BYTES) throw new Error('fallback fetch response exceeded the size limit')
    return { body, finalUrl: requestUrl.href }
  }
  throw new Error('fallback fetch failed')
}

// YouTube-native roads, no API key: oEmbed (watch URL), then the
// consent-cookie results fetch. Returns null when neither yields real
// titles — the caller then tries generic search, then honest failure.
export async function fetchYouTubeFallback({
  url, query = '', fetchImpl = globalThis.fetch, resolveHost = lookup, signal,
} = {}) {
  if (typeof fetchImpl !== 'function') return null
  const videoId = youTubeVideoId(url)
  if (videoId) {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`
    try {
      const { body } = await guardedFetchText(oembedUrl, { fetchImpl, resolveHost, signal })
      const data = JSON.parse(body)
      if (data?.title) {
        return {
          road: 'youtube-oembed',
          title: `${data.title} - YouTube`,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          results: [{
            kind: 'video',
            title: String(data.title).slice(0, 200),
            channel: String(data.author_name || '').slice(0, 120),
            views: '',
            url: `https://www.youtube.com/watch?v=${videoId}`,
            ...(data.thumbnail_url ? { thumbnailUrl: String(data.thumbnail_url) } : {}),
          }],
        }
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      // oEmbed road failed; the results road below may still work.
    }
  }
  const searchQuery = query || extractSiteSearchQuery(url)
  if (!searchQuery) return null
  const resultsUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery)}&hl=en&gl=US`
  const { body } = await guardedFetchText(resultsUrl, {
    fetchImpl,
    resolveHost,
    signal,
    // Pre-answered consent (reject-all equivalent) so the fetch is not
    // bounced to consent.youtube.com; no account, no tracking identity.
    headers: { cookie: 'SOCS=CAI; CONSENT=PENDING+987' },
  })
  if (BOT_WALL.test(body.slice(0, 20_000)) && !body.includes('videoRenderer')) return null
  const results = parseYouTubeResultsHtml(body)
  if (!results.length) return null
  return {
    road: 'youtube-results-fetch',
    title: `${searchQuery} - YouTube`,
    url: resultsUrl,
    results,
  }
}

function formatResults(results) {
  return results.map((item, index) => {
    const bits = [item.channel && item.channel !== item.title ? `by ${item.channel}` : '',
      item.views || ''].filter(Boolean).join(' · ')
    const title = String(item.title || item.url).replace(/[\[\]]/g, '')
    return `${index + 1}. [${title}](${item.url})${bits ? ` — ${bits}` : ''}`
  }).join('\n')
}

// Orchestrator: given a classified wall, walk the road ladder and return
// labelled fallback evidence, or null with every road tried named.
export async function resolveInterstitialFallback({
  url, topic = '', wall, search = null, fetchImpl = globalThis.fetch,
  resolveHost = lookup, signal,
} = {}) {
  const tried = []
  let host = ''
  try { host = new URL(url).hostname.toLowerCase() } catch { /* ignore */ }
  const query = extractSiteSearchQuery(url) ||
    String(topic || '').replace(/^https?:\/\/\S+$/i, '').trim().slice(0, 200)
  const wallLabel = {
    blank: 'stayed blank (no readable content)',
    consent: 'stopped at a consent wall',
    'bot-wall': 'hit a bot-check wall',
    'login-wall': 'stopped at a sign-in wall',
  }[wall?.kind] || 'did not load readable content'

  if (isYouTubeHost(host)) {
    tried.push('YouTube public road (oEmbed / results fetch)')
    try {
      const yt = await fetchYouTubeFallback({ url, query, fetchImpl, resolveHost, signal })
      if (yt?.results?.length) {
        return {
          ...yt,
          tried,
          notice: `The YouTube page itself ${wallLabel} in Biz Browser, so Biz used YouTube's public ${yt.road === 'youtube-oembed' ? 'oEmbed' : 'results'} road instead. These titles are real, but the page was not verified live in the browser.`,
          text: formatResults(yt.results),
        }
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
    }
  }

  if (typeof search === 'function' && (query || host)) {
    tried.push(`web search scoped to ${host || 'the site'}`)
    try {
      const scoped = host && query ? `site:${host.replace(/^www\./, '')} ${query}` : (query || host)
      const searchResult = await search(scoped, { signal, resolveHost })
      const results = (searchResult?.results || [])
        .filter((item) => item?.url && item?.title)
        .slice(0, 8)
        .map((item) => ({
          kind: 'web',
          title: String(item.title).slice(0, 200),
          channel: '',
          views: String(item.snippet || '').slice(0, 160),
          url: String(item.url),
        }))
      if (results.length) {
        return {
          road: 'site-search',
          title: query ? `${query} — search results for ${host}` : `Search results for ${host}`,
          url,
          results,
          tried,
          notice: `The page itself ${wallLabel} in Biz Browser, so Biz searched the web for it instead. These are search results, not the verified live page.`,
          text: formatResults(results),
        }
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
    }
  }

  return { road: null, results: [], tried, wallLabel }
}

export function interstitialFailureMessage({ host, wall, tried = [] }) {
  const wallLabel = {
    blank: 'stayed blank (consent or bot-check interstitial, no readable content)',
    consent: 'stopped at a consent wall Biz could not dismiss by rejecting',
    'bot-wall': 'hit a bot-check wall',
    'login-wall': 'stopped at a sign-in wall',
  }[wall?.kind] || 'did not load readable content'
  const roads = tried.length ? ` Roads tried: ${tried.join('; ')}.` : ''
  return `Biz Browser opened ${host || 'the site'} but the page ${wallLabel}. Nothing was verified from it and Biz will not invent what is on it.${roads} Retry, take over in the live view to clear the wall, or open it in your own browser and tell Biz what you see.`
}
