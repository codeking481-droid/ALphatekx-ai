// Foundation intent layer.
//
// One place decides what a message *is* before any machinery runs, so a
// simple chat/planning/writing request can never fall into heavy execution
// paths that dead-end, and consequential actions always route to approval.
// Deterministic and dependency-free: the same message always routes the
// same way, and every decision carries a human-readable reason for logs.

const INFORMAL_NIGERIAN = /\b(?:abeg|wetin|oya|wahala|omo|abi|dey|sabi|no be|make we|na so|pikin|bro)\b/i
const INFORMATIONAL = /^(?:what is|what are|what does|why|how do i|how can i|how does|how to|when should|where can i|who is|can i|should i|tell me how|explain|teach me|show me how|i want to learn)\b/i
const PLANNING = /\b(?:plan|planning|roadmap|strategy|organize|organise|schedule my|prioritize|prioritise|deep work|work week|weekly plan|daily plan)\b/i
const WRITING = /\b(?:draft|write|compose|create|generate|prepare|make|rewrite|edit|proofread|summarize|summarise)\b/i
const SCHEDULING = /\b(?:schedule|automate|every day|every morning|every (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|1 per day|one per day|per day at|recurring)\b/i
const APPROVAL_ACTION = /^(?:(?:please|can you|could you|abeg|oya|i want you to|i need you to|go ahead and)\s+)*(?:send|post|publish|share|delete|remove|destroy|pay|purchase|buy|transfer|book|deploy|push)\b/i
const EXTERNAL_POST = /\b(?:post|publish|share)\b[\s\S]{0,100}\b(?:facebook|instagram|linkedin|twitter|x|tiktok)\b|\b(?:facebook|instagram|linkedin|twitter|x|tiktok)\b[\s\S]{0,100}\b(?:post|publish|share)\b/i
const COMPUTER_ACTION = /^\/browser\s+|\b(?:click|type into|open|close|move|resize|take a screenshot|control)\b[\s\S]{0,70}\b(?:my\s+)?(?:laptop|computer|desktop|screen|window|app|browser)\b|\b(?:on|using)\s+my\s+(?:laptop|computer|desktop)\b/i
const DURATION = /\b(?:for\s+)?(one|a|an|two|three|four|five|six|seven|fourteen|thirty|\d+)[\s-]+(days?|weeks?|months?)\b/i
const NUMBER_WORDS = { one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, fourteen: 14, thirty: 30 }

export function extractDurationDays(text) {
  const match = DURATION.exec(String(text || ''))
  if (!match) return null
  const count = NUMBER_WORDS[match[1].toLowerCase()] ?? Number(match[1])
  if (!Number.isFinite(count) || count <= 0) return null
  const unit = match[2].toLowerCase()
  if (unit.startsWith('week')) return count * 7
  if (unit.startsWith('month')) return count * 30
  return count
}

export function extractWritingTopic(text) {
  let topic = String(text || '').trim()
  const about = /\babout\s+(.+)$/i.exec(topic)
  if (about) topic = about[1]
  else {
    topic = topic
      .replace(/^(?:please\s+|abeg\s+|oya\s+)?(?:draft|write|compose|create|make)\s+(?:a\s+|an\s+|the\s+)?(?:linkedin\s+)?(?:posts?\s+)?/i, '')
      .replace(/^\s*(?:post\s+)?(?:for\s+(?:me|us|my\s+\w+)\s*)?/i, '')
  }
  topic = topic
    .replace(/[,;]\s*(?:\d+\s+per\s+day|one\s+per\s+day|daily|every\s+day|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d+\s+(?:different|distinct|unique|professional)\b|show\s+me\b|do\s+not\s+(?:post|publish|schedule)\b)[\s\S]*$/i, '')
    .replace(/\.\s+(?:show\s+me|do\s+not\s+(?:post|publish|schedule))\b[\s\S]*$/i, '')
    .replace(/\bfor\s+(?:one|a|an|two|three|four|five|six|seven|fourteen|thirty|\d+)\s+(?:days?|weeks?|months?)\b/gi, '')
    .replace(/\b(?:one|a|an|two|three|four|five|six|seven|fourteen|thirty|\d+)\s+(?:days?|weeks?|months?)\b/gi, '')
    .replace(/^\s*(?:for\s+)?(?:me|us)\b/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.:,-]\s*/, '')
    .replace(/[.!?]+$/, '')
    .trim()
  if (!topic || /^(?:me|us|one|week|day|month|post|linkedin)$/i.test(topic)) return null
  return topic.slice(0, 240)
}

export function classifyIntent(message) {
  const text = typeof message === 'string' ? message.trim() : ''
  const base = {
    informalNigerianEnglish: INFORMAL_NIGERIAN.test(text),
    durationDays: extractDurationDays(text),
    topic: null,
    needsClarification: false,
    clarificationQuestion: null,
    requiresApproval: false,
    durable: false,
  }
  if (!text) {
    return { ...base, kind: 'clarify', confidence: 1, reason: 'empty_message', needsClarification: true, clarificationQuestion: 'What would you like me to do?' }
  }
  const isLinkedIn = /\blinkedin\b/i.test(text)
  const isWriting = WRITING.test(text)
  if (isWriting && isLinkedIn) {
    const topic = extractWritingTopic(text)
    const explicitSeriesCount = Number(/\b([2-9]|[12]\d|30)\s+(?:(?:different|distinct|unique|professional)\s+){0,3}(?:linkedin\s+)?posts?\b/i.exec(text)?.[1]) || null
    const seriesDays = explicitSeriesCount || base.durationDays
    const series = (seriesDays ?? 0) > 1
    if (!topic) {
      return {
        ...base, kind: 'clarify', confidence: 0.95, reason: 'linkedin_writing_missing_topic',
        needsClarification: true,
        clarificationQuestion: series
          ? `What topic should the ${seriesDays}-day LinkedIn series be about? Give me the topic and I will prepare the full ${seriesDays}-day plan for your approval — nothing will be posted or scheduled until you approve.`
          : 'What topic should the LinkedIn post be about? Tell me the topic, and whether you want one post or a 7-day series. Nothing will be posted.',
      }
    }
    return {
      ...base,
      kind: 'writing',
      confidence: 0.95,
      reason: 'linkedin_writing_with_topic',
      topic,
      // A multi-day LinkedIn series is long-running approval work even
      // when the user adds "do not post until I approve".
      durable: series,
      requiresApproval: series,
    }
  }
  if (INFORMATIONAL.test(text) && !/\b(?:do it|send it|post it|publish it|delete it)\b/i.test(text)) {
    return { ...base, kind: 'chat', confidence: 0.92, reason: 'informational_question' }
  }
  if (SCHEDULING.test(text) && (EXTERNAL_POST.test(text) || /\b(?:posts?|posting|publish|brief|reminder|automation|workflow)\b/i.test(text))) {
    return { ...base, kind: 'schedule', confidence: 0.9, reason: 'recurring_or_scheduled_action', durable: true, requiresApproval: EXTERNAL_POST.test(text), topic: isLinkedIn ? extractWritingTopic(text) : null }
  }
  if (APPROVAL_ACTION.test(text) || EXTERNAL_POST.test(text)) {
    return { ...base, kind: 'approval_action', confidence: 0.95, reason: 'consequential_external_action', durable: true, requiresApproval: true }
  }
  if (COMPUTER_ACTION.test(text)) {
    return { ...base, kind: 'tool', confidence: 0.9, reason: 'computer_or_browser_action', durable: true }
  }
  if (PLANNING.test(text) && !INFORMATIONAL.test(text)) {
    return { ...base, kind: 'planning', confidence: 0.9, reason: 'planning_request_no_side_effects' }
  }
  if (isWriting) {
    return { ...base, kind: 'writing', confidence: 0.85, reason: 'writing_request', topic: extractWritingTopic(text) }
  }
  if (INFORMATIONAL.test(text)) {
    return { ...base, kind: 'chat', confidence: 0.9, reason: 'informational_question' }
  }
  return { ...base, kind: 'chat', confidence: 0.7, reason: 'default_conversation' }
}

export function routingDecision(message, { computerMode = 'laptop' } = {}) {
  const intent = classifyIntent(message)
  const durable = intent.durable && (intent.kind !== 'tool' || computerMode === 'laptop' || /^\/browser\s+/i.test(String(message || '')))
  return { ...intent, durable, route: durable ? 'durable_job' : 'direct_response' }
}
