ALTER TABLE automations
  DROP CONSTRAINT IF EXISTS automations_status_check;

ALTER TABLE automations
  ADD CONSTRAINT automations_status_check
  CHECK (status IN ('active', 'paused', 'deleted', 'completed'));

ALTER TABLE automation_runs
  ADD COLUMN IF NOT EXISTS approval_id UUID REFERENCES approval_requests(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS automation_runs_approval_idx
  ON automation_runs (approval_id)
  WHERE approval_id IS NOT NULL;
