-- Durable multi-agent roster: named specialist/project agents owned by a
-- user, their project/goal responsibilities, manager dispatch plans, and
-- work assignments with heartbeat + proof. Additive only. Consequential
-- assignments carry their own owner-approval gate; nothing here sends,
-- posts, buys, or publishes by itself.
CREATE UNIQUE INDEX IF NOT EXISTS projects_id_user_idx ON projects (id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_id_user_idx ON tasks (id, user_id);

CREATE TABLE IF NOT EXISTS agent_roster (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'specialist'
    CHECK (kind IN ('manager', 'specialist', 'project')),
  role TEXT NOT NULL DEFAULT '',
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  permissions JSONB NOT NULL DEFAULT '["read","draft"]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'archived')),
  max_concurrency INTEGER NOT NULL DEFAULT 1
    CHECK (max_concurrency BETWEEN 1 AND 10),
  heartbeat_at TIMESTAMPTZ,
  last_proof JSONB,
  last_proof_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, slug),
  UNIQUE (id, user_id)
);
CREATE INDEX IF NOT EXISTS agent_roster_user_status_idx
  ON agent_roster (user_id, status, name);

CREATE TABLE IF NOT EXISTS agent_project_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  agent_id UUID NOT NULL,
  project_id UUID,
  goal_title TEXT NOT NULL DEFAULT '',
  goal_ref TEXT,
  responsibility TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (agent_id, user_id) REFERENCES agent_roster (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, user_id) REFERENCES projects (id, user_id) ON DELETE CASCADE,
  CHECK (project_id IS NOT NULL OR length(trim(goal_title)) > 0)
);
CREATE INDEX IF NOT EXISTS agent_project_assignments_user_idx
  ON agent_project_assignments (user_id, status, project_id);
CREATE INDEX IF NOT EXISTS agent_project_assignments_agent_idx
  ON agent_project_assignments (agent_id, status);

CREATE TABLE IF NOT EXISTS agent_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  project_id UUID,
  goal_title TEXT NOT NULL,
  goal_ref TEXT,
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'ready', 'waiting_approval', 'partially_blocked', 'blocked', 'completed', 'cancelled')),
  plan JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, user_id) REFERENCES projects (id, user_id) ON DELETE CASCADE,
  UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_dispatches_idempotency_idx
  ON agent_dispatches (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_dispatches_user_created_idx
  ON agent_dispatches (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  dispatch_id UUID,
  agent_id UUID,
  project_id UUID,
  task_id UUID,
  goal_title TEXT NOT NULL DEFAULT '',
  goal_ref TEXT,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  capability TEXT NOT NULL,
  action_kind TEXT NOT NULL DEFAULT 'internal'
    CHECK (action_kind IN ('internal', 'read', 'draft', 'external_send', 'publish', 'purchase', 'delete', 'deploy', 'message')),
  risk TEXT NOT NULL DEFAULT 'low'
    CHECK (risk IN ('low', 'medium', 'high', 'critical')),
  consequential BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'blocked'
    CHECK (status IN ('ready', 'waiting_approval', 'blocked', 'running', 'completed', 'failed', 'cancelled')),
  blocked_reason TEXT,
  depends_on UUID[] NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required', 'pending', 'approved', 'denied', 'expired')),
  approval_expires_at TIMESTAMPTZ,
  approval_decided_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  proof JSONB,
  error TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (dispatch_id, user_id) REFERENCES agent_dispatches (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id, user_id) REFERENCES agent_roster (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, user_id) REFERENCES projects (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS agent_assignments_user_status_idx
  ON agent_assignments (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_assignments_agent_status_idx
  ON agent_assignments (agent_id, status);
CREATE INDEX IF NOT EXISTS agent_assignments_dispatch_idx
  ON agent_assignments (dispatch_id, position);
CREATE INDEX IF NOT EXISTS agent_assignments_project_idx
  ON agent_assignments (project_id, status);

CREATE TABLE IF NOT EXISTS agent_assignment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  assignment_id UUID NOT NULL REFERENCES agent_assignments (id) ON DELETE CASCADE,
  agent_id UUID,
  event TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (agent_id, user_id) REFERENCES agent_roster (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_assignment_events_assignment_idx
  ON agent_assignment_events (assignment_id, created_at);
