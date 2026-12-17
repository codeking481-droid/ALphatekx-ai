// Deterministic multi-site browser steps.
//
// Guest passed the exact hard prompt while signed-in Biz looped and
// guessed URLs. The parity differences were signed-in-only saved
// recipes, a reused profile, and model-planner freedom. Multi-site
// read-only steps therefore run search-first deterministic roads in
// the same live Chrome for BOTH lanes: no recipe replay, no guessed
// owner/repo/channel URL, and no claim without page evidence.
const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
const norm = (v) => clean(v).toLowerCase().replace(/[^a-z0-9]+/g, '')

export function parseDeterministicStep(step) {
  const topic = clean(step?.topic).toLowerCase()
  const goal = clean(step?.goal)
  const search = /\bsearch\s+(?:for\s+)?([^,.;]+?)(?:,| and\b| open\b| tell\b| scroll\b|$)/i.exec(goal)?.[1]
  const term = clean(search).replace(/^(?:the\s+)/i, '')
  if (!term || !['youtube', 'wikipedia', 'github'].includes(topic)) return null
  const section = /\bscroll\s+to\s+(?:the\s+)?([A-Za-z][A-Za-z -]{1,40}?)(?:\s+section)?(?:,| and\b| tell\b|$)/i.exec(goal)?.[1]
  return { topic, term, section: clean(section), goal }
}

export function deterministicSearchUrl(plan) {
  const q = encodeURIComponent(plan.term)
  if (plan.topic === 'youtube') return `https://www.youtube.com/results?search_query=${q}`
  if (plan.topic === 'wikipedia') return `https://en.wikipedia.org/w/index.php?search=${q}&title=Special%3ASearch&fulltext=1`
  return `https://github.com/search?q=${q}&type=repositories`
}

// One evaluate callback, switched by kind, so unit tests can fake it.
async function extract(page, kind, arg = {}) {
  return page.evaluate(({ kind: k, arg: a }) => {
    const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim()
    const links = [...document.querySelectorAll('a[href]')].map((el) => ({
      href: el.href, text: text(el), aria: el.getAttribute('aria-label') || '',
    }))
    if (k === 'links') return { title: document.title, url: location.href, links, text: document.body?.innerText || '' }
    if (k === 'page') {
      const meta = document.querySelector('meta[name="description"], meta[property="og:description"]')?.content || ''
      const header = [...document.querySelectorAll('yt-page-header-renderer, #channel-header, ytd-channel-name, #subscriber-count')]
        .map((el) => text(el)).join(' ')
      return { title: document.title, url: location.href, text: `${header} ${meta} ${document.body?.innerText || ''}` }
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
          /([\d.,]+\s*[KMB]?\s+views)/i.exec(links.find((l) => l.href.includes('/watch'))?.aria || '')?.[1] || '',
        text: document.body?.innerText || '',
      }
    }
    if (k === 'clickPopular') {
      const chip = [...document.querySelectorAll('yt-chip-cloud-chip-renderer, button, [role="tab"]')]
        .find((el) => /^popular$/i.test(text(el)))
      if (chip) { chip.scrollIntoView({ block: 'center' }); chip.click() }
      return { clicked: Boolean(chip), url: location.href }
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
    if (k === 'githubLanguage') {
      const body = document.body?.innerText || ''
      const match = /Languages\s+([A-Za-z#+.]+)\s+([\d.]+%)/i.exec(body) ||
        /([A-Za-z#+.]+)\s+([\d.]+%)\s*(?:\n|$)/.exec(body)
      return {
        title: document.title, url: location.href,
        language: match?.[1] || '', percent: match?.[2] || '', text: body,
      }
    }
    return {}
  }, { kind, arg })
}

const partial = (answer, steps) => ({
  state: 'partial', verified: false, answer, steps, stepsTaken: steps.length, elapsedMs: 0,
})
const done = (answer, steps) => ({
  state: 'done', verified: true, answer, steps, stepsTaken: steps.length, elapsedMs: 0,
})

function subscriberEvidence(text) {
  return /(\d[\d.,]*\s*[KMB]?)\s+subscribers/i.exec(text || '')?.[0] ||
    (() => { const m = /@\S+\s*[•·]\s*(\d[\d.,]*\s*[KMB]?)\s*[•·]/i.exec(text || ''); return m ? `${m[1]} subscribers` : null })()
}

export async function runDeterministicStep({ step, session, onProgress = async () => {} }) {
  const plan = parseDeterministicStep(step)
  if (!plan || !session?.page || !session?.navigate) return null
  const started = Date.now()
  const steps = []
  const go = async (url, action) => {
    steps.push(action)
    await onProgress({ message: action, current_url: url, current_action: action, steps: [...steps] })
    await session.navigate(url)
    const page = await extract(session.page, 'page').catch(() => ({}))
    await onProgress({
      message: `Opened ${page.title || url}`, current_url: page.url || url,
      current_title: page.title || '', current_action: action, steps: [...steps],
    })
    return page
  }
  try {
    if (plan.topic === 'youtube') {
      await go(deterministicSearchUrl(plan), `Searching YouTube for ${plan.term}`)
      const found = await extract(session.page, 'links')
      const channels = (found.links || []).filter((l) =>
        /^https:\/\/www\.youtube\.com\/(@[^/?#]+|channel\/[^/?#]+)\/?$/.test(l.href))
      const channel = channels.find((l) => norm(`${l.text} ${l.href}`).includes(norm(plan.term))) || channels[0]
      if (!channel) return partial(`YouTube search for ${plan.term} showed no channel link to open; no subscriber or most-viewed claim is made.`, steps)
      let channelPage = await go(channel.href, `Opening the ${plan.term} channel`)
      let subs = subscriberEvidence(channelPage.text)
      for (let attempt = 0; !subs && attempt < 4; attempt += 1) {
        await session.page.waitForTimeout?.(1500).catch(() => {})
        channelPage = await extract(session.page, 'page').catch(() => channelPage)
        subs = subscriberEvidence(channelPage.text)
      }
      const base = new URL(channel.href).pathname.replace(/\/$/, '')
      const popularUrl = `https://www.youtube.com${base}/videos?view=0&sort=p&flow=grid`
      await go(popularUrl, 'Opening Videos sorted by Popular')
      await extract(session.page, 'clickPopular').catch(() => {})
      await session.page.waitForTimeout?.(2000).catch(() => {})
      let popular = await extract(session.page, 'youtubePopular')
      for (let attempt = 0; (!popular.firstTitle || !popular.views) && attempt < 3; attempt += 1) {
        await session.page.waitForTimeout?.(1500).catch(() => {})
        popular = await extract(session.page, 'youtubePopular')
      }
      if (!subs) subs = subscriberEvidence(popular.text)
      const sortVerified = popular.selected || /[?&]sort=p(?:&|$)/.test(popular.url || '')
      if (!subs || !sortVerified || !popular.firstTitle || !popular.views) {
        return partial([
          subs ? `Subscriber count: ${subs}.` : 'Subscriber count was not visible on the channel page, so it is not claimed.',
          sortVerified && popular.firstTitle
            ? `Most viewed video (Popular sort verified): ${popular.firstTitle}${popular.views ? ` (${popular.views})` : ''}.`
            : 'Popular sorting could not be verified on the Videos page, so no most-viewed claim is made.',
        ].join('\n'), steps)
      }
      return { ...done(`Subscriber count: ${subs}.\nMost viewed video (Popular sort verified, first video shown): ${popular.firstTitle} (${popular.views}).`, steps), elapsedMs: Date.now() - started }
    }
    if (plan.topic === 'wikipedia') {
      await go(deterministicSearchUrl(plan), `Searching Wikipedia for ${plan.term}`)
      const found = await extract(session.page, 'links')
      const articles = (found.links || []).filter((l) =>
        /^https:\/\/en\.wikipedia\.org\/wiki\/[^:?#]+$/.test(l.href))
      const article = articles.find((l) =>
        norm(decodeURIComponent(new URL(l.href).pathname.split('/').pop())) === norm(plan.term) ||
        norm(l.text) === norm(plan.term)) || articles[0]
      if (!article) return partial(`Wikipedia search for ${plan.term} showed no article link to open; no fact is claimed.`, steps)
      const section = plan.section || 'Economy'
      await go(`${article.href}#${encodeURIComponent(section.replace(/\s+/g, '_'))}`,
        `Opening ${plan.term} and scrolling to ${section}`)
      const result = await extract(session.page, 'wikiSection', { section })
      if (!result.heading || !result.fact || !/\/wiki\//.test(result.url || '')) {
        return partial(`The ${section} section fact could not be verified on the opened Wikipedia page, so no fact is claimed.`, steps)
      }
      return { ...done(`One fact from the ${section} section: ${result.fact}`, steps), elapsedMs: Date.now() - started }
    }
    // GitHub: search first, open the FIRST matching repository result.
    // Never guess github.com/<term> (that 404s for alphatekx-ai; the
    // real repo is codeking481-droid/ALphatekx-ai).
    await go(deterministicSearchUrl(plan), `Searching GitHub repositories for ${plan.term}`)
    const found = await extract(session.page, 'links')
    const repos = (found.links || []).filter((l) => {
      try {
        const u = new URL(l.href)
        const parts = u.pathname.split('/').filter(Boolean)
        return u.hostname === 'github.com' && parts.length === 2 &&
          !['search', 'login', 'join', 'features', 'topics', 'explore', 'marketplace', 'sponsors'].includes(parts[0])
      } catch { return false }
    })
    const repo = repos.find((l) => norm(new URL(l.href).pathname).includes(norm(plan.term))) || repos[0]
    if (!repo) return partial(`GitHub repository search for ${plan.term} showed no repository result to open; no language is claimed.`, steps)
    await go(repo.href, `Opening the first matching repository ${new URL(repo.href).pathname.slice(1)}`)
    const result = await extract(session.page, 'githubLanguage')
    if (!result.language || !result.percent) {
      return partial(`Opened ${repo.href}, but its main language percentage was not visible, so it is not claimed.`, steps)
    }
    return { ...done(`Repository: ${new URL(repo.href).pathname.slice(1)} (${repo.href}).\nThe main language of the repository is ${result.language} (${result.percent}).`, steps), elapsedMs: Date.now() - started }
  } catch (error) {
    return partial(`Deterministic ${plan.topic} step could not verify its evidence (${error.message}); no unsupported claim is made.`, steps)
  }
}
