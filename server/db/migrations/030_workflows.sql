-- Workflow Compiler v1: versioned, validator-gated durable DAGs.
-- Additive only. Existing automations/jobs/approvals are untouched.
CREATE TABLE IF NOT EXISTS workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'paused', 'deleted')),
  trigger_type TEXT NOT NULL DEFAULT 'manual'
    CHECK (trigger_type IN ('manual', 'schedule', 'webhook')),
  schedule JSONB,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  next_run_at TIMESTAMPTZ,
  current_version_id UUID,
  webhook_token_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  graph JSONB NOT NULL,
  graph_hash TEXT NOT NULL,
  trigger_input_schema JSONB NOT NULL DEFAULT '{"type":"object","properties":{},"additionalProperties":true}'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  approved_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'chat',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, version)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  workflow_version_id UUID NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed',
                      'failed', 'cancelled', 'uncertain', 'dead_letter', 'dry_run')),
  trigger_kind TEXT NOT NULL DEFAULT 'manual'
    CHECK (trigger_kind IN ('manual', 'schedule', 'webhook', 'replay', 'dry_run')),
  trigger_input JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  control JSONB NOT NULL DEFAULT '{}'::jsonb,
  replay_of_run_id UUID REFERENCES workflow_runs(id) ON DELETE SET NULL,
  replay_from_step TEXT,
  error TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workflow_step_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_run_id UUID NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'verified', 'mocked', 'skipped_proven',
                      'awaiting_approval', 'failed', 'uncertain', 'dead_letter',
                      'cancelled', 'blocked')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  input JSONB,
  output JSONB,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_id UUID REFERENCES approval_requests(id) ON DELETE SET NULL,
  error TEXT,
  error_class TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workflow_run_id, step_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_idempotency_idx
  ON workflow_runs (workflow_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS workflows_user_idx
  ON workflows (user_id, updated_at DESC) WHERE status <> 'deleted';
CREATE INDEX IF NOT EXISTS workflows_due_idx
  ON workflows (next_run_at, created_at)
  WHERE status = 'active' AND trigger_type = 'schedule';
CREATE INDEX IF NOT EXISTS workflow_versions_workflow_idx
  ON workflow_versions (workflow_id, version DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_workflow_idx
  ON workflow_runs (workflow_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_resume_idx
  ON workflow_runs (status, updated_at)
  WHERE status IN ('awaiting_approval', 'queued', 'running');
CREATE INDEX IF NOT EXISTS workflow_step_runs_run_idx
  ON workflow_step_runs (workflow_run_id, created_at);
