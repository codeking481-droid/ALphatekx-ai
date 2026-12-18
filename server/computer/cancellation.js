// One cancellation fountain for every Biz browse lane.
//
// A user Stop can arrive through the durable job API, the live-view
// WebSocket, a guest-job cancel, a worker lease loss, or a deadline.
// Those sources must converge on ONE AbortSignal that deterministic
// steps, navigation, extraction, planner calls, waits, screenshots and
// post-processing all observe. Before this module the deterministic
// road received neither signal nor control, so Stop was cosmetic.

export function userStoppedError(message = 'Stopped by the user. No further action was taken.') {
  return Object.assign(new Error(message), {
    name: 'AbortError',
    code: 'USER_STOPPED',
    userStopped: true,
    retryable: false,
  })
}

export function isCancellationError(error, signal = null) {
  return Boolean(
    error?.userStopped ||
    error?.code === 'USER_STOPPED' ||
    error?.name === 'AbortError' ||
    signal?.aborted,
  )
}

export function throwIfStopped(signal, control = null) {
  if (control?.stopped) throw userStoppedError()
  if (!signal?.aborted) return
  const reason = signal.reason
  if (reason?.userStopped || reason?.code === 'USER_STOPPED') throw reason
  throw Object.assign(
    reason instanceof Error ? reason : new Error('The task was cancelled.'),
    { name: 'AbortError', retryable: false },
  )
}

/**
 * Combine the job signal and live-view control into one signal.
 * `control` may expose its own AbortSignal (createAgentControl does);
 * a legacy control object with only `stopped` is polled by checkpoints
 * through throwIfStopped(signal, control).
 */
export function combineCancellation(signal = null, control = null) {
  const signals = [signal, control?.signal].filter(Boolean)
  if (!signals.length) return null
  if (signals.length === 1) return signals[0]
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals)
  const controller = new AbortController()
  for (const item of signals) {
    if (item.aborted) {
      controller.abort(item.reason)
      break
    }
    item.addEventListener?.('abort', () => controller.abort(item.reason), { once: true })
  }
  return controller.signal
}

export function abortableDelay(ms, signal = null, control = null) {
  throwIfStopped(signal, control)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, Math.max(0, ms))
    timer.unref?.()
    const onAbort = () => {
      cleanup()
      try { throwIfStopped(signal, control) } catch (error) { reject(error) }
    }
    const cleanup = () => signal?.removeEventListener?.('abort', onAbort)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/** Race any page/model operation against Stop so it settles promptly. */
export async function raceCancellation(operation, signal = null, control = null) {
  throwIfStopped(signal, control)
  const promise = typeof operation === 'function' ? operation() : operation
  if (!signal && !control) return promise
  let onAbort
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        onAbort = () => {
          try { throwIfStopped(signal, control) } catch (error) { reject(error) }
        }
        signal?.addEventListener?.('abort', onAbort, { once: true })
        // Legacy controls without a signal: short poll while racing.
        if (!signal && control) {
          const timer = setInterval(() => {
            if (control.stopped) {
              clearInterval(timer)
              onAbort()
            }
          }, 50)
          timer.unref?.()
          promise.then(() => clearInterval(timer), () => clearInterval(timer))
        }
      }),
    ])
  } finally {
    if (onAbort) signal?.removeEventListener?.('abort', onAbort)
    throwIfStopped(signal, control)
  }
}
