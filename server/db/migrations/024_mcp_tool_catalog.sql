ALTER TABLE tool_definitions ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE tool_definitions ADD COLUMN IF NOT EXISTS mcp_server TEXT;
CREATE INDEX IF NOT EXISTS tool_definitions_mcp_server_idx ON tool_definitions (mcp_server);
