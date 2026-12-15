-- No-timeout foundation: a chat send carries a client-generated
-- idempotency key so Retry (or a double tap / network replay) returns
-- the SAME job instead of creating duplicate messages, jobs, or drafts.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS jobs_user_idempotency_idx
  ON jobs (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
