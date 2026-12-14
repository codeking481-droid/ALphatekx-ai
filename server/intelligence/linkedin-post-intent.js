const BARE_ACTION_WORDS = new Set([
  'a', 'can', 'could', 'create', 'do', 'draft', 'for', 'it', 'linkedin', 'make', 'me', 'now',
  'on', 'please', 'post', 'publish', 'right', 'share', 'the', 'this', 'to', 'today', 'write', 'you',
])
const MOTION_WORDS = /\b(?:animation|motion graphics?|video|graphic)\b/i

export function resolveLinkedInPostIntent(message, { history = [], pendingQuestion = null } = {}) {
  const current = normalizeText(message)
  if (!current) return null
  if (/^(?:what is|what are|what does|why|how do i|how can i|how does|how to|when should|where can i|who is|can i|should i|tell me how|explain how|teach me how|show me how|i want to learn how)\b/i.test(current)) {
    return null
  }

  if (hasLinkedInAction(current)) {
    const text = extractExplicitPostText(current)
    if (text) return isPostCompositionBrief(text)
      ? composeIntent(text, current)
      : { kind: 'post', text }
    if (isBareLinkedInAction(current)) return { kind: 'missing_text', alreadyAsked: false }
    return composeIntent(current, current)
  }

  const previousUsers = history.filter((item) => item?.role === 'user' && normalizeText(item.content))
  const pendingRequest = normalizeText(pendingQuestion?.previousUserMessage)
  if (MOTION_WORDS.test(current)) return null
  const hasLinkedInContext = hasLinkedInAction(pendingRequest) ||
    history.filter((item) => item?.role === 'user')
      .slice(-3)
      .some((item) => hasLinkedInAction(item.content)) ||
    /\blinkedin\b/i.test(pendingQuestion?.question || '')

  if (isLinkedInTextQuestion(pendingQuestion?.question) && hasLinkedInContext) {
    if (isAcknowledgement(current)) {
      const previousText = findRecentPostText(history) ||
        extractExplicitPostText(pendingRequest) ||
        findPriorUserText(previousUsers, pendingRequest)
      return previousText
        ? { kind: 'post', text: previousText }
        : { kind: 'missing_text', alreadyAsked: true }
    }
    if (wordCount(current) < 20) {
      return composeIntent(pendingRequest, current)
    }
    return { kind: 'post', text: current }
  }

  if (hasLinkedInContext && isLinkedInApprovalQuestion(pendingQuestion?.question) && isAcknowledgement(current)) {
    const previousText = findRecentPostText(history) ||
      extractExplicitPostText(pendingRequest) ||
      findPriorUserText(previousUsers)
    if (previousText) return { kind: 'post', text: previousText }
  }

  if (isPostReference(current)) {
    if (/^(?:please\s+)?send\s+(?:it|this|that)[.!? ]*$/i.test(current) && !hasLinkedInContext) return null
    const previousText = findPriorUserText(previousUsers) || findRecentPostText(history)
    if (previousText) return { kind: 'post', text: previousText }
  }

  return null
}

function hasLinkedInAction(value) {
  const text = normalizeText(value)
  if (!text || /\b(?:do not|don't|never)\s+(?:post|publish|share)\b/i.test(text)) return false
  return /\blinkedin\b/i.test(text) && /\b(?:posts?|publish|share|drafts?)\b/i.test(text)
}

function extractExplicitPostText(value) {
  const text = normalizeText(value)
  if (!hasLinkedInAction(text)) return null
  const linkedIn = /\blinkedin\b/i.exec(text)
  let separator = text.indexOf(':', linkedIn.index + linkedIn[0].length)
  while (separator >= 0 && /\d/.test(text[separator - 1] || '') && /\d/.test(text[separator + 1] || '')) {
    separator = text.indexOf(':', separator + 1)
  }
  if (separator < 0) return null
  return normalizeText(text.slice(separator + 1)) || null
}

function isPostCompositionBrief(value) {
  const text = normalizeText(value)
  return /\b(?:create|make|write|draft|generate|compose)\b[\s\S]{0,80}\bpost\b/i.test(text) ||
    /\bpost\b[\s\S]{0,60}\bfor\s+(?:one|a|1|7)\s+(?:week|days?)\b/i.test(text) ||
    /^\s*post\s+(?:for\s+me\s+)?about\b/i.test(text) ||
    /^\s*(?:about|on)\s+\S+/i.test(text)
}

function composeIntent(request, topicSource) {
  const topic = extractLinkedInTopic(topicSource) || extractLinkedInTopic(request)
  return { kind: 'compose', ...(topic ? { topic } : {}) }
}

export function extractLinkedInTopic(value) {
  if (typeof value !== 'string') return null
  const text = value.split(/\r?\n/, 1)[0].trim()
  const match = /\babout\s+(.+?)(?:\s+(?:on|for)\s+linkedin\b|$)|\blinkedin\s+post\b[\s:–-]*(?:about|on|for)\s+(.+?)$/i.exec(text)
  const topic = (match?.[1] || match?.[2] || '')
    .replace(/^(?:the\s+)?topic\s+/i, '')
    .trim()
  const cleanedTopic = topic
    .replace(/\s+(?:for\s+(?:one|a|the|next|\d+)\s+(?:week|days?|weeks?)|daily|weekly|every\s+day|every\s+week|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|and\s+(?:browse|search|open|visit)\b|then\b)[\s\S]*$/i, '')
    .replace(/[.!?,"'“”]+$/, '')
    .trim()
  // Beneficiary/duration wording is not a topic: "post for me one week"
  // captures "me one week" above. Strip leading beneficiary pronouns and
  // duration phrases; if nothing meaningful remains there is no topic.
  const withoutBeneficiary = cleanedTopic
    .replace(/^(?:me|us|myself|ourselves)\b[\s,]*/i, '')
    .replace(/^(?:for\s+)?(?:one|a|the|next|\d+)\s+(?:week|weeks|day|days|month|months)\b[\s,]*/i, '')
    .replace(/^(?:me|us|myself|ourselves)\b[\s,]*/i, '')
    .replace(/^(?:about|on)\s+/i, '')
    .replace(/\b(?:for\s+)?(?:one|a|the|next|\d+)\s+(?:week|weeks|day|days|month|months)\s*$/i, '')
    .trim()
  if (/^(?:it|that|this|them)$/i.test(withoutBeneficiary)) {
    const antecedent = /\b(?:intro|video|animation|post|drafts?)\s+for\s+([A-Za-z][\w ]*?)(?:,| then\b| and\b|$)/i.exec(text)?.[1]?.trim()
    return antecedent || null
  }
  if (!withoutBeneficiary || /^(?:me|us|one|a|the|week|weeks|day|days|daily|weekly)$/i.test(withoutBeneficiary)) {
    return null
  }
  return withoutBeneficiary.replace(/\s+(?:tomorrow|today|tonight)$/i, '').trim() || null
}

function isBareLinkedInAction(value) {
  const words = normalizeText(value).toLowerCase().match(/[a-z0-9]+/g) || []
  return words.every((word) => BARE_ACTION_WORDS.has(word))
}

function isLinkedInTextQuestion(value) {
  return typeof value === 'string' && /\bwhat\b.{0,50}\btext\b.{0,50}\bpost\b/i.test(value)
}

function isLinkedInApprovalQuestion(value) {
  return typeof value === 'string' && /\b(?:approve|approval|approved|exact text)\b/i.test(value)
}

function isAcknowledgement(value) {
  return /^(?:yes(?:,?\s+i approve)?|yeah|yep|approved|approve|i approve|post it now|do it|send it)[.! ]*$/i.test(value)
}

function isPostReference(value) {
  return /^(?:please\s+)?(?:post|publish|share|send)\s+(?:it|this|that)(?:\s+(?:now|please))?[.!? ]*$/i.test(value)
}

function findRecentPostText(history) {
  for (const item of [...history].reverse()) {
    if (item?.role !== 'user') continue
    const text = extractExplicitPostText(item.content)
    if (text) return text
  }
  return null
}

function findPriorUserText(previousUsers, excludedMessage = '') {
  for (const previous of [...previousUsers].reverse()) {
    const text = normalizeText(previous.content)
    if (!text || text === excludedMessage || hasLinkedInAction(text) ||
      isPostReference(text) || isAcknowledgement(text)) continue
    return text
  }
  return null
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function wordCount(value) {
  return normalizeText(value).match(/\b[\w'-]+\b/g)?.length || 0
}
