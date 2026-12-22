import { createHash } from 'node:crypto'
import { getOwnedJob } from './service.js'

// Job progress streaming (Phase 6, resumable in slice 3; realtime
// hardening in flagship slice B).
//
// Chat work runs as durable jobs; this module streams the same durable
// state as ordered Server-Sent Events: an initial snapshot, one event
// per progress/status change, and a final `done` event carrying the
// terminal status (completed / failed / cancelled /
// waiting_approval). Events are derived from the stored job row, so a
// reconnecting client sees the true state — never invented tokens or
// a fake completion. A cancelled job ends the stream as cancelled
// with its partial progress attached.
//
// Realtime contract:
// - The change signature covers status/progress/result/error only.
//   Heartbeat writes bump updated_at several times a second; keying
//   events on it flooded watchers with identical progress events.
// - Polling is adaptive: fast (pollMs, default 120ms) right after a
//   change so the next update lands quickly, backing off x1.6 to
//   maxPollMs (default 1000ms) while nothing changes, so an idle
//   watcher costs ~1 query/sec instead of a fixed 2/sec and a busy
//   one sees updates ~4x sooner than the old fixed 500ms poll.
// - A transient lookup failure (DB blip) is retried in-stream with
//   backoff instead of dropping the connection; only a real 404 or
//   repeated failures end the stream, and the client then resumes
//   with Last-Event-ID or falls back to bounded polling.
//
// Resumable: every event carries a stable `eventId` (hash of the
// durable job signature). A reconnecting client sends it back as
// Last-Event-ID; if the job has not changed since, the duplicate
// snapshot is suppressed and the stream waits for the next change
// (a terminal state is always delivered). Token-level streaming is
// deliberately not faked here: providers run inside the worker, so
// progress streaming over durable state is the honest equivalent,
// with client-side polling fallback (src/api/job-stream.js).
//
// streamJobEvents is an async generator with injectable lookup/sleep
// for tests; the HTTP route in server/http/app.js is a thin SSE shell.

export const TERMINAL_JOB_STATUSES = new Set(['completed', 'failed', 'cancelled', 'waiting_approval', 'blocked'])

export function jobSignature(job) {
  return JSON.stringify([
    job.status,
    job.progress ?? null,
    job.result ?? null,
    job.error ?? null,
    job.completed_at ?? null,
  ])
}

export function jobEventId(job) {
  const signature = JSON.stringify([job.id, jobSignature(job)])
  return createHash('sha256').update(signature).digest('hex').slice(0, 24)
}

export async function* streamJobEvents({
  userId,
  jobId,
  database,
  getJob = getOwnedJob,
  pollMs = 120,
  maxPollMs = 1_000,
  maxLookupFailures = 3,
  signal = null,
  lastEventId = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
} = {}) {
  let sequence = 0
  let lastSignature = null
  let resumed = false
  let interval = pollMs
  let lookupFailures = 0
  for (;;) {
    if (signal?.aborted) return
    let job
    try {
      job = await getJob({ userId, jobId, database })
      lookupFailures = 0
    } catch (error) {
      if (error?.status === 404) throw error
      lookupFailures += 1
      if (lookupFailures > maxLookupFailures) throw error
      await sleep(Math.min(maxPollMs, pollMs * 2 ** lookupFailures))
      continue
    }
    if (!job) {
      const error = new Error('Job not found.')
      error.status = 404
      throw error
    }
    const signature = jobSignature(job)
    if (signature !== lastSignature) {
      lastSignature = signature
      interval = pollMs
      const terminal = TERMINAL_JOB_STATUSES.has(job.status)
      const eventId = jobEventId(job)
      // Resume: the client already saw exactly this state. Suppress
      // the replayed snapshot (never suppress a terminal done).
      if (!terminal && lastEventId && eventId === lastEventId && sequence === 0) {
        resumed = true
      } else {
        sequence += 1
        yield {
          sequence,
          eventId,
          resumed,
          type: terminal ? 'done' : sequence === 1 && !resumed ? 'snapshot' : 'progress',
          jobId: job.id,
          status: job.status,
          progress: job.progress ?? null,
          emittedAt: new Date(now()).toISOString(),
          ...(terminal
            ? {
                result: job.result ?? null,
                error: job.error ?? null,
                completedAt: job.completed_at ?? null,
              }
            : {}),
        }
        if (terminal) return
      }
    } else {
      interval = Math.min(maxPollMs, Math.ceil(interval * 1.6))
    }
    await sleep(interval)
  }
}

export function formatSseEvent(event) {
  return `id: ${event.eventId || event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}
