// Provider foundation: circuit breakers + context budgeting.
//
// A strained provider (429/403/413/5xx) must cool down instead of being
// hammered on every request, and oversized context must be budgeted
// *before* the first attempt so 413s are prevented, not just retried.

const DEFAULT_COOLDOWN_MS = 60_000
const MAX_COOLDOWN_MS = 15 * 60_000

export function createProviderHealth({ now = () => Date.now() } = {}) {
  const state = new Map()
  const entry = (id) => {
    if (!state.has(id)) {
      state.set(id, { failures: 0, successes: 0, openUntil: 0, lastCode: null, lastUpstreamStatus: null, lastFailureAt: null })
    }
    return state.get(id)
  }
  return {
    isOpen(id) {
      return entry(id).openUntil > now()
    },
    recordSuccess(id) {
      const item = entry(id)
      item.successes += 1
      item.failures = 0
      item.openUntil = 0
      item.lastCode = null
    },
    recordFailure(id, { code = null, upstreamStatus = null, retryAfterMs = null } = {}) {
      const item = entry(id)
      item.failures += 1
      item.lastCode = code
      item.lastUpstreamStatus = upstreamStatus
      item.lastFailureAt = now()
      // Access-denied / quota / rate-limit failures cool down immediately;
      // transient failures open after repeated hits. Cooldown doubles per
      // consecutive failure, capped, and honors Retry-After when larger.
      const immediate = upstreamStatus === 429 || upstreamStatus === 403 || upstreamStatus === 402
      if (immediate || item.failures >= 3) {
        const backoff = Math.min(MAX_COOLDOWN_MS, DEFAULT_COOLDOWN_MS * 2 ** Math.min(item.failures - 1, 4))
        item.openUntil = now() + Math.max(backoff, retryAfterMs || 0)
      }
      return item
    },
    snapshot() {
      return [...state.entries()].map(([id, item]) => ({
        provider: id,
        circuitOpen: item.openUntil > now(),
        cooldownRemainingMs: Math.max(0, item.openUntil - now()),
        failures: item.failures,
        successes: item.successes,
        lastCode: item.lastCode,
        lastUpstreamStatus: item.lastUpstreamStatus,
      }))
    },
    reset(id) {
      if (id) state.delete(id)
      else state.clear()
    },
  }
}

export const providerHealth = createProviderHealth()

export function estimateChars(messages) {
  return (messages || []).reduce((sum, message) =>
    sum + (typeof message?.content === 'string' ? message.content.length : JSON.stringify(message?.content ?? '').length), 0)
}

// Budget context before sending: keep system instructions and the latest
// user message intact, trim older/tool content first. Prevents 413
// payload-too-large failures instead of discovering them upstream.
export function budgetMessages(messages, { maxChars = 48_000 } = {}) {
  const list = Array.isArray(messages) ? messages : []
  if (estimateChars(list) <= maxChars) return list
  const lastUserIndex = list.map((m) => m.role).lastIndexOf('user')
  const keep = new Set()
  list.forEach((message, index) => {
    if (message.role === 'system' || index === lastUserIndex) keep.add(index)
  })
  let budget = maxChars
  const result = list.map((message, index) => {
    const content = typeof message.content === 'string' ? message.content : message.content
    if (typeof content !== 'string') return message
    if (keep.has(index)) {
      const cap = index === lastUserIndex ? 12_000 : 16_000
      const trimmed = content.length > cap ? `${content.slice(0, cap)}\n[context trimmed to fit provider limits]` : content
      budget -= trimmed.length
      return { ...message, content: trimmed }
    }
    return { ...message, content }
  })
  // Trim non-essential history from oldest to newest until within budget.
  for (let index = 0; index < result.length && estimateChars(result) > maxChars; index += 1) {
    if (keep.has(index) || typeof result[index].content !== 'string') continue
    const excess = estimateChars(result) - maxChars
    const content = result[index].content
    result[index] = {
      ...result[index],
      content: content.length > excess + 80
        ? `${content.slice(0, content.length - excess - 40)}\n[older context trimmed]`
        : '[older context trimmed to fit provider limits]',
    }
  }
  return result
}
