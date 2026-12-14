// Foundation error taxonomy: every failure classifies the same way in
// logs and user messages — real reason, what was tried, next step.

export function classifyError(error) {
  const upstreamStatus = error?.upstreamStatus ?? null
  const code = error?.code || null
  if (code === 'rate_limited' || upstreamStatus === 429) {
    return { category: 'quota', code: 'rate_limited', retryable: true, nextStep: 'Wait for the provider cooldown, then retry; fallback lanes were tried.' }
  }
  if (code === 'payload_too_large' || upstreamStatus === 413) {
    return { category: 'request_size', code: 'payload_too_large', retryable: true, nextStep: 'Retry with trimmed context; context budgeting now prevents oversized payloads.' }
  }
  if (code === 'access_denied' || upstreamStatus === 403 || upstreamStatus === 401) {
    return { category: 'auth', code: 'access_denied', retryable: false, nextStep: 'Check the provider key/access in Connections; other lanes were tried.' }
  }
  if (code === 'timeout' || error?.name === 'TimeoutError') {
    return { category: 'timeout', code: 'timeout', retryable: true, nextStep: 'Retry; if it repeats, the provider or network is strained.' }
  }
  if (code === 'network_error') {
    return { category: 'network', code: 'network_error', retryable: true, nextStep: 'Check connectivity, then retry.' }
  }
  if (upstreamStatus >= 500) {
    return { category: 'upstream', code: code || 'upstream_unavailable', retryable: true, nextStep: 'Retry shortly; fallback lanes were tried.' }
  }
  if (/approval/i.test(error?.message || '')) {
    return { category: 'approval', code: 'approval_required', retryable: false, nextStep: 'Approve the pending action in Approvals to continue.' }
  }
  if (/topic is required|clarif/i.test(error?.message || '')) {
    return { category: 'clarification', code: 'needs_clarification', retryable: false, nextStep: 'Answer the clarifying question so Biz can proceed correctly.' }
  }
  return { category: 'internal', code: code || 'internal_error', retryable: false, nextStep: 'Retry once; if it repeats, report it with the time it happened.' }
}

export function honestFailureMessage(error, { tried = [] } = {}) {
  const classified = classifyError(error)
  const reason = error?.message || 'Unknown failure.'
  const triedText = tried.length ? ` Tried: ${tried.join(', ')}.` : ''
  return `Not completed: ${reason}${triedText} Next step: ${classified.nextStep}`
}
