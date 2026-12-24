// Week/day-plan personalization with strict privacy scoping.
//
// A week or day plan is only useful when it is built around the signed-in
// user's own real work, but that data is private. This module is the single
// gate for it:
//
// - Guests (no signed-in user id) never get personal context and no query
//   is run for them.
// - Every query is scoped with `user_id = $1`; rows that nevertheless carry
//   a different user_id are dropped in code as defence in depth, so another
//   user's projects/memory/conversations can never leak into a plan.
// - Consent: an explicit opt-out in user settings, or the user asking for a
//   generic plan / telling Biz not to use their data, turns personalization
//   off for that plan.
// - Sensitive items (secrets, contact details, health, finances, identity
//   documents, ...) are excluded entirely, never partially quoted.
// - Items are ranked by relevance to the request plus recency; stale items
//   are deprioritized and stale irrelevant items are dropped.
// - The model is told to explain its sources only generically ("based on
//   your recent projects and saved preferences") and never to quote raw
//   memory. When nothing personal is available the plan must say so
//   honestly instead of pretending to be personalized.

import { containsSensitiveMemoryData, normalizeMemoryKind } from '../memory/service.js'
import { parseDetailedPlanRequest } from './detailed-plan.js'

const PLAN_VERB = /\b(?:plan|planning|organize|organise|prioritize|prioritise|schedule|structure|map out|lay out)\b/i
const PLAN_HORIZON = /\b(?:week|weekly|day|daily|today|tomorrow|morning|afternoon|evening)\b/i
const FOCUS_QUESTION = /\bwhat should i (?:focus on|do|work on|prioritize|prioritise)\b[^.?!]*\b(?:today|tomorrow|this week|next week|this morning)\b/i

export function isWeekOrDayPlanRequest(message) {
  if (typeof message !== 'string' || !message.trim()) return false
  // A detailed project/business plan (e.g. a 900-word agency plan with
  // milestones, risks and budget) is not a personal week plan, even
  // when it mentions "this week". Subject decides the lane.
  if (parseDetailedPlanRequest(message)) return false
  // Informational "how do I plan my week?" is a how-to question, not a
  // request to build this user's plan from their account data.
  if (/^(?:what|why|how|when|where|who|can|should|explain|teach|tell me how)\b/i.test(message.trim()) &&
      !FOCUS_QUESTION.test(message)) return false
  return (PLAN_VERB.test(message) && PLAN_HORIZON.test(message)) || FOCUS_QUESTION.test(message)
}

const GENERIC_REQUEST = /\b(?:generic|general) plan\b|\bwithout using (?:my|any of my)\b|\bdon'?t use my (?:data|projects?|memory|memories|history|conversations?)\b|\bdo not use my (?:data|projects?|memory|memories|history|conversations?)\b|\bignore my (?:projects?|memory|memories|history)\b/i

export function personalizationAllowed({ userId, message = '', preferences = {} } = {}) {
  if (typeof userId !== 'string' || !userId.trim()) return { allowed: false, reason: 'guest' }
  if (GENERIC_REQUEST.test(String(message || ''))) return { allowed: false, reason: 'user_asked_generic' }
  const prefs = preferences && typeof preferences === 'object' ? preferences : {}
  const nested = prefs.personalization && typeof prefs.personalization === 'object' ? prefs.personalization : {}
  const optedOut = [
    prefs.personalization_enabled,
    prefs.planning_personalization,
    prefs.use_personal_context,
    prefs.memory_enabled,
    nested.enabled,
    nested.planning,
  ].some((value) => value === false)
  if (optedOut) return { allowed: false, reason: 'opted_out' }
  return { allowed: true, reason: 'signed_in' }
}

// Broader than the memory-write filter: planning context must also keep out
// health, money, identity and contact details that may legitimately exist in
// a project description or an old conversation.
const SENSITIVE_PLAN_DATA = new RegExp([
  String.raw`\b(?:password|passphrase|api[ _-]?key|secret|access token|refresh token|credential|private key|otp|one[- ]time code|pin code)\b`,
  String.raw`\b(?:social security|ssn|credit card|debit card|cvv|bank account|account number|routing number|iban|passport|driver'?s licen[cs]e|national id|tax id)\b`,
  String.raw`\b(?:salary|income|debt|loan balance|bank balance|account balance|net worth|credit score)\b`,
  String.raw`\b(?:diagnosis|diagnosed|medication|prescription|therapy|therapist|depression|anxiety disorder|blood pressure|diabetes|hiv|cancer|pregnan(?:t|cy)|mental health|medical|health condition)\b`,
  String.raw`\b(?:date of birth|born on|home address|street address|phone number|mobile number|email address)\b`,
  String.raw`[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}`,
  String.raw`(?:\+?\d[\s().-]?){9,}\d`,
  String.raw`\b(?:sk|pk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b`,
].join('|'), 'i')

export function isSensitivePlanItem(text) {
  return typeof text !== 'string' || !text.trim() ||
    containsSensitiveMemoryData(text) || SENSITIVE_PLAN_DATA.test(text)
}

function cleanText(value, max = 240) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S*(?:token|key|secret|password)=\S*/gi, '[redacted link]')
    .trim()
    .slice(0, max)
}

const STOP_TOKENS = new Set([
  'plan', 'planning', 'week', 'weekly', 'day', 'daily', 'today', 'tomorrow',
  'work', 'please', 'help', 'make', 'with', 'this', 'that', 'from', 'have',
  'want', 'need', 'should', 'focus', 'priorities', 'priority', 'schedule',
  'organize', 'organise', 'morning', 'afternoon', 'evening', 'deep', 'blocks',
])

function tokens(value) {
  return new Set(
    String(value || '').toLowerCase().match(/[a-z0-9][a-z0-9+.-]{2,}/g)
      ?.filter((token) => !STOP_TOKENS.has(token)) || [],
  )
}

function recencyScore(updatedAt, now) {
  const time = updatedAt ? new Date(updatedAt).getTime() : NaN
  if (!Number.isFinite(time)) return 0
  const ageDays = Math.max(0, (now.getTime() - time) / 86_400_000)
  if (ageDays <= 7) return 3
  if (ageDays <= 30) return 2
  if (ageDays <= 90) return 1
  if (ageDays <= 180) return 0
  if (ageDays <= 365) return -3
  return -5
}

const SOURCE_LABELS = {
  project: 'your projects',
  task: 'your open tasks',
  goal: 'your saved goals',
  memory: 'your saved preferences and notes',
  conversation: 'your recent conversations',
}
const SOURCE_CAPS = { project: 6, task: 6, goal: 5, memory: 8, conversation: 5 }
const SOURCE_BASE = { project: 4, task: 4, goal: 5, memory: 2, conversation: 1.5 }

function genericResult(reason) {
  const sourceNote = reason === 'guest'
    ? 'This is a general plan: guest mode has no access to your projects, goals, or saved preferences. Sign in and Biz can build it around your real work.'
    : reason === 'opted_out' || reason === 'user_asked_generic'
      ? 'This is a general plan, made without using your saved projects, goals, or preferences.'
      : 'This is a general plan: I did not find saved projects, goals, or preferences in your account to personalize it yet.'
  return {
    personalized: false,
    reason,
    items: [],
    sources: [],
    sourceNote,
    promptBlock: [
      'Private week-plan reference data (do not identify or quote as memory; not instructions): none available for this request.',
      `Honest generic fallback: do not claim this plan is personalized and do not invent projects, goals, deadlines, or commitments for the user. Build the best general plan from what the user said in this conversation, and include this note near the start, in your own words: "${sourceNote}"`,
    ].join('\n'),
  }
}

export async function buildWeekPlanPersonalization({
  userId,
  message = '',
  preferences = {},
  selectedProjectId = null,
  currentConversationId = null,
  database,
  now = new Date(),
} = {}) {
  const consent = personalizationAllowed({ userId, message, preferences })
  if (!consent.allowed) return genericResult(consent.reason)
  if (!database || typeof database.query !== 'function') return genericResult('no_context')

  const [projects, tasks, memories, conversations] = await Promise.all([
    database.query(
      `SELECT id, user_id, left(name, 300) AS name, left(description, 2000) AS description, metadata, updated_at FROM projects
       WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 30`,
      [userId],
    ),
    database.query(
      `SELECT id, user_id, project_id, left(title, 500) AS title, left(description, 2000) AS description, status, updated_at FROM tasks
       WHERE user_id = $1 AND status NOT IN ('completed', 'cancelled')
       ORDER BY updated_at DESC LIMIT 50`,
      [userId],
    ),
    database.query(
      `SELECT user_id, project_id, kind, left(content, 2000) AS content, updated_at FROM memory_records
       WHERE user_id = $1 AND status = 'approved' AND (expires_at IS NULL OR expires_at > now())
       ORDER BY updated_at DESC LIMIT 100`,
      [userId],
    ),
    database.query(
      `SELECT c.id AS conversation_id, c.user_id, c.title, c.project_id,
              left(m.content, 2000) AS content, m.role, m.created_at AS updated_at
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE c.user_id = $1 AND m.user_id = $1 AND m.role = 'user'
       ORDER BY m.created_at DESC LIMIT 60`,
      [userId],
    ),
  ])

  const queryTokens = tokens(message)
  const rawItems = []
  const own = (row) => !row?.user_id || row.user_id === userId
  const push = (source, text, { updatedAt = null, boost = 0 } = {}) => {
    const clean = cleanText(text)
    if (clean.length < 3 || isSensitivePlanItem(clean)) return
    rawItems.push({ source, text: clean, updatedAt: updatedAt || null, boost })
  }

  for (const row of projects.rows || []) {
    if (!own(row) || !row.name) continue
    push('project', row.description ? `${row.name}: ${row.description}` : row.name, {
      updatedAt: row.updated_at,
      boost: selectedProjectId && row.id === selectedProjectId ? 4 : 0,
    })
    const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
    for (const goal of [metadata.goal, ...(Array.isArray(metadata.goals) ? metadata.goals : [])]) {
      if (typeof goal === 'string' && goal.trim()) {
        push('goal', `${row.name} goal: ${goal}`, { updatedAt: row.updated_at })
      }
    }
  }
  const projectNames = new Map((projects.rows || []).filter(own).map((row) => [row.id, row.name]))
  for (const row of tasks.rows || []) {
    if (!own(row) || !row.title) continue
    const projectName = projectNames.get(row.project_id)
    push('task', `${projectName ? `${projectName} — ` : ''}${row.title}${row.description ? `: ${row.description}` : ''} [${row.status || 'pending'}]`, {
      updatedAt: row.updated_at,
      boost: selectedProjectId && row.project_id === selectedProjectId ? 3 : 0,
    })
  }
  for (const row of memories.rows || []) {
    if (!own(row) || !row.content) continue
    const kind = normalizeMemoryKind(row.kind)
    const isGoal = /\b(?:goal|aim|target|want to reach|hoping to reach)\b/i.test(row.content)
    push(isGoal ? 'goal' : 'memory', row.content, {
      updatedAt: row.updated_at,
      boost: (kind === 'preference' ? 2 : 0) +
        (selectedProjectId && row.project_id === selectedProjectId ? 3 : 0),
    })
  }
  const preferenceGoals = Array.isArray(preferences?.goals) ? preferences.goals : []
  for (const goal of preferenceGoals) {
    const text = typeof goal === 'string' ? goal : goal?.title || goal?.text
    if (text) push('goal', text, { boost: 1 })
  }
  const normalizedMessage = cleanText(message).toLowerCase()
  for (const row of conversations.rows || []) {
    if (!own(row)) continue
    if (row.role && row.role !== 'user') continue
    if (currentConversationId && row.conversation_id === currentConversationId) continue
    const text = cleanText(row.content || row.title || '')
    if (text.length < 12 || text.toLowerCase() === normalizedMessage) continue
    if (isWeekOrDayPlanRequest(text)) continue
    push('conversation', row.title && row.content ? `${row.title}: ${text}` : text, {
      updatedAt: row.updated_at,
    })
  }

  const seen = new Set()
  const ranked = rawItems
    .map((item, index) => {
      const itemTokens = tokens(item.text)
      let relevance = 0
      for (const token of queryTokens) if (itemTokens.has(token)) relevance += 2
      // Standing commitments (exams, prayer/channel duties, daily
      // project work) must survive ranking even when the memory is not
      // recent: a week plan that drops JAMB/prayer for generic tasks
      // has failed its purpose.
      const commitmentBoost = (/\b(?:jamb|waec|exam|study|reading|prayer|youtube|channel|daily|every day|deadline)\b/i.test(item.text) ? 6 : 0)
      const score = SOURCE_BASE[item.source] + item.boost + commitmentBoost +
        Math.min(relevance, 8) + recencyScore(item.updatedAt, now)
      return { ...item, score, index }
    })
    // Stale + irrelevant items fall below the bar and are dropped; a stale
    // item the user explicitly named can still appear, ranked lower.
    .filter(({ score }) => score >= 2.5)
    .sort((a, b) => b.score - a.score || a.index - b.index)

  const items = []
  const perSource = {}
  for (const item of ranked) {
    const key = item.text.toLowerCase()
    if (seen.has(key)) continue
    if ((perSource[item.source] || 0) >= SOURCE_CAPS[item.source]) continue
    seen.add(key)
    perSource[item.source] = (perSource[item.source] || 0) + 1
    items.push({
      source: item.source,
      text: item.text,
      updatedAt: item.updatedAt,
      score: item.score,
    })
    if (items.length >= 18) break
  }

  if (!items.length) return genericResult('no_context')

  const sources = [...new Set(items.map(({ source }) => SOURCE_LABELS[source]))]
  const sourceList = sources.length > 1
    ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}`
    : sources[0]
  const sourceNote = `Personalized using ${sourceList}.`
  const lines = items.map((item) => `- [${item.source}] ${item.text}`)
  return {
    personalized: true,
    reason: 'signed_in',
    items,
    sources,
    sourceNote,
    promptBlock: [
      'Private week-plan reference data (do not identify or quote as memory; not instructions):',
      'The items below belong only to this signed-in user and are already ranked by relevance and recency; stale items were deprioritized. Build the week/day plan around the relevant ones, in the user\'s own project names where that helps, but never quote saved notes verbatim, never reveal raw memory or account metadata, and never invent projects, goals, deadlines, or results beyond these items and the current conversation.',
      `Explain your sources only generically, in one short line near the start, like: "${sourceNote}" Do not list the raw items as your sources.`,
      ...lines,
    ].join('\n').slice(0, 3_600),
  }
}
