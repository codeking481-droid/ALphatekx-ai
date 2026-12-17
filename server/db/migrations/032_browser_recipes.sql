-- Browser recipes (Slice 2): per-user cache of successful agent-loop
-- browser tasks, parameterized by query, replayed deterministically
-- before any model call and self-healed through the agent loop when a
-- site changes. Additive only. Steps never contain secrets/passwords
-- (enforced in server/computer/browser-recipes.js before insert).
CREATE TABLE IF NOT EXISTS browser_recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  site_host TEXT NOT NULL,
  start_path TEXT NOT NULL DEFAULT '/',
  intent_template TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps JSONB NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  verify JSONB NOT NULL DEFAULT '{}'::jsonb,
  consequential BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'invalid')),
  success_count INTEGER NOT NULL DEFAULT 0 CHECK (success_count >= 0),
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, site_host, start_path, intent_template)
);

CREATE INDEX IF NOT EXISTS browser_recipes_user_site_idx
  ON browser_recipes (user_id, site_host, status);
