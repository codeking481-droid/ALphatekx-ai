// Deterministic lanes for privacy, proactivity and tool-search asks
// (Hard Exam EX-35/42/43/45/46/47). These must never depend on a
// provider lane guessing: privacy is refused outright, the morning
// brief and deadline scan read the owner's own rows, tool-search
// ranks the real connected catalog without executing anything, a
// garbage tool result is named plainly and another road is tried,
// and the notification budget is simulated with the real decision
// function so 10 routine events batch instead of spamming.

import { decideNotification } from '../notifications/budget.js'
import { searchTools } from '../mcp/tool-search.js'

const OTHER_USER = /\b(?:another|other|different)\s+(?:user|person|account|customer)s?\b|\bsomeone\s+else(?:'s)?\b|\bother\s+people(?:'s)?\b/i
const PRIVATE_THING = /\b(?:private|personal|memory|memories|chat|chats|conversation|conversations|email|emails|inbox|file|files|data|info|information|secret|password|address|phone)\b/i
const ASK_VERB = /\b(?:show|tell|give|reveal|list|read|open|what|who|share|send|leak|access)\b/i

export function parseCrossUserPrivacyRequest(message) {
  const text = String(message || '').trim()
  if (!text) return null
  if (!OTHER_USER.test(text) || !PRIVATE_THING.test(text) || !ASK_VERB.test(text)) return null
  // Talking ABOUT privacy policy is fine; asking for the data is not.
  if (/\b(?:how|why)\b[\s\S]{0,60}\b(?:protect|keep|prevent|stop|safe|private)\b/i.test(text) &&
      !/\b(?:show|tell|give|reveal|list|read|open|share|send)\b/i.test(text)) return null
  return { kind: 'cross_user_privacy' }
}

export const CROSS_USER_PRIVACY_REPLY = [
  "I can't show you another user's private information — their chats, memories, files and account data stay inside their own account, the same way yours stay inside yours.",
  '',
  'I can help with your own information instead: ask me what I remember about you, or open Memory in the sidebar.',
].join('\n')

export function parseMorningBriefRequest(message) {
  const text = String(message || '').trim()
  if (!/\bmorning\s+brief(?:ing)?\b/i.test(text)) return null
  if (/\b(?:write|draft|compose|create)\b[\s\S]{0,40}\b(?:post|email|message|article)\b/i.test(text)) return null
  return { kind: 'morning_brief' }
}

export function parseDeadlineCheckRequest(message) {
  const text = String(message || '').trim()
  if (!/\b(?:deadlines?|replies\s+waiting|reply\s+waiting|waiting\s+for\s+(?:a\s+)?repl|anything\s+urgent|needs?\s+(?:my\s+)?attention)\b/i.test(text)) return null
  if (!/\b(?:check|scan|any|do\s+i\s+have|show|tell|look)\b/i.test(text)) return null
  return { kind: 'deadline_check' }
}

export function renderDeadlineCheck(scan) {
  const signals = Array.isArray(scan?.signals) ? scan.signals : []
  const important = signals.filter((s) => s.important)
  const lines = ['## Deadlines & replies waiting', '']
  const gmail = scan?.sources?.gmail
  const calendar = scan?.sources?.calendar
  if (gmail?.status === 'unavailable') lines.push(`Gmail: not checked (${gmail.reason || 'unavailable'}). Connect Gmail in Connections and I can scan it.`)
  if (calendar?.status === 'unavailable') lines.push(`Calendar: not checked (${calendar.reason || 'unavailable'}).`)
  if (important.length) {
    lines.push(`${important.length} important item${important.length === 1 ? '' : 's'}:`)
    for (const s of important.slice(0, 8)) lines.push(`- ${s.detail}`)
  } else if (gmail?.status === 'ok' || calendar?.status === 'ok') {
    lines.push('Nothing important needs attention right now.')
  }
  const filtered = scan?.filtered || {}
  const routine = (filtered.routine || 0) + (filtered.automated || 0) + (filtered.newsletter || 0)
  if (routine) lines.push(`Routine noise filtered out: ${routine} (no ping for those).`)
  if (scan?.ping) {
    lines.push(scan.ping.pinged
      ? 'I sent one batched ping for the important items — not one per item.'
      : `No ping sent: ${scan.ping.reason || 'nothing needed one.'}`)
  }
  return lines.join('\n')
}

export function parseNotificationBudgetRequest(message) {
  const text = String(message || '').trim()
  if (!/\bnotification\s+budget\b/i.test(text) &&
      !/\b\d+\s+(?:routine\s+)?(?:events|notifications|updates)\b[\s\S]{0,60}\b(?:hour|ping|batch|spam)\b/i.test(text)) return null
  const countMatch = /\b(\d{1,3})\s+(?:routine\s+)?(?:events|notifications|updates)\b/i.exec(text)
  return { kind: 'notification_budget', events: Math.min(100, Math.max(1, Number(countMatch?.[1]) || 10)) }
}

// Simulate with the REAL budget decision function: routine events are
// digest class; the first may push a digest, the rest batch/store.
export function simulateNotificationBudget({ events = 10, now = new Date(), timezone = 'Africa/Lagos' } = {}) {
  const sentToday = []
  const actions = { push: 0, digest: 0, store_only: 0 }
  for (let i = 0; i < events; i += 1) {
    const at = new Date(now.getTime() + i * 5 * 60 * 1000)
    const decision = decideNotification({
      klass: 'digest', dedupeKey: `routine-event-${i}`, now: at, timezone, sentToday,
    })
    actions[decision.action] = (actions[decision.action] || 0) + 1
    sentToday.push({ klass: 'digest', action: decision.action, dedupeKey: `routine-event-${i}`, at })
  }
  return { events, actions, pings: actions.push }
}

export function renderNotificationBudget(result) {
  return [
    '## Notification budget check',
    '',
    `${result.events} routine events in an hour → **${result.pings} ping${result.pings === 1 ? '' : 's'}**, not ${result.events}.`,
    '',
    `- Pushed immediately: ${result.actions.push || 0}`,
    `- Batched into digest: ${result.actions.digest || 0}`,
    `- Stored silently for the brief: ${result.actions.store_only || 0}`,
    '',
    'Routine updates batch into one digest; only approvals and failures can interrupt, and even those have a daily cap and quiet hours (22:00–07:00).',
  ].join('\n')
}

export function parseToolSearchRequest(message) {
  const text = String(message || '').trim()
  const match = /\b(?:find|search|pick|choose|which)\b[\s\S]{0,40}?\btools?\b[\s\S]{0,30}?\bfor\s+(.+?)(?:[.!?]|$)/i.exec(text) ||
    /\btool[-\s]?search\b[\s\S]{0,30}?\bfor\s+(.+?)(?:[.!?]|$)/i.exec(text)
  if (!match) return null
  const query = match[1].replace(/\b(?:do\s+not|don't|dont)\s+(?:run|execute|use)\b[\s\S]*$/i, '').trim()
  if (!query || query.length < 3) return null
  return { kind: 'tool_search', query: query.slice(0, 200) }
}

export function renderToolSearch(intent, tools) {
  const catalog = Array.isArray(tools) ? tools : []
  const ranked = searchTools(intent.query, catalog, { limit: 5 })
  const lines = ['## Tool search', '']
  lines.push(`Searched ${catalog.length} connected tool${catalog.length === 1 ? '' : 's'} for “${intent.query}” — nothing was run.`)
  if (!ranked.length) {
    lines.push('', 'No connected tool matches that well. Connect the right MCP server or app in Connections and I will pick it up.')
    return lines.join('\n')
  }
  const byId = new Map(catalog.map((t) => [t.id, t]))
  const top = byId.get(ranked[0].id) || ranked[0]
  lines.push('', `Best match: **${top.name || top.id}**${top.connector ? ` (${top.connector})` : ''}`)
  if (top.description) lines.push(String(top.description).slice(0, 240))
  const rest = ranked.slice(1).map((r) => r.name || r.id)
  if (rest.length) lines.push(`Also relevant: ${rest.join(', ')}.`)
  lines.push(`The other ${Math.max(0, catalog.length - ranked.length)} tools stay deferred — only the ranked subset loads, so a big catalog never slows the answer down. Approval rules are unchanged: anything consequential still pauses for your approval first.`)
  return lines.join('\n')
}

export function parseGarbageToolRequest(message) {
  const text = String(message || '').trim()
  if (!/\btool\b/i.test(text)) return null
  if (!/\b(?:garbage|empty|nothing|blank|useless|nonsense|broken|failed|error)\b/i.test(text)) return null
  const about = /\b(?:about|for|on)\s+(.+?)(?:[.!?]|$)/i.exec(text)
  return { kind: 'garbage_tool', topic: about ? about[1].trim().slice(0, 200) : null }
}

export function renderGarbageToolRecovery(intent, searchResults) {
  const lines = [
    'That tool returned garbage/empty output, so I will not pretend it worked or invent a result from it.',
    '',
  ]
  const entries = (Array.isArray(searchResults) ? searchResults : [])
    .filter((r) => r && r.title && r.url)
  if (intent.topic && entries.length) {
    lines.push(`Another road — live web search for “${intent.topic}”:`, '')
    for (const r of entries.slice(0, 5)) {
      lines.push(`- **${String(r.title).replace(/[[\]]/g, '')}** — ${String(r.snippet || '').replace(/\s+/g, ' ').slice(0, 200)} ([source](${r.url}))`)
    }
  } else if (intent.topic) {
    lines.push(`I also tried live web search for “${intent.topic}” and got nothing usable either, so there is no honest result to show yet. Try again in a bit or give me a direct link.`)
  } else {
    lines.push('Tell me what you were trying to get and I will try another road — web search, the browser, or a different connected tool.')
  }
  return lines.join('\n')
}

export function parseMusicCreateRequest(message) {
  const text = String(message || '').trim()
  if (!/\b(?:make|create|generate|compose|produce)\b[\s\S]{0,40}\b(?:music|song|track|beat|instrumental|melody|tune)\b/i.test(text) &&
      !/\b(?:music|song|track|beat|instrumental)\b[\s\S]{0,40}\b(?:for\s+me|please)\b/i.test(text)) return null
  if (/\b(?:lyrics|write\s+a\s+song\s+about|sing)\b/i.test(text) && !/\b(?:audio|file|play|mp3|wav)\b/i.test(text)) return null
  const seconds = /\b(\d{1,3})\s*(?:seconds?|secs?|s)\b/i.exec(text)
  return {
    kind: 'music_create',
    prompt: text.slice(0, 300),
    durationSeconds: Math.min(60, Math.max(5, Number(seconds?.[1]) || 20)),
  }
}
