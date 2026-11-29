CREATE TABLE IF NOT EXISTS computer_agent_pairings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  agent_id UUID NOT NULL,
  code_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'authorized', 'paired', 'revoked', 'expired')),
  laptop_name TEXT NOT NULL DEFAULT 'Laptop',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS computer_agent_pairings_active_code_idx
  ON computer_agent_pairings (code_hash)
  WHERE status IN ('pending', 'authorized');

CREATE INDEX IF NOT EXISTS computer_agent_pairings_user_recent_idx
  ON computer_agent_pairings (user_id, created_at DESC);
