import { createHash } from 'node:crypto'
import { getOwnedJob } from './service.js'

// Job progress streaming (Phase 6, resumable in slice 3).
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

export function jobEventId(job) {
  const signature = JSON.stringify([job.id, job.status, job.progress ?? null, job.updated_at ?? null])
  return createHash('sha256').update(signature).digest('hex').slice(0, 24)
}

export async function* streamJobEvents({
  userId,
  jobId,
  database,
  getJob = getOwnedJob,
  pollMs = 500,
  signal = null,
  lastEventId = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let sequence = 0
  let lastSignature = null
  let resumed = false
  for (;;) {
    if (signal?.aborted) return
    const job = await getJob({ userId, jobId, database })
    if (!job) {
      const error = new Error('Job not found.')
      error.status = 404
      throw error
    }
    const signature = JSON.stringify([job.status, job.progress ?? null, job.updated_at ?? null])
    if (signature !== lastSignature) {
      lastSignature = signature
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
    }
    await sleep(pollMs)
  }
}

export function formatSseEvent(event) {
  return `id: ${event.eventId || event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}
