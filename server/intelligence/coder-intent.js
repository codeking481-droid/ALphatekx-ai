// Deterministic read-only coding exploration intent.
//
// Owner failure 2026-12-18: "Look at my ALphatekx-ai repository, find
// where browser tasks are routed, and explain the files involved. Do
// not change code." fell through to the model planner, which could not
// fill a tool's required inputs and dead-ended with "a required detail
// was missing" — no coder tool ever ran. A plain repo question is a
// read-only coding task: infer the project and the search terms from
// the sentence itself and route to coder_explore/search/read with no
// approval and no missing-detail question when the detail is inferable.

const STOP = new Set([
  'the', 'a', 'an', 'my', 'your', 'our', 'this', 'that', 'in', 'on', 'of',
  'to', 'for', 'and', 'or', 'is', 'are', 'does', 'do', 'where', 'which',
  'what', 'how', 'find', 'look', 'explain', 'show', 'tell', 'me', 'files',
  'file', 'involved', 'repository', 'repo', 'codebase', 'project', 'code',
  'please', 'can', 'you', 'i', 'want', 'need', 'with', 'from', 'into',
  'handled', 'handle', 'works', 'work', 'used', 'using', 'use',
])

function slug(value) {
  const cleaned = String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41)
  return /^[a-z0-9][a-z0-9-]{0,40}$/.test(cleaned) ? cleaned : null
}

export function inferProjectName(message) {
  const text = String(message || '')
  // owner/repo form: codeking481-droid/ALphatekx-ai
  const ownerRepo = /\b[a-z0-9][a-z0-9-]*\/([a-z0-9][a-z0-9._-]{1,60})\b/i.exec(text)
  if (ownerRepo && !/\.(?:js|ts|jsx|tsx|json|md|html|css)$/i.test(ownerRepo[1])) {
    const name = slug(ownerRepo[1].replace(/\.(?:git)$/i, ''))
    if (name) return name
  }
  // "my ALphatekx-ai repository", "the codelearn project", quoted names.
  const named = /\b(?:my|the|our)\s+["'`]?([a-z0-9][a-z0-9._-]{1,60})["'`]?\s+(?:repository|repo|codebase|project)\b/i.exec(text)
    || /\b(?:repository|repo|codebase|project)\s+(?:called\s+|named\s+)?["'`]?([a-z0-9][a-z0-9._-]{1,60})["'`]?/i.exec(text)
  if (named) {
    const name = slug(named[1])
    if (name && !STOP.has(name)) return name
  }
  // Self-reference: Biz's own repo is the owner's ALphatekx-ai.
  if (/\b(?:biz|alphatekx|this\s+(?:app|repo|repository|codebase|project)|your\s+(?:code|repo|repository|codebase))\b/i.test(text)) {
    return 'alphatekx-ai'
  }
  // "my repository/repo/codebase" with no name: the owner's repo.
  if (/\bmy\s+(?:repository|repo|codebase)\b/i.test(text)) return 'alphatekx-ai'
  return null
}

function stem(word) {
  return word.replace(/(?:ing|ed|es|s)$/i, (m) => (word.length - m.length >= 3 ? '' : m))
}

export function inferCodeSearchQueries(message) {
  const text = String(message || '')
  // Topic clause: after "find where", "where", "how does", "search for",
  // "explain", up to a comma/period/"and explain" boundary.
  const clause = (/\bfind\s+where\s+(.+?)(?:,|\.|$)/i.exec(text)?.[1]
    || /\bwhere\s+(.+?)(?:,|\.|$)/i.exec(text)?.[1]
    || /\bhow\s+(?:does|do|is|are)\s+(.+?)(?:,|\.|$)/i.exec(text)?.[1]
    || /\bsearch(?:\s+the\s+(?:code|repo|repository|codebase))?\s+for\s+(.+?)(?:,|\.|$)/i.exec(text)?.[1]
    || /\bexplain\s+(.+?)(?:,|\.|$)/i.exec(text)?.[1]
    || text)
    .replace(/\b(?:and\s+)?(?:explain|show|tell)\b[\s\S]*$/i, '')
    .replace(/\bdo\s+not\s+(?:change|edit|modify)[\s\S]*$/i, '')
  const words = clause.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || []
  const significant = [...new Set(words.filter((w) => !STOP.has(w)))]
  if (!significant.length) return []
  const stems = [...new Set(significant.map(stem).filter((w) => w.length >= 3))]
  const queries = []
  // Broad regex over stems catches routing/route/router variants.
  if (stems.length > 1) queries.push({ query: stems.slice(0, 6).join('|'), regex: true })
  // Literal primary term pins exact identifiers.
  queries.push({ query: significant[0], regex: false })
  return queries.slice(0, 2)
}

export function parseCodingExploration(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  const text = message.trim()
  // Creation/editing keep their existing coder workflows.
  if (/^\s*(?:please\s+)?(?:build|create|make|develop|code)\b[\s\S]{0,60}\b(?:website|web\s+app|app|application|project|site)\b/i.test(text)) return null
  const noChange = /\b(?:do\s+not|don't|never|without)\s+(?:change|changing|edit|editing|modify|modifying|touch)\b/i.test(text)
    || /\bread[-\s]?only\b/i.test(text)
  const repoMention = /\b(?:repository|repo|codebase|source\s+code|project\s+files?|code)\b/i.test(text)
  const exploreVerb = /\b(?:look\s+at|inspect|explore|examine|review|trace|find\s+where|where\s+(?:is|are|does|do)|which\s+files?|explain|how\s+(?:does|do|is|are)|search\s+(?:the\s+)?(?:code|repo|repository|codebase)|show\s+me\s+where|walk\s+me\s+through)\b/i.test(text)
  if (!exploreVerb) return null
  if (!repoMention && !noChange && !/\b(?:files?|function|module|component|route|handler)\b/i.test(text)) return null
  // A public-web browse instruction is not coding exploration, unless it
  // explicitly names a repository/codebase (then the repo is the target,
  // even when the topic is browser code).
  if (!/\b(?:repository|repo|codebase)\b/i.test(text)
    && /\b(?:open|browse|visit|go\s+to)\s+(?:youtube|google|wikipedia|github\.com|https?:\/\/)/i.test(text)) return null
  const projectName = inferProjectName(text) || 'alphatekx-ai'
  const queries = inferCodeSearchQueries(text)
  return {
    projectName,
    queries: queries.length ? queries : [{ query: projectName, regex: false }],
    focus: text.slice(0, 500),
    readOnly: true,
    noChange,
  }
}
