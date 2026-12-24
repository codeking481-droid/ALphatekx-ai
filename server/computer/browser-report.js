// Universal requested-field ledger for browser tasks.
//
// Live failures (2026-12-18): fields asked in any phrasing — numbered
// lists, "report A, B and C", "what licence / how many forks", "one
// example with its output", "seller/availability if shown", "first
// five headlines each with URL" — were dropped because intent
// canonicalisation rebuilt a shorter goal and each deterministic road
// rendered only its favourite fields. The ledger is the fountain:
// every requested field is extracted once, carried in the goal, and
// completed from structured page evidence or honestly marked not
// shown / not verified. Nothing is invented, and a field already
// answered from evidence is never contradicted by a "not verified"
// addition.
const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim()
const norm = (v) => clean(v).toLowerCase()

// Current-edition selection from visible header candidates
// ({ edition, strong, marked, navLink }). Live Guardian DOM
// (2026-12-20 Oracle probe): the picker button shows the current
// edition as a bare label ("US" / "Int", data-testid
// dropdown-button, no "edition" word anywhere near it), while the
// same header carries bare section links "Europe"
// (/world/europe-news) and "Australia" (/australia-news). Treating
// every bare label as edition evidence made the read ambiguous and
// blank. Rules: a picker CONTROL (button/label/select/dropdown) or
// an explicit "X edition" label is strong evidence; bare navigation
// links/list items are never edition evidence; weak non-link labels
// count only when they agree on exactly one edition.
export function selectEditionFromCandidates(candidates = []) {
  const list = (candidates || []).filter((c) => c && c.edition)
  const markedStrong = list.find((c) => c.marked && c.strong)
  if (markedStrong) return markedStrong.edition
  const strongDistinct = [...new Set(list.filter((c) => c.strong).map((c) => c.edition))]
  if (strongDistinct.length === 1) return strongDistinct[0]
  if (strongDistinct.length > 1) return ''
  const weakDistinct = [...new Set(list.filter((c) => !c.navLink).map((c) => c.edition))]
  return weakDistinct.length === 1 ? weakDistinct[0] : ''
}

// Canonical fields: key, display label, and the phrasings that ask
// for it anywhere in the goal (not only after "report").
export const CANONICAL_FIELDS = [
  ['edition', 'Edition shown', /\bedition\b/i],
  ['banner', 'Banner/popup', /\b(?:banner|popup|pop-up|consent|cookie)\b/i],
  ['action', 'Action taken', /\b(?:action(?:s)? (?:you )?took|what you did|how you recovered|recovery action)\b/i],
  ['story', 'Top story', /\b(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article|news)\b/i],
  ['headline', 'Headline', /\b(?:headline|main heading|visible heading|page heading|heading)\b/i],
  ['standfirst', 'Standfirst', /\b(?:standfirst|deck|subheading)\b/i],
  ['byline', 'Byline', /\b(?:byline|author)\b/i],
  ['headlines', 'Headlines', /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:\w+\s+)?headlines?\b|\bheadlines\b/i],
  ['usability', 'Page usable', /\b(?:usable|usability|page (?:works|working|usable)|whether (?:the )?page (?:was|is) usable|can (?:i|you) use)\b/i],
  ['final_page', 'Final title/URL', /\b(?:final (?:page|title|url)|exact (?:page )?title|page title|urls? of the pages|pages you used|section url|url and (?:the )?title|title and (?:the )?url)\b/i],
  ['summary', 'One-sentence summary', /\b(?:one[- ]sentence\s+)?summary\b/i],
  ['story_url', 'Story URL', /\bstory\s+url\b/i],
  ['full_name', 'Repository full name', /\b(?:repository\s+)?full name\b|\bowner\s*\/\s*repo(?:sitory)?\b/i],
  ['description', 'Description', /\bdescription\b/i],
  ['primary_language', 'Primary language', /\b(?:primary|main)\s+language\b|\blanguage(?:\s+percentage)?\b/i],
  ['first_result', 'First repository in the results', /\bfirst\s+(?:structured\s+)?(?:repository|repo|result|matching\s+(?:repository|result))\b/i],
  ['stars', 'Star count', /\bstar(?:s| count)?\b/i],
  ['forks', 'Fork count', /\bforks?(?:\s+count)?\b/i],
  ['licence', 'Licence', /\b(?:licence|license)\b/i],
  ['last_commit', 'Last commit', /\b(?:last|latest|most recent|recent)\s+commit\b/i],
  ['explanation', 'Explanation', /\bexplanation\b|\bexplain\b[^.;]{0,60}\b(?:mdn|documentation|docs?)\b/i],
  ['syntax', 'Syntax', /\bsyntax\b/i],
  ['callback_parameters', 'Callback parameters', /\bcallbackFn\s+parameters?\b|\bparameters?\s+(?:of|for)\s+(?:the\s+)?callback\b|\bcallback\s+parameters?\b/i],
  ['parameter_meanings', 'Parameter meanings', /\bparameter meanings?\b|\bparameters?\b[^.;]{0,40}\bmeanings?\b|\bwhat\s+(?:callbackFn|thisArg|iterable)\b[^.;]{0,40}\bmean/i],
  ['thisarg', 'thisArg meaning', /\bthisArg\b/i],
  ['return_value', 'Return value', /\breturn value\b|\bwhat (?:it|the function|the method) returns?\b/i],
  ['example', 'Example', /\b(?:one\s+|an?\s+)?example\b/i],
  ['example_output', 'Example output', /\bexample\b[^.;]{0,60}\b(?:output|prints?|logs?|returns?)\b|\boutput\b[^.;]{0,40}\bexample\b|\bwith its output\b|\bwhat it (?:prints|logs|outputs)\b/i],
  ['listing_title', 'Listing title', /\b(?:exact\s+)?(?:listing|product)\s+title\b/i],
  ['price', 'Price', /\b(?:current\s+)?price\b|\bhow much\b/i],
  ['seller', 'Seller', /\bseller\b/i],
  ['availability', 'Availability', /\bavailability\b|\bin stock\b/i],
  ['verdict', 'Cheaper verdict', /\bwhich is cheaper\b|\bcheaper\b[^.;]{0,40}\bby how much\b/i],
  ['publication_time', 'Publication time', /\b(?:publication|published) time\b|\btime published\b|\bdate\s+time\b/i],
  ['article_section', 'Article section', /\barticle section\b|\bsection\/category\b|\bcategory\b|\btime\s+section\b|\bsection\s+summary\b/i],
  ['date', 'Date shown', /\b(?:date shown|date on the page|what date|publication date|published date|date\/time|exact date)\b|\bdate\b/i],
  ['url', 'URL', /\b(?:exact\s+)?(?:repository\s+|listing\s+|article\s+|page\s+|mdn\s+)?url\b|\burls?\b/i],
  ['first_sentence', 'Opening sentence', /\b(?:opening|first|lead)\s+sentence\b|\bquote the (?:opening|first)\b/i],
  ['subscriber_count', 'Subscriber count', /\bsubscriber count\b|\bhow many subscribers\b|\b(?:subscribers|subs)\b(?!\s+(?:banner|popup|button|prompt))/i],
  ['channel', 'Channel', /\bchannel name\b/i],
  ['video_titles', 'Video titles', /\b(?:latest|newest|recent)\s+(?:videos?|uploads?|video\s+titles?)\b|\bvideo\s+titles?\b|\bfirst\s+\w+\s+titles?\b/i],
]

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }
export function requestedCountBefore(goal, nounPattern) {
  const m = new RegExp(`\\b(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:\\w+\\s+)?${nounPattern}\\b`, 'i').exec(goal || '')
  if (!m) return null
  return /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1].toLowerCase()] || null
}

function canonicalKeyForLabel(label) {
  const text = clean(label)
  // Bare list labels ("the channel", "its latest videos", "subs")
  // are the same fields as their canonical phrasings — never a
  // duplicate generic field with its own "not shown" line.
  if (/^(?:the\s+|its\s+|his\s+|her\s+|their\s+)?channel(?:\s+name)?$/i.test(text)) return 'channel'
  if (/^(?:the\s+|its\s+|his\s+|her\s+|their\s+)?(?:latest|newest|recent)\s+(?:videos?|uploads?|titles?)$/i.test(text)) return 'video_titles'
  if (/^(?:subscriber count|subscribers?|subs)$/i.test(text)) return 'subscriber_count'
  if (/^video titles?$/i.test(text)) return 'video_titles'
  for (const [key, , pattern] of CANONICAL_FIELDS) {
    if (pattern.test(text)) return key
  }
  return null
}

export function requestedReportFields(goal) {
  // Internal evidence contracts appended by routing are instructions
  // to Biz, never user-requested report fields.
  const text = clean(goal)
    .replace(/;?\s*visible evidence only;?\s*never substitute\/invent another channel,? title,? count or fact\.?/gi, '')
    .replace(/;?\s*never substitute an unrelated repository\.?/gi, '')
    .replace(/;?\s*open the first structured result in page order;?/gi, '')
    .replace(/;?\s*visible evidence only;?\s*say explicitly if a field is not shown;?/gi, '')
    // Routing/source contracts, never user fields: "current fact
    // only, never answer from memory" became a fake field whose
    // "not verified" line contradicted a correct MrBeast answer.
    .replace(/;?\s*current fact only,?\s*never answer from memory\.?/gi, '')
    .replace(/;?\s*exact term inclusion only[^.;]*/gi, '')
  const fields = []
  const add = (key, label) => {
    if (!fields.some((f) => f.key === key)) fields.push({ key, label })
  }
  // Section field keeps its name ("World section").
  const section = /\b(?:click|open|go to|visit)\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})\s+section\b/.exec(text)?.[1]
    || /\bthen\s+(?:its\s+|the\s+)?([A-Z][A-Za-z&'-]{1,30})\s+section\b/.exec(text)?.[1]
    || /\bclick\s+(?:the\s+)?([A-Z][a-z]{2,20})\b/.exec(text)?.[1]
    || /\bopen\s+(?:the\s+)?([A-Z][A-Za-z&'-]{1,30})(?=\s*(?:,|\s+and\b|\s+then\b))/.exec(text)?.[1]
    || /\b([A-Z][A-Za-z&'-]{1,30})\s+section\b/.exec(text)?.[1]
    // Shorthand "dismiss banners World top story report … World URL":
    // label before the top-story phrase, or "<Label> URL" in report list.
    || /\b([A-Z][A-Za-z&'-]{1,30})\s+(?:top|first|main|latest|lead(?:ing)?)\s+(?:story|headline|article)\b/.exec(text)?.[1]
    || /\breport\b[^.;]*\b([A-Z][A-Za-z&'-]{1,30})\s+URL\b/.exec(text)?.[1]
  if (section && !/^(?:the|a|an|first|top|main|latest|result|channel|video|videos|home|page|link|button|popular|subscribe|guardian|bbc|github|mdn|youtube|wikipedia|jumia|konga|summary|headline|story|article|final|edition|banner|report)$/i.test(section)) {
    add('section', `${clean(section)} section`)
  }
  for (const [key, label, pattern] of CANONICAL_FIELDS) {
    if (!pattern.test(text)) continue
    // A bare "titles" mention is only a field when titles are the
    // deliverable, not in "titles only" web-search format contracts
    // or "page title" (already final_page).
    if (key === 'video_titles' && !/\b(?:video|uploads?|latest|newest|recent)\b/i.test(text)) continue
    if (key === 'url' && fields.some((f) => f.key === 'final_page' || f.key === 'story_url')) {
      // Still a distinct field when a repository/listing/article URL
      // is asked alongside a final page; keep it, rendering dedupes.
      if (!/\b(?:repository|listing|article|mdn)\s+url\b/i.test(text)) continue
    }
    if (key === 'example_output' && !fields.some((f) => f.key === 'example')) add('example', 'Example')
    add(key, label)
  }
  // Generic explicit lists, any phrasing: numbered "(1) A, (2) B",
  // "report A, B and C", "tell me A; B; C", "include A and B".
  const listSources = []
  const numbered = [...text.matchAll(/\(\d+\)\s*([^()]+?)(?=\s*\(\d+\)|\.\s+(?:Base|Do not|Then|If)\b|$)/g)]
    .map((m) => m[1])
  if (numbered.length >= 2) listSources.push(...numbered)
  const list = /\b(?:report|tell me|state|include|list|give me|show me)\b\s*(?:exactly\s*)?:?\s*(.+?)(?:\.\s+(?:Base|Do not|Then|If)\b|;?\s*$)/i.exec(text)?.[1]
  if (list) listSources.push(...list.split(/\s*,\s*|\s+and\s+|\s*;\s*/i))
  for (const part of listSources) {
    const label = clean(part)
      .replace(/^\(?\d+\)?[.)]?\s*/, '')
      .replace(/^(?:and\s+)?(?:tell me\s+)?(?:the|a|an|whether|if)\s+/i, '')
      .replace(/^and\s+/i, '')
      .replace(/\s+(?:as shown|as displayed|exactly|in page order|each with.*|if shown|if any|you opened|opened)$/i, '')
      .replace(/[.!?]+$/g, '')
    if (label.length < 3 || label.length > 60 || /[()]/.test(label)) continue
    if (/\b(?:do not|don't|never|no login|buy|submit|base every|live page)\b/i.test(label)) continue
    if (/bot check|captcha|take over|no price is guessed|visible evidence|count or fact|never substitute/i.test(label)) continue
    if (/^(?:only|what|how|where|when|why|exactly|in order|each|as displayed|as shown|say|tell|state|note|evidence|stop)\b/i.test(label)) continue
    // Scope/source constraints on a field are not fields themselves:
    // "from the Videos tab only", "not Shorts", "in Latest order",
    // "first 5 results" each became a "not shown / not verified"
    // caveat under an otherwise ordered, verified title list.
    if (/^(?:not|no|never|from|in|on|without|excluding|current fact|visible evidence)\b/i.test(label)) continue
    if (/\bonly$/i.test(label) || /\b(?:videos? tab|latest order|popular order|as (?:the )?source)\b/i.test(label)) continue
    if (/^(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:results?|videos?|titles?)\b/i.test(label) &&
        fields.some((f) => f.key === 'video_titles' || f.key === 'headlines')) continue
    const canonical = canonicalKeyForLabel(label)
    if (canonical) {
      // The list named a canonical field the goal scan may not have
      // fired on ("show me the channel and its latest videos"):
      // add it under its canonical label, never as a generic field.
      const cf = CANONICAL_FIELDS.find(([k]) => k === canonical)
      if (cf) add(cf[0], cf[1])
      continue
    }
    if (fields.some((f) => norm(f.label).includes(norm(label)) || norm(label).includes(norm(f.label)))) continue
    add(`field:${norm(label)}`, label[0].toUpperCase() + label.slice(1))
  }
  return fields
}

// Phrase carried into canonical step goals so no requested field is
// dropped when intent rebuilds the goal.
export function requestedFieldPhrase(goal) {
  const fields = requestedReportFields(goal)
  return fields.length ? fields.map((f) => f.label.toLowerCase()).join(', ') : ''
}

function evidenceLines({ history = [], steps = [], observation = {} }) {
  return [
    ...steps.map(clean),
    ...history.map((h) => clean(`${h.action || ''} ${h.label || ''} ${h.note || ''}`)),
    clean(observation.title), clean(observation.url),
    ...(observation.headings || []).map(clean),
    ...(observation.links || []).map((l) => clean(l.text || l.title)),
  ].filter(Boolean)
}

// Is a field already answered in the base text? Coverage is semantic
// per key: a verified answer must never be contradicted.
function fieldCovered(field, base) {
  const text = String(base || '')
  const canonical = canonicalKeyForLabel(field.label)
  if (canonical && canonical !== field.key) {
    return fieldCovered({ ...field, key: canonical }, base)
  }
  const low = norm(text)
  if (low.includes(norm(field.label))) return true
  switch (field.key) {
    case 'edition': return /edition(?: shown)?:\s*(?:international|uk|us|australia|europe)/i.test(text) || /\b(?:international|uk|us|australia|europe) edition\b/i.test(text)
    case 'banner': return /banner\/popup|no dismissal was needed|dismissed/i.test(text)
    case 'headline': return fieldCovered({ key: 'story', label: 'Top story' }, base) || /(?:headline|main heading|visible heading|page heading|heading):\s*\S/i.test(text)
    case 'standfirst': return /standfirst:\s*\S/i.test(text)
    case 'byline': return /(?:byline|author):\s*\S/i.test(text)
    case 'story': return /(?:top story(?: opened)?|first story|top headline|headline):\s*\S.{15,}/i.test(text) || /opened "[^"]{20,}"/i.test(text) || (/top story|headline/i.test(text) && /['"“][^'"”]{20,}['"”]/i.test(text))
    case 'final_page': case 'url': case 'story_url': return /https?:\/\//i.test(text)
    case 'headlines': return /headlines?:/i.test(text) && /^\s*1\.\s+\S/m.test(text) && /^\s*2\.\s+\S/m.test(text)
    case 'full_name': return /repository:\s*[\w.-]+\/[\w.-]+/i.test(text) || /full name:\s*[\w.-]+\/[\w.-]+/i.test(text)
    case 'description': return /description:\s*\S/i.test(text)
    case 'primary_language': return /(?:primary|main) language[^:\n]*:\s*\S|main language of the repository is/i.test(text)
    case 'first_result': return /first (?:structured )?(?:repository|result)[^:\n]*:\s*\S/i.test(text) || /selected from the first structured/i.test(text)
    case 'stars': return /stars?:\s*[\d]/i.test(text) || /star count:\s*[\d]/i.test(text)
    case 'forks': return /forks?:\s*[\d]/i.test(text) || /fork count:\s*[\d]/i.test(text)
    case 'licence': return /licen[cs]e:\s*\S/i.test(text)
    case 'last_commit': return /last commit:\s*\S/i.test(text)
    case 'syntax': return /syntax[^:\n]*:\s*\S+\(/i.test(text)
    case 'callback_parameters': return /callback parameters?:/i.test(text) || /\belement\b[^.\n]*\bindex\b[^.\n]*\barray\b/i.test(text)
    case 'explanation': return /explanation:\s*\S.{20,}/i.test(text)
    case 'parameter_meanings': return /\b(?:callbackFn|thisArg|iterable|[A-Za-z_$][\w$]*)\s*:\s*\S.{15,}/.test(text) && /parameter/i.test(text) || /\bcallbackFn\s*:/.test(text)
    case 'thisarg': return /\bthisArg\s*:/.test(text)
    case 'return_value': return /return value\s*:/i.test(text)
    case 'example': return /example:\s*\S/i.test(text)
    case 'example_output': return /output:\s*\S/i.test(text)
    case 'listing_title': return /listing title:\s*\S|first matching product title:\s*\S/i.test(text)
    case 'price': return /(?:₦|NGN|US\$|\$|£|€)\s?[\d,]+/.test(text) || /price:\s*\S/i.test(text)
    case 'seller': return /seller:\s*\S/i.test(text)
    case 'availability': return /availability:\s*\S/i.test(text)
    case 'verdict': return /verdict:/i.test(text)
    case 'publication_time': return /publication time:\s*\S/i.test(text)
    case 'article_section': return /article section:\s*\S/i.test(text)
    case 'date': return /date shown:\s*\S|date:\s*\S/i.test(text)
    case 'summary': return /summary:\s*\S/i.test(text)
    case 'usability': return /page usable:|no usability issues|usability issues|usable: yes|no banner blocked/i.test(text)
    case 'action': return /action taken:|dismissed|clicked|scrolled/i.test(text)
    case 'first_sentence': return /from the article|first sentence|opening sentence/i.test(text) && text.length > 80
    case 'subscriber_count': return /subscriber count:\s*[\d]/i.test(text) ||
      /\b(?:subscribers?|subs)\s*[:\-]\s*[\d]/i.test(text) ||
      /\d[\d.,]*\s*(?:[kmb]|million|billion|thousand)?\s+subscribers\b/i.test(text) ||
      /subscriber count (?:was|is) not (?:visible|shown|verified)/i.test(text)
    case 'channel': return /(?:^|\n)(?:page summary:\s*)?channel:\s*\S/i.test(text)
    case 'video_titles': return /most viewed video/i.test(text) ||
      (/latest videos:[^\n]*(?:could not be verified|not verified|not claimed)/i.test(text) && !/^\s*1\.\s+\S/m.test(text)) ||
      (/(?:latest|visible|newest|recent)\s+(?:videos?|uploads?)|video titles|youtube results|^\s*videos?\s*:/im.test(text) && /^\s*1\.\s+\S/m.test(text)) ||
      /\b(?:latest|newest|recent)\s+(?:videos?|uploads?)\s+(?:are|is|include)\s+\S/i.test(text)
    default: {
      // "article"/"page" generic field beside a quoted first
      // sentence + article URL is already covered — never append
      // "Article: not shown / not verified" under the quote.
      if (/opened.*(?:repository|repo).*page|repository page/i.test(clean(field.label)) &&
          /repository:\s*[\w.-]+\/[\w.-]+/i.test(text) && /https?:\/\//i.test(text)) return true
      if (/^(?:article|page|the article|the page)$/i.test(clean(field.label)) &&
          /first sentence|from the article|opening sentence/i.test(text) && /https?:\/\//i.test(text)) return true
      const words = norm(field.label).split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3 && !/^(?:exact|exactly|shown|visible|displayed|pages|used|first|matching)$/.test(w))
      if (!words.length) return false
      const hits = words.filter((w) => low.includes(w)).length
      return hits / words.length >= 0.6
    }
  }
}

export function completeBrowserReport({ goal, answer, history = [], steps = [], observation = {}, verified = true } = {}) {
  // Official UI-fact answers are already extractive and source-bound;
  // generic field-ledger additions would contradict verified lines.
  if (/^Open the official .+ help result and verify this current UI fact:/i.test(clean(goal))) {
    return String(answer || '').split('\n').map((line) => line.trim()).filter(Boolean).join('\n')
  }
  // Titles-only is a format contract: numbered organic titles and
  // nothing else — no heading, URL, snippet, or report additions.
  if (/\btitles?\s+only\b|\bonly\s+(?:the\s+)?titles?\b/i.test(goal || '')) {
    return String(answer || '').split('\n').map((line) => line.trim())
      .filter((line) => /^\d+\.\s+.+/.test(line)).join('\n')
  }
  let base = String(answer || '').split('\n').map((line) => line.trim()).filter(Boolean).join('\n')
  const rawFields = requestedReportFields(goal)
  const fields = []
  for (const field of rawFields) {
    const key = canonicalKeyForLabel(field.label) || field.key
    // A canonicalised field renders under its canonical label
    // ("Subscriber count", "Video titles"), never the raw list
    // phrasing ("its latest videos", "subs").
    const label = CANONICAL_FIELDS.find(([k]) => k === key)?.[1] || field.label
    if (!fields.some((f) => f.key === key)) fields.push({ ...field, key, label })
  }
  if (!fields.length) return base
  // Summary-label normalisation: evidence already in the answer
  // under a bare or alternate label gets its canonical label in
  // place, instead of a contradictory "not shown" addition below.
  if (fields.some((f) => f.key === 'subscriber_count')) {
    base = base.split('\n').map((line) => {
      const bare = /^(\d[\d.,]*\s*(?:[KMB]|million|billion|thousand)?)\s+subscribers\.?$/i.exec(line)
      if (bare) return `Subscriber count: ${bare[1].trim()} subscribers.`
      const alt = /^(?:subscribers?|subs)\s*[:\-]\s*(\d[\d.,]*\s*(?:[KMB]|million|billion|thousand)?)(?:\s+subscribers)?\.?$/i.exec(line)
      if (alt) return `Subscriber count: ${alt[1].trim()} subscribers.`
      return line
    }).join('\n')
  }
  if (fields.some((f) => f.key === 'video_titles') &&
      !/(?:latest|visible|newest|recent)\s+(?:videos?|uploads?)|video titles|^\s*videos?\s*:/im.test(base)) {
    const baseLines = base.split('\n')
    const firstTitle = baseLines.findIndex((line) => /^\s*1\.\s+\S/.test(line))
    if (firstTitle >= 0) {
      baseLines.splice(firstTitle, 0, 'Video titles:')
      base = baseLines.join('\n')
    }
  }
  const lines = evidenceLines({ history, steps, observation })
  const corpus = norm(`${base}\n${lines.join('\n')}\n${observation.text || ''}`)
  const structured = observation.structuredFields || observation.fields || {}
  const structuredValue = (field) => {
    const aliases = {
      headline: ['headline', 'story', 'h1'], // never 'title': metadata is not a visible heading
      story: ['story', 'headline', 'h1'],
      byline: ['byline', 'author'],
      date: ['date', 'dateText', 'published', 'publication_date'],
      publication_time: ['publication_time', 'publishedTime', 'published_time'],
      article_section: ['article_section', 'sectionName', 'section_name'],
      standfirst: ['standfirst', 'dek', 'subheading'],
      channel: ['channel', 'channel_name'],
      subscriber_count: ['subscriber_count', 'subscribers', 'subscriberCount'],
      video_titles: ['video_titles', 'latest_videos', 'titles'],
    }[field.key] || [field.key, norm(field.label).replace(/[^a-z0-9]+/g, '_')]
    for (const key of aliases) {
      if (structured[key] == null) continue
      const value = String(structured[key]).trim()
      if (value) return value.includes('\n')
        ? value.split('\n').map(clean).filter(Boolean).join('\n') : clean(value)
    }
    if (field.key === 'headline' && clean(observation.h1)) return clean(observation.h1)
    if (field.key === 'standfirst' && clean(observation.standfirst)) return clean(observation.standfirst)
    if (field.key === 'byline' && clean(observation.byline || observation.author)) return clean(observation.byline || observation.author)
    if (field.key === 'date' && clean(observation.dateText)) return clean(observation.dateText)
    return ''
  }
  // A field with live structured evidence must never keep a stale
  // "not shown / not verified" line from an earlier lane.
  let effectiveBase = base
  for (const field of fields) {
    const value = structuredValue(field)
    if (!value) continue
    const label = field.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    effectiveBase = effectiveBase.split('\n').filter((line) =>
      !(new RegExp(`^${label}:.*(?:not shown|not verified|not claimed)`, 'i').test(line) ||
        (field.key === 'headline' && /^(?:headline|top story):.*(?:not shown|not verified|not claimed)/i.test(line)))).join('\n')
  }
  // Verification contradiction fountain: a stale "X: not verified"
  // line must never survive beside verified evidence for X in the
  // same answer (headline + story link, channel + subs, titles).
  // Only the stale line is dropped; a genuinely missing field with
  // no covering evidence keeps its honest not-verified line.
  {
    const lines = effectiveBase.split('\n')
    effectiveBase = lines.filter((line, index) => {
      const m = /^([^:]{2,80}):.*(?:not shown|not verified|not claimed|could not be verified)/i.exec(line)
      if (!m) return true
      const label = clean(m[1]).replace(/^(?:and\s+)?(?:tell me\s+)?/i, '')
      const key = canonicalKeyForLabel(label) ||
        (/repository|repo/i.test(label) ? 'full_name' : /channel/i.test(label) ? 'channel' : /link|url/i.test(label) ? 'url' :
         /headline|story/i.test(label) ? 'story' : /title/i.test(label) ? 'video_titles' : null)
      if (!key) return true
      const rest = lines.filter((_, i) => i !== index).join('\n')
      if (fieldCovered({ key, label }, rest)) return false
      const value = structuredValue({ key, label })
      if (value && norm(rest).includes(norm(value))) return false
      // Headline/story/link: a claimed headline plus its story URL
      // in the same answer is verified evidence, whatever an older
      // lane appended.
      if (['story', 'headline', 'url', 'story_url', 'final_page'].includes(key) &&
          /https?:\/\//i.test(rest) &&
          /(?:top story|headline|top headline):\s*\S.{15,}/i.test(rest)) return false
      if (key === 'channel' && /(?:page summary:\s*)?channel:\s*\S/i.test(rest)) return false
      return true
    }).join('\n')
  }
  const verifiedActions = history.filter((h) => h.verified && h.action && h.action !== 'interstitial')
    .map((h) => clean(`${h.action}${h.label ? ` "${h.label}"` : ''}`))
  const dismiss = history.find((h) => h.verified && h.action === 'click' &&
    /reject|decline|close|dismiss|no thanks|not now/i.test(h.label || ''))
  const bannerSeen = /cookie|consent|popup|banner/i.test(lines.join(' ')) || Boolean(dismiss)
  const wall = /sign in to confirm|are you a human|captcha|verify you are|access denied|just a moment/i
    .test(`${observation.title || ''} ${String(observation.text || '').slice(0, 2000)}`)
  const usable = verified && !wall && observation.bannerPresent !== true &&
    observation.screenshotBinding?.bannerPresent !== true && clean(observation.text).length > 200 &&
    ((observation.headings || []).length > 0 || (observation.links || []).length > 3)
  const nonStory = /^(?:read more|continue reading|more on this story|related|most viewed|most popular|popular|trending|opinion|live updates?)\b/i
  const story = [observation.h1, ...(observation.headings || []),
    ...(observation.headlineLinks || []).filter((l) => !l.rail).map((l) => l.text),
    ...(observation.links || []).map((l) => l.text || l.title)]
    .map(clean).filter((t) => t.length >= 25 && t.length <= 220 && !nonStory.test(t) &&
      !/^(home|world|news|sport|business|sign in|menu|search|cookie|privacy)\b/i.test(t))[0]
  // Label present (or an honest caveat under that label) is what
  // completes a summary field. A value merely mentioned in prose
  // still needs its label line; it must never draw "not shown".
  const labelPresent = (field) => {
    if (field.key === 'subscriber_count') {
      return /subscriber count:\s*[\d]/i.test(effectiveBase) ||
        /subscriber count (?:was|is) not (?:visible|shown|verified)/i.test(effectiveBase)
    }
    if (field.key === 'channel') return /(?:^|\n)(?:page summary:\s*)?channel:\s*\S/i.test(effectiveBase)
    return fieldCovered(field, effectiveBase)
  }
  const additions = []
  for (const field of fields) {
    const value = structuredValue(field)
    if (labelPresent(field)) continue
    // Headline/story claims need their explicit label line: final
    // screenshot binding keys off it, so a value merely mentioned
    // in a Page:/prose line is not bound final-page evidence.
    if (value && norm(effectiveBase).includes(norm(value)) &&
        !['channel', 'subscriber_count', 'headline', 'story'].includes(field.key)) continue
    if (fieldCovered(field, effectiveBase) &&
        !['channel', 'subscriber_count', 'headline', 'story'].includes(field.key)) continue
    if (value != null && clean(value)) {
      additions.push(field.key === 'video_titles'
        ? `${field.label}:\n${value}` : `${field.label}: ${clean(value)}`)
      continue
    }
    if (field.key === 'subscriber_count') {
      const count = /(\d[\d.,]*\s*(?:[KMB]|million|billion|thousand)?)\s+subscribers\b/i.exec(effectiveBase)?.[1] ||
        /\b(?:subscribers?|subs)\s*[:\-]\s*(\d[\d.,]*\s*(?:[KMB]|million|billion|thousand)?)/i.exec(effectiveBase)?.[1]
      if (count) {
        additions.push(`Subscriber count: ${count.trim()} subscribers.`)
        continue
      }
    }
    if (field.key === 'banner') {
      if (dismiss) additions.push(`Banner/popup: appeared and Biz dismissed it by clicking "${dismiss.label}".`)
      else if (!bannerSeen && usable) additions.push('Banner/popup: none blocked the page; no dismissal was needed.')
      else additions.push('Banner/popup: recovery could not be verified from the final evidence.')
    } else if (field.key === 'action') {
      additions.push(verifiedActions.length
        ? `Action taken: ${verifiedActions.join('; ')}.`
        : 'Action taken: no verified action was recorded.')
    } else if (field.key === 'section') {
      const name = field.label.replace(/ section$/i, '')
      const reached = corpus.includes(norm(name)) &&
        (norm(observation.url).includes(norm(name).replace(/\s+/g, '-')) ||
         norm(observation.title).includes(norm(name)) ||
         verifiedActions.some((a) => norm(a).includes(norm(name))))
      additions.push(reached
        ? `${field.label}: reached — final page "${clean(observation.title)}" (${clean(observation.url)}).`
        : `${field.label}: reaching it could not be verified on the final page.`)
    } else if (field.key === 'story') {
      if (story && !norm(effectiveBase).includes(norm(story))) additions.push(`${field.label}: ${story}`)
      else if (!story) additions.push(`${field.label}: no story headline could be verified on the final page.`)
    } else if (field.key === 'usability') {
      additions.push(usable
        ? 'Page usable: yes — final page content, headings and links were readable live.'
        : 'Page usable: not fully — final page evidence was limited or blocked, so usability is not claimed.')
    } else if (field.key === 'headlines') {
      const count = requestedCountBefore(goal, 'headlines?') || 3
      const seen = new Set()
      const wantUrls = /\burls?\b/i.test(goal || '')
      const headlines = [...(observation.headlineLinks || []).filter((l) => !l.rail),
        ...(observation.links || []).map((l) => ({ text: l.text || l.title, href: l.href })),
        ...(observation.headings || []).map((text) => ({ text, href: '' }))]
        .map((h) => ({ text: clean(h.text), href: clean(h.href) }))
        .filter((h) => h.text.length >= 25 && h.text.length <= 220 && !nonStory.test(h.text) &&
          !/\/(?:live|opinion|commentisfree|most-viewed|related|more-on)(?:\/|$)/i.test(h.href) &&
          !seen.has(norm(h.text)) && seen.add(norm(h.text)))
        .slice(0, count)
      additions.push(headlines.length
        ? `Headlines:\n${headlines.map((h, i) => `${i + 1}. ${h.text}${wantUrls && h.href ? ` — ${h.href}` : ''}`).join('\n')}`
        : 'Headlines: no headlines could be verified on the final page.')
    } else if (field.key === 'summary') {
      // Own summary only: structured/own-source summary, else a
      // headline-grounded sentence. Meta/standfirst is never copied.
      const own = observation.summarySource === 'own' ? clean(observation.summary) : ''
      const headline = clean(observation.h1 || story || '')
      const summary = own || (headline
        ? `In short, the story focuses on ${headline.replace(/[.!?]+$/, '')[0].toLowerCase() + headline.replace(/[.!?]+$/, '').slice(1)}.`
        : '')
      additions.push(summary
        ? `One-sentence summary: ${summary}`
        : 'One-sentence summary: not verified from the final page evidence.')
    } else if (field.key === 'story_url' || field.key === 'url') {
      additions.push(observation.url
        ? `${field.label}: ${clean(observation.url)}`
        : `${field.label}: not verified from the final page evidence.`)
    } else if (field.key === 'final_page') {
      additions.push(`Final title/URL: ${clean(observation.title) || 'title unavailable'} (${clean(observation.url)}).`)
    } else if (field.key === 'date') {
      const dateText = clean(observation.dateText || '')
      additions.push(dateText
        ? `Date shown: ${dateText}`
        : 'Date shown: no explicit calendar date was verified on the final page.')
    } else {
      additions.push(`${field.label}: not shown / not verified from the final page evidence, so it is not claimed.`)
    }
  }
  // Internal lane/contract wording never belongs in a user report:
  // routing contracts, binding jargon and structured-card language
  // are Biz's machinery, not the answer.
  const scrubInternal = (value) => String(value || '')
    .replace(/[^.\n]*\b(?:daemon|Playwright)\b[^.\n]*\.\s*/gi, '')
    .replace(/\bPricing evidence from the opened page:\s*/gi, 'Page evidence: ')
    .replace(/;?\s*visible evidence only;?\s*never substitute\/invent another channel,? title,? count or fact\.?/gi, '')
    .replace(/;?\s*never substitute an unrelated repository\.?/gi, '')
    .replace(/\bScreenshot binding:\s*the retained frame could not be bound to ([^.\n]*), so this is partial\./gi,
      'Screenshot check: the final screenshot could not be checked against $1, so this is partial.')
    .replace(/\bScreenshot binding:/gi, 'Screenshot check:')
    .replace(/\bretained frame\b/gi, 'final screenshot')
    .replace(/\bstructured (?:video-card|channel|repository) (?:titles?|card)\b/gi, (m) => m.replace(/^structured\s+/i, '').replace(/video-card/i, 'video'))
    .replace(/\bfirst structured (repository|result|card)\b/gi, 'first $1')
    .replace(/\bselected from the first structured repository card and opened live\b/gi, 'opened live from the search results')
    .trim()
  return [scrubInternal(effectiveBase), ...additions.map(scrubInternal)].filter(Boolean).join('\n')
}
