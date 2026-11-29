CREATE TABLE IF NOT EXISTS sheets_write_duplicates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  written_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
  UNIQUE (user_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS sheets_write_duplicates_recent_idx
  ON sheets_write_duplicates (written_at DESC);
