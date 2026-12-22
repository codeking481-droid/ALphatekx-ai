import { createAgentControl } from './agent-loop.js'
import { waitWhileTakeover } from './cancellation.js'

// One owner-control object per durable job. Planner tasks, parallel
// tool calls, deterministic steps and finalisation all observe the
// same takeover state; previously each biz_browser call minted its
// own control, so one lane could finalise/close the panel while the
// owner held control in another.
const entries = new Map()
const RETAIN_MS = 120_000

export function sharedControlKey(jobId) {
  return jobId ? `job:${jobId}` : null
}

export function acquireSharedControl(jobId) {
  const key = sharedControlKey(jobId)
  if (!key) return { key: null, control: createAgentControl(), release() {} }
  let entry = entries.get(key)
  if (!entry) {
    entry = { control: createAgentControl(), refs: 0, closers: [], timer: null, finalized: false }
    entries.set(key, entry)
  }
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
  entry.refs += 1
  let released = false
  return {
    key,
    control: entry.control,
    release() {
      if (released) return
      released = true
      entry.refs = Math.max(0, entry.refs - 1)
      scheduleCleanup(key, entry)
    },
  }
}

function scheduleCleanup(key, entry) {
  if (entry.refs > 0 || entry.finalized || entry.timer) return
  entry.timer = setTimeout(async () => {
    entry.timer = null
    if (entry.refs > 0 || entry.finalized) return
    // Never yank the panel from an owner still holding control, even
    // if finalisation never arrived (worker died mid-job).
    await waitWhileTakeover({ page: entry.control._takeoverPage || null, control: entry.control }).catch(() => {})
    if (entry.refs > 0 || entry.finalized) return
    await runClosers(entry)
    if (entries.get(key) === entry) entries.delete(key)
  }, RETAIN_MS)
  entry.timer.unref?.()
}

export function retainSharedCloser(jobId, closer) {
  const key = sharedControlKey(jobId)
  const entry = key ? entries.get(key) : null
  if (!entry || typeof closer !== 'function') return false
  entry.closers.push(closer)
  return true
}

async function runClosers(entry) {
  const closers = entry.closers.splice(0)
  for (const close of closers.reverse()) {
    try { await close() } catch { /* best-effort teardown */ }
  }
}

/** Job finalisation gate: cannot complete/persist/close the live
 * panel while takeover is held. Waits for hand-back (owner input
 * keeps executing on the retained page), then tears down. */
export async function finalizeSharedControl(jobId, { signal = null, onProgress } = {}) {
  const key = sharedControlKey(jobId)
  if (!key) return false
  const entry = entries.get(key)
  if (!entry) return false
  await waitWhileTakeover({
    page: entry.control._takeoverPage || null,
    control: entry.control,
    signal,
    onProgress,
  })
  entry.finalized = true
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
  await runClosers(entry)
  if (entries.get(key) === entry) entries.delete(key)
  return true
}

export function peekSharedControl(jobId) {
  const key = sharedControlKey(jobId)
  return key ? entries.get(key)?.control || null : null
}
