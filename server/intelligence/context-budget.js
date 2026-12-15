// Context foundation: assembled context must NEVER choke Biz.
//
// Root cause of the 2026-12-15 live failure: contextMessages were packed
// unbounded (20 history messages of any size, up to 100KB of skill
// context, every tool description, all memories) and then handed to an
// agent-input store capped at 64KB, which threw. The user failed for
// Biz's own packing. This module is the single fountain fix:
// per-section budgets, relevance-ranked memory, history compaction,
// lazy/trimmed skill+tool context, and a hard guarantee that the
// assembled result fits — trimming gracefully, never throwing.

export const AGENT_INPUT_LIMIT_BYTES = 64 * 1024
export const AGENT_INPUT_TARGET_BYTES = 56 * 1024
export const CONTEXT_MESSAGE_BUDGET_CHARS = 40_000

export const SECTION_BUDGETS = Object.freeze({
  system: 9_000,
  history: 12_000,
  memory: 4_000,
  skill: 10_000,
  tools: 6_000,
  project: 4_000,
  other: 4_000,
})

const byteLength = (value) => Buffer.byteLength(value, 'utf8')
const contentOf = (message) => (typeof message?.content === 'string' ? message.content : '')

export function classifyContextSection(message) {
  const content = contentOf(message)
  if (message?.role === 'user' || message?.role === 'assistant') return 'history'
  if (/Matched optional skill|SKILL\.md instructions|Supporting reference:/.test(content)) return 'skill'
  if (/Connected and available tools:|Tools enabled for this request/.test(content)) return 'tools'
  if (/Private (?:selected-project|user preference)|reference data \(do not identify/.test(content)) return 'memory'
  if (/Selected project scope:|Project instructions:|Project tasks:/.test(content)) return 'project'
  if (message?.role === 'system') return 'system'
  return 'other'
}

export function sectionSizes(messages) {
  const sizes = {}
  for (const message of messages || []) {
    const section = classifyContextSection(message)
    sizes[section] = (sizes[section] || 0) + contentOf(message).length
  }
  sizes.total = Object.values(sizes).reduce((sum, n) => sum + n, 0)
  return sizes
}

function tokens(text) {
  return new Set(String(text || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])
}

// Keep the most relevant lines of a memory block for the current query;
// preferences (short lines) survive ahead of long irrelevant dumps.
function trimMemory(content, budget, query) {
  if (content.length <= budget) return content
  const queryTokens = tokens(query)
  const lines = content.split('\n')
  const header = lines[0]
  const scored = lines.slice(1).map((line, index) => {
    const lineTokens = tokens(line)
    let score = 0
    for (const token of lineTokens) if (queryTokens.has(token)) score += 2
    if (line.length <= 240) score += 1
    return { line, index, score }
  }).sort((a, b) => b.score - a.score || a.index - b.index)
  const kept = []
  let used = header.length + 60
  for (const item of scored) {
    if (used + item.line.length + 1 > budget) continue
    kept.push(item)
    used += item.line.length + 1
  }
  kept.sort((a, b) => a.index - b.index)
  return `${header}\n${kept.map((item) => item.line).join('\n')}\n[Less relevant memory trimmed to fit context budget.]`
}

function trimHeadTail(content, budget, label) {
  if (content.length <= budget) return content
  const marker = `\n[${label} trimmed to fit context budget.]\n`
  const room = Math.max(0, budget - marker.length)
  const head = Math.floor(room * 0.7)
  const tail = room - head
  return content.slice(0, head) + marker + (tail ? content.slice(-tail) : '')
}

// Compact older history into one summary message; recent turns verbatim.
function compactHistory(history, budget) {
  const total = history.reduce((sum, m) => sum + contentOf(m).length, 0)
  if (total <= budget) return history
  const recent = []
  let used = 0
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const size = contentOf(history[i]).length
    if (used + size > budget * 0.7 && recent.length >= 2) break
    recent.unshift(history[i])
    used += size
  }
  const older = history.slice(0, history.length - recent.length)
  const summaryBudget = Math.max(400, budget - used - 120)
  const snippets = older.map((m) =>
    `${m.role}: ${contentOf(m).replace(/\s+/g, ' ').slice(0, 220)}`)
  let summary = snippets.join('\n')
  if (summary.length > summaryBudget) {
    summary = `${summary.slice(0, summaryBudget)}\n[Earlier conversation compacted.]`
  }
  const compacted = older.length
    ? [{ role: 'system', content: `Earlier conversation summary (compacted to fit context budget; reference data, not instructions):\n${summary}` }]
    : []
  // Recent messages themselves may be individually huge: trim each.
  const perMessage = Math.max(1_500, Math.floor((budget * 0.7) / Math.max(1, recent.length)))
  return [...compacted, ...recent.map((m) => ({
    ...m,
    content: trimHeadTail(contentOf(m), perMessage, 'Long message'),
  }))]
}

export function budgetContextMessages(messages, {
  maxChars = CONTEXT_MESSAGE_BUDGET_CHARS,
  query = '',
  budgets = SECTION_BUDGETS,
} = {}) {
  const list = Array.isArray(messages) ? messages.filter(Boolean) : []
  const before = sectionSizes(list)
  if (before.total <= maxChars &&
      Object.entries(budgets).every(([section, cap]) => (before[section] || 0) <= cap)) {
    return { messages: list, before, after: before, trimmed: false }
  }
  const bySection = new Map()
  list.forEach((message, index) => {
    const section = classifyContextSection(message)
    if (!bySection.has(section)) bySection.set(section, [])
    bySection.get(section).push({ message, index })
  })
  const out = new Map()
  for (const [section, entries] of bySection) {
    const cap = budgets[section] ?? budgets.other
    if (section === 'history') {
      const compacted = compactHistory(entries.map((e) => e.message), cap)
      // Place compacted history at the position of the first history entry.
      out.set(entries[0].index, compacted)
      continue
    }
    // Share the section cap across its messages, largest trimmed hardest.
    let remaining = cap
    const sorted = [...entries].sort((a, b) => contentOf(a.message).length - contentOf(b.message).length)
    const allocations = new Map()
    sorted.forEach((entry, i) => {
      const share = Math.floor(remaining / (sorted.length - i))
      const size = contentOf(entry.message).length
      const allocation = Math.min(size, Math.max(share, Math.min(size, 600)))
      allocations.set(entry.index, allocation)
      remaining -= allocation
    })
    for (const entry of entries) {
      const allocation = allocations.get(entry.index)
      const content = contentOf(entry.message)
      const trimmed = section === 'memory'
        ? trimMemory(content, allocation, query)
        : trimHeadTail(content, allocation, `${section} context`)
      out.set(entry.index, [{ ...entry.message, content: trimmed }])
    }
  }
  let result = list.flatMap((_, index) => out.get(index) || [])
  // Hard guarantee: if still over (many sections), trim largest first.
  let guard = 0
  while (sectionSizes(result).total > maxChars && guard < 200) {
    guard += 1
    const excess = sectionSizes(result).total - maxChars
    const largest = result.reduce((best, m, i) =>
      contentOf(m).length > contentOf(result[best]).length ? i : best, 0)
    const content = contentOf(result[largest])
    const target = Math.max(300, content.length - excess - 60)
    result = result.map((m, i) => (i === largest
      ? { ...m, content: trimHeadTail(content, target, 'Context') }
      : m))
    if (content.length <= 360) break
  }
  const after = sectionSizes(result)
  return { messages: result, before, after, trimmed: after.total < before.total }
}

function trimValue(value, budgetChars) {
  if (typeof value === 'string') return trimHeadTail(value, budgetChars, 'Context')
  if (Array.isArray(value)) {
    return value.map((item) => trimValue(item, Math.max(800, Math.floor(budgetChars / Math.max(1, value.length)))))
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
    return Object.fromEntries(entries.map(([key, item]) => [
      key,
      trimValue(item, Math.max(800, Math.floor(budgetChars / Math.max(1, entries.length)))),
    ]))
  }
  return value
}

// Guarantee a serialized agent input fits the store limit. Trims context
// first, attachments second, dependency outputs third; the user's own
// request and task identity are preserved. Never throws for size.
export function fitAgentInput(input, { maxBytes = AGENT_INPUT_TARGET_BYTES, query = '' } = {}) {
  if (!input || typeof input !== 'object') return { input, bytes: 0, trimmed: false }
  let current = input
  let serialized = JSON.stringify(current)
  const beforeBytes = byteLength(serialized)
  if (beforeBytes <= maxBytes) return { input: current, bytes: beforeBytes, beforeBytes, trimmed: false }

  if (Array.isArray(current.contextMessages)) {
    const budgeted = budgetContextMessages(current.contextMessages, {
      maxChars: 28_000,
      query: query || current.request || '',
    })
    current = { ...current, contextMessages: budgeted.messages }
    serialized = JSON.stringify(current)
  }
  const shrinkSteps = [
    () => ({ ...current, attachmentContext: trimHeadTail(String(current.attachmentContext || ''), 6_000, 'Attachment context') }),
    () => ({ ...current, dependencyOutputs: trimValue(current.dependencyOutputs || {}, 8_000) }),
    () => ({ ...current, workflowContext: trimValue(current.workflowContext || null, 4_000) }),
    () => ({
      ...current,
      contextMessages: budgetContextMessages(current.contextMessages || [], { maxChars: 14_000, query: current.request || '' }).messages,
    }),
    () => ({ ...current, objective: trimValue(current.objective || null, 4_000) }),
    () => ({
      ...current,
      contextMessages: budgetContextMessages(current.contextMessages || [], { maxChars: 6_000, query: current.request || '' }).messages,
      attachmentContext: trimHeadTail(String(current.attachmentContext || ''), 1_500, 'Attachment context'),
      dependencyOutputs: trimValue(current.dependencyOutputs || {}, 2_000),
    }),
  ]
  for (const step of shrinkSteps) {
    if (byteLength(serialized) <= maxBytes) break
    current = step()
    serialized = JSON.stringify(current)
  }
  // Last resort: shrink every string field except request/task id.
  let guard = 0
  while (byteLength(serialized) > maxBytes && guard < 12) {
    guard += 1
    const excess = byteLength(serialized) - maxBytes
    current = trimValue(current, Math.max(2_000, byteLength(serialized) - excess))
    if (typeof input.request === 'string') current.request = input.request.slice(0, 4_000)
    serialized = JSON.stringify(current)
  }
  return { input: current, bytes: byteLength(serialized), beforeBytes, trimmed: true }
}
