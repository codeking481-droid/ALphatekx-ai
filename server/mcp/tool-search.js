// MCP tool-search / deferred subset: when a user has many tools, only a
// ranked subset is loaded into the objective/planner context; the rest
// stay deferred. This module only ranks/selects — it never executes,
// enables, or changes approval classification. Loaded tools are the exact
// original objects, so requiresApproval/needsApproval/readOnly and every
// other field survive selection untouched (the executor re-checks them).

export const TOOL_SUBSET_THRESHOLD = 24
export const TOOL_SUBSET_LIMIT = 16

const STOP = new Set([
  'the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'me', 'my', 'please',
  'i', 'you', 'it', 'this', 'that', 'with', 'on', 'in', 'is', 'do', 'can',
  // Generic catalog words match everything and must not rank tools.
  'mcp', 'tool', 'tools', 'use', 'using', 'connected',
])

// Outcome words users say vs the words tool names/descriptions use.
// Expansion is one-way and additive: it can only raise a tool's rank,
// never grant it — approval classification is not consulted here.
const SYNONYMS = Object.freeze({
  email: ['gmail', 'mail'],
  mail: ['gmail', 'email'],
  inbox: ['gmail', 'email'],
  meeting: ['calendar', 'event'],
  meetings: ['calendar', 'event'],
  schedule: ['calendar', 'event', 'automation'],
  appointment: ['calendar', 'event'],
  spreadsheet: ['sheets', 'sheet'],
  sheet: ['sheets', 'spreadsheet'],
  research: ['search', 'web'],
  picture: ['image'],
  photo: ['image'],
  draw: ['image'],
  song: ['music', 'audio'],
  soundtrack: ['music', 'audio'],
  post: ['publish', 'linkedin'],
  publish: ['post', 'linkedin'],
  browse: ['browser', 'web'],
  website: ['browser', 'web'],
  remind: ['automation', 'calendar'],
  reminder: ['automation', 'calendar'],
  brief: ['morning', 'briefing'],
  document: ['file', 'drive'],
  repo: ['github', 'repository'],
  repository: ['github', 'repo'],
})

function tokens(text) {
  return [...new Set((String(text || '').toLowerCase().match(/[a-z][a-z0-9]+/g) || [])
    .filter((token) => !STOP.has(token)))]
}

function queryTokens(query) {
  const base = tokens(query)
  const expanded = new Set(base)
  for (const token of base) {
    for (const synonym of SYNONYMS[token] || []) expanded.add(synonym)
    if (token.endsWith('s') && token.length > 3) expanded.add(token.slice(0, -1))
  }
  return [...expanded]
}

export function searchTools(query, tools = [], { limit = 8 } = {}) {
  const wanted = queryTokens(query)
  if (!wanted.length) return []
  return tools
    .map((tool) => {
      const identity = new Set(tokens(
        `${tool.id} ${tool.name || ''} ${tool.connector || ''} ${tool.mcpServerName || ''} ${tool.mcpToolName || ''}`
          .replace(/[._:-]+/g, ' '),
      ))
      const description = new Set(tokens(`${tool.description || ''} ${tool.whenToUse || ''}`))
      let score = 0
      for (const token of wanted) {
        if (identity.has(token)) score += 3
        else if (description.has(token)) score += 1
        else if ([...identity].some((t) => t.length >= 4 && (t.startsWith(token) || token.startsWith(t)))) score += 1
      }
      // A tool the owner already succeeded with ranks a little higher,
      // matching tool-matcher; it never outranks a clear identity match.
      score += Math.min(2, Math.max(0, Number(tool.learnedSuccesses) || 0) * 0.5)
      return { tool, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.tool.id.localeCompare(b.tool.id))
    .slice(0, Math.max(1, limit))
    .map(({ tool, score }) => ({ id: tool.id, name: tool.name || tool.id, score, deferred: false }))
}

// Split a catalog into the subset loaded now vs deferred behind search.
// Approval-required tools are loaded only when they match the request or
// are explicitly always-included by the caller (explicit tool request,
// deterministic intent, media pick) — never merely to fill the subset.
export function deferredToolSubset(query, tools = [], { limit = 8, alwaysInclude = [] } = {}) {
  const matches = searchTools(query, tools, { limit })
  const loadedIds = new Set([...matches.map((m) => m.id), ...alwaysInclude])
  return {
    loaded: tools.filter((tool) => loadedIds.has(tool.id)),
    deferred: tools.filter((tool) => !loadedIds.has(tool.id))
      .map((tool) => ({ id: tool.id, name: tool.name || tool.id, deferred: true })),
    matches,
  }
}

// The real selection path used by the orchestrator for the objective and
// planner prompts. Small catalogs pass through whole (no behaviour change
// for the common case); large catalogs (the 100-tool exam case) load the
// ranked subset plus caller-pinned tools. If nothing matches a large
// catalog, a small read-only core is loaded instead of everything, so the
// planner still has safe discovery tools and cannot invent the rest.
const CORE_FALLBACK_IDS = [
  'web_search', 'time_now', 'file_list', 'file_read', 'morning_brief', 'proactivity_scan',
]

export function selectToolSubset(query, tools = [], {
  limit = TOOL_SUBSET_LIMIT,
  threshold = TOOL_SUBSET_THRESHOLD,
  alwaysInclude = [],
} = {}) {
  const pinned = [...new Set(alwaysInclude.filter(Boolean))]
  if (tools.length <= threshold) {
    return { loaded: [...tools], deferred: [], matches: [], subsetApplied: false }
  }
  const { loaded, deferred, matches } = deferredToolSubset(query, tools, {
    limit,
    alwaysInclude: pinned,
  })
  if (loaded.length) return { loaded, deferred, matches, subsetApplied: true }
  const core = tools.filter((tool) => CORE_FALLBACK_IDS.includes(tool.id) && tool.readOnly === true)
  const coreIds = new Set(core.map((tool) => tool.id))
  return {
    loaded: core,
    deferred: tools.filter((tool) => !coreIds.has(tool.id))
      .map((tool) => ({ id: tool.id, name: tool.name || tool.id, deferred: true })),
    matches,
    subsetApplied: true,
  }
}
