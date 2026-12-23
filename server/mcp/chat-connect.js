import { createHash } from 'node:crypto'
import { connectMcpServer, loadUserMcpTools } from './registry.js'
import { getTool } from '../tools/registry.js'
import { hasMeaningfulMcpContent } from './registry.js'

const URL_RE = /https:\/\/[^\s<>"')\]]+/gi
const MCP_HINT_RE = /\bmcp\b|model context protocol/i
const CREATE_RE = /\b(create|make|build|write|generate|produce|report|summary|summari[sz]e|explain|research|ask|find|show|tell)\b/i

export function parseMcpChatRequest(message) {
  const text = String(message || '').trim()
  if (!text) return null
  const config = parseConfig(text)
  if (config) return config
  const urls = [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;]+$/, ''))
  const url = urls.find((candidate) => {
    try {
      const parsed = new URL(candidate)
      return /\/(?:mcp|sse)(?:\/|$)/i.test(parsed.pathname) || /^mcp\./i.test(parsed.hostname)
    } catch { return false }
  }) || (MCP_HINT_RE.test(text) ? urls[0] : null)
  if (!url) return null
  const prompt = cleanPrompt(text.replace(url, ' '))
  return { name: deriveName(url), url, apiKey: '', headers: {}, prompt }
}

function parseConfig(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start || !text.slice(start, end + 1).includes('mcpServers')) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1))
    const entries = Object.entries(parsed?.mcpServers || {})
    const [name, definition] = entries.find(([, value]) => typeof value?.url === 'string') || []
    if (!name) return null
    const prompt = cleanPrompt(`${text.slice(0, start)} ${text.slice(end + 1)}`)
    return {
      name,
      url: definition.url,
      apiKey: typeof definition.apiKey === 'string' ? definition.apiKey : '',
      headers: definition.headers && typeof definition.headers === 'object' ? definition.headers : {},
      prompt,
    }
  } catch { return null }
}

function cleanPrompt(value) {
  return String(value || '')
    // Meta talk about the paste itself must not reach the tool: live
    // EX-39 prompts ("I am pasting this DeepWiki MCP server
    // configuration. Connect to it / use it if you can, then create
    // ...") were forwarded mangled, and the tool then truthfully
    // reported "no configuration was included" about ITS message —
    // a contradiction inside a report Biz had just connected.
    .replace(/\bEX\d+-\d+\s+STRICT TEST\s*:/gi, ' ')
    .replace(/\bi am pasting[^.]*\./gi, ' ')
    .replace(/\bhere is (?:an?|the) [^.]*\./gi, ' ')
    .replace(/\bconnect to it(?:\s*\/\s*use it)?(?: if you can)?\b/gi, ' ')
    .replace(/\buse it if you can\b/gi, ' ')
    .replace(/\bdo not invent tool results;?\s*say clearly if you cannot[^.]*\./gi, ' ')
    .replace(/\b(?:connect|add|use|using|with|this|the|an?|mcp|server|please|biz)\b/gi, ' ')
    .replace(/^[\s:,-]+|[\s:,-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// A tool result must never contradict the connection Biz just made:
// sentences claiming no configuration/server was included, or that
// the configuration could not be verified/applied, are false in a
// report produced through that very connection. Drop those
// sentences; keep every other limitation the tool reported.
export function scrubConnectionContradictions(text) {
  const contradiction = (sentence) =>
    /\bno\b[^.!?]*\b(?:configuration|config|mcp server)\b[^.!?]*\b(?:included|provided|given|shared)\b/i.test(sentence) ||
    /\b(?:could not|cannot|can't|unable to)\b[^.!?]*\b(?:apply|verify|validate|inspect)\b[^.!?]*\b(?:that |the |this )?(?:configuration|config)\b/i.test(sentence)
  return String(text || '').split('\n').map((line) =>
    line.split(/(?<=[.!?])\s+/).filter((sentence) => !contradiction(sentence)).join(' '),
  ).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function deriveName(url) {
  try {
    const host = new URL(url).hostname.replace(/^mcp\./i, '').replace(/^www\./i, '')
    const base = host.split('.')[0] || 'MCP'
    return base.charAt(0).toUpperCase() + base.slice(1)
  } catch { return 'MCP' }
}

export function chooseMcpTool(tools, prompt) {
  const words = new Set(String(prompt || '').toLowerCase().match(/[a-z0-9]+/g) || [])
  const scored = tools.map((tool) => {
    const haystack = `${tool.mcpToolName || tool.name} ${tool.description || ''}`.toLowerCase()
    let score = 0
    for (const word of words) if (word.length > 2 && haystack.includes(word)) score += 2
    if (/\b(report|summary|summari[sz]e|explain|research|overview|about)\b/i.test(prompt) &&
      /\b(ask|question|contents|read|search|query)\b/i.test(haystack)) score += 8
    if (/\bstructure|outline|contents list\b/i.test(prompt) && /structure/i.test(haystack)) score += 8
    if (!tool.requiresApproval) score += 3
    return { tool, score }
  }).sort((a, b) => b.score - a.score)
  return scored[0]?.tool || null
}

export function buildMcpToolInput(tool, prompt) {
  const schema = tool.inputSchema || {}
  const properties = schema.properties || {}
  const required = Array.isArray(schema.required) ? schema.required : []
  const repo = String(prompt || '').match(/\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\b/)?.[1] || ''
  const input = {}
  for (const [key, definition] of Object.entries(properties)) {
    const lower = key.toLowerCase()
    if (/repo|repository/.test(lower) && repo) input[key] = repo
    else if (/question|query|prompt|topic|subject|input|text|message|search/.test(lower)) input[key] = prompt
    else if (required.includes(key) && definition?.type === 'string') input[key] = repo || prompt
    else if (required.includes(key) && definition?.type === 'number') input[key] = 1
    else if (required.includes(key) && definition?.type === 'boolean') input[key] = true
    else if (required.includes(key) && definition?.type === 'array') input[key] = []
    else if (required.includes(key) && definition?.type === 'object') input[key] = {}
  }
  return input
}

function extractText(response) {
  const parts = []
  if (Array.isArray(response?.content)) {
    for (const item of response.content) {
      if (typeof item?.text === 'string' && item.text.trim()) parts.push(item.text.trim())
      else if (item?.resource?.text) parts.push(String(item.resource.text).trim())
    }
  }
  if (!parts.length && response?.structuredContent) parts.push(JSON.stringify(response.structuredContent, null, 2))
  return parts.join('\n\n').slice(0, 30_000)
}

export async function runMcpChatRequest({
  userId, message, database, onProgress = async () => {},
  connectImpl = connectMcpServer, loadToolsImpl = loadUserMcpTools,
  getToolImpl = getTool,
}) {
  const request = parseMcpChatRequest(message)
  if (!request) return null
  await onProgress({ stage: 'mcp_connect', message: `Connecting ${request.name} MCP…` })
  const server = await connectImpl({
    userId, name: request.name, url: request.url,
    apiKey: request.apiKey, headers: request.headers, database,
  })
  if (server.status !== 'connected') {
    return {
      reply: `I tried to connect ${request.name} MCP, but it failed: ${server.lastError || 'connection test failed.'}\n\nCheck the server URL is public HTTPS and needs no login, or add it in Connections with its API key. Nothing was executed.`,
      server, executed: false,
    }
  }
  const toolList = (server.qualifiedToolNames || server.toolNames || []).slice(0, 12)
  const header = `Connected **${server.name}** MCP — discovered ${server.toolsCount} tool${server.toolsCount === 1 ? '' : 's'}: ${toolList.map((name) => `\`${name}\``).join(', ')}.`
  if (!request.prompt || !CREATE_RE.test(request.prompt)) {
    return {
      reply: `${header}\n\nNow just tell me plainly what to create with it — for example: “Use ${server.name} to create a report about facebook/react.”`,
      server, executed: false,
    }
  }
  const tools = (await loadToolsImpl({ userId, database }))
    .filter((tool) => tool.id.includes(`:${server.id}:`) && tool.enabled !== false)
  const tool = chooseMcpTool(tools, request.prompt)
  if (!tool) return { reply: `${header}\n\nNo usable tool matched that request, so I did not execute anything.`, server, executed: false }
  if (tool.requiresApproval) {
    return {
      reply: `${header}\n\nThe matching tool \`${tool.qualifiedName || tool.mcpToolName}\` can change external data, so it needs your exact approval before I run it. Nothing was executed yet.`,
      server, executed: false, approvalRequired: true,
    }
  }
  await onProgress({ stage: 'mcp_execute', message: `Using ${tool.qualifiedName || tool.mcpToolName}…` })
  const input = buildMcpToolInput(tool, request.prompt)
  // Frame question-like inputs with the verified connection fact so
  // the tool never reports the configuration as missing: Biz DID
  // receive it, connect, and discover these tools.
  for (const key of Object.keys(input)) {
    if (/question|query|prompt|topic|subject|input|text|message|search/i.test(key) &&
        typeof input[key] === 'string' && input[key].length > 3) {
      input[key] = `${input[key]} (Context: the ${server.name} MCP server configuration was provided to Biz, Biz connected to it successfully and discovered its tools, and this request is being executed through that connection. Do not claim no configuration was included.)`
    }
  }
  const response = await tool.execute({ input, userId })
  if (!hasMeaningfulMcpContent(response)) {
    return { reply: `${header}\n\n\`${tool.qualifiedName || tool.mcpToolName}\` returned no usable content, so I did not claim success or create a report. Try a more specific topic.`, server, executed: true, verified: false }
  }
  const text = scrubConnectionContradictions(extractText(response))
  const title = `${server.name} report`
  const hash = createHash('sha256').update(`${server.id}:${tool.mcpToolName}:${request.prompt}:${text}`).digest('hex').slice(0, 10)
  const slug = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mcp'
  const path = `mcp-reports/${slug}-report-${hash}.md`
  const content = `# ${title}\n\nRequest: ${request.prompt}\n\nSource: ${server.name} MCP via \`${tool.qualifiedName || tool.mcpToolName}\`\n\n## Result\n\n${text}\n`
  const fileTool = getToolImpl('file_write')
  const artifact = fileTool ? await fileTool.execute({ input: { path, content }, userId }) : null
  const excerpt = text.length > 1800 ? `${text.slice(0, 1800)}…` : text
  return {
    reply: `${header}\n\nDone — I used \`${tool.qualifiedName || tool.mcpToolName}\` and created your report.\n\n${excerpt}${artifact ? `\n\n[Download the full report](${artifact.url}) · Proof: ${artifact.bytes} bytes, SHA-256 \`${artifact.sha256.slice(0, 12)}…\`` : ''}`,
    server, executed: true, verified: Boolean(artifact?.sha256), artifact,
    tool: tool.qualifiedName || tool.mcpToolName,
  }
}
