// Workflow graph: validator-gated durable DAG.
//
// A workflow graph is NOT a PlanGraph: PlanGraph bans task-output markers
// into state-changing tools (correct for one chat job). A compiled workflow
// is approved once as an exact graph (hash-bound), and every state-changing
// step still pauses for a per-run approval showing the exact resolved
// input, so typed output passing into a state-changing step is safe here
// and is the whole point (fixes illusory automation sequencing).
import { createHash } from 'node:crypto'
import { getTool } from '../tools/registry.js'
import { validateJsonSchema } from '../tools/schema-validation.js'

export const WORKFLOW_STEP_KINDS = ['tool', 'transform']
export const MAX_WORKFLOW_STEPS = 20
const STEP_ID = /^[a-z][a-z0-9_-]{0,63}$/i
// {{steps.<id>.output}} / {{steps.<id>.output.<path...>}} / {{trigger.<path...>}}
const REF = /\{\{\s*(steps\.([a-z][a-z0-9_-]{0,63})\.output((?:\.[A-Za-z0-9_-]+)*)|trigger((?:\.[A-Za-z0-9_-]+)*))\s*\}\}/gi
const WHOLE_REF = /^\{\{\s*(steps\.([a-z][a-z0-9_-]{0,63})\.output((?:\.[A-Za-z0-9_-]+)*)|trigger((?:\.[A-Za-z0-9_-]+)*))\s*\}\}$/i
const OPAQUE_TOOLS = new Set(['biz_chat_task', 'linkedin_series_draft', 'automation_create', 'workflow_create'])
export const WORKFLOW_CONDITION_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'truthy', 'falsy']
const CONDITION_SOURCE = /^(?:trigger((?:\.[A-Za-z0-9_-]+)+)|steps\.([a-z][a-z0-9_-]{0,63})\.output((?:\.[A-Za-z0-9_-]+)*))$/i

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function graphHash(graph) {
  return createHash('sha256').update(canonicalJson(normalizeGraphShape(graph))).digest('hex')
}

function normalizeGraphShape(graph) {
  return {
    name: graph?.name,
    trigger: graph?.trigger || { type: 'manual' },
    triggerInputSchema: graph?.triggerInputSchema || defaultTriggerSchema(),
    steps: (graph?.steps || []).map((step) => ({
      id: step.id,
      kind: step.kind,
      toolId: step.toolId || null,
      description: step.description,
      dependsOn: [...(step.dependsOn || [])].sort(),
      input: step.input ?? {},
      approval: step.approval || null,
      when: step.when || null,
      retry: step.retry || null,
      acceptanceCriteria: step.acceptanceCriteria || [],
    })),
  }
}

export function defaultTriggerSchema() {
  return { type: 'object', properties: {}, additionalProperties: true }
}

export class WorkflowValidationError extends Error {
  constructor(errors) {
    super(`Workflow graph is invalid: ${errors.join(' ')}`)
    this.name = 'WorkflowValidationError'
    this.status = 422
    this.errors = errors
  }
}

// toolLookup is injectable so tests/compiler can validate against a fixed
// catalog; production defaults to the live registry (incl. scoped MCP tools).
export function validateWorkflowGraph(graph, { toolLookup = getTool, allowedToolIds = null } = {}) {
  const errors = []
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
    throw new WorkflowValidationError(['Graph must be a JSON object.'])
  }
  if (typeof graph.name !== 'string' || !graph.name.trim() || graph.name.length > 120) {
    errors.push('Workflow name must be 1-120 characters.')
  }
  const trigger = graph.trigger || { type: 'manual' }
  if (!['manual', 'schedule', 'webhook'].includes(trigger.type)) {
    errors.push('Trigger type must be manual, schedule, or webhook.')
  }
  if (trigger.type === 'schedule') {
    if (!trigger.schedule || typeof trigger.schedule !== 'object') {
      errors.push('A schedule trigger needs a schedule object.')
    } else {
      const sch = trigger.schedule
      const kinds = ['daily', 'weekly', 'cron', 'once']
      if (!kinds.includes(sch.kind)) errors.push(`Schedule kind must be one of ${kinds.join(', ')}.`)
      if (['daily', 'weekly'].includes(sch.kind)) {
        if (!Number.isInteger(sch.hour) || sch.hour < 0 || sch.hour > 23) errors.push('Schedule hour must be 0-23.')
        if (sch.minute !== undefined && (!Number.isInteger(sch.minute) || sch.minute < 0 || sch.minute > 59)) errors.push('Schedule minute must be 0-59.')
      }
      if (sch.kind === 'weekly' && (!Number.isInteger(sch.weekday) || sch.weekday < 0 || sch.weekday > 6)) {
        errors.push('Weekly schedule weekday must be 0-6 (0=Sunday).')
      }
      if (sch.kind === 'cron' && (typeof sch.expression !== 'string' || sch.expression.trim().split(/\s+/).length !== 5)) {
        errors.push('Cron schedule needs a five-field expression.')
      }
      if (sch.kind === 'once' && typeof sch.at !== 'string') errors.push('One-time schedule needs an "at" local date-time string.')
    }
    if (trigger.timezone !== undefined && typeof trigger.timezone !== 'string') errors.push('Schedule timezone must be a string.')
  }
  if (graph.triggerInputSchema !== undefined) {
    const schemaErrors = validateTriggerSchemaShape(graph.triggerInputSchema)
    errors.push(...schemaErrors)
  }
  if (!Array.isArray(graph.steps) || graph.steps.length < 1 || graph.steps.length > MAX_WORKFLOW_STEPS) {
    errors.push(`Workflow must have 1-${MAX_WORKFLOW_STEPS} steps.`)
    throw new WorkflowValidationError(errors)
  }
  const ids = new Set()
  for (const step of graph.steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) { errors.push('Every step must be an object.'); continue }
    if (typeof step.id !== 'string' || !STEP_ID.test(step.id)) errors.push(`Step id "${step.id}" is invalid.`)
    else if (ids.has(step.id)) errors.push(`Step id "${step.id}" is duplicated.`)
    else ids.add(step.id)
    if (!WORKFLOW_STEP_KINDS.includes(step.kind)) errors.push(`Step "${step.id}" kind must be tool or transform.`)
    if (typeof step.description !== 'string' || !step.description.trim() || step.description.length > 500) {
      errors.push(`Step "${step.id}" needs a description (max 500 chars).`)
    }
    if (!Array.isArray(step.dependsOn || []) || (step.dependsOn || []).some((d) => typeof d !== 'string')) {
      errors.push(`Step "${step.id}" dependsOn must be a string array.`)
    }
    if (!Array.isArray(step.acceptanceCriteria) || !step.acceptanceCriteria.length ||
      step.acceptanceCriteria.some((c) => typeof c !== 'string' || !c.trim())) {
      errors.push(`Step "${step.id}" needs at least one acceptance criterion.`)
    }
    if (step.retry !== undefined && step.retry !== null) {
      const { maxAttempts, backoffMs } = step.retry || {}
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
        errors.push(`Step "${step.id}" retry.maxAttempts must be 1-5.`)
      }
      if (backoffMs !== undefined && (!Number.isInteger(backoffMs) || backoffMs < 0 || backoffMs > 60_000)) {
        errors.push(`Step "${step.id}" retry.backoffMs must be 0-60000.`)
      }
    }
    if (step.when !== undefined && step.when !== null) {
      const when = step.when
      if (!when || typeof when !== 'object' || Array.isArray(when)) errors.push(`Step "${step.id}" when must be an object.`)
      else {
        if (typeof when.source !== 'string' || !CONDITION_SOURCE.test(when.source)) {
          errors.push(`Step "${step.id}" when.source must be trigger.<path> or steps.<id>.output.<path>.`)
        }
        if (!WORKFLOW_CONDITION_OPS.includes(when.op)) {
          errors.push(`Step "${step.id}" when.op must be one of ${WORKFLOW_CONDITION_OPS.join(', ')}.`)
        }
        if (!['exists', 'truthy', 'falsy'].includes(when.op) && !Object.hasOwn(when, 'value')) {
          errors.push(`Step "${step.id}" when needs a value for op "${when.op}".`)
        }
        if (Object.hasOwn(when, 'value') && JSON.stringify(when.value ?? null).length > 1000) {
          errors.push(`Step "${step.id}" when.value is too large.`)
        }
      }
    }
    if (step.kind === 'tool') {
      if (typeof step.toolId !== 'string' || !step.toolId) errors.push(`Step "${step.id}" needs a toolId.`)
      else if (OPAQUE_TOOLS.has(step.toolId)) {
        errors.push(`Step "${step.id}" uses opaque tool "${step.toolId}"; compiled workflows need explicit tool steps, not a re-planned chat prompt.`)
      } else {
        const tool = toolLookup(step.toolId)
        if (!tool) errors.push(`Step "${step.id}" references unknown tool "${step.toolId}".`)
        else {
          if (allowedToolIds && !allowedToolIds.includes(step.toolId)) {
            errors.push(`Step "${step.id}" tool "${step.toolId}" is not in the allowed tool set.`)
          }
          const stateChanging = tool.readOnly !== true || tool.requiresApproval === true
          if (stateChanging && step.approval !== 'required') {
            errors.push(`Step "${step.id}" (${step.toolId}) is state-changing and must declare approval: "required".`)
          }
          if (!stateChanging && step.approval === 'required') {
            // Allowed: owner may force approval on a read-only step.
          } else if (step.approval !== undefined && step.approval !== null &&
            !['required', 'none'].includes(step.approval)) {
            errors.push(`Step "${step.id}" approval must be "required" or "none".`)
          }
        }
      }
      if (!step.input || typeof step.input !== 'object' || Array.isArray(step.input)) {
        errors.push(`Step "${step.id}" input must be an object (use {} plus references).`)
      }
    }
    if (step.kind === 'transform') {
      if (step.toolId) errors.push(`Transform step "${step.id}" must not name a tool.`)
      if (step.input === undefined) errors.push(`Transform step "${step.id}" needs an input template.`)
      if (step.approval === 'required') errors.push(`Transform step "${step.id}" cannot require approval; it has no side effect.`)
    }
  }
  // Dependencies, references, acyclicity.
  for (const step of graph.steps) {
    for (const dep of step.dependsOn || []) {
      if (!ids.has(dep)) errors.push(`Step "${step.id}" depends on missing step "${dep}".`)
      if (dep === step.id) errors.push(`Step "${step.id}" cannot depend on itself.`)
    }
    const whenMatch = typeof step.when?.source === 'string' ? CONDITION_SOURCE.exec(step.when.source) : null
    if (whenMatch?.[2]) {
      if (!ids.has(whenMatch[2])) errors.push(`Step "${step.id}" condition references missing step "${whenMatch[2]}".`)
      else if (!(step.dependsOn || []).includes(whenMatch[2])) {
        errors.push(`Step "${step.id}" condition references "${whenMatch[2]}" but does not depend on it.`)
      }
    }
    for (const ref of collectReferences(step.input)) {
      if (ref.stepId) {
        if (!ids.has(ref.stepId)) errors.push(`Step "${step.id}" references output of missing step "${ref.stepId}".`)
        else if (!(step.dependsOn || []).includes(ref.stepId)) {
          errors.push(`Step "${step.id}" references "${ref.stepId}" output but does not depend on it.`)
        }
      }
    }
    // Static typed check: a whole-reference into a schema-typed field must
    // be able to hold that type. Transform outputs are known objects
    // (same keys as their input template), so referencing the whole
    // object into a string/number/boolean field, or a key the transform
    // never produces, is a compile error the repair loop can fix — not a
    // dead-letter at run time.
    if (step.kind === 'tool' && step.input && typeof step.input === 'object') {
      const tool = toolLookup(step.toolId)
      const properties = tool?.inputSchema?.properties || {}
      for (const [field, value] of Object.entries(step.input)) {
        const fieldType = properties[field]?.type
        if (!fieldType || typeof value !== 'string') continue
        const whole = WHOLE_REF.exec(value.trim())
        if (!whole?.[2]) continue
        const source = graph.steps.find((candidate) => candidate.id === whole[2])
        if (source?.kind !== 'transform') continue
        const path = splitPath(whole[3])
        if (!path.length && fieldType !== 'object') {
          errors.push(`Step "${step.id}" input.${field} expects ${fieldType} but references the whole output object of transform "${source.id}"; reference {{steps.${source.id}.output.<key>}} instead.`)
        } else if (path.length && source.input && typeof source.input === 'object' &&
          !Array.isArray(source.input) && !Object.hasOwn(source.input, path[0])) {
          errors.push(`Step "${step.id}" input.${field} references {{steps.${source.id}.output.${path[0]}}} but transform "${source.id}" only produces keys: ${Object.keys(source.input).join(', ')}.`)
        }
      }
    }
    // Any leftover {{...}} that is not a well-formed reference is a bug, not data.
    const leftover = JSON.stringify(step.input ?? null).replace(REF, '')
    if (leftover.includes('{{')) errors.push(`Step "${step.id}" input contains a malformed {{reference}}.`)
  }
  if (!errors.length) {
    try { topologicalSteps(graph) } catch (error) { errors.push(error.message) }
  }
  if (errors.length) throw new WorkflowValidationError(errors)
  return {
    ...graph,
    name: graph.name.trim(),
    trigger,
    triggerInputSchema: graph.triggerInputSchema || defaultTriggerSchema(),
    steps: graph.steps.map((step) => ({
      ...step,
      dependsOn: [...new Set(step.dependsOn || [])],
      approval: step.kind === 'transform' ? 'none' : (step.approval || 'none'),
      retry: step.retry || { maxAttempts: 1, backoffMs: 0 },
    })),
  }
}

function validateTriggerSchemaShape(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'object') {
    return ['triggerInputSchema must be a JSON-schema object with type "object".']
  }
  // Probe: an empty object may fail required checks; that is fine. We only
  // reject structurally unsupported schemas.
  const probe = validateJsonSchema(schema, {})
  return probe.filter((e) => /unsupported|must be|properties must|required must/.test(e))
    .map((e) => `triggerInputSchema ${e}`)
}

export function topologicalSteps(graph) {
  const byId = new Map(graph.steps.map((s) => [s.id, s]))
  const visited = new Set()
  const visiting = new Set()
  const ordered = []
  const visit = (step) => {
    if (visiting.has(step.id)) throw new Error(`Workflow graph contains a dependency cycle at "${step.id}".`)
    if (visited.has(step.id)) return
    visiting.add(step.id)
    for (const dep of step.dependsOn || []) {
      const target = byId.get(dep)
      if (!target) throw new Error(`Step "${step.id}" references missing dependency "${dep}".`)
      visit(target)
    }
    visiting.delete(step.id)
    visited.add(step.id)
    ordered.push(step)
  }
  for (const step of graph.steps) visit(step)
  return ordered
}

export function collectReferences(value, refs = []) {
  if (typeof value === 'string') {
    for (const match of value.matchAll(REF)) {
      refs.push(match[2]
        ? { stepId: match[2], path: splitPath(match[3]) }
        : { trigger: true, path: splitPath(match[4]) })
    }
  } else if (Array.isArray(value)) value.forEach((item) => collectReferences(item, refs))
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => collectReferences(item, refs))
  return refs
}

function splitPath(text) {
  return text ? text.split('.').filter(Boolean) : []
}

function readPath(root, path) {
  let current = root
  for (const segment of path) {
    if (current === null || current === undefined) return undefined
    current = Array.isArray(current) && /^\d+$/.test(segment)
      ? current[Number(segment)]
      : current[segment]
  }
  return current
}

// Typed resolution: a whole-string reference keeps its JSON type (number,
// object, array...); an embedded reference is stringified into the text.
export function resolveTemplate(value, { stepOutputs = {}, triggerInput = {} } = {}) {
  if (typeof value === 'string') {
    const whole = WHOLE_REF.exec(value.trim())
    if (whole) {
      const resolved = whole[2]
        ? readPath(stepOutputs[whole[2]], splitPath(whole[3]))
        : readPath(triggerInput, splitPath(whole[4]))
      if (resolved === undefined) {
        throw Object.assign(
          new Error(`Workflow reference ${value.trim()} did not resolve to a value.`),
          { code: 'WORKFLOW_REFERENCE_UNRESOLVED', retryable: false },
        )
      }
      return structuredClone(resolved)
    }
    return value.replace(REF, (match, _all, stepId, stepPath, triggerPath) => {
      const resolved = stepId
        ? readPath(stepOutputs[stepId], splitPath(stepPath))
        : readPath(triggerInput, splitPath(triggerPath))
      if (resolved === undefined) {
        throw Object.assign(
          new Error(`Workflow reference ${match} did not resolve to a value.`),
          { code: 'WORKFLOW_REFERENCE_UNRESOLVED', retryable: false },
        )
      }
      return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
    })
  }
  if (Array.isArray(value)) return value.map((item) => resolveTemplate(item, { stepOutputs, triggerInput }))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, resolveTemplate(item, { stepOutputs, triggerInput })]))
  }
  return value
}

export function validateTriggerInput(schema, input) {
  const value = input ?? {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('Trigger input must be a JSON object.'), { status: 400 })
  }
  if (JSON.stringify(value).length > 16_384) {
    throw Object.assign(new Error('Trigger input exceeds 16 KB.'), { status: 413 })
  }
  const errors = validateJsonSchema(schema || defaultTriggerSchema(), value)
  if (errors.length) {
    throw Object.assign(
      new Error(`Trigger input does not match the workflow schema: ${errors.join('; ')}`),
      { status: 400, errors },
    )
  }
  return value
}

// Retry classification: uncertain (maybe-done side effect) NEVER retries;
// transient transport/provider errors retry only for read-only/retry-safe
// steps (or transforms); everything else is terminal -> dead-letter/park.
export function classifyStepError(error, { step = null, tool = null } = {}) {
  const message = String(error?.message || 'Step failed.')
  if (error?.uncertain === true || error?.toolExecution?.uncertain === true ||
    ['TIMEOUT_AFTER_SEND', 'UNCERTAIN_OUTCOME'].includes(error?.code)) {
    return { class: 'uncertain', retryable: false, message }
  }
  if (error?.name === 'AbortError' || error?.code === 'TOOL_INTERRUPTED') {
    return { class: 'interrupted', retryable: false, message }
  }
  const status = Number(error?.status || error?.upstreamStatus || error?.statusCode || 0)
  const transient = error?.retryable === true || status === 408 || status === 429 ||
    (status >= 500 && status <= 599) ||
    ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED'].includes(error?.code)
  const safeToRetry = step?.kind === 'transform' || tool?.readOnly === true || tool?.retrySafe === true
  if (transient && safeToRetry) return { class: 'transient', retryable: true, message }
  if (transient) return { class: 'transient_unsafe_retry', retryable: false, message }
  if (status >= 400 && status < 500) return { class: 'client', retryable: false, message }
  return { class: 'terminal', retryable: false, message }
}

// Typed condition gate. Missing data is a non-match (except falsy/exists
// semantics), never an invented truth: a conditional consequential step
// simply does not run, and the skip is recorded as proof.
export function evaluateCondition(when, { stepOutputs = {}, triggerInput = {} } = {}) {
  if (!when) return { matched: true, actual: undefined }
  const match = CONDITION_SOURCE.exec(String(when.source || ''))
  if (!match) return { matched: false, actual: undefined }
  const actual = match[2]
    ? readPath(stepOutputs[match[2]], splitPath(match[3]))
    : readPath(triggerInput, splitPath(match[1]))
  const value = when.value
  let matched = false
  switch (when.op) {
    case 'exists': matched = actual !== undefined && actual !== null; break
    case 'truthy': matched = Boolean(actual); break
    case 'falsy': matched = !actual; break
    case 'eq': matched = canonicalJson(actual ?? null) === canonicalJson(value ?? null); break
    case 'neq': matched = actual !== undefined && canonicalJson(actual) !== canonicalJson(value ?? null); break
    case 'gt': matched = comparable(actual, value) && actual > value; break
    case 'gte': matched = comparable(actual, value) && actual >= value; break
    case 'lt': matched = comparable(actual, value) && actual < value; break
    case 'lte': matched = comparable(actual, value) && actual <= value; break
    case 'contains':
      matched = (typeof actual === 'string' && typeof value === 'string' && actual.includes(value)) ||
        (Array.isArray(actual) && actual.some((item) => canonicalJson(item) === canonicalJson(value)))
      break
    default: matched = false
  }
  return { matched, actual }
}
function comparable(a, b) {
  return (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) ||
    (typeof a === 'string' && typeof b === 'string')
}

// Taint: trigger (webhook/schedule payload) values are untrusted data.
// A step consuming them is flagged in the preview; state-changing steps
// already require per-run approval showing the exact resolved input, so
// tainted data can never silently become an unapproved action.
export function stepConsumesUntrustedInput(step) {
  if (typeof step?.when?.source === 'string' && step.when.source.startsWith('trigger.')) return true
  return collectReferences(step?.input).some((ref) => ref.trigger)
}

// Replay is a safety boundary, not a generic rerun button. It may start
// only at a terminal failed/cancelled/uncertain step, and every earlier
// step must already have proven output that can be reused. Otherwise a
// replay could silently re-execute an unproven (possibly consequential)
// earlier step or create a second approval beside a live one.
export function assertReplayFromStep({ graph, stepRuns = [], fromStep } = {}) {
  const ordered = topologicalSteps(graph)
  const targetIndex = ordered.findIndex((step) => step.id === fromStep)
  if (targetIndex < 0) {
    throw Object.assign(new Error(`Step "${fromStep}" is not in this workflow graph.`), { status: 400 })
  }
  const byId = new Map((stepRuns || []).map((step) => [step.step_id || step.stepId, step]))
  const target = byId.get(fromStep)
  if (!target || !['failed', 'dead_letter', 'uncertain', 'cancelled'].includes(target.status)) {
    throw Object.assign(new Error(
      `Replay can start only from a failed, dead-letter, uncertain, or cancelled step. Step "${fromStep}" is ${target?.status || 'not recorded'}.`,
    ), { status: 409, code: 'WORKFLOW_REPLAY_NOT_TERMINAL' })
  }
  const unproven = ordered.slice(0, targetIndex)
    .filter((step) => !['verified', 'mocked', 'skipped_proven'].includes(byId.get(step.id)?.status))
    .map((step) => step.id)
  if (unproven.length) {
    throw Object.assign(new Error(
      `Replay from "${fromStep}" would re-run unproven earlier step(s): ${unproven.join(', ')}. Replay from the earliest unproven step instead.`,
    ), { status: 409, code: 'WORKFLOW_REPLAY_UNPROVEN_PREFIX' })
  }
  return { ordered, targetIndex }
}

export function approvalPreview(graph, { toolLookup = getTool } = {}) {
  const steps = topologicalSteps(graph).map((step, index) => {
    const tool = step.kind === 'tool' ? toolLookup(step.toolId) : null
    return {
      order: index + 1,
      id: step.id,
      kind: step.kind,
      toolId: step.toolId || null,
      toolName: tool?.name || null,
      description: step.description,
      dependsOn: step.dependsOn || [],
      readOnly: step.kind === 'transform' ? true : tool?.readOnly === true,
      approval: step.approval || 'none',
      when: step.when || null,
      untrustedInput: stepConsumesUntrustedInput(step),
      input: step.input ?? {},
      acceptanceCriteria: step.acceptanceCriteria,
    }
  })
  return {
    name: graph.name,
    graphHash: graphHash(graph),
    trigger: graph.trigger || { type: 'manual' },
    triggerInputSchema: graph.triggerInputSchema || defaultTriggerSchema(),
    steps,
    text: [
      `Workflow: ${graph.name}`,
      `Graph hash: ${graphHash(graph)}`,
      `Trigger: ${JSON.stringify(graph.trigger || { type: 'manual' })}`,
      'Steps (exact graph, in dependency order):',
      ...steps.map((s) => `${s.order}. [${s.id}] ${s.description}` +
        ` (${s.kind}${s.toolId ? `: ${s.toolId}` : ''}, ${s.readOnly ? 'read-only' : 'state-changing'}, approval: ${s.approval}` +
        `${s.dependsOn.length ? `, after: ${s.dependsOn.join(', ')}` : ''}` +
        `${s.when ? `, only if ${s.when.source} ${s.when.op}${Object.hasOwn(s.when, 'value') ? ` ${JSON.stringify(s.when.value)}` : ''}` : ''}` +
        `${s.untrustedInput ? ', consumes untrusted trigger data' : ''})` +
        `\n   input: ${JSON.stringify(s.input)}`),
      'State-changing steps pause for your approval on every run with the exact resolved input. Nothing runs until you approve this exact graph hash.',
    ].join('\n'),
  }
}
