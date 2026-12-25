// One cancellation fountain for every Biz browse lane.
//
// A user Stop can arrive through the durable job API, the live-view
// WebSocket, a guest-job cancel, a worker lease loss, or a deadline.
// Those sources must converge on ONE AbortSignal that deterministic
// steps, navigation, extraction, planner calls, waits, screenshots and
// post-processing all observe. Before this module the deterministic
// road received neither signal nor control, so Stop was cosmetic.

import { smoothWheel } from './smooth-scroll.js'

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

/** Monotonic takeover generation. Every takeover/hand-back bumps it,
 * so any lane can tell whether the owner took control while an async
 * planner / web-search / navigation / extract was in flight and its
 * result is therefore stale. Legacy/fake controls without the field
 * read as generation 0 and are detected by mode instead. */
export function takeoverEpoch(control) {
  return Number.isFinite(control?.takeoverEpoch) ? control.takeoverEpoch : 0
}

export function takeoverSnapshot(control) {
  return { epoch: takeoverEpoch(control), mode: control?.mode || 'agent' }
}

export function takeoverHappenedSince(control, snapshot) {
  if (!control || !snapshot) return false
  return takeoverEpoch(control) !== snapshot.epoch ||
    (snapshot.mode !== 'takeover' && control.mode === 'takeover')
}

/** Register the live page for a control. The instant the owner takes
 * over, any Biz navigation still loading is stopped (window.stop) so
 * the page freezes under the owner's hands instead of finishing a
 * queued Biz navigation behind them. Owner input still executes. */
export function registerTakeoverPage(control, page) {
  if (!control || !page) return () => {}
  control._takeoverPage = page
  if (typeof control.onTakeover === 'function' && !control._takeoverPageListener) {
    control._takeoverPageListener = control.onTakeover(() => {
      const live = control._takeoverPage
      try { live?.evaluate?.(() => { try { window.stop() } catch { /* already settled */ } })?.catch?.(() => {}) } catch { /* fake page */ }
    })
  }
  return () => { if (control._takeoverPage === page) control._takeoverPage = null }
}

// Focus the current editable, else the best visible search/text
// field, and report where it is so the caller can click it for real
// (some pages, YouTube included, only accept keystrokes after a real
// click activation, not a programmatic focus).
async function focusEditableField(page) {
  const result = await page.evaluate?.(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled && !el.readOnly
    }
    const editable = (el) => Boolean(el && visible(el) && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    const valueOf = (el) => el.isContentEditable ? (el.textContent || '') : (el.value || '')
    const describe = (el, wasActive) => {
      const r = el.getBoundingClientRect()
      return {
        focused: document.activeElement === el, wasActive,
        before: valueOf(el),
        tagName: el.tagName || '',
        isContentEditable: Boolean(el.isContentEditable),
        selectionStart: typeof el.selectionStart === 'number' ? el.selectionStart : null,
        selectionEnd: typeof el.selectionEnd === 'number' ? el.selectionEnd : null,
        x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      }
    }
    if (editable(document.activeElement)) {
      window.__bizTakeoverEditable = document.activeElement
      return describe(document.activeElement, true)
    }
    // The field the owner last clicked during takeover wins over a
    // guessed search/first field. Focus it without a fresh click so
    // an existing selection (select-all before retyping) survives.
    const remembered = window.__bizTakeoverEditable
    if (remembered?.isConnected && editable(remembered)) {
      remembered.scrollIntoView({ block: 'center' })
      remembered.focus()
      return describe(remembered, true)
    }
    const candidates = [...document.querySelectorAll('input, textarea, [contenteditable="true"]')]
      .filter(editable)
      .sort((a, b) => {
        const score = (el) => (/search|query|q\b/i.test(`${el.type} ${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`) ? 2 : 0) +
          (el.getBoundingClientRect().top < window.innerHeight ? 1 : 0)
        return score(b) - score(a)
      })
    const target = candidates[0]
    if (!target) return { focused: false, wasActive: false, before: '', x: null, y: null }
    target.scrollIntoView({ block: 'center' })
    target.focus()
    try { target.setSelectionRange?.(target.value?.length || 0, target.value?.length || 0) } catch {}
    return describe(target, false)
  }).catch(() => null)
  if (result === true) return { focused: true, wasActive: true, before: '', x: null, y: null }
  return result && typeof result === 'object'
    ? result
    : { focused: false, wasActive: false, before: '', x: null, y: null }
}

// The visible value of the active/best editable field, or null when
// the page cannot be read (never retry-blind and duplicate text).
async function editableFieldValue(page) {
  const result = await page.evaluate?.(() => {
    const editable = (el) => Boolean(el && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    const valueOf = (el) => el.isContentEditable ? (el.textContent || '') : (el.value || '')
    if (editable(document.activeElement)) return valueOf(document.activeElement)
    const remembered = window.__bizTakeoverEditable
    if (remembered?.isConnected && editable(remembered)) return valueOf(remembered)
    const values = [...document.querySelectorAll('input, textarea, [contenteditable="true"]')]
      .filter(editable).map(valueOf).filter(Boolean)
    return values.sort((a, b) => b.length - a.length)[0] || ''
  }).catch(() => null)
  return typeof result === 'string' ? result : null
}

// Last-resort visible insert: native value setter + input/change
// events so React-controlled fields (Konga/YouTube search) actually
// show and keep the owner's text.
async function insertEditableText(page, text) {
  return page.evaluate?.((insert) => {
    const visible = (el) => {
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled && !el.readOnly
    }
    const editable = (el) => Boolean(el && visible(el) && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    const remembered = window.__bizTakeoverEditable
    const target = editable(document.activeElement)
      ? document.activeElement
      : remembered?.isConnected && editable(remembered)
        ? remembered
        : [...document.querySelectorAll('input, textarea, [contenteditable="true"]')].filter(editable)
        .sort((a, b) => (/search|query/i.test(`${b.type} ${b.name} ${b.id} ${b.placeholder}`) ? 1 : 0) -
          (/search|query/i.test(`${a.type} ${a.name} ${a.id} ${a.placeholder}`) ? 1 : 0))[0]
    if (!target) return false
    target.scrollIntoView({ block: 'center' })
    target.focus()
    if (target.isContentEditable) {
      document.execCommand?.('insertText', false, insert)
      if (!(target.textContent || '').includes(insert)) target.textContent = `${target.textContent || ''}${insert}`
    } else {
      const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      // Replace the current selection (select-all then type must
      // replace, never append after the old text).
      const current = target.value || ''
      const start = typeof target.selectionStart === 'number' ? target.selectionStart : current.length
      const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : start
      const next = `${current.slice(0, start)}${insert}${current.slice(end)}`
      if (setter) setter.call(target, next); else target.value = next
      try { target.setSelectionRange?.(start + insert.length, start + insert.length) } catch {}
    }
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: insert }))
    target.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }, text).catch(() => false)
}

// Set the owner-clicked/active field to an exact value. Last-resort
// repair when real keyboard events did not land (synthetic-event
// proof 2026-12-23): the owner's edit must end exact, not missing
// or appended after the old text.
async function setEditableValue(page, value) {
  return page.evaluate?.((next) => {
    const editable = (el) => Boolean(el && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    const remembered = window.__bizTakeoverEditable
    const target = editable(document.activeElement)
      ? document.activeElement
      : remembered?.isConnected && editable(remembered) ? remembered : null
    if (!target) return false
    target.scrollIntoView({ block: 'center' })
    target.focus()
    window.__bizTakeoverEditable = target
    if (target.isContentEditable) {
      target.textContent = next
    } else {
      const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      if (setter) setter.call(target, next); else target.value = next
      try { target.setSelectionRange?.(next.length, next.length) } catch {}
    }
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: next }))
    target.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }, value).catch(() => false)
}

async function rememberClickedEditable(page) {
  await page.evaluate?.(() => {
    const el = document.activeElement
    const editable = Boolean(el && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    window.__bizTakeoverEditable = editable ? el : null
    return editable
  }).catch(() => {})
}

async function selectEditableText(page) {
  const selected = await page.evaluate?.(() => {
    const editable = (el) => Boolean(el && (
      el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password|)$/i.test(el.type || 'text'))))
    const remembered = window.__bizTakeoverEditable
    const target = editable(document.activeElement)
      ? document.activeElement
      : remembered?.isConnected && editable(remembered) ? remembered : null
    if (!target) return false
    target.scrollIntoView({ block: 'center' })
    target.focus()
    window.__bizTakeoverEditable = target
    if (target.isContentEditable) {
      const range = document.createRange()
      range.selectNodeContents(target)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    } else if (typeof target.select === 'function') {
      target.select()
    } else {
      target.setSelectionRange?.(0, target.value?.length || 0)
    }
    return true
  }).catch(() => false)
  return selected === true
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
    await rememberClickedEditable(page)
  } else if (item.kind === 'type') {
    // Typing must visibly land in the page field (owner proof: text
    // typed during takeover never appeared in YouTube's search box;
    // EX-13 proof: select-all then type never changed the field).
    // Focus, click the field for real when it was not already active,
    // type at a visible pace, then VERIFY the exact expected value
    // (selection replaced, not appended) and repair to exact when
    // keyboard events did not land — never duplicate, never nowhere.
    let focus = await focusEditableField(page)
    if (!focus.wasActive && Number.isFinite(focus.x) && Number.isFinite(focus.y) && page.mouse?.click) {
      await showCursor(page, focus.x, focus.y).catch(() => {})
      await page.mouse.click(focus.x, focus.y).catch(() => {})
      focus = await focusEditableField(page)
    }
    const before = typeof focus.before === 'string' ? focus.before : ''
    const selStart = Number.isFinite(focus.selectionStart) ? focus.selectionStart : before.length
    const selEnd = Number.isFinite(focus.selectionEnd) ? focus.selectionEnd : selStart
    const expected = `${before.slice(0, selStart)}${item.text}${before.slice(selEnd)}`
    await page.keyboard.type(item.text, { delay: 35 }).catch(() => {})
    let value = await editableFieldValue(page)
    if (value !== null && value !== expected) {
      if (typeof page.keyboard.insertText === 'function' && value === before) {
        await page.keyboard.insertText(item.text).catch(() => {})
        value = await editableFieldValue(page)
      }
      if (value !== null && value !== expected) {
        await setEditableValue(page, expected)
        value = await editableFieldValue(page)
      }
    }
    return { typed: value === null ? null : value === expected, value, expected }
  } else if (item.kind === 'key') {
    // Enter/Backspace act on the field the owner was typing in; if
    // focus was lost to a re-render, restore it first so Enter really
    // submits the visible search instead of doing nothing.
    if (item.key === 'Control+A' || item.key === 'Meta+A') {
      const focus = await focusEditableField(page)
      if (!focus.wasActive && Number.isFinite(focus.x) && Number.isFinite(focus.y) && page.mouse?.click) {
        await page.mouse.click(focus.x, focus.y).catch(() => {})
        await rememberClickedEditable(page)
      }
      if (!(await selectEditableText(page))) await page.keyboard.press(item.key)
      return { selected: true }
    }
    let expected = null
    if (item.key === 'Enter' || item.key === 'Backspace') {
      let focus = await focusEditableField(page)
      if (!focus.wasActive && Number.isFinite(focus.x) && Number.isFinite(focus.y) && page.mouse?.click) {
        await page.mouse.click(focus.x, focus.y).catch(() => {})
        focus = await focusEditableField(page)
      }
      const before = typeof focus.before === 'string' ? focus.before : ''
      const selStart = Number.isFinite(focus.selectionStart) ? focus.selectionStart : before.length
      const selEnd = Number.isFinite(focus.selectionEnd) ? focus.selectionEnd : selStart
      if (item.key === 'Backspace') {
        const count = Math.max(1, Math.min(500, Number(item.count) || 1))
        expected = selEnd > selStart
          ? `${before.slice(0, selStart)}${before.slice(selEnd)}`
          : `${before.slice(0, Math.max(0, selStart - count))}${before.slice(selEnd)}`
      } else if (focus.tagName === 'TEXTAREA' || focus.isContentEditable) {
        // Enter in a textarea inserts a newline; in an input it may
        // submit, so only textarea/contenteditable gets exact repair.
        expected = `${before.slice(0, selStart)}\n${before.slice(selEnd)}`
      }
    }
    const repeats = item.key === 'Backspace'
      ? Math.max(1, Math.min(500, Number(item.count) || 1))
      : 1
    for (let index = 0; index < repeats; index += 1) {
      await page.keyboard.press(item.key).catch(() => {})
    }
    if (expected !== null) {
      let value = await editableFieldValue(page)
      if (value !== null && value !== expected) {
        await setEditableValue(page, expected)
        value = await editableFieldValue(page)
      }
      return { key: item.key, value, expected }
    }
  } else if (item.kind === 'scroll') {
    await page.mouse.move(Math.round((item.x ?? 0.5) * width), Math.round((item.y ?? 0.5) * height)).catch(() => {})
    await smoothWheel(page, item.dx || 0, item.dy || 0)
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
 * on hand-back. Returns true if a takeover happened.
 *
 * ONE drainer per control: every lane (deterministic, planner,
 * recipes, plain-open, web-search fallback, finalisation) gates
 * through here, and concurrent gates must not split the owner's
 * input queue between them or advance a step/final behind the owner.
 * The first gate drains owner input; later gates wait for hand-back. */
export async function waitWhileTakeover({ page, control, signal = null, onProgress = async () => {}, showCursor }) {
  const queuedInput = () => Boolean(page && control?.takeoverQueue?.length)
  if (!control || (control.mode !== 'takeover' && !queuedInput())) return false
  registerTakeoverPage(control, page)
  if (control._takeoverDrain) {
    await control._takeoverDrain.catch(() => {})
    throwIfStopped(signal, control)
    // Another lane drained this takeover; if the owner took over
    // again (or pre-hand-back input is still queued), gate again,
    // else report the freeze.
    return control.mode === 'takeover' || queuedInput()
      ? waitWhileTakeover({ page, control, signal, onProgress, showCursor })
      : true
  }
  let release
  control._takeoverDrain = new Promise((resolve) => { release = resolve })
  try {
    if (control.mode === 'takeover') {
      await onProgress({
        message: 'You have control. Biz is paused — hand back when ready.',
        agent_state: 'takeover', current_action: 'You have control',
      }).catch(() => {})
    }
    // Hand-back does not discard input already sent: finish the
    // owner's queued clicks/keys first, then let Biz re-observe.
    while ((control.mode === 'takeover' || queuedInput()) &&
        !control.stopped && !signal?.aborted) {
      let item = page ? control.takeoverQueue?.shift() : null
      if (item?.kind === 'type') {
        // The viewer streams one message per keystroke; coalesce a
        // consecutive run so focus/verify runs once, not per letter.
        while (control.takeoverQueue?.[0]?.kind === 'type' && item.text.length < 500) {
          item = { ...item, text: item.text + control.takeoverQueue.shift().text }
        }
      } else if (item?.kind === 'scroll') {
        // Coalesce a burst of wheel/swipe events into one eased
        // motion instead of executing stale jumps back-to-back.
        while (control.takeoverQueue?.[0]?.kind === 'scroll') {
          const next = control.takeoverQueue.shift()
          item = { ...next, dx: Math.max(-2000, Math.min(2000, (item.dx || 0) + (next.dx || 0))), dy: Math.max(-2000, Math.min(2000, (item.dy || 0) + (next.dy || 0))) }
        }
      } else if (item?.kind === 'key' && item.key === 'Backspace') {
        let count = 1
        while (control.takeoverQueue?.[0]?.kind === 'key' &&
            control.takeoverQueue[0].key === 'Backspace' && count < 500) {
          control.takeoverQueue.shift()
          count += 1
        }
        item = { ...item, count }
      }
      if (item) await executeTakeoverInput(page, item, showCursor).catch(() => {})
      else await abortableDelay(120, signal, control).catch(() => {})
    }
    throwIfStopped(signal, control)
    await onProgress({
      message: 'Biz has control again and is continuing.',
      agent_state: 'agent', current_action: 'Biz has control again',
    }).catch(() => {})
    return true
  } finally {
    control._takeoverDrain = null
    release()
  }
}

/** The one takeover gate every browse lane freezes through. */
export const gateTakeover = waitWhileTakeover

/** Run an async road (planner call, web search, site resolution,
 * navigation, extract, screenshot) frozen by takeover: gate before,
 * and if the owner took over while it was in flight, freeze until
 * hand-back and flag the result stale so the caller discards /
 * re-observes instead of advancing the page, step, or final answer
 * behind the owner's control. Stop always wins immediately. */
export async function runWithTakeoverFreeze(operation, { page, control, signal = null, onProgress, showCursor } = {}) {
  const gate = () => waitWhileTakeover({ page, control, signal, onProgress, showCursor })
  await gate()
  throwIfStopped(signal, control)
  const snapshot = takeoverSnapshot(control)
  let result
  try {
    result = await raceCancellation(operation, signal, control)
  } catch (error) {
    if (!isCancellationError(error, signal) && !control?.stopped) await gate().catch(() => {})
    throw error
  }
  const tookOverDuring = takeoverHappenedSince(control, snapshot) || control?.mode === 'takeover'
  const froze = await gate()
  throwIfStopped(signal, control)
  return { result, tookOverDuring: tookOverDuring || froze }
}
