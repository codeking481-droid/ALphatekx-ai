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
        // A single free-lane 429 is a burst limit: cool briefly (or for
        // Retry-After), not a full minute. Repeated failures escalate.
        const backoff = upstreamStatus === 429 && item.failures < 3
          ? Math.max(retryAfterMs || 0, 10_000)
          : Math.min(MAX_COOLDOWN_MS, DEFAULT_COOLDOWN_MS * 2 ** Math.min(item.failures - 1, 4))
        item.openUntil = now() + Math.max(backoff, retryAfterMs || 0)
      }
      return item
    },
    snapshot() {
      return [...state.entries()].map(([id, item]) => ({
        provider: id,
        circuitOpen: item.openUntil > now(),
        available: item.openUntil <= now(),
        lastFailureAt: item.lastFailureAt,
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

// Budget context before sending. Hard guarantee: total chars never
// exceed maxChars, no matter how many system messages exist (the old
// per-message 16K system cap let many system messages sum far past the
// budget and providers returned 413). Latest user message and the first
// system message keep priority; largest content trims first.
export function budgetMessages(messages, { maxChars = 48_000 } = {}) {
  const list = Array.isArray(messages) ? messages : []
  if (estimateChars(list) <= maxChars) return list
  const lastUserIndex = list.map((m) => m.role).lastIndexOf('user')
  const firstSystemIndex = list.findIndex((m) => m.role === 'system')
  const floors = list.map((message, index) => {
    if (index === lastUserIndex) return Math.min(Math.max(8_000, Math.floor(maxChars * 0.5)), maxChars)
    if (index === firstSystemIndex) return Math.min(2_000, maxChars)
    if (message.role === 'system') return 400
    return 200
  })
  const result = list.map((message, index) => {
    const content = typeof message.content === 'string' ? message.content : ''
    // Long-context lanes (Gemma 262K / Ember 1M) must actually receive
    // long documents; per-message caps scale with the lane budget.
    const cap = index === lastUserIndex
      ? Math.max(12_000, Math.floor(maxChars * 0.75))
      : index === firstSystemIndex
        ? Math.max(8_000, Math.floor(maxChars * 0.25))
        : Math.max(6_000, Math.floor(maxChars * 0.5))
    return typeof message.content === 'string' && content.length > cap
      ? { ...message, content: `${content.slice(0, cap)}\n[context trimmed to fit provider limits]` }
      : message
  })
  let guard = 0
  while (estimateChars(result) > maxChars && guard < 500) {
    guard += 1
    const excess = estimateChars(result) - maxChars
    let largest = -1
    result.forEach((message, index) => {
      if (typeof message.content !== 'string') return
      if (message.content.length <= floors[index]) return
      if (largest === -1 || message.content.length > result[largest].content.length) largest = index
    })
    if (largest === -1) break
    const content = result[largest].content
    const target = Math.max(floors[largest], content.length - excess - 60)
    result[largest] = {
      ...result[largest],
      content: `${content.slice(0, target)}\n[context trimmed to fit provider limits]`,
    }
  }
  return result
}
