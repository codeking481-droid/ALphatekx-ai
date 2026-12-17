-- Proactivity + notification budget wiring (Slices 3/4).
-- Additive only: a durable per-user notification log (the budget guard's
-- sent-today record, the batched-digest queue, and the quiet in-app
-- record) plus not-useful feedback that suppresses future proactive
-- signals. No existing table is altered or dropped.
CREATE TABLE IF NOT EXISTS notification_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  klass TEXT NOT NULL CHECK (klass IN ('interrupt', 'digest', 'silent')),
  action TEXT NOT NULL CHECK (action IN ('push', 'digest', 'store_only')),
  dedupe_key TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '/',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_events_user_day_idx
  ON notification_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notification_events_dedupe_idx
  ON notification_events (user_id, dedupe_key, created_at DESC)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_events_pending_digest_idx
  ON notification_events (user_id, created_at)
  WHERE action = 'digest' AND delivered_at IS NULL;

CREATE TABLE IF NOT EXISTS proactivity_feedback (
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  signal_kind TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('not_useful', 'useful')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, signal_kind, subject_key)
);

CREATE INDEX IF NOT EXISTS proactivity_feedback_user_idx
  ON proactivity_feedback (user_id, verdict);
