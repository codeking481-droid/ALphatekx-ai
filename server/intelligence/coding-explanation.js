// Evidence synthesis for read-only coding exploration.
//
// Owner failure 2026-12-18: Biz inspected the repo and cited real
// files, but answered with a search-result dump — tangential files,
// truncated snippets, no routing flow. Search hits are evidence, not
// an answer. This module ranks the hits, drops tangential files,
// classifies each key file's role in the flow, orders them as a
// pipeline, and renders an explanation grounded in path:line
// citations plus the imports/exports read from the key files.

const TANGENTIAL = [
  /(^|\/)(migrations?|fixtures?|__tests__|tests?|docs?|examples?|scripts?)\//i,
  /\.(sql|md|txt|json|ya?ml|lock)$/i,
  /\.test\.[a-z]+$/i,
  /(^|\/)(browser-recipes|browser-report|task-output-references|.*-report|.*-recipes)\.[a-z]+$/i,
]

// Flow stages, earliest first. A file's stage comes from its name and
// the evidence snippets, never from a hardcoded file list.
const STAGES = [
  { stage: 1, role: 'Entry / orchestration', pattern: /(orchestrator|chat-routing|server|index|app|main|controller)/i,
    describe: 'receives the request and decides which road it takes' },
  { stage: 2, role: 'Intent / routing decision', pattern: /(intent|router|routing|classifier|parse)/i,
    describe: 'recognises what kind of task this is and where it should go' },
  { stage: 3, role: 'Engine / planner', pattern: /(engine|planner|plan|execution|workflow|pipeline|decompos)/i,
    describe: 'turns the routed task into ordered steps' },
  { stage: 4, role: 'Tool / handler', pattern: /(^|\/)tools?\//i,
    describe: 'exposes the capability as a callable tool with approval/evidence rules' },
  { stage: 5, role: 'Runtime / worker', pattern: /(runtime|worker|computer|browser|agent-loop|steps|session)/i,
    describe: 'does the actual work at runtime' },
  { stage: 6, role: 'Presentation / streaming', pattern: /(stream|present|render|preview|ui|view)/i,
    describe: 'shows progress/results back to the user' },
  { stage: 7, role: 'Persistence', pattern: /(db|database|store|repository|model|schema)/i,
    describe: 'persists state for later steps' },
]

function queryStems(intent) {
  const stems = new Set()
  for (const q of intent?.queries || []) {
    for (const word of String(q.query || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (word.length >= 3) stems.add(word)
    }
  }
  return [...stems]
}

function classify(path, hits) {
  const base = path.split('/').pop() || path
  const text = `${path} ${hits.map((h) => h.snippet || '').join(' ')}`
  // Specific signals first: a tools/ file is a tool even when its name
  // contains the runtime topic; a stream file is presentation.
  if (/(^|\/)tools?\//i.test(path)) return STAGES[3]
  if (/(stream|present|render|preview)/i.test(base)) return STAGES[5]
  // Basename decides next (browser-intent is intent, not runtime).
  for (const s of STAGES) if (s.pattern.test(base)) return s
  for (const s of STAGES) if (s.pattern.test(text)) return s
  return { stage: 5, role: 'Implementation', describe: 'contains part of the implementation' }
}

export function rankCodingEvidence(outputs, intent, limit = 7) {
  const stems = queryStems(intent)
  const byFile = new Map()
  for (const output of outputs || []) {
    for (const hit of output?.results || []) {
      if (!hit?.path) continue
      if (!byFile.has(hit.path)) byFile.set(hit.path, [])
      const lines = byFile.get(hit.path)
      if (lines.length < 5 && !lines.some((l) => l.line === hit.line)) lines.push(hit)
    }
  }
  const ranked = []
  for (const [path, hits] of byFile) {
    if (TANGENTIAL.some((re) => re.test(path))) continue
    const base = (path.split('/').pop() || '').toLowerCase()
    const text = hits.map((h) => String(h.snippet || '')).join('\n').toLowerCase()
    let score = hits.length
    for (const stem of stems) {
      if (base.includes(stem)) score += 6
      if (path.toLowerCase().includes(stem)) score += 2
      if (text.includes(stem)) score += 1
    }
    if (/\b(export|function|class|register|route|parse|decide|execute|run)\b/.test(text)) score += 3
    if (/^(server|src|lib|app)\//.test(path)) score += 2
    const { stage, role, describe } = classify(path, hits)
    // Flow-carrying roles outrank runtime mentions; a file matching
    // only a secondary stem (provider-routing for a browser question)
    // is tangential unless it also touches the primary topic.
    if (stage <= 3) score += 5
    if (/orchestrator/.test(base)) score += 6
    const primary = stems[0]
    if (primary && !path.toLowerCase().includes(primary) && !text.includes(primary)) score -= 8
    ranked.push({ path, hits: hits.slice(0, 3), score, stage, role, describe })
  }
  ranked.sort((a, b) => b.score - a.score)
  const kept = ranked.slice(0, limit)
  // Present as a pipeline: stage order, strongest first inside a stage.
  kept.sort((a, b) => a.stage - b.stage || b.score - a.score)
  return kept
}

function importEdges(reads, keptPaths) {
  const edges = []
  for (const [path, read] of Object.entries(reads || {})) {
    const content = String(read?.content || '')
    for (const match of content.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const spec = match[1].replace(/^\.\//, '').replace(/^\.\.\//, '')
      const target = keptPaths.find((p) => p !== path && (p.endsWith(spec) || p.endsWith(`${spec}.js`)))
      if (target) edges.push(`${path} imports ${target}`)
    }
  }
  return [...new Set(edges)].slice(0, 6)
}

function evidenceLine(file) {
  const hit = file.hits.find((h) => /\b(export|function|class|register|route|parse|decide|execute|run|import)\b/i.test(h.snippet || '')) || file.hits[0]
  if (!hit) return ''
  const snippet = String(hit.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 140)
  return `${file.path}:${hit.line}${snippet ? ` — \`${snippet}\`` : ''}`
}

export function renderCodingExplanation({ intent, outputs, reads = {} }) {
  const kept = rankCodingEvidence(outputs, intent)
  const scanned = Math.max(0, ...(outputs || []).map((o) => o?.scanned_files || 0))
  if (!kept.length) {
    return `I explored **${intent.projectName}** read-only (${scanned} files scanned) but found no implementation files matching that question. No code was changed.`
  }
  const topic = queryStems(intent).slice(0, 3).join(' ') || 'this'
  const flow = kept.map((f) => `\`${f.path.split('/').pop()}\``).join(' → ')
  const edges = importEdges(reads, kept.map((f) => f.path))
  const lines = [
    `I explored **${intent.projectName}** read-only (${scanned} files scanned) and read the key files. No code was changed.`,
    '',
    `**How ${topic} flows:** ${flow}`,
    '',
    ...kept.map((f, i) => `${i + 1}. **${f.role}** — \`${f.path}\` ${f.describe}. Evidence: ${evidenceLine(f)}`),
  ]
  if (edges.length) {
    lines.push('', '**Connections read from the files:**', ...edges.map((e) => `- ${e}`))
  }
  lines.push('', 'Tangential matches (migrations, reports, recipes, tests, docs) were filtered out; the files above are the ones that actually carry the flow.')
  return lines.join('\n')
}
