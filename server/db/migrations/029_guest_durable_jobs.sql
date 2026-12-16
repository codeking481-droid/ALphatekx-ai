-- Durable guest jobs: work continues server-side after the guest leaves
-- the chat. The browser holds a random guest token; only its SHA-256
-- hash is stored. Jobs and artifacts expire so guest data stays temporary.
CREATE TABLE IF NOT EXISTS guest_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL,
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  input JSONB NOT NULL,
  result JSONB,
  progress JSONB NOT NULL DEFAULT '{"stage":"queued","message":"Biz is working in the background."}'::jsonb,
  error JSONB,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS guest_jobs_token_idempotency_idx
  ON guest_jobs (token_hash, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS guest_jobs_claim_idx
  ON guest_jobs (status, lease_expires_at, created_at)
  WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS guest_jobs_expiry_idx ON guest_jobs (expires_at);

CREATE TABLE IF NOT EXISTS guest_artifacts (
  id UUID PRIMARY KEY,
  filename TEXT NOT NULL,
  content TEXT NOT NULL,
  size INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_artifacts_expiry_idx ON guest_artifacts (expires_at);
