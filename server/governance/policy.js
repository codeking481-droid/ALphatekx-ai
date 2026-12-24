const READ_ONLY_PERMISSIONS = new Set(['tool:read'])
// EX-17: send/post/pay/delete/publish/charge/transfer/submit always
// need a FRESH exact approval — a remembered grant or never-confirm
// policy can never waive them, whatever the tool is named.
const NEVER_REMEMBERED = /(?:^|_)(?:mcp|linkedin|computer|browser|send|post|pay|payment|delete|remove|publish|charge|transfer|submit)(?:_|$)/i

export function normalizeExecutionContext(context = {}) {
  const source = typeof context?.source === 'string' && context.source.trim()
    ? context.source.trim().slice(0, 80)
    : 'chat'
  const attended = context?.attended === undefined
    ? !['automation', 'cron', 'routine', 'background', 'single-query'].includes(source)
    : context.attended === true
  const requestedMode = ['manual', 'smart', 'unattended-deny'].includes(context?.mode)
    ? context.mode
    : attended ? 'smart' : 'unattended-deny'
  return {
    source,
    attended,
    mode: attended ? requestedMode : 'unattended-deny',
  }
}

/**
 * Host-owned approval policy transplanted from Hermes/OpenClaw:
 * - read-only work is allowed;
 * - attended consequential work asks (manual/smart);
 * - unattended consequential work is denied for execution now and may
 *   only be queued as an exact approval for the owner;
 * - a remembered exact grant can satisfy smart mode, never for MCP,
 *   LinkedIn, computer, or browser actions.
 */

/**
 * Confirmation-policy objects (OpenHands transplant:
 * AlwaysConfirm / ConfirmRisky / NeverConfirm), expressed as plain
 * serializable objects so they can ride in audit logs and approvals:
 *   { kind: 'always' }
 *   { kind: 'confirm_risky', threshold: 0..1, confirm_unknown: boolean }
 *   { kind: 'never' }
 * They map onto the existing Biz modes instead of replacing them:
 * manual -> always, smart -> confirm_risky (unknown risk confirms,
 * which is exactly today's smart behaviour), unattended-deny ->
 * always (and unattended consequential work is still denied now and
 * queued, whatever policy object is supplied). 'never' can only waive
 * an attended ask for ordinary tools; it never covers MCP, LinkedIn,
 * computer, or browser actions and never runs unattended work.
 */
export function alwaysConfirm() {
  return { kind: 'always' }
}

export function confirmRisky({ threshold = 0.5, confirmUnknown = true, confirm_unknown } = {}) {
  return {
    kind: 'confirm_risky',
    threshold: normalizeRiskValue(threshold) ?? 0.5,
    confirm_unknown: confirm_unknown !== undefined ? confirm_unknown === true : confirmUnknown !== false,
  }
}

export function neverConfirm() {
  return { kind: 'never' }
}

export function normalizeConfirmationPolicy(policy, context) {
  const kind = typeof policy === 'string' ? policy : policy?.kind
  if (kind === 'always' || kind === 'always_confirm') return alwaysConfirm()
  if (kind === 'never' || kind === 'never_confirm') return neverConfirm()
  if (kind === 'confirm_risky' || kind === 'confirm-risky') {
    return confirmRisky({
      threshold: policy?.threshold,
      confirm_unknown: policy?.confirm_unknown ?? policy?.confirmUnknown,
    })
  }
  const mode = context?.mode || normalizeExecutionContext(context).mode
  if (mode === 'manual' || mode === 'unattended-deny') return alwaysConfirm()
  return confirmRisky()
}

/** Risk scores arrive as 0..1 or 0..100; anything else is unknown. */
export function normalizeRiskValue(value) {
  const number = typeof value === 'number' ? value : Number(value)
  if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return null
  const scaled = number > 1 ? number / 100 : number
  return Math.min(1, Math.max(0, scaled))
}

function waiting(context, confirmationPolicy, riskScore, decision, reason) {
  return {
    decision,
    reason,
    context,
    confirmationPolicy,
    riskScore,
    state: 'waiting_for_confirmation',
  }
}

export function decideExecution({
  tool = {},
  approvalRequired = false,
  rememberedGrant = false,
  executionContext,
  confirmationPolicy = null,
  riskScore: riskScoreInput,
} = {}) {
  const context = normalizeExecutionContext(executionContext)
  const policy = normalizeConfirmationPolicy(confirmationPolicy, context)
  const riskScore = normalizeRiskValue(
    riskScoreInput !== undefined ? riskScoreInput : tool.riskScore ?? tool.risk_score,
  )
  const explicitPolicy = confirmationPolicy !== null && confirmationPolicy !== undefined
  const permissions = Array.isArray(tool.permissions) ? tool.permissions : []
  const readOnly = permissions.length > 0 && permissions.every((item) => READ_ONLY_PERMISSIONS.has(item))
  const allow = (reason) => ({
    decision: 'allow', reason, context, confirmationPolicy: policy, riskScore, state: 'confirmed',
  })
  // An explicitly supplied AlwaysConfirm asks even for reads and
  // remembered grants; the derived default policy keeps today's
  // read-only fast path for every existing caller.
  const alwaysExplicit = explicitPolicy && policy.kind === 'always'
  if (!alwaysExplicit && (!approvalRequired || readOnly)) {
    return allow(readOnly ? 'read_only' : 'no_approval_required')
  }
  if (!alwaysExplicit && rememberedGrant && !NEVER_REMEMBERED.test(String(tool.id || ''))) {
    return allow('remembered_exact_grant')
  }
  if (!context.attended || context.mode === 'unattended-deny') {
    return waiting(
      context, policy, riskScore,
      'deny_now_queue_approval', 'unattended_consequential_action_denied',
    )
  }
  if (policy.kind === 'never' && !NEVER_REMEMBERED.test(String(tool.id || ''))) {
    return allow('never_confirm_policy')
  }
  if (policy.kind === 'confirm_risky' && riskScore !== null && riskScore < policy.threshold
    && !NEVER_REMEMBERED.test(String(tool.id || ''))) {
    return allow('risk_below_confirmation_threshold')
  }
  if (policy.kind === 'confirm_risky' && riskScore === null && !policy.confirm_unknown
    && !NEVER_REMEMBERED.test(String(tool.id || ''))) {
    return allow('unknown_risk_confirmation_disabled')
  }
  return waiting(
    context, policy, riskScore, 'ask',
    context.mode === 'manual' ? 'manual_approval' : 'smart_consequential_approval',
  )
}

export function cautiousExecPolicy({ command, allowlisted = false, executionContext } = {}) {
  const context = normalizeExecutionContext(executionContext)
  if (allowlisted) {
    return {
      decision: 'allow', policy: 'cautious', reason: 'allowlisted_command', command, context,
      confirmationPolicy: confirmRisky(), riskScore: null, state: 'confirmed',
    }
  }
  return {
    decision: context.attended ? 'ask' : 'deny',
    policy: 'cautious',
    reason: context.attended ? 'ask_on_miss' : 'fallback_deny_unattended',
    command,
    context,
    confirmationPolicy: alwaysConfirm(),
    riskScore: null,
    state: context.attended ? 'waiting_for_confirmation' : 'denied',
  }
}

export function classifyFailure(error) {
  const message = String(error?.message || error || '').toLowerCase()
  if (/approval|denied|permission|not allowed|unattended/.test(message)) return 'approval_or_permission'
  if (/429|rate.?limit|quota|too many requests/.test(message)) return 'provider_rate_limit'
  if (/timeout|timed out|deadline/.test(message)) return 'timeout'
  if (/context|token.*(?:limit|budget)|too large/.test(message)) return 'context_budget'
  if (/network|fetch|econn|enotfound|socket|dns/.test(message)) return 'network'
  if (/verify|verification|proof|did not match/.test(message)) return 'verification_failed'
  if (/not found|missing|does not exist/.test(message)) return 'not_found'
  return 'execution_failed'
}
