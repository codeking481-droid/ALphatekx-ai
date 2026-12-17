// Deterministic workflow executor. Steps run in topological order and each
// step is AWAITED (the automation layer's fire-and-forget chat steps are
// the illusory-sequencing bug this fixes). Every transition is reported via
// onStep so the service can persist per-step proof rows.
import { getTool } from '../tools/registry.js'
import { guardClaimedCompletion, hasStrongEvidence } from '../intelligence/semantic-verification.js'
import { validateJsonSchema } from '../tools/schema-validation.js'
import {
  topologicalSteps, resolveTemplate, classifyStepError, validateWorkflowGraph,
  evaluateCondition, collectReferences,
} from './graph.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function executeWorkflowGraph({
  graph,
  triggerInput = {},
  dryRun = false,
  dispatchTool,
  toolLookup = getTool,
  onStep = async () => {},
  checkControl = async () => ({}),
  provenOutputs = {},
  sleepFn = sleep,
  signal = null,
} = {}) {
  const validated = validateWorkflowGraph(graph, { toolLookup })
  if (typeof dispatchTool !== 'function') throw new TypeError('Workflow execution requires a tool dispatcher.')
  const stepOutputs = { ...structuredClone(provenOutputs) }
  const skipped = new Set()
  const results = []

  for (const step of topologicalSteps(validated)) {
    if (Object.hasOwn(provenOutputs, step.id)) {
      const record = {
        stepId: step.id, status: 'skipped_proven', attempts: 0,
        input: null, output: stepOutputs[step.id],
        evidence: [{ kind: 'replay', note: 'Proven output reused; step not re-executed.' }],
      }
      results.push(record)
      await onStep(record)
      continue
    }
    const control = await checkControl()
    if (signal?.aborted || control?.stop) {
      const record = {
        stepId: step.id, status: 'cancelled', attempts: 0, input: null, output: null,
        evidence: [{ kind: 'control', action: 'stop', ...(control?.redirect ? { redirect: control.redirect } : {}) }],
        error: 'Stopped by owner before this step ran.',
      }
      results.push(record)
      await onStep(record)
      return finishRun('cancelled', results, stepOutputs)
    }

    // Conditional gate + cascade: a step whose condition does not match is
    // skipped with proof; a step that needs a skipped step's output (input
    // reference or condition source) skips too instead of inventing data.
    const referencedSkipped = collectReferences(step.input).find((ref) => ref.stepId && skipped.has(ref.stepId))?.stepId ||
      (typeof step.when?.source === 'string'
        ? [...skipped].find((id) => step.when.source.startsWith(`steps.${id}.output`))
        : null)
    const condition = referencedSkipped ? null : evaluateCondition(step.when, { stepOutputs, triggerInput })
    if (referencedSkipped || (step.when && !condition.matched)) {
      skipped.add(step.id)
      const record = {
        stepId: step.id, status: 'skipped_condition', attempts: 0, input: null,
        output: { skipped: true, reason: referencedSkipped ? `needs output of skipped step ${referencedSkipped}` : 'condition did not match' },
        evidence: [{
          kind: 'condition', matched: false,
          ...(step.when ? { when: step.when, actual: condition?.actual ?? null } : {}),
          ...(referencedSkipped ? { skippedDependency: referencedSkipped } : {}),
          note: 'Step did not run; condition/data gate held. Nothing was sent, posted, or written by this step.',
        }],
      }
      results.push(record)
      await onStep(record)
      continue
    }
    const tool = step.kind === 'tool' ? toolLookup(step.toolId) : null
    const stateChanging = step.kind === 'tool' && (tool.readOnly !== true || tool.requiresApproval === true)
    let input
    try {
      input = resolveTemplate(step.input ?? {}, { stepOutputs, triggerInput })
      if (step.kind === 'tool') {
        const schemaErrors = validateJsonSchema(tool.inputSchema, input)
        if (schemaErrors.length || tool.validate(input) !== true) {
          throw Object.assign(
            new Error(`Step "${step.id}" resolved input is invalid for ${step.toolId}: ${schemaErrors.join('; ') || 'tool validator rejected it'}`),
            { code: 'WORKFLOW_STEP_INPUT_INVALID', retryable: false, status: 422 },
          )
        }
      }
    } catch (error) {
      if (dryRun) {
        // A downstream step reading a mocked step's (nonexistent) output
        // fields cannot resolve in dry-run; mock it too so the dry-run
        // proves the full graph shape instead of dead-lettering on proof
        // data that was never real.
        const output = { mocked: true, toolId: step.toolId || null, unresolvedInDryRun: error.message }
        stepOutputs[step.id] = output
        const record = {
          stepId: step.id, status: 'mocked', attempts: 0, input: null, output,
          evidence: [{ kind: 'dry_run', note: 'Input depends on a mocked upstream output; step mocked, nothing executed.' }],
        }
        results.push(record)
        await onStep(record)
        continue
      }
      const record = {
        stepId: step.id, status: 'dead_letter', attempts: 0, input: null, output: null,
        evidence: [{ kind: 'validation', message: error.message }],
        error: error.message, errorClass: 'client',
      }
      results.push(record)
      await onStep(record)
      return finishRun('dead_letter', results, stepOutputs)
    }

    if (dryRun && stateChanging) {
      const output = { mocked: true, toolId: step.toolId, wouldInput: input }
      stepOutputs[step.id] = output
      const record = {
        stepId: step.id, status: 'mocked', attempts: 0, input, output,
        evidence: [{ kind: 'dry_run', note: 'State-changing step mocked; nothing was sent, posted, or written.' }],
      }
      results.push(record)
      await onStep(record)
      continue
    }
    if (step.kind === 'transform') {
      const output = input
      stepOutputs[step.id] = output
      const record = {
        stepId: step.id, status: 'verified', attempts: 1, input, output,
        evidence: [{ kind: 'transform', note: 'Deterministic template resolution.' }],
      }
      results.push(record)
      await onStep(record)
      continue
    }

    const maxAttempts = step.retry?.maxAttempts || 1
    const backoffMs = step.retry?.backoffMs || 0
    let settled = null
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      await onStep({
        stepId: step.id, status: 'running', attempts: attempt, input,
        output: null, evidence: [{ kind: 'attempt', attempt }],
      })
      try {
        const dispatched = await dispatchTool({ step, tool, input, attempt, dryRun })
        if (dispatched?.status === 'pending_approval') {
          settled = {
            stepId: step.id, status: 'awaiting_approval', attempts: attempt, input,
            output: null, approvalId: dispatched.approvalId || null,
            evidence: dispatched.evidence || [{ kind: 'approval', approvalId: dispatched.approvalId || null }],
          }
          break
        }
        const output = dispatched?.output ?? dispatched?.result ?? null
        // Semantic gate: never fabricate "completed" evidence. A
        // state-changing step is verified only with typed proof
        // (tool output id, readback, artifact hash/size, URL/title);
        // a bare { sent: true } parks uncertain — it may have happened,
        // but Biz cannot prove it and must not claim Done or resend.
        const dispatchedEvidence = Array.isArray(dispatched?.evidence) ? dispatched.evidence : []
        const outputText = typeof output === 'string' ? output
          : [output?.text, output?.message, output?.summary].find((v) => typeof v === 'string') || ''
        const guard = guardClaimedCompletion({
          status: 'verified', text: outputText, evidence: dispatchedEvidence, result: output,
          corpus: stateChanging ? [dispatchedEvidence] : [dispatchedEvidence, output],
          downgradeStatus: 'uncertain',
        })
        const proofMissing = stateChanging && !hasStrongEvidence(dispatchedEvidence, output)
        const outputMissing = output === null || output === undefined ||
          (typeof output === 'object' && !Object.keys(output).length)
        if (dispatched?.status === 'failed' || guard.blocked || proofMissing || outputMissing) {
          const reason = dispatched?.status === 'failed'
            ? 'The tool dispatcher reported this step failed.'
            : guard.blocked ? guard.plain
            : proofMissing
              ? `Partial — not fully done. Step "${step.id}" returned without typed proof (tool output id, readback, artifact hash/size, or URL/title), so Biz cannot verify it happened. Next: read the result back from the service before claiming done; do not resend blindly.`
              : `Partial — not fully done. Step "${step.id}" returned no output to verify. Next: read the result back from the service; do not resend blindly.`
          settled = {
            stepId: step.id, status: 'uncertain', attempts: attempt, input, output,
            evidence: [...dispatchedEvidence, {
              kind: 'semantic_verification', verdict: guard.verification.verdict,
              unsupported: guard.verification.unsupported.map((c) => c.text), reason,
            }],
            error: reason, errorClass: 'uncertain',
          }
          break
        }
        stepOutputs[step.id] = output
        settled = {
          stepId: step.id, status: 'verified', attempts: attempt, input, output,
          evidence: dispatchedEvidence.length ? dispatchedEvidence
            : [{ kind: 'readback', value: JSON.stringify(output).slice(0, 500), toolId: step.toolId }],
        }
        break
      } catch (error) {
        const classified = classifyStepError(error, { step, tool })
        if (classified.retryable && attempt < maxAttempts) {
          await onStep({
            stepId: step.id, status: 'running', attempts: attempt, input, output: null,
            evidence: [{ kind: 'retry', attempt, errorClass: classified.class, message: classified.message }],
            error: classified.message, errorClass: classified.class,
          })
          if (backoffMs) await sleepFn(backoffMs * attempt)
          continue
        }
        settled = {
          stepId: step.id,
          status: classified.class === 'uncertain' ? 'uncertain'
            : classified.class === 'interrupted' ? 'cancelled' : 'dead_letter',
          attempts: attempt, input, output: null,
          evidence: [{ kind: 'error', errorClass: classified.class, message: classified.message }],
          error: classified.message, errorClass: classified.class,
        }
        break
      }
    }
    results.push(settled)
    await onStep(settled)
    if (settled.status === 'awaiting_approval') return finishRun('awaiting_approval', results, stepOutputs)
    if (settled.status !== 'verified') {
      return finishRun(
        settled.status === 'uncertain' ? 'uncertain'
          : settled.status === 'cancelled' ? 'cancelled' : 'dead_letter',
        results, stepOutputs,
      )
    }
  }
  return finishRun(dryRun ? 'dry_run' : 'completed', results, stepOutputs)
}

function finishRun(status, steps, stepOutputs) {
  return { status, complete: status === 'completed' || status === 'dry_run', steps, stepOutputs }
}
