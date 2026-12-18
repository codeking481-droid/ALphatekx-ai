-- Automations truth: a stale scheduled slot is recorded as skipped
-- (never fired late, never faked as success), and one scheduled slot
-- can only ever produce one run row.
ALTER TABLE automation_runs DROP CONSTRAINT IF EXISTS automation_runs_status_check;
ALTER TABLE automation_runs
  ADD CONSTRAINT automation_runs_status_check
  CHECK (status IN ('running', 'success', 'failed', 'cancelled', 'skipped'));

CREATE UNIQUE INDEX IF NOT EXISTS automation_runs_scheduled_slot_idx
  ON automation_runs (automation_id, scheduled_for)
  WHERE scheduled_for IS NOT NULL;
