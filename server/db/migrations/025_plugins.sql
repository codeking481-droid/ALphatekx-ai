CREATE TABLE IF NOT EXISTS user_plugins (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  plugin_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '1.0.0',
  source TEXT NOT NULL DEFAULT 'builtin' CHECK (source IN ('builtin', 'custom')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  manifest JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, plugin_id)
);

CREATE INDEX IF NOT EXISTS user_plugins_user_enabled_idx
  ON user_plugins (user_id, enabled);
