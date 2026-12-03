CREATE TABLE IF NOT EXISTS mcp_stdio_runner_pairings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  token_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paired', 'revoked', 'expired')),
  runner_name TEXT NOT NULL DEFAULT 'Laptop',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS mcp_stdio_runner_active_code_idx
  ON mcp_stdio_runner_pairings (code_hash)
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS mcp_stdio_runner_one_paired_user_idx
  ON mcp_stdio_runner_pairings (user_id)
  WHERE status = 'paired';

CREATE INDEX IF NOT EXISTS mcp_stdio_runner_user_recent_idx
  ON mcp_stdio_runner_pairings (user_id, created_at DESC);
