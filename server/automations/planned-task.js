// Planned-task shape (AgentZero transplant): a scheduled task exposes
//   plan: { todo: [...], in_progress: [...], done: [...] },
//   last_run, last_result
// derived from the automation's existing steps and run rows — no
// migration, no second source of truth. `plan` describes the latest
// run's execution: steps verified done vs steps still todo in that
// run. Before any run, every step is todo and last_* are null.

function stepLabel(step, index) {
  const label = step?.description || step?.toolId || step?.tool_id || `Step ${index + 1}`
  return String(label).trim().slice(0, 300) || `Step ${index + 1}`
}

function iso(value) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function proofSummary(proof) {
  const items = Array.isArray(proof) ? proof : []
  const verified = items.filter((item) => item?.result &&
    item.result.queued !== true && item.result.skipped !== true).length
  const first = items.find((item) => item?.result || item?.description)
  const summary = typeof first?.result === 'string'
    ? first.result
    : first?.result?.reply || first?.description || ''
  return { verified, summary: String(summary || '').trim().slice(0, 500) || null }
}

export function plannedTaskFields({
  steps = [],
  status = null,
  proof = [],
  startedAt = null,
  completedAt = null,
  error = null,
  summary = null,
} = {}) {
  const labels = (Array.isArray(steps) ? steps : []).map(stepLabel)
  const { verified, summary: proofText } = proofSummary(proof)
  const normalizedStatus = status === 'success' ? 'done' : status
  // Success alone never fabricates done steps: only verified proof
  // counts. Callers that finalize a queued chat task append proof for
  // the completed step (see mergePlannedTaskDiagnostics).
  const doneCount = Math.min(verified, labels.length)
  const active = ['running', 'waiting_approval', 'queued'].includes(normalizedStatus)
  const inProgress = active && doneCount < labels.length ? [labels[doneCount]] : []
  return {
    plan: {
      todo: labels.slice(doneCount + inProgress.length),
      in_progress: inProgress,
      done: labels.slice(0, doneCount),
    },
    last_run: iso(startedAt),
    last_result: normalizedStatus ? {
      status: normalizedStatus,
      summary: summary ? String(summary).trim().slice(0, 500) : proofText,
      error: error ? String(error?.message || error).trim().slice(0, 500) : null,
      completed_at: iso(completedAt),
    } : null,
  }
}

/** Same shape derived from stored automation run rows (newest first or any order). */
export function plannedTaskFromRuns({ steps = [], runs = [] } = {}) {
  const sorted = [...(Array.isArray(runs) ? runs : [])].sort((a, b) =>
    new Date(b?.started_at || b?.created_at || 0) - new Date(a?.started_at || a?.created_at || 0))
  const last = sorted[0]
  if (!last) return plannedTaskFields({ steps })
  return plannedTaskFields({
    steps,
    status: last.status,
    proof: Array.isArray(last.what_was_done) ? last.what_was_done : [],
    startedAt: last.started_at || last.created_at || last.scheduled_for,
    completedAt: last.completed_at,
    error: last.error,
  })
}

/**
 * Recompute stored routine diagnostics when a queued chat-task step
 * finalizes (success/failure/approval-wait), so plan/last_result never
 * stay stale at "running". Pure: caller supplies automation steps and
 * the terminal outcome; existing diagnostics fields are preserved.
 */
export function mergePlannedTaskDiagnostics({
  diagnostics = {},
  steps = [],
  status = null,
  summary = null,
  error = null,
  completedAt = null,
} = {}) {
  const priorProof = Array.isArray(diagnostics.proof) ? diagnostics.proof : []
  const proof = [...priorProof]
  if (status === 'success' || status === 'done') {
    // The finalized chat task is proof for the step that was queued;
    // append only if proof does not already cover every step.
    const labels = (Array.isArray(steps) ? steps : []).map(stepLabel)
    const { verified } = proofSummary(proof)
    if (verified < labels.length) {
      proof.push({
        description: labels[verified] || 'Chat task',
        result: { reply: summary ? String(summary).slice(0, 500) : 'completed' },
      })
    }
  }
  const planned = plannedTaskFields({
    steps,
    status,
    proof,
    startedAt: diagnostics.started_at || diagnostics.last_run || null,
    completedAt: completedAt || diagnostics.completed_at || null,
    error,
    summary,
  })
  const { verified } = proofSummary(proof)
  return {
    ...diagnostics,
    ...planned,
    proof,
    proof_count: proof.length,
    verified_steps: verified,
    completed_at: iso(completedAt) || diagnostics.completed_at || null,
  }
}
