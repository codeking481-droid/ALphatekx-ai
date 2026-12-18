-- Expired approvals block (never execute) their paused work. Blocked is
-- resumable only by reissuing the exact approval for a fresh decision.
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
ALTER TABLE jobs
  ADD CONSTRAINT jobs_status_check
  CHECK (status IN ('queued', 'running', 'waiting_approval', 'blocked',
                    'completed', 'failed', 'cancelled'));

ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_status_check
  CHECK (status IN ('queued', 'running', 'waiting_approval', 'blocked',
                    'completed', 'failed', 'cancelled'));

ALTER TABLE workflow_runs DROP CONSTRAINT IF EXISTS workflow_runs_status_check;
ALTER TABLE workflow_runs
  ADD CONSTRAINT workflow_runs_status_check
  CHECK (status IN ('queued', 'running', 'awaiting_approval', 'blocked',
                    'completed', 'failed', 'cancelled', 'uncertain',
                    'dead_letter', 'dry_run'));

CREATE INDEX IF NOT EXISTS jobs_blocked_approval_idx
  ON jobs (approval_id) WHERE status = 'blocked' AND approval_id IS NOT NULL;
