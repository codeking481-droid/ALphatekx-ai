import { log } from '../observability/logger.js'

export async function getMcpToolPreferences({ userId, database }) {
  try {
    const { rows } = await database.query(
      `SELECT content FROM memory_records
       WHERE user_id = $1 AND status = 'approved' AND source = 'mcp-tool-outcome'
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at DESC LIMIT 100`,
      [userId],
    )
    const preferences = new Map()
    for (const row of rows || []) {
      let item
      try { item = JSON.parse(row.content) } catch { continue }
      if (typeof item?.toolId !== 'string' || item.success !== true) continue
      preferences.set(item.toolId, (preferences.get(item.toolId) || 0) + 1)
    }
    return preferences
  } catch {
    return new Map()
  }
}

export async function rememberMcpToolOutcome({ userId, tool, success, database }) {
  if (!userId || !database || typeof database.query !== 'function') return
  const content = JSON.stringify({
    toolId: tool.id,
    server: tool.mcpServerName || null,
    category: classifyToolCategory(tool),
    success: success === true,
  })
  try {
    await database.query(
      `INSERT INTO memory_records (user_id, project_id, kind, content, source, expires_at, status, provenance, decided_at)
       VALUES ($1, NULL, 'lesson-learned', $2, 'mcp-tool-outcome', now() + interval '365 days', 'approved', '{"origin":"system_tool_outcome","approval":"system"}'::jsonb, now())`,
      [userId, content],
    )
  } catch (error) {
    log('warn', 'mcp.tool.learning_memory_failed', {
      userId,
      toolId: tool.id,
      message: error.message || 'The MCP tool outcome could not be saved to memory.',
    })
  }
}

function classifyToolCategory(tool) {
  const source = `${tool.mcpServerName || ''} ${tool.name || ''} ${tool.description || ''}`
  if (/\b(?:video|mp4|film|movie)\b/i.test(source)) return 'video'
  if (/\b(?:music|song|audio|soundtrack)\b/i.test(source)) return 'music'
  if (/\b(?:image|picture|photo|illustration)\b/i.test(source)) return 'image'
  return String(tool.mcpServerName || tool.name || 'general').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)
}
