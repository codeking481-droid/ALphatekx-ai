import { pool } from '../db/pool.js'
import { getAllTools } from './registry.js'

export async function syncToolDefinitions(database = pool) {
  const summary = { synced: 0, failed: 0 }
  for (const tool of getAllTools()) {
    try {
      await syncToolDefinition(tool, database)
      summary.synced += 1
    } catch {
      summary.failed += 1
    }
  }
  return summary
}

export async function syncToolDefinition(tool, database = pool) {
  try {
    await database.query(
      `INSERT INTO tool_definitions (id, name, mcp_server, description, input_schema, permissions, requires_approval)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         mcp_server = EXCLUDED.mcp_server,
         description = EXCLUDED.description,
         input_schema = EXCLUDED.input_schema,
         permissions = EXCLUDED.permissions,
         requires_approval = EXCLUDED.requires_approval,
         enabled = TRUE`,
      [
        tool.id,
        tool.name || tool.id,
        tool.mcpServerName || null,
        tool.description,
        JSON.stringify(tool.inputSchema),
        JSON.stringify(tool.permissions),
        tool.requiresApproval,
      ],
    )
  } catch (error) {
    // Catalog persistence is best-effort during discovery. Execution also
    // ensures the definition inside its transaction before inserting a run.
    try {
      const { log } = await import('../observability/logger.js')
      log('warn', 'tool.catalog.sync_failed', {
        toolId: tool?.id || null,
        message: error.message || 'Tool catalog sync failed.',
      })
    } catch {
      // Logging must not turn a successful discovery into a failed job.
    }
    throw error
  }
}
