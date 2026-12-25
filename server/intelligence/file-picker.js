// Deterministic relevant-file picker for coding tasks.
//
// Pattern emulated from open-source coding agents (a cheap, isolated
// file-finding step before the main model reads anything): rank the
// project tree against the task focus and hand the model at most a
// dozen candidate files with reasons, instead of a raw tree it must
// scan itself. No model call, no provider quota burned, fully
// testable. The model still verifies by reading/searching the real
// files; this only narrows where to look first.

const STOP = new Set([
  'the', 'a', 'an', 'my', 'your', 'our', 'this', 'that', 'in', 'on', 'of',
  'to', 'for', 'and', 'or', 'is', 'are', 'does', 'do', 'where', 'which',
  'what', 'how', 'find', 'look', 'explain', 'show', 'tell', 'me', 'please',
  'can', 'you', 'i', 'want', 'need', 'with', 'from', 'into', 'add', 'fix',
  'change', 'update', 'edit', 'make', 'create', 'build', 'use', 'using',
  'file', 'files', 'code', 'project', 'repo', 'repository', 'codebase',
  'function', 'feature', 'bug', 'issue', 'work', 'works', 'handle',
  'handled', 'involved', 'when', 'then', 'than', 'it', 'its', 'be',
])

function stem(word) {
  return word.replace(/(?:ing|ed|es|s)$/i, (m) => (word.length - m.length >= 3 ? '' : m))
}

export function focusTokens(focus) {
  const words = String(focus || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z][a-z0-9]{2,}/g) || []
  return [...new Set(words.filter((w) => !STOP.has(w)).map(stem).filter((w) => w.length >= 3))]
}

function pathTokens(path) {
  return path
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stem)
}

const isTestPath = (path) => /\.(test|spec)\.[a-z]+$/i.test(path) || /(^|\/)(tests?|__tests__)\//.test(path)
const isDocPath = (path) => /\.md$/i.test(path) || /(^|\/)docs?\//.test(path)
const isConfigPath = (path) => /(^|\/)(package\.json|tsconfig[^/]*\.json|vite\.config\.[a-z]+|wrangler\.toml|\.env[^/]*)$/i.test(path)

export function rankRelevantFiles(entries, focus, { limit = 12 } = {}) {
  const tokens = focusTokens(focus)
  if (!tokens.length || !Array.isArray(entries)) return []
  const wantsTests = /\btests?\b/i.test(String(focus || ''))
  const wantsDocs = /\b(?:docs?|readme|documentation)\b/i.test(String(focus || ''))
  const wantsConfig = /\b(?:config|configuration|settings?|env)\b/i.test(String(focus || ''))

  const scored = []
  for (const entry of entries) {
    if (!entry || entry.kind !== 'file' || typeof entry.path !== 'string') continue
    const path = entry.path
    const segments = path.split('/')
    const base = segments[segments.length - 1]
    const baseTokens = pathTokens(base.replace(/\.[^.]+$/, ''))
    const dirTokens = pathTokens(segments.slice(0, -1).join('/'))
    let score = 0
    const reasons = []
    for (const token of tokens) {
      if (baseTokens.includes(token)) { score += 6; reasons.push(`name matches "${token}"`) }
      else if (base.toLowerCase().includes(token)) { score += 4; reasons.push(`name contains "${token}"`) }
      else if (dirTokens.includes(token)) { score += 3; reasons.push(`folder matches "${token}"`) }
      else if (path.toLowerCase().includes(token)) { score += 2; reasons.push(`path contains "${token}"`) }
    }
    if (score === 0) continue
    // Flow-carrying entry points outrank leaf mentions at equal match.
    if (/^(index|main|app|server|orchestrator|engine|router|planner|handler)\./i.test(base)) score += 1
    if (/^(server|src|lib|app)\//.test(path) && !isTestPath(path)) score += 2
    if (isTestPath(path) && !wantsTests) score -= 2
    if (isDocPath(path) && !wantsDocs) score -= 5
    if (isConfigPath(path) && !wantsConfig) score -= 2
    if (score <= 0) continue
    scored.push({ path, score, reasons: [...new Set(reasons)].slice(0, 3) })
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  const picked = scored.slice(0, limit)

  // Pair each picked source file with its test file when one exists and
  // room remains: editing without seeing the test is how regressions
  // slip through. The pair is marked, never silently substituted.
  if (picked.length < limit) {
    const byPath = new Map(entries.filter((e) => e?.kind === 'file').map((e) => [e.path, e]))
    for (const item of [...picked]) {
      if (picked.length >= limit) break
      if (isTestPath(item.path)) continue
      const stemPath = item.path.replace(/\.[^.]+$/, '')
      const candidates = [
        `${stemPath}.test.js`, `${stemPath}.spec.js`,
        `${stemPath}.test.ts`, `${stemPath}.spec.ts`,
        `${stemPath}.test.jsx`, `${stemPath}.test.tsx`,
      ]
      const pair = candidates.find((c) => byPath.has(c) && !picked.some((p) => p.path === c))
      if (pair) picked.push({ path: pair, score: item.score - 1, reasons: [`test pair for ${item.path}`] })
    }
  }
  return picked
}
