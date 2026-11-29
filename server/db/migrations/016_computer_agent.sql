CREATE TABLE IF NOT EXISTS computer_agent_sessions (
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  agent_id UUID NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, agent_id)
);

CREATE INDEX IF NOT EXISTS computer_agent_sessions_recent_idx
  ON computer_agent_sessions (user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS computer_agent_commands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  tool_execution_id UUID NOT NULL UNIQUE REFERENCES tool_executions(id) ON DELETE CASCADE,
  approval_id UUID REFERENCES approval_requests(id) ON DELETE SET NULL,
  agent_id UUID,
  tool_id TEXT NOT NULL CHECK (tool_id IN (
    'computer_screenshot', 'computer_click', 'computer_type',
    'computer_scroll', 'computer_open_app', 'computer_key'
  )),
  input JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'failed', 'cancelled')),
  result JSONB,
  error JSONB,
  screenshot_before BYTEA,
  screenshot_after BYTEA,
  screenshot_before_sha256 TEXT,
  screenshot_after_sha256 TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 seconds')
);

CREATE INDEX IF NOT EXISTS computer_agent_commands_pending_idx
  ON computer_agent_commands (user_id, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS computer_agent_commands_expiry_idx
  ON computer_agent_commands (expires_at)
  WHERE status IN ('pending', 'claimed');
