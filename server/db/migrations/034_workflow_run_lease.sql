-- Workflow run lease: async execution claimed by exactly one worker,
-- heartbeat-extended, recoverable after lease expiry (never two
-- executors on the same run, never a run stuck 'running' forever).
ALTER TABLE workflow_runs ADD COLUMN IF NOT EXISTS lease_owner TEXT;
ALTER TABLE workflow_runs ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
ALTER TABLE workflow_runs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS workflow_runs_lease_idx
  ON workflow_runs (status, lease_expires_at)
  WHERE status IN ('queued', 'running');
