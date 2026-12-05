export async function runApiStartup({
  database,
  migrate,
  initializeSkills,
  syncProviderCatalog,
  providerRegistry,
  syncAgentDefinitions,
  syncToolDefinitions,
  syncMcpToolBooks,
  startServer,
  log,
}) {
  await database.query('SELECT 1')
  await migrate(database)
  await initializeSkills()
  await syncProviderCatalog(providerRegistry)
  await syncAgentDefinitions()
  try {
    await syncToolDefinitions()
  } catch (error) {
    log('warn', 'tool.catalog.startup_sync_failed', {
      message: error.message || 'Tool catalog sync failed; in-memory tools remain available.',
    })
  }
  try {
    await syncMcpToolBooks(database)
  } catch (error) {
    log('warn', 'mcp.server.startup_tool_book_sync_failed', {
      message: error.message || 'MCP Tool Book sync failed; in-memory tools remain available.',
    })
  }
  return startServer()
}
