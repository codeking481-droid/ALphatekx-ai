const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'for', 'from', 'i', 'make', 'me', 'my', 'of', 'please',
  'the', 'to', 'use', 'want', 'with', 'do', 'can', 'could', 'would', 'it', 'this', 'that',
])

const ACTION_VERBS = new Set([
  'create', 'generate', 'make', 'build', 'find', 'check', 'send', 'write',
  'get', 'read', 'list', 'delete', 'update', 'search', 'fetch', 'post',
  'publish', 'upload', 'download', 'edit', 'remove', 'add', 'open', 'run',
])

const VERB_SYNONYMS = {
  create: ['create', 'generate', 'make', 'build', 'produce', 'compose'],
  generate: ['create', 'generate', 'make', 'build', 'produce', 'compose'],
  make: ['create', 'generate', 'make', 'build', 'produce'],
  build: ['create', 'generate', 'make', 'build'],
  send: ['send', 'deliver'],
  read: ['read', 'get', 'fetch', 'retrieve'],
  get: ['get', 'read', 'fetch', 'retrieve'],
  find: ['find', 'search', 'lookup'],
  search: ['search', 'find', 'lookup'],
  delete: ['delete', 'remove'],
  remove: ['remove', 'delete'],
  post: ['post', 'publish'],
  publish: ['publish', 'post'],
}

const MEDIA_INTENTS = [
  { key: 'music', pattern: /\b(?:music|song|soundtrack|audio track)\b/i, terms: /\b(?:music|song|audio|soundtrack|track)\b/i },
  { key: 'video', pattern: /\b(?:video|film|movie|mp4|clip)\b/i, terms: /\b(?:video|film|movie|mp4|clip)\b/i },
]

export function matchToolsByIntent(message, tools = []) {
  const text = String(message || '').toLowerCase()
  const terms = expandTerms(tokenize(text).filter((term) => !STOP_WORDS.has(term)))
  if (!terms.length) return { matches: [], ambiguous: false, scores: [] }

  const scores = tools.filter((tool) => tool.connector === 'mcp').map((tool) => {
    const name = tokenize(`${tool.name || ''} ${tool.id || ''} ${tool.mcpToolName || ''}`)
    const server = tokenize(tool.mcpServerName || '')
    const description = tokenize(tool.description || '')
    let score = 0
    let objectScore = 0
    const evidence = []
    for (const term of terms) {
      // Action verbs distinguish send vs read / create vs list, but a
      // verb alone must never select a tool: they weigh less and the
      // filter below requires a real object/server/description match.
      const verb = ACTION_VERBS.has(term)
      const synonyms = verb ? (VERB_SYNONYMS[term] || [term]) : [term]
      if (synonyms.some((word) => name.includes(word))) { const w = verb ? 3 : 5; score += w; if (!verb) objectScore += w; evidence.push(`name:${term}`) }
      else if (server.includes(term)) { score += 4; objectScore += 4; evidence.push(`server:${term}`) }
      else if (synonyms.some((word) => description.includes(word))) { const w = verb ? 1 : 2; score += w; if (!verb) objectScore += w; evidence.push(`description:${term}`) }
    }
    for (const intent of MEDIA_INTENTS) {
      if (!intent.pattern.test(text)) continue
      const source = `${tool.mcpServerName || ''} ${tool.name || ''} ${tool.id || ''} ${tool.description || ''}`
      if (intent.terms.test(source)) {
        score += 8
        evidence.push(`media:${intent.key}`)
      }
    }
    // Learned success is a tie-breaker only: it must never make an
    // unrelated tool match a request with zero lexical evidence.
    const learnedSuccesses = Math.min(4, Math.max(0, Number(tool.learnedSuccesses) || 0))
    if (learnedSuccesses && objectScore > 0) {
      score += learnedSuccesses * 1.5
      evidence.push(`learned-success:${learnedSuccesses}`)
    }
    return { tool, score, objectScore, evidence: [...new Set(evidence)] }
  }).filter((item) => item.score >= 4 && item.objectScore > 0)
    .sort((left, right) => right.score - left.score || left.tool.id.localeCompare(right.tool.id))

  if (!scores.length) return { matches: [], ambiguous: false, scores }

  const multipleMediaRequested = /\b(?:music|song)\b[\s\S]{0,40}\b(?:and|plus|\+)\b[\s\S]{0,40}\b(?:video|film|clip)\b/i.test(text) ||
    /\b(?:video|film|clip)\b[\s\S]{0,40}\b(?:and|plus|\+)\b[\s\S]{0,40}\b(?:music|song)\b/i.test(text)
  if (multipleMediaRequested) {
    const selected = MEDIA_INTENTS.map((intent) => scores.find((item) => item.evidence.includes(`media:${intent.key}`)))
      .filter(Boolean)
    if (selected.length > 1) return { matches: selected.map((item) => item.tool), ambiguous: false, scores }
  }

  const highest = scores[0].score
  const matches = scores.filter((item) => item.score === highest)
  return {
    matches: matches.map((item) => item.tool),
    ambiguous: matches.length > 1,
    scores,
  }
}

export function matchMediaToolsByIntent(mediaType, tools = []) {
  const music = mediaType === 'music'
  const mediaPattern = music
    ? /music|audio|song|soundtrack|track/i
    : /video|film|movie|clip|mp4/i
  const actionPattern = /generate|create|make|compose|produce|record|render|build/i
  const excludedMusicPattern = /isolate|speech|transcri|separate|stem|voice/i
  const scores = tools.filter((tool) => tool.connector === 'mcp').map((tool) => {
    const toolName = String(tool.mcpToolName || tool.name || tool.id || '')
    const serverName = String(tool.mcpServerName || '')
    const description = String(tool.description || '')
    const source = `${toolName} ${serverName} ${description}`
    const compactName = toolName.toLowerCase().replace(/_[a-f0-9]{8}$/i, '').replace(/[^a-z0-9]/g, '')
    if (!mediaPattern.test(source) || (music && excludedMusicPattern.test(toolName))) return null

    let score = 0
    const evidence = []
    if (music && /music|audio/i.test(serverName)) { score += 30; evidence.push('server:music-audio') }
    if (!music && /video|film/i.test(serverName)) { score += 30; evidence.push('server:video') }
    if (/music|audio|song|soundtrack|track/i.test(toolName)) { score += 24; evidence.push('tool:music-audio') }
    if (/video|film|movie|clip|mp4/i.test(toolName)) { score += 24; evidence.push('tool:video') }
    if (actionPattern.test(toolName) || actionPattern.test(compactName)) { score += 40; evidence.push('tool:generation-action') }
    if (mediaPattern.test(description)) { score += 8; evidence.push('description:media-type') }
    if (actionPattern.test(description)) { score += 6; evidence.push('description:generation-action') }
    if (/image|picture|photo/i.test(`${toolName} ${serverName}`)) { score -= 35; evidence.push('penalty:image-tool') }
    const learnedSuccesses = Math.min(4, Math.max(0, Number(tool.learnedSuccesses) || 0))
    if (learnedSuccesses) { score += learnedSuccesses * 1.5; evidence.push(`learned-success:${learnedSuccesses}`) }
    return { tool, score, evidence }
  }).filter(Boolean).sort((left, right) => right.score - left.score || left.tool.id.localeCompare(right.tool.id))

  const selected = scores[0]?.score > 0 ? scores[0] : null
  return {
    matches: selected ? [selected.tool] : [],
    ambiguous: false,
    scores,
  }
}

export function detectMediaIntent(message) {
  const text = String(message || '')
  if (/\b(?:script|storyboard|outline|lyrics|poem|narration|voice[\s-]?over)\b/i.test(text)) return null
  const asksForCreation = /\b(?:create|make|generate|produce|compose|record)\b/i.test(text) || /\bwrite\b[\s\S]{0,40}\b(?:song|music)\b/i.test(text) && /\b(?:generate|produce|record)\b/i.test(text)
  if (!asksForCreation) return null
  const hasMusic = MEDIA_INTENTS[0].pattern.test(text)
  const hasVideo = MEDIA_INTENTS[1].pattern.test(text)
  const requestsBoth = /\b(?:music|song)\b[\s\S]{0,40}\b(?:and|plus|\+)\b[\s\S]{0,40}\b(?:video|film|clip)\b/i.test(text) ||
    /\b(?:video|film|clip)\b[\s\S]{0,40}\b(?:and|plus|\+)\b[\s\S]{0,40}\b(?:music|song)\b/i.test(text)
  if (hasMusic && hasVideo && requestsBoth) return { types: ['music', 'video'] }
  if (hasVideo) return { types: ['video'] }
  if (hasMusic) return { types: ['music'] }
  return null
}

function tokenize(value) {
  return String(value || '').toLowerCase().match(/[a-z][a-z0-9]*/g) || []
}

function expandTerms(terms) {
  const expanded = new Set(terms)
  for (const term of terms) {
    if (term === 'videos') expanded.add('video')
    if (term === 'songs') expanded.add('song')
    if (term === 'tracks') expanded.add('track')
    if (term === 'repositories' || term === 'repository') expanded.add('repo')
    if (term === 'bugs') expanded.add('bug')
    if (term === 'issues') expanded.add('issue')
  }
  return [...expanded]
}
