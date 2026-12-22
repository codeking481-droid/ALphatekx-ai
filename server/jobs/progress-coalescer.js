// Progress write coalescer: latest-wins, deduped, stage-aware.
//
// Progress producers (streaming partial replies, browser steps) can
// fire many times a second; writing every one to Postgres makes the
// SSE stream churn and the worker compete with its own job. This
// coalescer writes at most once per interval, drops exact repeats,
// and flushes immediately for stages a watcher must not miss
// (browser live view, approval wait, recovery, terminal-ish stages).
// The final value is never lost: flush() drains the pending write,
// and callers flush before recording a terminal state.

export const IMMEDIATE_PROGRESS_STAGES = new Set([
  'biz_browser',
  'awaiting_approval',
  'recovering',
  'completed',
  'failed',
  'cancelled',
  'cancelling',
  'blocked',
])

export function createProgressCoalescer({
  write,
  intervalMs = 120,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (timer) => clearTimeout(timer),
} = {}) {
  if (typeof write !== 'function') throw new TypeError('A progress writer is required.')
  let lastWrittenSignature = null
  let lastWriteAt = -Infinity
  let pending = null
  let timer = null
  let writes = 0
  let dropped = 0

  const signatureOf = (progress) => {
    try { return JSON.stringify(progress) } catch { return null }
  }

  async function drain() {
    if (timer) { clearTimer(timer); timer = null }
    if (!pending) return
    const { progress, signature } = pending
    pending = null
    lastWrittenSignature = signature
    lastWriteAt = now()
    writes += 1
    await write(progress)
  }

  return {
    /** Queue a progress value. Returns a promise for immediate writes. */
    push(progress) {
      const signature = signatureOf(progress)
      if (signature !== null && signature === lastWrittenSignature && !pending) {
        dropped += 1
        return Promise.resolve(false)
      }
      if (pending && signature !== null && signature === pending.signature) {
        dropped += 1
        return Promise.resolve(false)
      }
      pending = { progress, signature }
      const immediate = IMMEDIATE_PROGRESS_STAGES.has(progress?.stage) ||
        now() - lastWriteAt >= intervalMs
      if (immediate) return drain().then(() => true)
      if (!timer) {
        timer = setTimer(() => { timer = null; void drain().catch(() => {}) },
          Math.max(1, intervalMs - (now() - lastWriteAt)))
        timer?.unref?.()
      }
      return Promise.resolve(false)
    },
    /** Write any pending value now (before terminal records). */
    flush: () => drain(),
    stats: () => ({ writes, dropped, pending: Boolean(pending) }),
  }
}
