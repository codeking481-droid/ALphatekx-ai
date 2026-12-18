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

/** Execute one owner takeover input on the live page. Shared by the
 * agent loop, recipe replay and deterministic steps so one-tap
 * takeover behaves identically on every browse lane. */
export async function executeTakeoverInput(page, item, showCursor = async () => {}) {
  const viewport = typeof page.viewportSize === 'function' ? page.viewportSize() : null
  const width = viewport?.width || 1280
  const height = viewport?.height || 800
  if (item.kind === 'click') {
    const x = Math.round(item.x * width); const y = Math.round(item.y * height)
    await showCursor(page, x, y).catch(() => {})
    await page.mouse.click(x, y)
  } else if (item.kind === 'type') {
    // Typing must visibly land in a field. A takeover click may have
    // focused a non-editable element (or no click happened yet), in
    // which case raw keyboard.type goes nowhere the owner can see.
    // Focus the current editable, else the best visible search/text
    // field, then type at a visible pace.
    await page.evaluate?.(() => {
      const visible = (el) => {
        const r = el.getBoundingClientRect(); const st = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled && !el.readOnly
      }
      const editable = (el) => Boolean(el && visible(el) && (
        el.isContentEditable || el.tagName === 'TEXTAREA' ||
        (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
      if (editable(document.activeElement)) return true
      const candidates = [...document.querySelectorAll('input, textarea, [contenteditable="true"]')]
        .filter(editable)
        .sort((a, b) => {
          const score = (el) => (/search|query|q\b/i.test(`${el.type} ${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`) ? 2 : 0) +
            (el.getBoundingClientRect().top < window.innerHeight ? 1 : 0)
          return score(b) - score(a)
        })
      const target = candidates[0]
      if (!target) return false
      target.scrollIntoView({ block: 'center' })
      target.focus()
      try { target.setSelectionRange?.(target.value?.length || 0, target.value?.length || 0) } catch {}
      return document.activeElement === target
    }).catch(() => false)
    await page.keyboard.type(item.text, { delay: 35 })
  } else if (item.kind === 'key') {
    await page.keyboard.press(item.key)
  } else if (item.kind === 'scroll') {
    await page.mouse.move(Math.round((item.x ?? 0.5) * width), Math.round((item.y ?? 0.5) * height)).catch(() => {})
    await page.mouse.wheel(item.dx || 0, item.dy || 0)
  } else if (item.kind === 'drag') {
    const fx = Math.round(item.fromX * width); const fy = Math.round(item.fromY * height)
    const tx = Math.round(item.toX * width); const ty = Math.round(item.toY * height)
    await showCursor(page, fx, fy).catch(() => {})
    await page.mouse.move(fx, fy)
    await page.mouse.down()
    await page.mouse.move(tx, ty, { steps: 12 })
    await page.mouse.up()
  }
}

/** Pause while the owner has taken over; execute their input; resume
 * on hand-back. Returns true if a takeover happened. */
export async function waitWhileTakeover({ page, control, signal = null, onProgress = async () => {}, showCursor }) {
  if (!control || control.mode !== 'takeover') return false
  await onProgress({
    message: 'You have control. Biz is paused — hand back when ready.',
    agent_state: 'takeover', current_action: 'You have control',
  }).catch(() => {})
  while (control.mode === 'takeover' && !control.stopped && !signal?.aborted) {
    const item = control.takeoverQueue?.shift()
    if (item) await executeTakeoverInput(page, item, showCursor).catch(() => {})
    else await abortableDelay(120, signal, control).catch(() => {})
  }
  throwIfStopped(signal, control)
  await onProgress({
    message: 'Biz has control again and is continuing.',
    agent_state: 'agent', current_action: 'Biz has control again',
  }).catch(() => {})
  return true
}
