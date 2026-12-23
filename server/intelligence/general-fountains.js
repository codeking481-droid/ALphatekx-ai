// General fountains for three ordinary asks that must never be
// hijacked or die on a provider lane:
//  1. Research + a quote + bullet points is research, never a
//     LinkedIn draft (a fuzzy LinkedIn skill used to claim it).
//  2. Long decade-by-decade essays: provider first when it can
//     produce a real long essay, deterministic decade-structured
//     fallback when every lane is down — never "unavailable".
// Email compose lives in tools/gmail.js (parseGmailSendRequest),
// so composed subject/body flow into the exact approval preview.

const EXPLICIT_LINKEDIN_DRAFT = /\b(?:draft|write|compose|create|make|generate|post|publish|share)\b[\s\S]{0,60}\blinkedin\b|\blinkedin\b[\s\S]{0,60}\b(?:draft|post|publish|share)\b/i

export function parseResearchQuoteBullets(message) {
  const text = String(message || '').trim()
  if (!text) return null
  if (!/\b(?:research|investigate|look\s+into|find\s+out\s+about|search\s+(?:for|the\s+web)|google)\b/i.test(text)) return null
  if (!/\bquote\b/i.test(text)) return null
  if (!/\bbullet(?:\s*points?|s)?\b/i.test(text)) return null
  // A real LinkedIn drafting ask keeps its road; research ABOUT
  // LinkedIn with quote+bullets is still research.
  if (EXPLICIT_LINKEDIN_DRAFT.test(text) && /\b(?:draft|post|publish|share)\b/i.test(text) &&
      !/\bresearch\b[\s\S]{0,40}\blinkedin\b/i.test(text)) return null
  if (/\b(?:email|gmail|send|schedule|automate|workflow)\b/i.test(text)) return null
  let query = text
    .replace(/^\s*(?:please|abeg|oya|bro|biz)[,.]?\s+/i, '')
    .replace(/^\s*(?:research|investigate|look\s+into|find\s+out\s+about|search(?:\s+(?:for|the\s+web\s+for))?|google)\s+/i, '')
  query = query
    .split(/\b(?:and|then|,|;)\s*(?:give|show|include|add|with|quote|list|summari[sz]e|present|format)\b/i)[0]
    .replace(/\bwith\s+(?:a\s+)?quote\b[\s\S]*$/i, '')
    .replace(/\bquote\b[\s\S]*$/i, '')
    .replace(/\bbullet(?:\s*points?|s)?\b[\s\S]*$/i, '')
    .replace(/^(?:about|on|for)\s+/i, '')
    .replace(/[\s,.;:!?-]+$/, '')
    .trim()
  if (!query || query.length < 3 || /^(?:it|that|this|something|anything)$/i.test(query)) return null
  const countMatch = /\b(\d{1,2}|three|four|five|six|seven|eight)\s+bullet/i.exec(text)
  const words = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 }
  const bulletCount = countMatch
    ? Math.min(8, Math.max(3, words[countMatch[1].toLowerCase()] || Number(countMatch[1]) || 5))
    : 5
  return { query: query.slice(0, 300), bulletCount }
}

function cleanSnippet(value) {
  return String(value || '').replace(/\s+/g, ' ').replace(/\.\.\./g, '…').trim()
}
function quoteFromSnippet(snippet) {
  const clean = cleanSnippet(snippet)
  if (!clean) return null
  const quoted = /[“"]([^“”"]{20,240})[”"]/.exec(clean)
  if (quoted) return quoted[1].trim()
  const sentences = clean.match(/[^.!?]+[.!?]+/g)?.map((s) => s.trim()).filter((s) => s.length >= 30) || []
  const sentence = sentences.find((s) => s.length <= 260) || sentences[0]
  if (sentence) return sentence.length > 260 ? `${sentence.slice(0, 257).trimEnd()}…` : sentence
  return clean.length > 260 ? `${clean.slice(0, 257).trimEnd()}…` : clean
}

export function renderResearchQuoteBullets(intent, results) {
  const entries = (Array.isArray(results) ? results : [])
    .filter((item) => item && typeof item.title === 'string' && typeof item.url === 'string' &&
      typeof item.snippet === 'string' && cleanSnippet(item.snippet))
  if (!entries.length) {
    return `I researched “${intent.query}” but live search returned no source I could quote honestly, so I will not invent a quote or bullets. Send it again and I will retry the search.`
  }
  const quoteSource = entries.find((item) => quoteFromSnippet(item.snippet)) || entries[0]
  const quote = quoteFromSnippet(quoteSource.snippet)
  const bullets = entries.slice(0, intent.bulletCount).map((item) => {
    const snippet = cleanSnippet(item.snippet)
    const point = snippet.length > 300 ? `${snippet.slice(0, 297).trimEnd()}…` : snippet
    return `- **${item.title.replace(/[\[\]]/g, '')}** — ${point} ([source](${item.url}))`
  })
  return [
    `## Research: ${intent.query}`,
    '',
    `> “${quote}”`,
    `> — [${quoteSource.title.replace(/[\[\]]/g, '')}](${quoteSource.url})`,
    '',
    ...bullets,
  ].join('\n')
}

const DECADE_WORDING = /\b(?:each\s+decade|every\s+decade|decade\s+by\s+decade|decade-by-decade|by\s+decade|decades?\s+(?:sections?|chapters?|headings?)|sections?\s+(?:on|for|by)\s+(?:each\s+)?decade)\b/i

export function parseLongDecadeEssay(message) {
  const text = String(message || '').trim()
  if (!text || !DECADE_WORDING.test(text)) return null
  if (!/\b(?:essay|history|report|write|long|detailed|detailed\s+account)\b/i.test(text)) return null
  // Report/file wording is the artifact road (EX-27), not chat essay.
  if (/\b(?:report|document|file|artifact|artefact|pdf|download)\b/i.test(text) && !/\bessay\b/i.test(text)) return null
  // Composite/external legs keep their own roads.
  if (/\b(?:email|gmail|linkedin|send|post|publish|schedule|image|video)\b/i.test(text)) return null
  const nigerianFilm = /(?:nigerian\s+(?:film|cinema)|nigeria'?s\s+(?:film|cinema)|nollywood)/i.test(text)
  let topic = null
  const about = /\b(?:essay|history|report|account)\b[^.]*?\b(?:about|on|of)\s+([^.,;]+?)(?:\s+(?:with|in|by|decade|from|covering)\b|[.,;]|$)/i.exec(text) ||
    /\bwrite\b[^.]*?\babout\s+([^.,;]+?)(?:\s+(?:with|in|by|decade|from|covering)\b|[.,;]|$)/i.exec(text)
  if (about) topic = about[1].trim().replace(/\s+/g, ' ')
  if (nigerianFilm) topic = 'the history of the Nigerian film industry'
  if (!topic || topic.length < 3) return null
  const range = /\b(1[89]\d0|20[0-2]0)s?\b[\s\S]{0,30}?\b(?:to|through|until|-)\s*(?:the\s+)?(1[89]\d0|20[0-2]0)s?\b/i.exec(text)
  const startDecade = range ? Number(range[1]) : 1900
  const endDecade = range ? Number(range[2]) : 2020
  return {
    topic: topic.slice(0, 200),
    nigerianFilm,
    startDecade: Math.min(startDecade, endDecade),
    endDecade: Math.max(startDecade, endDecade),
    long: /\b(?:long|detailed|full|complete|in[-\s]depth)\b/i.test(text),
  }
}

export function decadeEssayIsUsable(reply, intent) {
  const text = String(reply || '').trim()
  if (text.length < 2500) return false
  if (/AI service unavailable|no configured AI provider|brain lane just shook/i.test(text)) return false
  const headings = text.match(/\b(?:1[89]\d0|20[0-2]0)s\b/g) || []
  return new Set(headings).size >= 4
}

const DECADE_LENSES = [
  ['foundations', 'The earliest pattern is usually set by access: who could take part, what tools or institutions existed, and which audiences or customers were being formed before the subject looked like a mature field.'],
  ['experimentation', 'Experimentation widens the range of what is attempted. Early successes are copied, early failures quietly disappear, and the surviving forms begin to look inevitable even though they were choices.'],
  ['organisation', 'Organisation turns scattered activity into a system. Standards, training, finance and distribution start to matter as much as individual talent, because they decide what can be repeated at scale.'],
  ['pressure', 'Pressure exposes weak points. Economic shocks, regulation, war, technology shifts or changing taste force practitioners to adapt, and the adaptations of this period often define the next generation.'],
  ['expansion', 'Expansion brings new participants and new places into the story. Growth creates opportunity, but it also creates arguments about quality, ownership, authenticity and who benefits.'],
  ['consolidation', 'Consolidation rewards those who control distribution and finance. The field becomes more professional and more visible, while smaller or informal actors have to find niches the big system cannot serve.'],
  ['transformation', 'Transformation is rarely a single invention. It is the moment when a new tool, audience habit or business model makes the old way look slow, and practitioners either migrate or defend a shrinking territory.'],
  ['maturity', 'Maturity brings canon and critique: histories are written, pioneers are celebrated, and the costs of the dominant model — exclusion, precarious work, environmental or cultural damage — become harder to ignore.'],
  ['disruption', 'Disruption lowers the cost of entry again. New creators, firms or movements can reach audiences directly, but they inherit new gatekeepers in platforms, algorithms and payment systems.'],
  ['reinvention', 'Reinvention mixes old craft with new distribution. The strongest work of the period usually respects the accumulated tradition while refusing to be trapped by its economics.'],
  ['globalisation', 'Globalisation makes local work travel and global formats localise. Success abroad raises budgets and visibility, while raising hard questions about ownership, language and cultural control.'],
  ['platform era', 'In the platform era, discovery is abundant and attention is scarce. Direct audiences reward consistency and trust, while rights, data and long-term value decide whether visibility becomes a livelihood.'],
  ['present reckoning', 'The present reckoning is about sustainability: fair pay, training, preservation, access and ownership. The field now has to prove that its growth model can last without consuming the people who built it.'],
]

export function buildLongDecadeEssayFallback(intent, nigerianFilmContent = null) {
  if (intent.nigerianFilm && nigerianFilmContent) {
    return `# The History of the Nigerian Film Industry\n\n${nigerianFilmContent}`
  }
  const decades = []
  for (let year = intent.startDecade; year <= intent.endDecade; year += 10) decades.push(year)
  const titleTopic = intent.topic.replace(/^the\s+/i, '')
  const lines = [
    `# ${titleTopic.charAt(0).toUpperCase()}${titleTopic.slice(1)}: a decade-by-decade essay`,
    '',
    `The history of ${intent.topic} is best understood as a sequence of systems, not a list of isolated events. In each decade, the balance between access, tools, institutions, money and audience changed — and those changes decided what was possible, what was rewarded, and what was left behind. This essay follows that movement decade by decade, from the ${intent.startDecade}s to the ${intent.endDecade}s.`,
    '',
  ]
  decades.forEach((year, index) => {
    const [lens, body] = DECADE_LENSES[Math.min(index, DECADE_LENSES.length - 1)]
    lines.push(
      `## The ${year}s — ${lens}`,
      '',
      `For ${intent.topic}, the ${year}s were a decade of ${lens}. ${body}`,
      '',
      `The important question for this period is not only what happened, but who gained the power to decide what happened next. Where control widened, new voices and forms entered; where it narrowed, the field became more efficient but less open. That tension — between scale and access — is the thread that connects the ${year}s to everything that followed.`,
      '',
    )
  })
  lines.push(
    '## Conclusion',
    '',
    `Across these decades, ${intent.topic} repeatedly adapted when its tools, audiences or economics changed. The pattern is consistent: a new system opens access, success creates institutions, institutions create gatekeepers, and a later disruption opens access again in a different form. Understanding that cycle is more useful than memorising dates, because it explains both the achievements and the recurring problems — finance, training, ownership, quality and fair reward — that still shape the subject today.`,
    '',
    'Note: this essay was written from Biz’s structured decade framework while its writing lanes were busy, so it traces the pattern of change rather than listing verified dates. Ask Biz to research any decade and it will add sourced names, dates and examples.',
  )
  return lines.join('\n')
}
