// MCP mastery layer (owner directive 2026-12-17): like Muse/Muse,
// Biz discovers connected tools itself — schemas, health, credit and
// limits — from a plain sentence, without the user naming MCP. It
// chooses connector vs browser, infers and validates arguments,
// plans multi-tool work, verifies artifacts, and repairs/falls back
// instead of a sorry dead-end. Pure functions: no execution here, so
// approval classification can never be weakened by this layer.

import { searchTools } from './tool-search.js'
import { canonicalMcpToolName, mcpQualifiedName } from './tool-name.js'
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
    qualifiedName: tool.qualifiedName || (tool.mcpServerName && tool.mcpToolName ? mcpQualifiedName(tool.mcpServerName, tool.mcpToolName) : null),
    connector: tool.connector || 'builtin',
    description: String(tool.description || '').slice(0, 300),
    readOnly: tool.readOnly === true || tool.annotations?.readOnlyHint === true,
    requiresApproval: tool.requiresApproval === true || tool.needsApproval === true || tool.annotations?.destructiveHint === true || tool.annotations?.readOnlyHint === false,
    argDetails: Object.fromEntries(Object.entries(properties).map(([k,v])=>[k,{type:v?.type||(v?.enum?'string':'string'),enum:v?.enum||null,format:v?.format||null,default:v?.default??null,description:String(v?.description||'').slice(0,160)}])),
    requiredArgs: [...(schema.required || [])],
    optionalArgs: Object.keys(properties).filter((key) => !(schema.required || []).includes(key)),
    argTypes: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, v?.type || 'string'])),
    health: health?.status || tool.health || tool.serverHealth || tool.connectionStatus || 'unknown',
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
    if (['down', 'error', 'disconnected', 'unhealthy', 'failed', 'offline'].includes(String(card.health).toLowerCase())) {
      reasons.push(`server health is ${card.health}`)
    }
    if (card.credit !== null && card.credit !== undefined && Number.isFinite(Number(card.credit)) && Number(card.credit) <= 0) reasons.push('credit exhausted')
    if (Number(card.limits?.remaining) === 0 && card.limits?.remaining !== undefined) reasons.push('rate limit exhausted')
    if (reasons.length) {
      blocked.push({ ...card, blockedReasons: reasons,
        next: 'Biz will use another connected tool or the browser for this step, and the server can be reconnected in Connections.' })
    } else usable.push(card)
  }
  return { usable, blocked }
}


function toolRank(tool) {
  const health = String(tool.health || tool.connectionStatus || 'unknown').toLowerCase()
  let score = ['connected','ok','healthy'].includes(health) ? 40 : health === 'unknown' ? 10 : -40
  if (typeof tool.credit === 'number') score += tool.credit > 0 ? 15 : -30
  if (tool.limits?.remaining === 0) score -= 30
  if (tool.requiresApproval !== true) score += 5
  const tested = Date.parse(tool.lastTestedAt || '')
  if (Number.isFinite(tested)) score += Math.max(0, 5 - (Date.now()-tested)/86400000)
  score += Math.min(5, Math.max(0, Number(tool.learnedSuccesses)||0))
  return score
}
function equivalenceKey(tool) {
  if (tool.connector !== 'mcp') return null
  const canonical = canonicalMcpToolName(tool.mcpToolName || tool.name || tool.id)
  if (!canonical) return null
  const card = capabilityCard(tool)
  return `${canonical}|${card.requiredArgs.slice().sort().join(',')}`
}
/** Duplicate MCP servers stay connected; routing chooses one primary and
 * keeps the rest as executable alternates for repair. Nothing is deleted. */
export function dedupeEquivalentTools(tools = [], { pinnedIds=[] } = {}) {
  const groups = new Map(); const passthrough=[]
  for (const tool of tools) {
    const key=equivalenceKey(tool)
    if (!key) { passthrough.push(tool); continue }
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(tool)
  }
  const chosen=[]
  for (const group of groups.values()) {
    const pinned=new Set(pinnedIds); const ranked=[...group].sort((a,b)=>(toolRank(b)+(pinned.has(b.id)?1000:0))-(toolRank(a)+(pinned.has(a.id)?1000:0))||String(a.id).localeCompare(String(b.id)))
    const [primary,...alternates]=ranked
    chosen.push(alternates.length ? {...primary, duplicateAlternates: alternates.map(t=>({id:t.id,server:t.mcpServerName||null,health:t.health||t.connectionStatus||'unknown',credit:t.credit??null}))} : primary)
  }
  // Preserve original order of chosen primaries/passthrough.
  const chosenById=new Map(chosen.map(t=>[t.id,t]))
  return tools.flatMap(t=>chosenById.has(t.id)?[chosenById.get(t.id)]:passthrough.includes(t)?[t]:[])
}

function findNumber(value, names, depth=0) {
  if (!value || typeof value!=='object' || depth>4) return null
  for (const [k,v] of Object.entries(value)) {
    const key=k.toLowerCase().replace(/[^a-z]/g,'')
    if (names.includes(key) && Number.isFinite(Number(v)) && typeof v!=='boolean') return Number(v)
  }
  for (const v of Object.values(value)) { const found=findNumber(v,names,depth+1); if(found!==null) return found }
  return null
}
/** Extract only server-exposed health/credit/limits. Unknown stays null. */
export function extractHealthProbe(source = {}) {
  const pools=[source, source.serverInfo, source._meta, source.meta, source.health, source.usage, source.structuredContent,
    ...(Array.isArray(source.tools)?source.tools.flatMap(t=>[t?._meta,t?.annotations]):[]),
    ...(Array.isArray(source.resources)?source.resources.flatMap(r=>[r?._meta,r]):[]),
    ...(Array.isArray(source.content)?source.content.map(c=>{try{return JSON.parse(c.text)}catch{return null}}):[])]
  let credit=null, remaining=null
  for (const pool of pools) {
    credit ??= findNumber(pool,['credit','credits','creditsremaining','remainingcredits','balance','quotaRemaining'.toLowerCase(),'remainingquota'])
    remaining ??= findNumber(pool,['ratelimitremaining','requestsremaining','remainingrequests','remaining'])
    if (credit!==null && remaining!==null) break
  }
  const statusText=JSON.stringify(source).slice(0,2000)
  const status=/\b(?:unhealthy|offline|down|failed)\b/i.test(statusText) && source.connectionStatus!=='connected' ? 'failed' : null
  return { credit, limits: remaining===null?null:{remaining}, status,
    source: credit!==null||remaining!==null?'server-exposed':'unknown' }
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const URL_RE = /https?:\/\/[^\s<>"]+/

function extractTopic(message) {
  const quoted = /["“]([^"”]{2,120})["”]/.exec(message)?.[1]
  if (quoted) return quoted.trim()
  const media = /\b(?:image|picture|photo|song|music|video)\s+(?:of|showing|depicting)\s+(.{2,120}?)(?:[.!?]|$)/i.exec(message)?.[1]
  if (media) return media.trim()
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
  for (const name of card.requiredArgs) { // optional args never invented
    if (args[name] !== undefined) continue
    const key = name.toLowerCase()
    if (/^(to|email|recipient|attendee)/.test(key) && email) args[name] = /attendee/.test(key) ? [email] : email
    else if (/url|link/.test(key) && url) args[name] = url
    else if (/^(query|search|q|keyword)/.test(key)) args[name] = topic || text.replace(/\b(?:search|find|look up|check)\b/i, '').trim().slice(0, 200)
    else if (/^(topic|title|subject|name|prompt|text|content|body|message|description)/.test(key) && topic && !topicUsed) { args[name] = topic; topicUsed = true }
    else if (/^(count|max_results|limit|number|days|hours|weeks|quantity|amount)/.test(key) && count) args[name] = count
    else if (/^(city|location|place|destination|origin|address|region|country)/.test(key)) {
      // Grounded place: quoted text or a capitalised place after in/for.
      // Never invent a place the sentence does not name.
      const place = topic || /\b(?:in|for|at)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)\b/.exec(text)?.[1]
      if (place && !/^(the|a|an)$/i.test(place)) args[name] = place.trim()
    }
    else if (/timezone/.test(key)) args[name] = context.timezone || 'Africa/Lagos'
    else if (card.argDetails?.[name]?.enum?.length) { const hit=card.argDetails[name].enum.find(v=>new RegExp(`\\b${String(v).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`,'i').test(text)); if(hit!==undefined) args[name]=hit; else if(card.argDetails[name].default!==null) args[name]=card.argDetails[name].default }
    else if (card.argTypes[name]==='boolean') { if(/\b(?:yes|true|enable|on)\b/i.test(text)) args[name]=true; else if(/\b(?:no|false|disable|off)\b/i.test(text)) args[name]=false }
    else if (/date|time|when|deadline/.test(key)) { const d=/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/.exec(text)?.[0]; if(d) args[name]=d }
    else if (/path|file|filename/.test(key)) { const f=/(?:[\w.-]+\/)+[\w.-]+|\b[\w.-]+\.[a-z0-9]{2,5}\b/i.exec(text)?.[0]; if(f) args[name]=f }
    else if (card.argDetails?.[name]?.default !== null && card.argDetails?.[name]?.default !== undefined) args[name]=card.argDetails[name].default
    else if (context[name] !== undefined) args[name] = context[name]
  }
  return validateArguments(tool, args)
}

export function validateArguments(tool, args = {}) {
  const card = capabilityCard(tool)
  const coerced = { ...args }
  const schema = schemaOf(tool)
  if (schema.additionalProperties === false) for (const k of Object.keys(coerced)) if (!(k in card.argTypes)) delete coerced[k]
  const errors = []
  for (const [name, type] of Object.entries(card.argTypes)) {
    if (coerced[name] === undefined) continue
    if ((type === 'number' || type === 'integer') && typeof coerced[name] !== 'number') {
      const n = Number(coerced[name])
      if (Number.isFinite(n)) coerced[name] = type === 'integer' ? Math.trunc(n) : n
      else errors.push(`${name} must be a number`)
    }
    if (type === 'array' && !Array.isArray(coerced[name])) coerced[name] = [coerced[name]]
    if (type === 'string' && typeof coerced[name] !== 'string') coerced[name] = String(coerced[name])
    if (card.argDetails?.[name]?.enum?.length && !card.argDetails[name].enum.includes(coerced[name])) errors.push(`${name} must be one of: ${card.argDetails[name].enum.join(', ')}`)
    if (type === 'boolean' && typeof coerced[name] !== 'boolean') coerced[name] = coerced[name] === true || coerced[name] === 'true'
  }
  const missing = card.requiredArgs.filter((name) =>
    coerced[name] === undefined || coerced[name] === '' || coerced[name] === null || (Array.isArray(coerced[name]) && coerced[name].length === 0))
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
  const usableTools = dedupeEquivalentTools(tools.filter((tool) => usable.some((card) => card.id === tool.id)))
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
  const consequentialRequested = /\b(?:send|email|post|publish|delete|remove|pay|buy|book|schedule|create|update|edit|upload|deploy|message)\b/i.test(message)
  const ordered = [...route.tools]
    .filter((tool) => consequentialRequested || tool.requiresApproval !== true || (/\b(?:generate|create|make|draw|render|produce)\b/i.test(`${tool.name} ${tool.description}`) && /\b(?:image|picture|photo|audio|music|song|video)\b/i.test(`${tool.name} ${tool.description}`) && !/\b(?:send|post|publish|share|upload|delete|pay)\b/i.test(`${tool.name} ${tool.description}`)))
    .sort((a, b) => Number(a.readOnly !== true) - Number(b.readOnly !== true))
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


/** Execute a plain-request multi-tool plan in order, feeding each verified
 * summary into the next step's missing topic/query/prompt fields. Approval
 * steps are never executed here; the chain pauses honestly for approval. */
export async function executeToolChain({ message, tools = [], execute, healthByServer = {} }) {
  if (typeof execute !== 'function') throw new TypeError('Tool chain requires an execute function.')
  const plan = planMultiTool(message, tools, healthByServer)
  const results=[]; let previousSummary=''
  for (const step of plan.steps) {
    if (step.requiresApproval) return { status:'awaiting_approval', plan, results, pendingStep:step }
    const tool=tools.find(t=>t.id===step.toolId)
    const args={...step.args}
    if (previousSummary) {
      for (const name of capabilityCard(tool||{}).requiredArgs) {
        if (args[name]===undefined && /^(query|search|q|keyword|topic|title|prompt|text|content|body|message|description)$/i.test(name)) args[name]=previousSummary.slice(0,500)
      }
    }
    const checked=validateArguments(tool||{},args)
    if (!checked.ok) return { status:'awaiting_input', plan, results, pendingStep:step, missing:checked.missing, errors:checked.errors }
    const output=await execute({ tool, toolId:step.toolId, input:checked.args, previousSummary, step })
    const summary=summarizeToolResult(output, tool||{id:step.toolId})
    const verified=verifyArtifact(output, tool||{}).verified || !/Partial|no usable|reported an error/.test(summary)
    results.push({toolId:step.toolId,input:checked.args,output,summary,verified})
    if (!verified) return { status:'partial', plan, results }
    previousSummary=summary
  }
  return { status: results.length?'completed':'fallback', plan, results }
}

/** Artifact verification: no evidence, no Done. */
export function verifyArtifact(result, tool = {}) {
  const evidence = []
  if (result?.isError) return { verified:false, evidence, fakeSuccess:false, next:'Tool reported an error; repair/alternate/browser, never claim done.' }
  if (result?.structuredContent && typeof result.structuredContent==='object' && Object.keys(result.structuredContent).length) evidence.push('structuredContent')
  for (const item of (Array.isArray(result?.content)?result.content:[])) { if(['image','audio','resource','resource_link'].includes(item?.type)) evidence.push(item.type); if(item?.type==='text' && String(item.text||'').trim().length>0) evidence.push('content') }
  const text = JSON.stringify(result ?? '').slice(0, 4000)
  if (result?.id || result?.artifactId || result?.messageId || result?.eventId) evidence.push('id')
  if (/https?:\/\//.test(text)) evidence.push('url')
  if (result?.file || result?.filename || result?.downloadUrl || result?.previewUrl) evidence.push('file')
  if (result?.screenshot || result?.verified_page) evidence.push('screenshot/verified page')
  if (typeof result?.text === 'string' && result.text.trim().length > 0) evidence.push('content')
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
  const duplicateNotes = tools.filter(t=>t.duplicateAlternates?.length).map(t=>`Duplicate MCP choice: ${t.id} primary; alternates kept connected for repair: ${t.duplicateAlternates.map(a=>a.id).join(', ')}.`)
  const lines = [...duplicateNotes, ...usable.slice(0, limit).map((card) =>
    `- ${card.id}${card.qualifiedName ? ` [${card.qualifiedName}]` : ''} (${card.server}${card.readOnly ? ', read-only' : ''}${card.requiresApproval ? ', approval' : ''}): ${card.description} Required: ${card.requiredArgs.map((a) => `${a}:${card.argTypes[a] || 'string'}`).join(', ') || 'none'}. Optional: ${card.optionalArgs.join(', ') || 'none'}. Health: ${card.health}${card.credit !== null ? `, credit: ${card.credit}` : ', credit: unknown'}${card.limits ? `, limits: ${JSON.stringify(card.limits).slice(0, 120)}` : ''}.`)]
  if (blocked.length) lines.push(`Blocked now (use alternatives/browser): ${blocked.map((b) => `${b.id} (${b.blockedReasons.join(', ')})`).join('; ')}`)
  lines.push('Choose tools from the plain outcome; the user need not name MCP. Account data -> connector; public web/browser-only -> browser. Verify artifact evidence before claiming done; repair or fall back instead of failing.')
  return lines.join('\n')
}

/** Clean human summary of a tool result — never raw JSON by default. */
export function summarizeToolResult(result, tool = {}) {
  const name = tool.name || tool.id || 'Tool'
  if (!result || typeof result !== 'object') return `${name} returned no usable result.`
  if (result.isError) return `${name} reported an error; nothing was claimed as done.`
  const texts = (Array.isArray(result.content) ? result.content : [])
    .filter((i) => typeof i?.text === 'string').map((i) => i.text.trim()).filter(Boolean)
  const artifact = result.imageArtifact || result.mediaArtifact
  if (artifact) return `${name} created a verified file: ${artifact.name || 'artifact'}${artifact.downloadUrl || artifact.url ? ` (${artifact.downloadUrl || artifact.url})` : ''}.`
  if (texts.length) {
    const joined = texts.join('\n').slice(0, 1500)
    // Structured payloads are summarised by keys/count, not dumped.
    if (/^\s*[{[]/.test(joined)) {
      try {
        const parsed = JSON.parse(joined)
        const count = Array.isArray(parsed) ? parsed.length : Object.keys(parsed || {}).length
        return `${name} returned structured data (${count} ${Array.isArray(parsed) ? 'items' : 'fields'}); key values were used, raw JSON hidden.`
      } catch { /* fall through */ }
    }
    return joined
  }
  if (result.structuredContent && typeof result.structuredContent==='object' && Object.keys(result.structuredContent).length) { const sc=result.structuredContent; const msg=sc.message||sc.summary||sc.title||sc.name; return msg ? String(msg).slice(0,1500) : `${name} returned structured data (${Object.keys(sc).length} fields); raw JSON hidden.` }
  if (typeof result.text === 'string' && result.text.trim()) return result.text.trim().slice(0, 1500)
  const check = verifyArtifact(result, tool)
  return check.verified
    ? `${name} completed with verified evidence (${check.evidence.join(', ')}).`
    : `${name} returned no verifiable evidence, so this is Partial — not Done.`
}
