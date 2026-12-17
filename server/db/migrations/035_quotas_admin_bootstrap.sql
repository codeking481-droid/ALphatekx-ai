-- Slice 3: honest quota queueing + safe admin bootstrap.
-- Additive only: no data is dropped or rewritten.
--
-- jobs.not_before lets a soft-quota-capped chat job be accepted (202)
-- and really queued until its start time instead of being rejected or
-- fake-queued while a worker claims it immediately.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS not_before TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS jobs_claim_not_before_idx
  ON jobs (status, not_before, created_at);

-- Admin grants created only through the env-secret-gated first-admin
-- claim (server/auth/admin-bootstrap.js). There is deliberately no
-- seeded/default admin row here.
CREATE TABLE IF NOT EXISTS admin_grants (
  user_id TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  granted_via TEXT NOT NULL CHECK (granted_via IN ('bootstrap_claim')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS admin_grants_active_idx
  ON admin_grants (revoked_at) WHERE revoked_at IS NULL;
