-- Supreme admin account bans. Additive: banning never deletes user data.
CREATE TABLE IF NOT EXISTS account_bans (
  user_id TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  reason TEXT,
  banned_by TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  banned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_bans_banned_at_idx ON account_bans (banned_at DESC);
