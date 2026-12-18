-- Guest Stop must be durable like signed-in Stop: the live-view Stop
-- and any guest cancel call set cancel_requested_at, the worker polls
-- it fast and aborts the one cancellation token, and the job settles
-- as cancelled (never completed) with nothing further executed.
ALTER TABLE guest_jobs
  ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS guest_jobs_cancel_idx
  ON guest_jobs (status, cancel_requested_at)
  WHERE cancel_requested_at IS NOT NULL;
