export const HIGH_RISK_CONFIRMATION = 'Please confirm the intended scope before any high-impact or irreversible action.'

export function evaluateClarification(spec) {
  const clarificationQuestions = []
  const executionQuestions = []
  for (const missing of spec.missingInformation) {
    const question = missing.clarificationQuestion.trim()
    if (missing.requiredFor === 'drafting') clarificationQuestions.push(question)
    else if (question) executionQuestions.push(question)
    else executionQuestions.push(`Before execution, confirm whether to assume: ${missing.safeAssumption.trim()}`)
  }
  for (const ambiguity of spec.ambiguities) {
    if (ambiguity.kind === 'conflict' || ambiguity.blocksDrafting) {
      clarificationQuestions.push(ambiguity.clarificationQuestion.trim())
    } else if (ambiguity.blocksExecution) {
      executionQuestions.push(ambiguity.clarificationQuestion.trim())
    }
  }
  for (const assumption of spec.assumptions) {
    if (!assumption.safeForDrafting) clarificationQuestions.push(assumption.clarificationQuestion.trim())
  }
  if (['high', 'critical'].includes(spec.riskClassification)) executionQuestions.push(HIGH_RISK_CONFIRMATION)
  const questions = unique(clarificationQuestions
    .filter((question) => !asksForApprovalInChat(question))
    .slice(0, 4))
  const beforeExecution = unique(executionQuestions
    .filter((question) => !asksForApprovalInChat(question))
    .slice(0, 4))
  return {
    clarificationRequired: questions.length > 0,
    clarificationQuestions: questions,
    executionQuestions: beforeExecution,
    confirmationRequiredBeforeExecution: beforeExecution.length > 0,
  }
}

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))]
}

function asksForApprovalInChat(question) {
  return /\b(?:has|have|did)\s+(?:the\s+)?user\s+approv(?:e|ed|al)\b|\bask(?:ing)?\s+(?:the\s+)?user\s+(?:to\s+)?approv(?:e|al)\b/i.test(question)
}

// ---------------------------------------------------------------------------
// Pending-question answer semantics (smart-conversation fountain).
//
// A clarification answer is a *slot value* for the question Biz asked, never
// a standalone instruction and never publishable copy. QuestionCard echoes
// answers back as "1. What text should I post?: About python" — the number,
// the echoed question, and any "Something else" label are transport
// formatting and must be stripped before the value is used anywhere. The
// slot itself is decided by the original request first: if the user asked
// Biz to draft/write, the missing slot is a topic even when Biz phrased its
// question as "What text should I post?".
// ---------------------------------------------------------------------------

const WRITING_REQUEST = /\b(?:draft|write|compose|create|make|generate|prepare)\b/i
const EXACT_TEXT_REQUEST = /\b(?:exact|verbatim|word[-\s]for[-\s]word)\b|\bpost\s+this\s+text\b/i

export function inferClarificationSlot(question, previousRequest = '') {
  const asked = String(question || '')
  const previous = String(previousRequest || '')
  if (/timezone/i.test(asked)) return 'timezone'
  if (/same text[\s\S]*different versions|different versions[\s\S]*same text/i.test(asked)) return 'schedule'
  if (/\b(?:what time|how many|which day|when should|schedule)\b/i.test(asked) &&
    !/\btopic\b/i.test(asked)) return 'schedule'
  // The original verb wins over Biz's question wording: a draft/write
  // request is missing a topic, not exact copy.
  if ((WRITING_REQUEST.test(previous) || /\bpost\s+(?:for\s+me\s+)?about\b/i.test(previous)) &&
    !EXACT_TEXT_REQUEST.test(previous)) return 'topic'
  if (/\btopic\b|\babout what\b|\bwhat (?:should|shall) (?:it|the post|this) be about\b/i.test(asked)) return 'topic'
  if (EXACT_TEXT_REQUEST.test(previous) || /\bexact text\b/i.test(asked)) return 'exact_text'
  if (/\bwhat text\b|\btext should\b|\bpost text\b/i.test(asked)) return 'exact_text'
  if (/\b(?:approve|approval|confirm|proceed|go ahead)\b/i.test(asked)) return 'confirmation'
  return 'value'
}

// Parse a QuestionCard echo: "1. <question>?: <answer>" (optionally several
// numbered lines). Returns null when the message is not an echo.
export function parseQuestionCardAnswer(message) {
  if (typeof message !== 'string') return null
  const lines = message.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (!lines.length) return null
  const answers = []
  for (const line of lines) {
    const match = /^(?:\d{1,2}[.)]\s*)?(.+?\?)\s*:\s*([\s\S]+)$/.exec(line)
    if (!match) return null
    // A bare "Question?: answer" without numbering is only an echo when the
    // question half really reads like a question Biz would ask; otherwise it
    // may be user copy containing a question and a colon.
    const numbered = /^\d{1,2}[.)]\s*/.test(line)
    if (!numbered && !/^(?:what|which|when|where|who|how|should|do|does|did|is|are|can|could|would)\b/i.test(match[1])) {
      return null
    }
    answers.push({ question: match[1].trim(), answer: stripAnswerLabel(match[2]) })
  }
  return answers.length === 1 ? answers[0] : { answers }
}

function stripAnswerLabel(value) {
  return String(value || '')
    .trim()
    .replace(/^something else\s*[:\-–]\s*/i, '')
    .replace(/^my answer\s*[:\-–]\s*/i, '')
    .trim()
}

// Normalize one answer value: strip numbering, an echoed question, and
// transport labels. The remaining text is the slot value.
export function normalizeClarificationAnswer(value, question = '') {
  let text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  const card = parseQuestionCardAnswer(text)
  if (card && !card.answers) text = card.answer
  else if (card?.answers?.length === 1) text = card.answers[0].answer
  text = text.replace(/^\d{1,2}[.)]\s*/, '')
  const asked = String(question || '').trim()
  if (asked && text.toLowerCase().startsWith(asked.toLowerCase())) {
    text = text.slice(asked.length).replace(/^\s*[:\-–]\s*/, '')
  }
  return stripAnswerLabel(text)
}

// Normalize structured clarification answers into slot values. The recorded
// selection is authoritative; "Something else" means the free text is the
// value, and an echoed question inside either field is formatting only.
export function normalizeClarificationAnswers(answers, { previousRequest = '' } = {}) {
  if (!Array.isArray(answers)) return []
  return answers.map((answer) => {
    const question = answer?.question_text || answer?.questionText || ''
    const option = normalizeClarificationAnswer(answer?.option_clicked || answer?.optionClicked || '', question)
    const freeText = normalizeClarificationAnswer(answer?.answer_text || answer?.answerText || '', question)
    const value = /^something else$/i.test(option) ? freeText : (freeText && freeText !== option ? freeText : option)
    return {
      ...answer,
      question_text: question,
      option_clicked: option,
      answer_text: value,
      slot: inferClarificationSlot(question, previousRequest),
      value,
    }
  })
}
