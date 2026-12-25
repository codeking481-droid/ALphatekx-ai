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

// ---------------------------------------------------------------------------
// Clarification-first prompts: the user explicitly tells Biz to ASK before
// acting ("Ask what I want to build first", "before you start, ask me...",
// "don't start until I choose"). These are conversational turns, never
// consequential actions: routing them into the planner/coder lane produced
// a generic "required detail was missing (site, recipient, or item)"
// failure for a request that was literally asking a question. Detect the
// class generally and answer with the question itself.
// ---------------------------------------------------------------------------

const CLARIFICATION_FIRST_PATTERNS = [
  /\bask\s+(?:me\s+)?(?:what|which|who|where|when|how)\b[^.?!]*\bfirst\b/i,
  /\bask\s+me\s+first\b/i,
  /\bfirst\s*,?\s*ask\s+(?:me\s+)?(?:what|which|who|where|when|how)\b/i,
  /\bbefore\s+(?:you\s+)?(?:start|begin|do\s+anything|build|write|send|post|buy|create|make)\b[^.?!]*\bask\s+(?:me\s+)?(?:what|which|who|where|when|how|first)\b/i,
  /\bask\s+(?:me\s+)?(?:what|which)\b[^.?!]*\bbefore\s+(?:you\s+)?(?:start|begin|build|write|send|post|buy|create|make)\b/i,
  /\b(?:don'?t|do\s+not|never)\s+(?:start|begin)\b[^.?!]*\buntil\s+i\s+(?:tell|choose|decide|say|pick|answer)\b/i,
  /\bcheck\s+with\s+me\s+first\b/i,
  /\bconfirm\s+with\s+me\s+first\s+(?:what|which|before)\b/i,
]

export function detectClarificationFirst(message) {
  const text = String(message || '').trim()
  if (!text || text.length > 2000) return null
  if (!CLARIFICATION_FIRST_PATTERNS.some((pattern) => pattern.test(text))) return null
  // A message that already answers its own question ("ask what I want to
  // build first: a todo app") is an instruction with the slot filled.
  if (/\bfirst\s*[:\-–]\s*\S/i.test(text)) return null
  return { reply: clarificationFirstReply(text) }
}

function clarificationFirstReply(text) {
  const lower = text.toLowerCase()
  if (/\b(?:build|create|make|develop|code)\b/.test(lower) &&
      /\b(?:project|app|application|website|site|tool|game|program|software|page)\b/.test(lower)) {
    return [
      'Sure — what do you want to build?',
      '',
      'Tell me the idea in your own words, for example: a small website, a calculator, a to-do app, a game, a business page, or something else entirely. If you already have a name or any features in mind, add them.',
      '',
      'Once you tell me, I will build it, test it, and show you the files.',
    ].join('\n')
  }
  if (/\b(?:write|draft|post|compose)\b/.test(lower)) {
    return 'Sure — what should it be about? Tell me the topic (and who it is for, if that matters), and I will write it straight away.'
  }
  if (/\b(?:send|email|message)\b/.test(lower)) {
    return 'Sure — who should I send it to, and what should it say? Give me the recipient and the message (or the main points), and I will prepare it for your approval before anything is sent.'
  }
  if (/\b(?:buy|order|purchase|book)\b/.test(lower)) {
    return 'Sure — what exactly do you want, and what is your budget? Tell me the item and how much you want to spend, and I will check options before anything is bought.'
  }
  if (/\b(?:design|draw|image|picture|logo|poster|flyer)\b/.test(lower)) {
    return 'Sure — what should the design show? Tell me the subject, any words that must appear, and the style or colours you like, and I will create it.'
  }
  if (/\b(?:plan|schedule|organise|organize)\b/.test(lower)) {
    return 'Sure — what are we planning, and for when? Tell me the goal and the timeframe, and I will put the plan together.'
  }
  const asked = /\bask\s+(?:me\s+)?((?:what|which|who|where|when|how)\b[^.?!]*?)(?:\s+first\b|\s+before\b|[.?!]|$)/i.exec(text)
  if (asked) {
    const question = asked[1].trim().replace(/\s+/g, ' ')
    const capitalised = question.charAt(0).toUpperCase() + question.slice(1)
    return `Sure — ${capitalised}? Tell me, and I will do it straight away.`
  }
  return 'Sure — what would you like me to do exactly? Tell me the details, and I will get straight to it.'
}

// ---------------------------------------------------------------------------
// Ambiguous consequential prompts: "Please send it to him", "post it",
// "delete that", "buy it for her". The verb is consequential but the
// recipient/content/target slots are bare pronouns with no antecedent in
// the message (or recent history). Routing these into planner/provider
// lanes died as generic "AI service unavailable" (live smoke, twice).
// Deterministic clarification BEFORE any provider/action: ask who/what,
// state nothing was sent. Concrete prompts (email/phone/URL/quoted text/
// named recipient/content after colon) and prompts whose recent history
// supplies the antecedent pass through to the normal approval road.
// ---------------------------------------------------------------------------

const CONSEQUENTIAL_VERB = /^(?:(?:please|abeg|oya|bro|biz|now|just|kindly)[,.]?\s+)*(send|post|publish|share|forward|email|message|text|whatsapp|dm|upload|delete|remove|buy|order|book|pay|transfer|call)\b/i
const PRONOUN_SLOT = /\b(?:it|that|this|him|her|them|he|she|they)\b/i
const CONCRETE_DETAIL = /[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/|www\.|\+?\d[\d\s-]{6,}\d|["“][^"”]{3,}["”]|:\s*\S.{9,}|@[a-z0-9_]{3,}|\b(?:saying|that says|with the (?:message|text)|message\s*:)\b/i
const NAMED_RECIPIENT = /\b(?:to|for)\s+(?:my\s+|the\s+)?[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?\b/

function historySuppliesAntecedent(history) {
  if (!Array.isArray(history)) return false
  const recent = history.slice(-6).map((item) => String(item?.content || '')).join('\n')
  if (!recent.trim()) return false
  // A draft/recipient in recent turns means pronouns have an antecedent:
  // concrete contact detail, quoted draft, or an explicit draft block.
  return /[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d\s-]{6,}\d|["“][^"”]{10,}["”]|\b(?:draft|here(?:'s| is) (?:the|your)|message to|email to|send (?:it )?to [A-Z])/i.test(recent)
}

export function detectAmbiguousConsequential(message, { history = [] } = {}) {
  const text = String(message || '').trim()
  if (!text || text.length > 400) return null
  if (text.includes('?')) return null // advice/question, not an order
  if (/^(?:don'?t|do not|never|stop|wait)\b/i.test(text)) return null
  const verbMatch = CONSEQUENTIAL_VERB.exec(text)
  if (!verbMatch) return null
  const verb = verbMatch[1].toLowerCase()
  const words = text.match(/[\w'-]+/g) || []
  // Long detailed instructions carry their slots; only short pronoun
  // orders are ambiguous by construction.
  if (words.length > 12) return null
  if (CONCRETE_DETAIL.test(text)) return null
  if (!PRONOUN_SLOT.test(text) && (words.length > 3 || NAMED_RECIPIENT.test(text))) return null
  if (verb === 'call' && (NAMED_RECIPIENT.test(text) || /\bcall\s+[A-Z][a-z]{2,}\b/i.test(text))) return null
  if (historySuppliesAntecedent(history)) return null
  const sendClass = ['send', 'forward', 'email', 'message', 'text', 'whatsapp', 'dm', 'share', 'call'].includes(verb)
  const postClass = ['post', 'publish', 'upload'].includes(verb)
  let reply
  if (sendClass) {
    reply = "Sure — who should I send it to, and what exactly should I send? Give me the person's name, number or email, plus the message or file. I will prepare it and show you for approval before anything is sent — nothing has been sent yet."
  } else if (postClass) {
    reply = `Sure — what exactly should I ${verb}, and where? Paste the text or file and tell me the platform/account. I will prepare it for your approval before anything is posted — nothing has been posted yet.`
  } else if (verb === 'delete' || verb === 'remove') {
    reply = 'Before I delete anything — what exactly should I delete? Tell me the exact item, file or post so I do not remove the wrong thing. Nothing has been deleted yet.'
  } else if (['buy', 'order', 'book', 'pay', 'transfer'].includes(verb)) {
    reply = `Sure — what exactly should I ${verb}, and what is your budget? Tell me the item/service and how much you want to spend. I will check options first — nothing has been bought or paid for yet.`
  } else {
    reply = 'Sure — tell me exactly who/what you mean, and I will prepare it for your approval before anything happens.'
  }
  return { verb, reply }
}
