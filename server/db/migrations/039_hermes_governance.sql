-- Hermes/OpenClaw pattern transplant: governed memory writes, skill
-- version history, and routine diagnostics. Existing memories were
-- already visible to the owner, so they remain approved; new inferred
-- memories are inserted as pending by the application.
ALTER TABLE memory_records
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved'
    CHECK (status IN ('pending', 'approved', 'denied')),
  ADD COLUMN IF NOT EXISTS provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS memory_records_user_status_idx
  ON memory_records (user_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS skill_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  markdown TEXT NOT NULL,
  supporting_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  source TEXT NOT NULL CHECK (source IN ('upload', 'biz', 'rollback')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'superseded', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name, sha256)
);

CREATE INDEX IF NOT EXISTS skill_versions_user_name_idx
  ON skill_versions (user_id, name, created_at DESC);

ALTER TABLE skill_install_requests
  DROP CONSTRAINT IF EXISTS skill_install_requests_action_check;
ALTER TABLE skill_install_requests
  ADD CONSTRAINT skill_install_requests_action_check
  CHECK (action IN ('install', 'enable', 'update', 'rollback'));

ALTER TABLE automation_runs
  ADD COLUMN IF NOT EXISTS diagnostics JSONB NOT NULL DEFAULT '{}'::jsonb;
