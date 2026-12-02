CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  endpoint_hash TEXT PRIMARY KEY CHECK (endpoint_hash ~ '^[a-f0-9]{64}$'),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  encrypted_subscription BYTEA NOT NULL,
  credential_key_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_user_idx
  ON web_push_subscriptions (user_id);
