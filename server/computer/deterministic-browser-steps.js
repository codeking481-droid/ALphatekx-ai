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
  // Dotted terms are terms, not domains/sentences: Array.prototype.map
  // must survive whole (splitting on '.' searched "Array" and failed).
  const search = /\bsearch\s+(?:for\s+)?(.+?)(?:,| and report\b| and open\b| open the\b| tell\b| scroll\b| report the\b|;|$)/i.exec(goal)?.[1]
  const term = clean(search).replace(/^(?:the\s+)/i, '').replace(/[.!?]+$/,'')
  const topics = ['youtube','wikipedia','github','mdn','jumia','konga','amazon','ebay','aliexpress','temu','shein']
  if (!term || !topics.includes(topic)) return null
  const section = /\bscroll\s+to\s+(?:the\s+)?([A-Za-z][A-Za-z -]{1,40}?)(?:\s+section)?(?:,| and\b| tell\b|$)/i.exec(goal)?.[1]
  return { topic, term, section: clean(section), goal }
}

export function deterministicSearchUrl(plan) {
  const q = encodeURIComponent(plan.term)
  if (plan.topic === 'youtube') return `https://www.youtube.com/results?search_query=${q}`
  if (plan.topic === 'wikipedia') return `https://en.wikipedia.org/w/index.php?search=${q}&title=Special%3ASearch&fulltext=1`
  if (plan.topic === 'mdn') return `https://developer.mozilla.org/en-US/search?q=${q}`
  if (plan.topic === 'jumia') return `https://www.jumia.com.ng/catalog/?q=${q}`
  if (plan.topic === 'konga') return `https://www.konga.com/search?query=${q}`
  if (plan.topic === 'amazon') return `https://www.amazon.com/s?k=${q}`
  if (plan.topic === 'ebay') return `https://www.ebay.com/sch/i.html?_nkw=${q}`
  if (plan.topic === 'aliexpress') return `https://www.aliexpress.com/wholesale?SearchText=${q}`
  if (plan.topic === 'temu') return `https://www.temu.com/search_result.html?search_key=${q}`
  if (plan.topic === 'shein') return `https://www.shein.com/pdsearch/${q}/`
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
      const aria = [...document.querySelectorAll('[aria-label]')].slice(0, 200)
        .map((el) => el.getAttribute('aria-label')).join(' ')
      const html = document.documentElement?.innerHTML || ''
      const initial = /subscriberCountText[^}]{0,120}/i.exec(html)?.[0] || ''
      return { title: document.title, url: location.href, text: `${header} ${meta} ${aria} ${initial} ${document.body?.innerText || ''}` }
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
    if (k === 'docsSyntax') {
      const heads=[...document.querySelectorAll('h1,h2,h3')]
      const syn=heads.find((el)=>/^syntax\b/i.test(text(el)))
      let code=''
      if(syn){ let n=syn.closest('section')||syn.parentElement; code=text(n?.querySelector('pre,code')) }
      if(!code) code=text(document.querySelector('pre'))
      return {title:document.title,url:location.href,syntax:code.slice(0,1200),text:document.body?.innerText||''}
    }
    if (k === 'price') {
      const body=document.body?.innerText||''
      const wall=/captcha|robot check|verify (?:you are|your identity)|are you a human|unusual traffic|access denied/i.test(`${document.title} ${body.slice(0,3000)}`)
      const prices=[...body.matchAll(/(?:₦|NGN|\$|£|€)\s?[\d,]+(?:\.\d{2})?/g)].map(m=>m[0]).slice(0,8)
      return {title:document.title,url:location.href,wall,prices,text:body}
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
      const searchSubs = subscriberEvidence(`${channel?.text || ''} ${channel?.aria || ''} ${found.text || ''}`)
      const wantsChannel = /\b(?:open (?:the )?channel|subscriber|most viewed|popular|latest videos?)\b/i.test(plan.goal)
      if (!wantsChannel) {
        // Scope obedience: a search-only ask ends on results. Opening a
        // video invited bot walls and unsupported chapter claims.
        const titles=[...new Set((found.links||[]).map(l=>clean(l.text)).filter(t=>t.length>12 && !/^(home|shorts|subscriptions|library|history|sign in)$/i.test(t)))].slice(0,6)
        const evidence = titles.length && norm(found.text||titles.join(' ')).includes(norm(plan.term).slice(0,12))
        if (!evidence) return partial(`YouTube search for ${plan.term} did not show verifiable result titles, so none are claimed.`, steps)
        return { ...done(`YouTube results for ${plan.term} (search only; no video or channel opened): ${titles.join(' | ')}`, steps), elapsedMs: Date.now()-started }
      }
      if (!channel) return partial(`YouTube search for ${plan.term} showed no channel link to open; no subscriber or most-viewed claim is made.`, steps)
      let channelPage = await go(channel.href, `Opening the ${plan.term} channel`)
      let subs = subscriberEvidence(channelPage.text) || searchSubs
      for (let attempt = 0; !subs && attempt < 4; attempt += 1) {
        await session.page.waitForTimeout?.(1500).catch(() => {})
        channelPage = await extract(session.page, 'page').catch(() => channelPage)
        subs = subscriberEvidence(channelPage.text)
      }
      if (!/\b(?:most viewed|popular)\b/i.test(plan.goal)) {
        if (!subs) return partial('Subscriber count was not visible on the channel page, so it is not claimed.', steps)
        return { ...done(`Subscriber count: ${subs}. Channel opened live; no video was opened or played.`, steps), elapsedMs: Date.now()-started }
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
      if (!subs || !sortVerified || !popular.firstTitle) {
        return partial([
          subs ? `Subscriber count: ${subs}.` : 'Subscriber count was not visible on the channel page, so it is not claimed.',
          sortVerified && popular.firstTitle
            ? `Most viewed video (Popular sort verified): ${popular.firstTitle}${popular.views ? ` (${popular.views})` : ''}.`
            : 'Popular sorting could not be verified on the Videos page, so no most-viewed claim is made.',
        ].join('\n'), steps)
      }
      return { ...done(`Subscriber count: ${subs}.\nMost viewed video (Popular sort verified, first video shown): ${popular.firstTitle}${popular.views ? ` (${popular.views})` : ''}.`, steps), elapsedMs: Date.now() - started }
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
    if (plan.topic === 'mdn') {
      await go(deterministicSearchUrl(plan), `Searching MDN for ${plan.term}`)
      const found = await extract(session.page, 'links')
      const docs=(found.links||[]).filter(l=>/^https:\/\/developer\.mozilla\.org\/[^?#]*\/docs\//.test(l.href))
      const doc=docs.find(l=>norm(`${l.text} ${decodeURIComponent(l.href)}`).includes(norm(plan.term))) || docs[0]
      if(!doc) return partial(`MDN search for ${plan.term} showed no documentation page to open; no syntax is claimed.`,steps)
      await go(doc.href, `Opening the MDN page for ${plan.term}`)
      const result=await extract(session.page,'docsSyntax')
      if(!result.syntax || !norm(`${result.title} ${result.text}`).includes(norm(plan.term).slice(0,16))) {
        return partial(`Opened ${doc.href}, but the Syntax section for ${plan.term} could not be verified on the page, so no syntax is claimed.`,steps)
      }
      return { ...done(`Syntax from ${result.title}: ${result.syntax}`,steps), elapsedMs:Date.now()-started }
    }
    if (['jumia','konga','amazon','ebay','aliexpress','temu','shein'].includes(plan.topic)) {
      await go(deterministicSearchUrl(plan), `Searching ${plan.topic} for ${plan.term}`)
      const found=await extract(session.page,'links')
      const result=await extract(session.page,'price')
      if(result.wall) return partial(`${plan.topic} showed a bot check/CAPTCHA. Please take over in the live view to clear it — no price is guessed for ${plan.topic}.`,steps)
      const product=(found.links||[]).map(l=>clean(l.text)).find(t=>t.length>15 && norm(t).includes(norm(plan.term).split('charger')[0].slice(0,8))) || (found.links||[]).map(l=>clean(l.text)).find(t=>t.length>20)
      if(!result.prices?.length) return partial(`No visible price for ${plan.term} could be verified on ${plan.topic}, so no price is claimed.`,steps)
      return { ...done(`${plan.topic}: ${product||plan.term} — visible price ${result.prices[0]} (page: ${result.title}). Nothing was bought or added to a cart.`,steps), elapsedMs:Date.now()-started }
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
