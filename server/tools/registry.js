import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'

const tools = new Map()
const scopedTools = new AsyncLocalStorage()

/**
 * Built-in tool contract reference.
 *
 * Every tool has:
 * - name/id and description;
 * - a JSON input schema and runtime validator;
 * - permission and approval flags;
 * - a timeout;
 * - a verification function;
 * - a normalized tool failure object.
 *
 * Normal tool failures use: { message, uncertain?, code?, toolExecution? }.
 * Unknown tools are rejected before execution.
 * MCP tools are dynamic, per-user scoped tools and follow the same contract.
 */
export const TOOL_REGISTRY_DOCUMENTATION = Object.freeze({
  gmail_send: {
    name: 'Send Gmail',
    description: 'Send email after explicit approval to a verified recipient.',
    inputSchema: '{ to: valid email, subject: string, body: string, project_id?: UUID }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  gmail_read: {
    name: 'Read Gmail',
    description: 'Read Gmail metadata and snippets without full secret-bearing bodies.',
    inputSchema: '{ query?: string, max_results?: 1-50 }',
    permissions: ['tool:read'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  sheets_read: {
    name: 'Read Google Sheets',
    description: 'Read a Google Sheets range through an enabled Pipedream MCP tool; return rows with recognizable secrets redacted.',
    inputSchema: '{ spreadsheet_id | spreadsheet_url: required, range?: string }',
    permissions: ['tool:read'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  sheets_append: {
    name: 'Append Google Sheets rows',
    description: 'Append row values to Google Sheets only after explicit approval.',
    inputSchema: '{ spreadsheet_id | spreadsheet_url: required, range: string, values: array<array> }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  sheets_update: {
    name: 'Update Google Sheets cells',
    description: 'Update a Google Sheets range only after explicit approval.',
    inputSchema: '{ spreadsheet_id | spreadsheet_url: required, range: string, values: array<array> }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  calendar_list: {
    name: 'List Google Calendar events',
    description: 'Read event title, time, attendees, location, and event ID from Pipedream Calendar.',
    inputSchema: '{ time_min?: ISO date-time, time_max?: ISO date-time, max_results?: 1-50 }',
    permissions: ['tool:read'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  calendar_create: {
    name: 'Create Google Calendar event',
    description: 'Create an event only after approval; requires explicit date-time and timezone.',
    inputSchema: '{ title: string, start: ISO date-time, end: ISO date-time, description?: string, attendees?: email[], location?: string, timezone: IANA timezone }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  calendar_delete: {
    name: 'Delete Google Calendar event',
    description: 'Delete a specific event only after approval and only with a verified event ID.',
    inputSchema: '{ event_id: string }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  linkedin_post: {
    name: 'Publish LinkedIn Post',
    description: 'Publish or schedule LinkedIn text only after Approvals.',
    inputSchema: 'linkedin_post tool schema',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_screenshot: {
    name: 'Computer Screenshot',
    description: 'Capture the current Windows desktop through the paired local Biz agent; read-only, no approval required.',
    inputSchema: '{}',
    permissions: ['tool:read'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_list_windows: {
    name: 'List Visible Windows',
    description: 'List visible desktop window titles and return a screenshot through the paired local Windows agent.',
    inputSchema: '{}',
    permissions: ['tool:read'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_click: {
    name: 'Computer Click',
    description: 'Click once at a normalized screen coordinate or by a unique visible label after approval; dangerous controls are blocked.',
    inputSchema: '{ x?: 0-1000, y?: 0-1000, button?: left|right, target_label?: string }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_type: {
    name: 'Computer Type',
    description: 'Type up to 500 non-secret characters in a verified safe GUI app after approval in Biz Approvals; Enter is a separate action.',
    inputSchema: '{ text: string (max 500) }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_scroll: {
    name: 'Computer Scroll',
    description: 'Scroll once at a normalized screen coordinate after approval in Biz Approvals.',
    inputSchema: '{ x: 0-1000, y: 0-1000, direction: up|down, amount: 1-10 }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_open_app: {
    name: 'Computer Open App',
    description: 'Open exactly one allowlisted GUI app after approval in Biz Approvals. Terminal, PowerShell, CMD, Settings, and Registry are blocked.',
    inputSchema: '{ app_name: Notepad|Calculator|Chrome|Edge|Paint|File Explorer|VS Code }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_open_file: {
    name: 'Open Workspace File',
    description: 'Open one existing file from the configured local workspace in Notepad after approval; files are never executed.',
    inputSchema: '{ path: relative local workspace path }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_open_url: {
    name: 'Open Browser URL',
    description: 'Open one credential-free HTTP(S) URL in Chrome after approval in Biz Approvals.',
    inputSchema: '{ url: HTTP(S) URL }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  computer_key: {
    name: 'Computer Key',
    description: 'Press one approved safe key or key combination after approval in Biz Approvals; dangerous system shortcuts are blocked.',
    inputSchema: '{ keys: supported safe key or combination }',
    permissions: ['tool:approved'],
    timeoutMs: 10000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  time_now: {
    name: 'Current time',
    description: 'Return confirmed current time and timezone.',
    inputSchema: '{ timezone?: IANA timezone }',
    permissions: ['tool:read'],
    timeoutMs: 5000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  web_search: {
    name: 'Web Search',
    description: 'Read-only public web search via connected Pipedream Brave/Web Search first, then Tavily; returns provider-supplied title, URL, and snippet.',
    inputSchema: '{ query: non-empty string, max_results?: 1-10 (default 5) }',
    permissions: ['tool:read'],
    timeoutMs: 20000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  motion_graphics_create: {
    name: 'Create motion graphic',
    description: 'Save an approved safe standalone HTML animation.',
    inputSchema: '{ filename: string, html: HTML string }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  file_list: {
    name: 'File List',
    description: 'List files in the user workspace.',
    inputSchema: '{ path?: workspace-relative path }',
    permissions: ['tool:read'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  file_read: {
    name: 'File Read',
    description: 'Read a text file in the user workspace.',
    inputSchema: '{ path: workspace-relative path }',
    permissions: ['tool:read'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
  file_write: {
    name: 'File Write',
    description: 'Write a text file after explicit approval.',
    inputSchema: '{ path: workspace-relative path, content: string }',
    permissions: ['tool:approved'],
    timeoutMs: 30000,
    errorFormat: '{ message, uncertain?, code?, toolExecution? }',
  },
})

export function registerTool(tool) {
  if (typeof tool?.id !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(tool.id) ||
    typeof tool.description !== 'string' || !tool.description.trim() ||
    (tool.name !== undefined && (typeof tool.name !== 'string' || !tool.name.trim() || tool.name.length > 100)) ||
    (tool.whenToUse !== undefined && (typeof tool.whenToUse !== 'string' || !tool.whenToUse.trim() || tool.whenToUse.length > 500)) ||
    (tool.connector !== undefined && (typeof tool.connector !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(tool.connector))) ||
    !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema) ||
    typeof tool.execute !== 'function' ||
    (tool.requiresApproval !== undefined && typeof tool.requiresApproval !== 'boolean') ||
    (tool.requiresApprovalForInput !== undefined && typeof tool.requiresApprovalForInput !== 'function') ||
    (tool.readOnly !== undefined && typeof tool.readOnly !== 'boolean') ||
    (tool.retrySafe !== undefined && typeof tool.retrySafe !== 'boolean') ||
    (tool.timeoutMs !== undefined && (!Number.isInteger(tool.timeoutMs) || tool.timeoutMs < 1 || tool.timeoutMs > 600000)) ||
    (tool.verifyResult !== undefined && typeof tool.verifyResult !== 'function') ||
    (tool.prepareApproval !== undefined && typeof tool.prepareApproval !== 'function') ||
    (tool.prepareApprovalOnEdit !== undefined && typeof tool.prepareApprovalOnEdit !== 'boolean') ||
    (tool.describeAction !== undefined && typeof tool.describeAction !== 'function') ||
    (tool.auditDetails !== undefined && typeof tool.auditDetails !== 'function') ||
    (tool.validationMessage !== undefined && typeof tool.validationMessage !== 'function') ||
    (tool.normalizeInput !== undefined && typeof tool.normalizeInput !== 'function') ||
    (tool.approvalScope !== undefined && (typeof tool.approvalScope !== 'string' || !tool.approvalScope.trim() || tool.approvalScope.length > 512)) ||
    typeof tool.validate !== 'function' || !Array.isArray(tool.permissions) || !tool.permissions.length ||
    tool.permissions.some((permission) => typeof permission !== 'string' || !permission)) {
    throw new TypeError('A tool requires an id, input schema, validator, permissions, and execute function.')
  }
  let inputSchema
  try {
    inputSchema = JSON.parse(JSON.stringify(tool.inputSchema))
  } catch (cause) {
    throw new TypeError('A tool input schema must be JSON serializable.', { cause })
  }
  if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
    throw new TypeError('A tool input schema must be a JSON object.')
  }
  freezeDeep(inputSchema)
  if (tools.has(tool.id)) throw new Error(`Tool "${tool.id}" is already registered.`)
  tools.set(tool.id, Object.freeze({
    ...tool,
    name: tool.name?.trim() || humanizeToolId(tool.id),
    whenToUse: tool.whenToUse?.trim() || tool.description.trim(),
    connector: tool.connector || 'builtin',
    inputSchema,
    permissions: Object.freeze([...tool.permissions]),
    requiresApproval: tool.requiresApproval !== false,
    needsApproval: tool.requiresApproval !== false,
    readOnly: tool.readOnly === true,
    retrySafe: tool.retrySafe === true,
    timeoutMs: tool.timeoutMs || 30000,
  }))
  return () => tools.delete(tool.id)
}

function humanizeToolId(id) {
  return id.split(/[._-]+/).filter(Boolean).map((part) =>
    part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
}

export function getTool(id) {
  return scopedTools.getStore()?.get(id) || tools.get(id)
}

export function listTools() {
  const available = new Map(tools)
  for (const [id, tool] of scopedTools.getStore() || []) available.set(id, tool)
  return [...available.values()].map(({ execute, validate, verifyResult, prepareApproval, describeAction, auditDetails, validationMessage, normalizeInput, approvalScope, requiresApprovalForInput, ...tool }) => tool)
}

// The authoritative runtime catalog: built-ins plus the current user's enabled
// MCP tools from AsyncLocalStorage. Keep consumers on this API so discovery,
// capability summaries, planning, and persistence use the same list.
export function getAllTools() {
  return listTools()
}

export function withScopedTools(toolsForScope, operation) {
  const current = new Map(scopedTools.getStore() || [])
  for (const tool of toolsForScope) {
    if (current.has(tool.id) || tools.has(tool.id)) throw new Error(`Tool "${tool.id}" is already registered in this scope.`)
    // Scoped (dynamic MCP) tools bypass registerTool, so apply the same
    // fail-closed defaults here: approval is required unless explicitly
    // disabled, and read-only/retry-safe are never assumed.
    const requiresApproval = tool.requiresApproval !== false
    current.set(tool.id, Object.freeze({
      ...tool,
      requiresApproval,
      needsApproval: requiresApproval,
      readOnly: tool.readOnly === true && !requiresApproval,
      retrySafe: tool.retrySafe === true && !requiresApproval,
      permissions: Array.isArray(tool.permissions) && tool.permissions.length
        ? Object.freeze([...tool.permissions])
        : Object.freeze([requiresApproval ? 'tool:approved' : 'tool:read']),
      timeoutMs: Number.isInteger(tool.timeoutMs) && tool.timeoutMs >= 1 && tool.timeoutMs <= 600000
        ? tool.timeoutMs
        : 30000,
    }))
  }
  return scopedTools.run(current, operation)
}

export function getToolActionFingerprint(tool, input) {
  if (!tool || typeof tool.id !== 'string') throw new TypeError('An action fingerprint requires a registered tool.')
  return createHash('sha256')
    .update(stableJson({
      id: tool.id,
      version: tool.version || null,
      description: tool.description,
      inputSchema: tool.inputSchema,
      permissions: tool.permissions,
      requiresApproval: tool.requiresApproval,
      requiresApprovalForInput: tool.requiresApprovalForInput?.toString() || null,
      approvalScope: tool.approvalScope || null,
      retrySafe: tool.retrySafe,
      execute: tool.execute.toString(),
      validate: tool.validate.toString(),
      verifyResult: tool.verifyResult?.toString() || null,
      prepareApproval: tool.prepareApproval?.toString() || null,
      describeAction: tool.describeAction?.toString() || null,
      auditDetails: tool.auditDetails?.toString() || null,
      validationMessage: tool.validationMessage?.toString() || null,
      normalizeInput: tool.normalizeInput?.toString() || null,
      input,
    }))
    .digest('hex')
}

export function parseApprovalDescription(value) {
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed.description === 'string' && typeof parsed.fingerprint === 'string') {
      return parsed
    }
  } catch {
    return null
  }
  return null
}

export function serializeApprovalDescription(tool, input, descriptionOverride = null) {
  const description = typeof descriptionOverride === 'string' && descriptionOverride.trim()
    ? descriptionOverride
    : tool.describeAction
      ? tool.describeAction(input)
      : `${tool.name}:\n${JSON.stringify(redactApprovalInput(input), null, 2)}`
  if (typeof description !== 'string' || !description.trim()) {
    throw new TypeError(`Tool "${tool.id}" produced an invalid approval description.`)
  }
  return JSON.stringify({
    description,
    fingerprint: getToolActionFingerprint(tool, input),
  })
}

function redactApprovalInput(value) {
  if (Array.isArray(value)) return value.map(redactApprovalInput)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /(?:token|secret|password|api[_-]?key|authorization|cookie)/i.test(key)
      ? '[redacted]'
      : redactApprovalInput(item),
  ]))
}

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value)) freezeDeep(child)
  return Object.freeze(value)
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
