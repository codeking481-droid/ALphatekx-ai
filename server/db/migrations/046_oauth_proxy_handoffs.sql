-- Short-lived stash for Better Auth OAuth-proxy payloads so the
-- encrypted Google profile never rides in a redirect Location header
-- (several KB -> nginx "upstream sent too big header" -> 502).
-- Payload is already encrypted by Better Auth; code stored as hash.
CREATE TABLE IF NOT EXISTS oauth_proxy_handoffs (
  code_hash TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_proxy_handoffs_expires_idx
  ON oauth_proxy_handoffs (expires_at);
