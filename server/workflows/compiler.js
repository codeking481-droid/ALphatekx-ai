// Chat -> workflow graph compiler. Validator-gated: an invalid graph is
// never stored. Deterministic fast paths need no LLM; otherwise an injected
// proposer (the model planner in production, a fixture in tests) proposes
// graph JSON, the validator gates it, one repair attempt is allowed, then
// honest failure with the validator errors.
import { parseAutomationRequest } from '../automations/service.js'
import { getTool } from '../tools/registry.js'
import { validateWorkflowGraph, approvalPreview, WorkflowValidationError } from './graph.js'

export async function compileWorkflow({
  message,
  timezone = 'UTC',
  proposeGraph = null,
  toolLookup = getTool,
  allowedToolIds = null,
} = {}) {
  if (typeof message !== 'string' || !message.trim()) {
    throw Object.assign(new Error('Describe the workflow in one message.'), { status: 400 })
  }
  const deterministic = compileDeterministic(message, timezone, toolLookup)
  if (deterministic) return finish(deterministic, toolLookup, allowedToolIds, 'deterministic')

  if (typeof proposeGraph !== 'function') {
    throw Object.assign(new Error(
      'I could not compile that into an exact workflow graph yet. ' +
      'Name the tools and exact inputs (for example a spreadsheet ID), or paste the graph JSON. ' +
      'I will not store a vague prompt as a workflow.',
    ), { status: 422, code: 'WORKFLOW_COMPILE_NEEDS_DETAIL' })
  }
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const proposed = await proposeGraph({
      message,
      timezone,
      repairErrors: lastError ? lastError.errors || [lastError.message] : null,
      attempt,
    })
    try {
      const graph = typeof proposed === 'string' ? extractGraphJson(proposed) : proposed
      return finish(graph, toolLookup, allowedToolIds, attempt ? 'llm_repaired' : 'llm')
    } catch (error) {
      lastError = error instanceof WorkflowValidationError
        ? error
        : new WorkflowValidationError([error.message])
    }
  }
  throw lastError
}

function finish(graph, toolLookup, allowedToolIds, source) {
  const validated = validateWorkflowGraph(graph, { toolLookup, allowedToolIds })
  return { graph: validated, preview: approvalPreview(validated, { toolLookup }), source }
}

function extractGraphJson(text) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fenced ? fenced[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  try { return JSON.parse(raw) } catch {
    throw new WorkflowValidationError(['The proposed workflow graph was not valid JSON.'])
  }
}

export function compileDeterministic(message, timezone = 'UTC', toolLookup = getTool) {
  const text = message.trim()
  // Explicit graph JSON in chat.
  if (text.includes('"steps"')) {
    try {
      const graph = extractGraphJson(text)
      if (graph && Array.isArray(graph.steps)) return graph
    } catch { /* fall through to honest failure / proposer */ }
  }
  const parsed = parseAutomationRequest(text, timezone)
  const schedule = parsed?.schedule || null
  const trigger = schedule ? { type: 'schedule', schedule, timezone: parsed.timezone || timezone } : { type: 'manual' }
  const zone = parsed?.timezone || timezone

  // "Every day 9am tell me the time (then summarise it)" -> time_now -> transform.
  if (/\btell (?:me )?(?:the )?time\b/i.test(text) && toolLookup('time_now')) {
    return {
      name: (parsed?.name || 'Tell me the time').slice(0, 120),
      trigger,
      steps: [
        {
          id: 'current_time', kind: 'tool', toolId: 'time_now',
          description: 'Read the current time.',
          dependsOn: [], input: { timezone: zone }, approval: 'none',
          retry: { maxAttempts: 3, backoffMs: 250 },
          acceptanceCriteria: ['Current time returned with timezone'],
        },
        {
          id: 'summary', kind: 'transform',
          description: 'Summarise the time for the owner.',
          dependsOn: ['current_time'],
          input: { text: 'It is {{steps.current_time.output.local}} ({{steps.current_time.output.timezone}}).' },
          acceptanceCriteria: ['Summary contains the exact time from the previous step'],
        },
      ],
    }
  }
  return null
}

// Prompt contract for a model proposer. Kept here so the shape the model is
// asked for and the shape the validator enforces cannot drift apart.
export function workflowProposerPrompt({ message, timezone, tools = [], repairErrors = null }) {
  return [
    'Compile the owner request into ONE workflow graph JSON object. Return JSON only.',
    'Shape: {"name":string,"trigger":{"type":"manual|schedule|webhook","schedule"?:object,"timezone"?:string},',
    '"triggerInputSchema"?:{"type":"object","properties":{},"required":[],"additionalProperties":false},',
    '"steps":[{"id":"snake_case","kind":"tool|transform","toolId"?:string,"description":string,',
    '"dependsOn":[stepIds],"input":object,"approval":"required|none",',
    '"retry":{"maxAttempts":1-5,"backoffMs":0-60000},"acceptanceCriteria":[string]}]}',
    'Rules: 1-20 steps; tool steps only use listed toolIds; state-changing tools MUST set approval:"required";',
    'pass data with {{steps.<id>.output.<path>}} or {{trigger.<path>}} and list the source in dependsOn;',
    'never invent IDs, addresses, or inputs the owner did not give — if a required input is missing, return {"error":"missing: ..."};',
    'no opaque chat-prompt steps, no loops, no code/HTTP nodes.',
    `Timezone: ${timezone}`,
    `Tools: ${JSON.stringify(tools.map(({ id, name, readOnly, requiresApproval, inputSchema }) => ({ id, name, readOnly, requiresApproval, inputSchema })))}`,
    repairErrors ? `Your previous graph failed validation: ${repairErrors.join(' ')} Fix exactly those errors.` : '',
    `Owner request: ${message}`,
  ].filter(Boolean).join('\n')
}
