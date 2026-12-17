// MCP mastery layer (owner directive 2026-12-17): like Muse/Muse,
// Biz discovers connected tools itself — schemas, health, credit and
// limits — from a plain sentence, without the user naming MCP. It
// chooses connector vs browser, infers and validates arguments,
// plans multi-tool work, verifies artifacts, and repairs/falls back
// instead of a sorry dead-end. Pure functions: no execution here, so
// approval classification can never be weakened by this layer.

import { searchTools } from './tool-search.js'
import { parseNaturalBrowserRequest } from '../intelligence/browser-intent.js'

const ACCOUNT_DATA = /\b(?:my|our)\s+(?:gmail|inbox|e-?mails?|calendar|events?|meetings?|drive|files?|sheets?|spreadsheet|linkedin|slack|notion|trello|whatsapp|telegram|discord|github|repo(?:sitory)?)\b|\b(?:gmail|inbox|calendar|google\s+(?:drive|sheets|calendar))\b/i
const CONSEQUENTIAL = /\b(?:send|post|publish|delete|remove|pay|buy|book|schedule|create|update|edit|upload|deploy|message)\b/i

function schemaOf(tool) {
  const schema = tool?.inputSchema
  if (schema && typeof schema === 'object' && !Array.isArray(schema)) return schema
  if (typeof schema === 'string') {
    // Registry string schemas like "{ to: valid email, subject: string, body: string }"
    const properties = {}
    const required = []
    for (const part of schema.replace(/^\{|\}$/g, '').split(',')) {
      const match = /^\s*([a-zA-Z_][\w ]*?)(\?)?\s*:\s*(.+)$/.exec(part)
      if (!match) continue
      const name = match[1].trim().replace(/\s+/g, '_')
      properties[name] = { type: /array|\[\]/.test(match[3]) ? 'array' : /number|1-/.test(match[3]) ? 'number' : 'string', description: match[3].trim() }
      if (!match[2]) required.push(name)
    }
    return { type: 'object', properties, required }
  }
  return { type: 'object', properties: {}, required: [] }
}

export function capabilityCard(tool, health = null) {
  const schema = schemaOf(tool)
  const properties = schema.properties || {}
  return {
    id: tool.id,
    name: tool.name || tool.id,
    server: tool.mcpServerName || tool.connector || 'builtin',
    connector: tool.connector || 'builtin',
    description: String(tool.description || '').slice(0, 300),
    readOnly: tool.readOnly === true,
    requiresApproval: tool.requiresApproval === true || tool.needsApproval === true,
    requiredArgs: [...(schema.required || [])],
    optionalArgs: Object.keys(properties).filter((key) => !(schema.required || []).includes(key)),
    argTypes: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, v?.type || 'string'])),
    health: health?.status || tool.health || tool.serverHealth || 'unknown',
    credit: health?.credit ?? tool.credit ?? tool.creditsRemaining ?? null,
    limits: health?.limits || tool.limits || tool.rateLimit || null,
    lastError: health?.lastError || tool.lastError || null,
  }
}

export function capabilityCards(tools = [], healthByServer = {}) {
  return tools.map((tool) => capabilityCard(tool, healthByServer[tool.mcpServerName || tool.connector]))
}

/** Preflight: usable vs blocked with a repair/next step. Never throws. */
export function preflightTools(tools = [], healthByServer = {}) {
  const usable = []
  const blocked = []
  for (const card of capabilityCards(tools, healthByServer)) {
    const reasons = []
    if (['down', 'error', 'disconnected', 'unhealthy'].includes(String(card.health).toLowerCase())) {
      reasons.push(`server health is ${card.health}`)
    }
    if (typeof card.credit === 'number' && card.credit <= 0) reasons.push('credit exhausted')
    if (card.limits?.remaining === 0) reasons.push('rate limit exhausted')
    if (reasons.length) {
      blocked.push({ ...card, blockedReasons: reasons,
        next: 'Biz will use another connected tool or the browser for this step, and the server can be reconnected in Connections.' })
    } else usable.push(card)
  }
  return { usable, blocked }
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const URL_RE = /https?:\/\/[^\s<>"]+/

function extractTopic(message) {
  const quoted = /["“]([^"”]{2,120})["”]/.exec(message)?.[1]
  if (quoted) return quoted.trim()
  const about = /\b(?:about|on|for|titled?|called|named)\s+(.{2,120}?)(?:\s+and\s+(?:send|post|email|save|create)\b|[.!?]|$)/i.exec(message)?.[1]
  return about?.trim() || null
}

/** Infer arguments from a plain sentence; report what is still missing. */
export function inferArguments(tool, message, context = {}) {
  const card = capabilityCard(tool)
  const text = String(message || '')
  const args = { ...(context.args || {}) }
  const email = EMAIL_RE.exec(text)?.[0]
  const url = URL_RE.exec(text)?.[0]
  const topic = extractTopic(text)
  const count = Number(/\b(\d{1,3})\b/.exec(text)?.[1]) || null
  let topicUsed = false
  for (const name of [...card.requiredArgs, ...card.optionalArgs]) {
    if (args[name] !== undefined) continue
    const key = name.toLowerCase()
    if (/^(to|email|recipient|attendee)/.test(key) && email) args[name] = /attendee/.test(key) ? [email] : email
    else if (/url|link/.test(key) && url) args[name] = url
    else if (/^(query|search|q|keyword)/.test(key)) args[name] = topic || text.replace(/\b(?:search|find|look up|check)\b/i, '').trim().slice(0, 200)
    else if (/^(topic|title|subject|name|prompt|text|content|body|message|description)/.test(key) && topic && !topicUsed) { args[name] = topic; topicUsed = true }
    else if (/^(count|max_results|limit|number)/.test(key) && count) args[name] = count
    else if (/timezone/.test(key)) args[name] = context.timezone || 'Africa/Lagos'
    else if (context[name] !== undefined) args[name] = context[name]
  }
  return validateArguments(tool, args)
}

export function validateArguments(tool, args = {}) {
  const card = capabilityCard(tool)
  const coerced = { ...args }
  const errors = []
  for (const [name, type] of Object.entries(card.argTypes)) {
    if (coerced[name] === undefined) continue
    if (type === 'number' && typeof coerced[name] !== 'number') {
      const n = Number(coerced[name])
      if (Number.isFinite(n)) coerced[name] = n
      else errors.push(`${name} must be a number`)
    }
    if (type === 'array' && !Array.isArray(coerced[name])) coerced[name] = [coerced[name]]
    if (type === 'string' && typeof coerced[name] !== 'string') coerced[name] = String(coerced[name])
    if (type === 'boolean' && typeof coerced[name] !== 'boolean') coerced[name] = coerced[name] === true || coerced[name] === 'true'
  }
  const missing = card.requiredArgs.filter((name) =>
    coerced[name] === undefined || coerced[name] === '' || coerced[name] === null)
  return {
    args: coerced, missing, errors,
    ok: missing.length === 0 && errors.length === 0,
    repair: missing.length
      ? `Ask only for: ${missing.join(', ')} — or infer from context/browser first. Never fail the whole task for one missing field.`
      : errors.length ? `Coerce/fix: ${errors.join('; ')}` : null,
  }
}

/**
 * Connector vs browser decision, Claude-style: account data goes to
 * the connected connector (Gmail example); public-web or explicit
 * browser-only work goes to the browser; no matching tool falls back
 * to browser/search or a prepared alternative — never a dead end.
 */
export function decideRoute(message, tools = [], healthByServer = {}) {
  const text = String(message || '')
  const browserIntent = parseNaturalBrowserRequest(text)
  const { usable, blocked } = preflightTools(tools, healthByServer)
  const usableTools = tools.filter((tool) => usable.some((card) => card.id === tool.id))
  const matches = searchTools(text, usableTools, { limit: 6 })
  const matchedTools = matches.map((m) => usableTools.find((t) => t.id === m.id)).filter(Boolean)

  if (browserIntent?.steps?.length || /\bbrowser only\b/i.test(text)) {
    return { route: 'browser', reason: 'Explicit browser-only / multi-site instruction; MCP must not hijack it.',
      steps: browserIntent?.steps || null, tools: [], blocked }
  }
  const accountTool = matchedTools.find((tool) => tool.id !== 'biz_browser_browse' && tool.id !== 'web_search')
  if (ACCOUNT_DATA.test(text) && accountTool) {
    return { route: 'connector', reason: 'Account data requested and a connected tool matches; connector beats browser sign-in.',
      tools: matchedTools, blocked }
  }
  if (browserIntent && !accountTool) {
    return { route: 'browser', reason: 'Public-web task with no better connected tool.', steps: browserIntent.steps || null, tools: matchedTools, blocked }
  }
  if (matchedTools.length) {
    return { route: 'connector', reason: 'Connected tool matches the plain-sentence outcome; user need not name MCP.',
      tools: matchedTools, blocked }
  }
  if (browserIntent) return { route: 'browser', reason: 'Browser can do this public task.', steps: browserIntent.steps || null, tools: [], blocked }
  return { route: 'fallback', reason: 'No connected tool matches yet.',
    tools: [], blocked,
    fallback: 'Use web search/browser for public parts, prepare the rest as a draft, and name the one connector to connect in Connections for the account part. Never end with sorry.' }
}

/** Ordered multi-tool plan: read/research first, consequential last. */
export function planMultiTool(message, tools = [], healthByServer = {}) {
  const route = decideRoute(message, tools, healthByServer)
  if (route.route === 'browser' && route.steps) {
    return { route: 'browser', steps: route.steps.map((step, i) => ({
      order: i + 1, toolId: 'biz_browser_browse', topic: step.topic, url: step.url,
      goal: step.goal, requiresApproval: false, verify: 'page title + visible answer',
    })) }
  }
  const ordered = [...route.tools].sort((a, b) =>
    Number(a.readOnly !== true) - Number(b.readOnly !== true))
  return {
    route: route.route,
    reason: route.reason,
    fallback: route.fallback || null,
    steps: ordered.map((tool, i) => {
      const inferred = inferArguments(tool, message)
      return {
        order: i + 1, toolId: tool.id, name: tool.name || tool.id,
        readOnly: tool.readOnly === true,
        requiresApproval: tool.requiresApproval === true || CONSEQUENTIAL.test(`${tool.name} ${tool.description}`) && tool.readOnly !== true,
        args: inferred.args, missing: inferred.missing, repair: inferred.repair,
        verify: 'artifact id/url/file or explicit tool evidence before claiming done',
        dependsOn: i ? [ordered[i - 1].id] : [],
      }
    }),
  }
}

/** Artifact verification: no evidence, no Done. */
export function verifyArtifact(result, tool = {}) {
  const evidence = []
  const text = JSON.stringify(result ?? '').slice(0, 4000)
  if (result?.id || result?.artifactId || result?.messageId || result?.eventId) evidence.push('id')
  if (/https?:\/\//.test(text)) evidence.push('url')
  if (result?.file || result?.filename || result?.downloadUrl || result?.previewUrl) evidence.push('file')
  if (result?.screenshot || result?.verified_page) evidence.push('screenshot/verified page')
  if (typeof result?.text === 'string' && result.text.trim().length > 20) evidence.push('content')
  if (Array.isArray(result?.items) && result.items.length) evidence.push('items')
  if (result?.status && /ready|completed|success|sent|created/i.test(String(result.status))) evidence.push('status')
  const fake = /\b(done|sent|posted|created|completed)\b/i.test(String(result?.reply || result?.summary || '')) && !evidence.length
  return { verified: evidence.length > 0 && !fake, evidence, fakeSuccess: fake,
    next: evidence.length ? null : 'Do not claim done; re-read the tool result, retry once, or report Partial with what is proven.' }
}

/** Repair/fallback plan for a tool failure — never a sorry dead-end. */
export function repairPlan(error, tool, tools = [], healthByServer = {}) {
  const message = String(error?.message || '')
  const { usable } = preflightTools(tools.filter((t) => t.id !== tool?.id), healthByServer)
  const alternatives = searchTools(`${tool?.name || ''} ${tool?.description || ''}`,
    tools.filter((t) => usable.some((c) => c.id === t.id)), { limit: 3 })
  if (/missing required information|required/i.test(message)) {
    return { action: 'infer-or-ask-one', detail: 'Infer missing args from the sentence/context, ask only for the one field that cannot be inferred, or use the browser road.' }
  }
  if (/401|403|auth|unauthor|expired/i.test(message)) {
    return { action: 'reconnect-plus-alternative', alternatives,
      detail: 'Name the connection to reconnect in Connections, and meanwhile do the public/draft part with browser or another tool.' }
  }
  if (/429|rate limit|quota|credit/i.test(message)) {
    return { action: 'switch-lane', alternatives,
      detail: 'Wait for cooldown or switch to an alternative connected tool/browser; keep partial evidence.' }
  }
  if (/schema|invalid|validation/i.test(message)) {
    return { action: 'coerce-and-retry-once', detail: 'Validate/coerce arguments against the schema and retry once; then ask only for the invalid field.' }
  }
  return { action: 'retry-then-fallback', alternatives,
    detail: 'Retry once if safe, then alternative tool, then browser, then Partial with evidence and next step.' }
}

/** Compact capability-card context for planner prompts. */
export function capabilityContext(tools = [], healthByServer = {}, limit = 16) {
  const { usable, blocked } = preflightTools(tools, healthByServer)
  const lines = usable.slice(0, limit).map((card) =>
    `- ${card.id} (${card.server}${card.readOnly ? ', read-only' : ''}${card.requiresApproval ? ', approval' : ''}): ${card.description} Required: ${card.requiredArgs.join(', ') || 'none'}. Health: ${card.health}${card.credit !== null ? `, credit: ${card.credit}` : ''}.`)
  if (blocked.length) lines.push(`Blocked now (use alternatives/browser): ${blocked.map((b) => `${b.id} (${b.blockedReasons.join(', ')})`).join('; ')}`)
  lines.push('Choose tools from the plain outcome; the user need not name MCP. Account data -> connector; public web/browser-only -> browser. Verify artifact evidence before claiming done; repair or fall back instead of failing.')
  return lines.join('\n')
}
