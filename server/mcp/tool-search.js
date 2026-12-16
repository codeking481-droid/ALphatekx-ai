// MCP tool-search / deferred subset (pure, low-risk): when a user has many
// MCP tools, only a ranked subset is loaded into the planner context; the
// rest stay deferred behind search. This module only ranks/selects — it
// never executes, enables, or changes approval classification.

const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'me', 'my', 'please'])

function tokens(text) {
  return [...new Set((String(text || '').toLowerCase().match(/[a-z][a-z0-9]+/g) || [])
    .filter((token) => !STOP.has(token)))]
}

export function searchTools(query, tools = [], { limit = 8 } = {}) {
  const queryTokens = tokens(query)
  if (!queryTokens.length) return []
  return tools
    .map((tool) => {
      const identity = new Set(tokens(`${tool.id} ${tool.name || ''} ${tool.connector || ''}`.replace(/[._-]+/g, ' ')))
      const description = new Set(tokens(`${tool.description || ''} ${tool.whenToUse || ''}`))
      let score = 0
      for (const token of queryTokens) {
        if (identity.has(token)) score += 3
        else if (description.has(token)) score += 1
        else if ([...identity].some((t) => t.startsWith(token) || token.startsWith(t))) score += 1
      }
      return { tool, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.tool.id.localeCompare(b.tool.id))
    .slice(0, Math.max(1, limit))
    .map(({ tool, score }) => ({ id: tool.id, name: tool.name || tool.id, score, deferred: false }))
}

// Split a catalog into the subset loaded now vs deferred behind search.
// Read-only tools are preferred in the loaded subset; approval-required
// tools are never auto-loaded beyond the explicit matches.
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
