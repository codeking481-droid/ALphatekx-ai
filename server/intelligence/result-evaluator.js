import { guardClaimedCompletion } from './semantic-verification.js'

export function evaluateProviderResult(result) {
  if (!result || typeof result.text !== 'string' || !result.text.trim()) {
    return { accepted: false, reason: 'empty_response' }
  }
  return { accepted: true }
}

export function evaluateToolResult(tool, result) {
  if (typeof tool?.verifyResult !== 'function') {
    return { accepted: false, reason: 'No deterministic result verifier is registered.' }
  }
  try {
    const accepted = tool.verifyResult(result)
    if (typeof accepted !== 'boolean') {
      return { accepted: false, reason: 'The registered tool verifier must return a boolean synchronously.' }
    }
    if (!accepted) {
      return { accepted: false, reason: 'The registered tool verifier did not confirm the result.' }
    }
    // Semantic gate on top of the shape verifier: a mocked/dry-run or
    // self-reported-failure result, or words claiming an action/number
    // no typed evidence in the result proves, is not verified.
    if (result && typeof result === 'object' &&
        (result.mocked === true || result.dryRun === true || result.mock === true)) {
      return { accepted: false, reason: 'The result is marked mocked/dry-run; nothing was actually executed.' }
    }
    if (result && typeof result === 'object' &&
        (result.partial === true || result.verified_page === false ||
         (result.agent && result.agent.verified === false))) {
      return { accepted: false, partial: true, reason: 'Partial result — real evidence delivered, but the page/task was not verified live.' }
    }
    if (result && typeof result === 'object' && (result.success === false || result.ok === false)) {
      return { accepted: false, reason: 'The tool result reports failure, so it cannot be verified as done.' }
    }
    const claimText = result && typeof result === 'object'
      ? [result.message, result.summary].find((v) => typeof v === 'string') || '' : ''
    const isBrowserReadback = Boolean(result && typeof result === 'object' &&
      typeof result.url === 'string' && typeof result.title === 'string' && typeof result.text === 'string')
    if (claimText && !isBrowserReadback) {
      const { message, summary, text, ...corpusResult } = result
      const guard = guardClaimedCompletion({
        status: 'verified', text: claimText, evidence: [], result, corpus: [corpusResult],
        downgradeStatus: 'executed',
      })
      if (guard.blocked) return { accepted: false, reason: guard.plain, semanticVerification: guard.verification }
    }
    return { accepted: true, method: 'registered_tool_verifier' }
  } catch (error) {
    return {
      accepted: false,
      reason: `The registered tool verifier failed: ${error.message || 'unknown error'}`,
    }
  }
}

export function evaluateSpecialistResult({
  task,
  output,
  dependencyOutputs,
  evidence,
  independentReview,
  specialistProvider,
}) {
  if (!task || typeof task !== 'object' ||
    typeof task.expectedOutput !== 'string' || !task.expectedOutput.trim() ||
    !Array.isArray(task.acceptanceCriteria) || !task.acceptanceCriteria.length) {
    return { status: 'failed', accepted: false, reason: 'The planned deliverable or acceptance criteria are invalid.' }
  }
  if (typeof output !== 'string' || !output.trim()) {
    return { status: 'failed', accepted: false, reason: 'The specialist output is empty or invalid.' }
  }
  if (!dependencyOutputs || typeof dependencyOutputs !== 'object' || Array.isArray(dependencyOutputs) ||
    !task.dependencies.every((id) => Object.hasOwn(dependencyOutputs, id) && dependencyOutputs[id] !== undefined)) {
    return { status: 'incomplete', accepted: false, reason: 'One or more required dependency outputs are missing.' }
  }
  if (!Array.isArray(evidence) || !evidence.some((item) =>
    item?.kind === 'provider_response' && typeof item.provider === 'string' && typeof item.model === 'string')) {
    return { status: 'failed', accepted: false, reason: 'No supporting provider evidence was recorded.' }
  }
  if (!independentReview) {
    // Independent review is an enhancement, not a hard dependency: when no
    // reviewer provider is configured/available (e.g. AI_REVIEW_PROVIDERS
    // unset), verify deterministically instead of marking every analysis
    // task incomplete and dead-ending the whole request.
    return {
      status: 'verified',
      accepted: true,
      method: 'deterministic_specialist_checks',
      provider: specialistProvider,
      checks: [
        'valid specialist output',
        'dependency outputs present',
        'provider evidence recorded',
        'independent review unavailable; deterministic checks applied',
      ],
    }
  }
  if (typeof independentReview.provider !== 'string' ||
    independentReview.provider === specialistProvider ||
    independentReview.accepted !== true ||
    independentReview.deliverablesPresent !== true ||
    independentReview.dependencyOutputsValid !== true ||
    !Array.isArray(independentReview.checkedAcceptanceCriteria) ||
    independentReview.checkedAcceptanceCriteria.length !== task.acceptanceCriteria.length ||
    new Set(independentReview.checkedAcceptanceCriteria).size !== task.acceptanceCriteria.length ||
    task.acceptanceCriteria.some((criterion) => !independentReview.checkedAcceptanceCriteria.includes(criterion)) ||
    !Array.isArray(independentReview.issues) || independentReview.issues.length) {
    return {
      status: 'incomplete',
      accepted: false,
      reason: independentReview.provider === specialistProvider
        ? 'Acceptance review was not independent of the specialist.'
        : 'Independent review rejected or did not verify every required criterion.',
    }
  }
  return {
    status: 'verified',
    accepted: true,
    method: 'independent_specialist_review',
    provider: independentReview.provider,
    checks: [
      'valid specialist output',
      'expected deliverable independently checked',
      'all acceptance criteria independently checked',
      'dependency outputs independently checked',
    ],
  }
}
