CREATE TABLE IF NOT EXISTS gmail_sent_duplicates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS gmail_sent_duplicates_recent_idx
  ON gmail_sent_duplicates (sent_at DESC);
