export function canonicalMcpToolName(value) {
  let name = String(value || '').trim().toLowerCase()
  if (name.includes('__')) name = name.slice(name.lastIndexOf('__') + 2)
  name = name.replace(/_[a-f0-9]{8}$/i, '')
  return name.replace(/[^a-z0-9]+/g, '')
}

export function friendlyMcpToolName(value) {
  let name = String(value || '').trim()
  if (name.includes('__')) name = name.slice(name.lastIndexOf('__') + 2)
  name = name.replace(/_[a-f0-9]{8}$/i, '')
  name = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/(generate|create|make|compose|produce|isolate|transcribe|convert|search|upload|download)(audio|video|image|music|speech|text|file)/gi, '$1 $2')
    .replace(/[_./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return name.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) || 'MCP Tool'
}

export function deduplicateMcpTools(tools = []) {
  const seen = new Set()
  return tools.filter((tool) => {
    const canonical = canonicalMcpToolName(tool?.name)
    if (!canonical || seen.has(canonical)) return false
    seen.add(canonical)
    return true
  })
}

/**
 * AgentZero-style qualified alias `server.tool` for display/evidence.
 * Identity remains the uuid tool id; server names are free-text and may
 * collide after slugifying, so this is never an approval/execution key.
 */
export function mcpQualifiedName(serverName, toolName) {
  const server = String(serverName || 'mcp').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mcp'
  const tool = String(toolName || 'tool').trim() || 'tool'
  return `${server}.${tool}`
}
