-- Conditional workflow steps: a step whose typed `when` gate does not match
-- (or which needs a skipped step's output) records skipped_condition proof
-- instead of running. Additive: widens the step-status check only.
ALTER TABLE workflow_step_runs
  DROP CONSTRAINT IF EXISTS workflow_step_runs_status_check;
ALTER TABLE workflow_step_runs
  ADD CONSTRAINT workflow_step_runs_status_check
  CHECK (status IN ('pending', 'running', 'verified', 'mocked', 'skipped_proven',
                    'skipped_condition', 'awaiting_approval', 'failed',
                    'uncertain', 'dead_letter', 'cancelled', 'blocked'));
