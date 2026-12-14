import { getOwnedJob } from './service.js'

// Job progress streaming (Phase 6).
//
// Chat work runs as durable jobs; until now clients could only poll
// GET /api/jobs/:jobId. This module streams the same durable state as
// ordered Server-Sent Events: an initial snapshot, one event per
// progress/status change, and a final `done` event carrying the terminal
// status (completed / failed / cancelled / waiting_approval). Events are
// derived from the stored job row, so a reconnecting client sees the true
// state — never invented tokens or a fake completion. A cancelled job
// ends the stream as cancelled with its partial progress attached.
//
// streamJobEvents is an async generator with injectable lookup/sleep for
// tests; the HTTP route in server/http/app.js is a thin SSE shell over it.

export const TERMINAL_JOB_STATUSES = new Set(['completed', 'failed', 'cancelled', 'waiting_approval'])

export async function* streamJobEvents({
  userId,
  jobId,
  database,
  getJob = getOwnedJob,
  pollMs = 500,
  signal = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let sequence = 0
  let lastSignature = null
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
      sequence += 1
      const terminal = TERMINAL_JOB_STATUSES.has(job.status)
      yield {
        sequence,
        type: terminal ? 'done' : sequence === 1 ? 'snapshot' : 'progress',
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
    await sleep(pollMs)
  }
}

export function formatSseEvent(event) {
  return `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}
