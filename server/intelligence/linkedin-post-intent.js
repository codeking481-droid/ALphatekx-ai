import {
  inferClarificationSlot,
  normalizeClarificationAnswer,
  normalizeClarificationAnswers,
  parseQuestionCardAnswer,
} from './clarification.js'

// Smart-conversation fountain for LinkedIn intent.
//
// Semantics, in order:
// 1. A pending-question / QuestionCard answer is a slot value (topic,
//    exact text, schedule choice) — never publishable copy, and its
//    numbering/question echo is stripped before use.
// 2. Draft/write/compose/create about X always means generation by the
//    writer. The topic phrase itself is never the post body.
// 3. Exact-text publishing only happens on explicit exact/verbatim/
//    "post this text" wording, or copy supplied after a publish colon.
// 4. Short follow-ups (yes, shorter, one week, pronouns, another one)
//    resolve against conversation state where a topic/draft is known.

const BARE_ACTION_WORDS = new Set([
  'a', 'abeg', 'am', 'an', 'can', 'could', 'create', 'do', 'draft', 'for', 'it', 'linkedin',
  'make', 'me', 'na', 'now', 'on', 'one', 'oya', 'please', 'post', 'publish', 'right',
  'share', 'the', 'this', 'to', 'today', 'us', 'wan', 'week', 'write', 'you',
])
const MOTION_WORDS = /\b(?:animation|motion graphics?|video|graphic)\b/i
const WRITING_VERB = /\b(?:draft|write|compose|create|make|generate|prepare)\b/i
const PUBLISH_VERB = /\b(?:post|publish|share)\b/i
const EXACT_MARKER = /\b(?:post|publish|share)\s+this\s+(?:exact\s+|verbatim\s+)?text\b|\bexact\s+text\s*:|\bverbatim\s*(?:text\s*)?:|\bword[-\s]for[-\s]word\b/i
const ONE_WEEK = /\b(?:one|a|1|next)\s+week\b|\b7\s+days?\b|\bseven\s+days?\b/i
const SHORTER = /^(?:please\s+|abeg\s+|oya\s+)?(?:make\s+(?:it|am|that|this)\s+)?(?:shorter|shorten(?:\s+(?:it|am|that|this))?|too long|reduce\s+(?:it|am))\b/i
const ACKNOWLEDGEMENT = /^(?:yes(?:,?\s+i approve)?|yeah|yep|approved|approve|i approve|post it now|do it|send it|go ahead|na so|correct)[.! ]*$/i

export function resolveLinkedInPostIntent(message, {
  history = [],
  pendingQuestion = null,
  clarificationAnswers = [],
  activeTask = null,
} = {}) {
  const raw = normalizeText(message)
  if (!raw) return null

  const merged = parseMergedClarification(raw)
  const card = merged ? null : parseQuestionCardAnswer(raw)
  const structured = normalizeClarificationAnswers(clarificationAnswers, {
    previousRequest: pendingQuestion?.previousUserMessage || '',
  })
  const structuredAnswer = structured.find((answer) => answer.value) || null

  const previousRequest = normalizeText(
    merged?.previousRequest ||
    pendingQuestion?.previousUserMessage ||
    activeTask?.originalRequest ||
    '',
  )
  const question = normalizeText(
    card?.question ||
    structuredAnswer?.question_text ||
    pendingQuestion?.question ||
    '',
  )
  const answerValue = normalizeClarificationAnswer(
    merged?.answer ||
    card?.answer ||
    structuredAnswer?.value ||
    '',
    question,
  )
  const hasPendingAnswer = Boolean(merged || card || structuredAnswer)
  const current = hasPendingAnswer && answerValue ? answerValue : raw
  const state = conversationState(history, activeTask, previousRequest)

  // A question from the user is never a slot answer, even when Biz's last
  // reply contained a question mark inside a draft.
  if (!hasPendingAnswer &&
    (/^(?:what is|what are|what does|what did|why|how do i|how can i|how does|how to|when should|where can i|who is|can i|should i|tell me how|explain how|teach me how|show me how|i want to learn how)\b/i.test(current) ||
      (/\?\s*$/.test(current) && !hasLinkedInAction(current)))) {
    return null
  }
  if (MOTION_WORDS.test(current) && !/\blinkedin\b/i.test(current) && !hasPendingAnswer) return null

  // --- Follow-ups that resolve from conversation state -------------------
  const followUp = resolveFollowUp(current, { state, question, previousRequest })
  if (followUp) return followUp

  // --- Pending-question / clarification-card answers ---------------------
  if ((hasPendingAnswer || pendingQuestion) && previousRequest &&
    (hasLinkedInAction(previousRequest) || /\blinkedin\b/i.test(question) || state.topic || state.draftText)) {
    const slot = structuredAnswer?.slot || merged?.slot || inferClarificationSlot(question, previousRequest)
    const value = hasPendingAnswer ? answerValue : current
    if (slot === 'schedule') {
      // Same-text / different-versions choice: keep the original intent;
      // the schedule parser reads the choice from the answer context.
      if (WRITING_VERB.test(previousRequest) && !EXACT_MARKER.test(previousRequest)) {
        const topic = extractLinkedInTopic(previousRequest) || state.topic
        return topic ? { kind: 'compose', topic } : { kind: 'missing_topic', alreadyAsked: true }
      }
      const priorText = extractExplicitPostText(previousRequest) || state.draftText
      return priorText ? { kind: 'post', text: priorText } : null
    }
    if (slot === 'timezone') return null
    if (slot === 'topic') {
      const topic = topicFromAnswer(value) || extractLinkedInTopic(previousRequest) || state.topic
      if (!topic) return { kind: 'missing_topic', alreadyAsked: true }
      return composeWithDuration(topic, value, previousRequest)
    }
    if (slot === 'exact_text') {
      // "About python" answering a text question is a topic brief, not copy.
      const topic = /^about\s+/i.test(value) && wordCount(value) <= 8
        ? topicFromAnswer(value)
        : null
      if (topic) return { kind: 'compose', topic }
      if (value && !ACKNOWLEDGEMENT.test(value)) return { kind: 'post', text: value }
      const priorText = state.draftText || extractExplicitPostText(previousRequest)
      return priorText
        ? { kind: 'post', text: priorText }
        : { kind: 'missing_text', alreadyAsked: true }
    }
    if (slot === 'confirmation' && ACKNOWLEDGEMENT.test(value)) {
      const priorText = state.draftText || extractExplicitPostText(previousRequest)
      if (priorText) return { kind: 'post', text: priorText }
      const topic = extractLinkedInTopic(previousRequest) || state.topic
      if (topic) return { kind: 'compose', topic }
    }
    // Generic slot on a LinkedIn request: a short value is a topic brief
    // for a writing request, exact copy only for a publish request.
    if (value && WRITING_VERB.test(previousRequest)) {
      const topic = topicFromAnswer(value)
      if (topic) return composeWithDuration(topic, value, previousRequest)
    }
  }

  // --- Direct requests ----------------------------------------------------
  if (hasLinkedInAction(current)) {
    const exactText = extractExplicitPostText(current)
    const instruction = instructionSegment(current)
    if (exactText && (EXACT_MARKER.test(current) || !WRITING_VERB.test(instruction))) {
      return isPostCompositionBrief(exactText)
        ? composeIntent(current, exactText, state)
        : { kind: 'post', text: exactText }
    }
    if (WRITING_VERB.test(instruction) || /\bpost\s+(?:for\s+me\s+)?about\b/i.test(current)) {
      const topic = extractLinkedInTopic(current) ||
        (exactText ? topicFromAnswer(exactText) : null) ||
        pronounTopic(current, state)
      if (!topic) {
        return ONE_WEEK.test(current) && state.topic
          ? { kind: 'compose', topic: state.topic, durationDays: 7 }
          : { kind: 'missing_topic', alreadyAsked: false }
      }
      return {
        kind: 'compose',
        topic,
        ...(exactText && wordCount(exactText) > 12 ? { brief: exactText.slice(0, 1000) } : {}),
      }
    }
    if (isBareLinkedInAction(current)) return { kind: 'missing_text', alreadyAsked: false }
    return composeIntent(current, current, state)
  }

  // Writing about a pronoun with a known LinkedIn topic in state:
  // "write about it", "draft am" after a LinkedIn conversation.
  if (WRITING_VERB.test(current) && /\b(?:it|that|this|am)\b/i.test(current) && state.topic) {
    return { kind: 'compose', topic: state.topic }
  }

  return null
}

function resolveFollowUp(current, { state, question, previousRequest }) {
  const text = normalizeText(current)
  if (!text || wordCount(text) > 12) return null
  const hasState = Boolean(state.topic || state.draftText || hasLinkedInAction(previousRequest))

  if (SHORTER.test(text) && hasState) {
    const topic = state.topic || extractLinkedInTopic(previousRequest)
    if (topic || state.draftText) {
      return {
        kind: 'compose',
        ...(topic ? { topic } : {}),
        revision: 'shorter',
        ...(state.draftText ? { sourceText: state.draftText } : {}),
      }
    }
    return null
  }

  if (ONE_WEEK.test(text) && hasState &&
    /^(?:please\s+|abeg\s+|oya\s+)?(?:make|do|turn|extend|change|set)?\s*(?:it|am|that|this)?\s*(?:for\s+)?(?:one|a|1|next)\s+week\b/i.test(text)) {
    const topic = state.topic || extractLinkedInTopic(previousRequest)
    if (topic) return { kind: 'compose', topic, durationDays: 7 }
    if (state.draftText) return { kind: 'post', text: state.draftText, durationDays: 7 }
    return { kind: 'missing_topic', alreadyAsked: true, durationDays: 7 }
  }

  if (/^(?:please\s+|abeg\s+|oya\s+)?(?:make|write|draft|do)?\s*(?:another|one more|a different)\s*(?:one|post|draft|version)?[.! ]*$/i.test(text) && state.topic) {
    return { kind: 'compose', topic: state.topic }
  }

  if (isPostReference(text)) {
    if (/^(?:please\s+)?send\s+(?:it|this|that)[.!? ]*$/i.test(text) &&
      !state.topic && !state.draftText && !hasLinkedInAction(previousRequest)) {
      return null
    }
    const priorText = state.draftText || state.priorUserText
    if (priorText) return { kind: 'post', text: priorText }
  }


  if (ACKNOWLEDGEMENT.test(text)) {
    // "Yes" to a proposed topic: "Should I draft a post about Python?"
    const proposedTopic = topicFromQuestion(question)
    if (proposedTopic) return { kind: 'compose', topic: proposedTopic }
    // "Yes" while a draft already waits in Approvals: point at Approvals,
    // never create a duplicate approval or treat chat as approval.
    if (state.awaitingApproval) return { kind: 'awaiting_approval' }
    // "Yes" to an approval/exact-text question with known copy keeps the
    // established behaviour of submitting that exact text for approval.
    if (/\b(?:approve|approval|approved|exact text)\b/i.test(question)) {
      const priorText = state.draftText || extractExplicitPostText(previousRequest)
      if (priorText) return { kind: 'post', text: priorText }
    }
    // "Yes" with a missing topic still needs the topic.
    if (hasLinkedInAction(previousRequest) && WRITING_VERB.test(previousRequest) &&
      !extractLinkedInTopic(previousRequest) && !state.topic) {
      return { kind: 'missing_topic', alreadyAsked: true }
    }
    return null
  }


  return null
}

function parseMergedClarification(message) {
  const match = /^([\s\S]+?)\n+\s*User clarification(?:\s*\((\w+)\))?:\s*([\s\S]+)$/i.exec(message)
  if (!match) return null
  return { previousRequest: match[1].trim(), slot: match[2] || null, answer: match[3].trim() }
}

function conversationState(history, activeTask, previousRequest) {
  const messages = Array.isArray(history) ? history : []
  let draftText = null
  let awaitingApproval = false
  for (const item of [...messages].reverse()) {
    if (item?.role !== 'assistant' || typeof item.content !== 'string') continue
    if (/waiting in Approvals|Draft ready in Approvals/i.test(item.content)) awaitingApproval = true
    const exact = /Exact draft text:\s*\n+([\s\S]+)$/i.exec(item.content)
    if (exact && !draftText) draftText = exact[1].trim()
    if (draftText && awaitingApproval) break
  }
  const activeText = activeTask?.postText || activeTask?.toolInput?.text || null
  if (!draftText && typeof activeText === 'string' && activeText.trim() &&
    !/^draft(?:\s+\d+)?\s+about\b/i.test(activeText.trim())) {
    draftText = activeText.trim()
  }
  if (activeTask?.status === 'awaiting_approval') awaitingApproval = true

  let topic = extractLinkedInTopic(previousRequest) ||
    extractLinkedInTopic(activeTask?.originalRequest || '')
  if (!topic) {
    for (const item of [...messages].reverse()) {
      if (item?.role !== 'user' || typeof item.content !== 'string') continue
      topic = extractLinkedInTopic(item.content) || antecedentTopic(item.content)
      if (topic) break
    }
  }
  let priorUserText = null
  for (const item of [...messages].reverse()) {
    if (item?.role !== 'user') continue
    const text = normalizeText(item.content)
    if (!text || hasLinkedInAction(text) || isPostReference(text) || ACKNOWLEDGEMENT.test(text)) continue
    if (parseQuestionCardAnswer(text)) continue
    priorUserText = text
    break
  }
  return { topic, draftText, awaitingApproval, priorUserText }
}

// Topic antecedents from ordinary conversation: "I am building Biz",
// "my project is Alpha Study", "working on SkinSnap for UK women".
function antecedentTopic(value) {
  const text = normalizeText(value)
  if (!text || wordCount(text) > 30) return null
  const match = /\b(?:building|working on|launching|creating|developing)\s+([A-Z][\w&' -]{1,60}?)(?:\s+(?:for|to|with|and|in|on)\b|[.!?,]|$)/.exec(text) ||
    /\bmy\s+(?:project|business|app|product|company|startup)\s+(?:is\s+)?(?:called\s+)?([A-Z][\w&' -]{1,60}?)(?:\s+(?:for|to|with|and|in|on)\b|[.!?,]|$)/i.exec(text) ||
    /\babout\s+([A-Za-z][\w&' -]{1,60}?)(?:[.!?,]|$)/i.exec(text)
  const topic = match?.[1]?.trim().replace(/\s+/g, ' ')
  return topic && !/^(?:it|that|this|them)$/i.test(topic) ? topic : null
}

function topicFromQuestion(question) {
  const text = normalizeText(question)
  if (!text) return null
  const match = /\b(?:draft|write|create|make|post)(?:\s+\w+){0,4}?\s+about\s+([^?.,]+)/i.exec(text) ||
    /\btopic\s+(?:be|is)\s+([^?.,]+)/i.exec(text)
  const topic = match?.[1]?.trim().replace(/\s+/g, ' ')
  return topic && !/^(?:it|that|this)$/i.test(topic) ? topic : null
}

function pronounTopic(current, state) {
  return /\babout\s+(?:it|that|this)\b/i.test(current) ? state.topic : null
}

function composeWithDuration(topic, value, previousRequest) {
  return {
    kind: 'compose',
    topic,
    ...(ONE_WEEK.test(value) || ONE_WEEK.test(previousRequest) ? { durationDays: 7 } : {}),
  }
}

// A slot value as a topic: strip informal framing ("na about python abeg",
// "make am about python", "topic na python") and duration wording.
export function topicFromAnswer(value) {
  let text = normalizeClarificationAnswer(value)
  if (!text || ACKNOWLEDGEMENT.test(text) || SHORTER.test(text) || /\?\s*$/.test(text)) return null
  if (/^(?:one|a|1|next)\s+week[.! ]*$/i.test(text)) return null
  text = text
    .replace(/^(?:please|abeg|oya|okay|ok)[\s,]+/i, '')
    .replace(/^(?:make|write|draft|do)\s+(?:am|it|that|this)\s+/i, '')
    .replace(/^(?:the\s+)?topic\s+(?:na|is|:)\s*/i, '')
    .replace(/^na\s+/i, '')
    .replace(/\s+(?:abeg|oya|please)[.! ]*$/i, '')
    .trim()
  const topic = extractLinkedInTopic(text) ||
    extractLinkedInTopic(`about ${text}`) ||
    cleanTopicCandidate(text)
  return topic
}

function cleanTopicCandidate(value) {
  const cleaned = String(value || '')
    .replace(/\bfor\s+(?:one|a|1|next|\d+)\s+(?:week|weeks|day|days|month|months)\b/gi, '')
    .replace(/^(?:about|on)\s+/i, '')
    .replace(/(?:\s+(?:for\s+(?:me|us)|abeg|oya|please)[.! ]*)+$/i, '')
    .replace(/[.!?,"'“”]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length < 3) return null
  if (/^(?:me|us|it|that|this|them|yes|no|one|a|the|week|weeks|day|days|daily|weekly|linkedin|post|posts)$/i.test(cleaned)) return null
  if (wordCount(cleaned) > 12) return cleaned.slice(0, 160)
  return cleaned
}

function hasLinkedInAction(value) {
  const text = normalizeText(value)
  if (!text || !/\blinkedin\b/i.test(text)) return false
  const createsDrafts = WRITING_VERB.test(text) ||
    /\b(?:plan|series|schedule)\b/i.test(text)
  // "Do not post or schedule anything until I approve" is an approval
  // safety constraint on a creation request, not a cancellation of the
  // request. Only a bare negated publish/share with no draft/plan work
  // is a non-action.
  if (/\b(?:do not|don't|never)\s+(?:post|publish|share|schedule)\b/i.test(text) &&
      !createsDrafts) return false
  return /\b(?:posts?|publish|share|drafts?|write|compose|create|make|generate|prepare|plan|series|schedule)\b/i.test(text)
}

// The instruction part before any supplied-copy colon, so a writing verb
// inside the copy itself does not turn exact text into a brief.
function instructionSegment(value) {
  const text = normalizeText(value)
  const linkedIn = /\blinkedin\b/i.exec(text)
  if (!linkedIn) return text
  const separator = text.indexOf(':', linkedIn.index + linkedIn[0].length)
  return separator >= 0 ? text.slice(0, separator) : text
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

function composeIntent(request, topicSource, state = {}) {
  const topic = extractLinkedInTopic(topicSource) ||
    extractLinkedInTopic(request) ||
    pronounTopic(request, state) ||
    state.topic ||
    null
  return { kind: 'compose', ...(topic ? { topic } : {}) }
}

export function extractLinkedInTopic(value) {
  if (typeof value !== 'string') return null
  const text = value.split(/\r?\n/, 1)[0].trim()
  const match = /\babout\s+([^,.;]+?)(?:\s+(?:on|for)\s+linkedin\b|,|;|\.|$)/i.exec(text) ||
    /\blinkedin\s+post\b[\s:–-]*(?:about|on|for)\s+(.+?)$/i.exec(text)
  const topic = (match?.[1] || '')
    .replace(/^(?:the\s+)?topic\s+/i, '')
    .trim()
  const cleanedTopic = topic.split(/,\s*(?:\d+\s+(?:different\s+)?(?:linkedin\s+)?(?:drafts?|posts?)|professional\s+english)\b/i)[0]
    .replace(/\s+(?:for\s+(?:one|a|the|next|\d+)\s+(?:week|days?|weeks?)|daily|weekly|every\s+day|every\s+week|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|and\s+(?:browse|search|open|visit)\b|then\b)[\s\S]*$/i, '')
    .replace(/(?:\s+(?:for\s+(?:me|us)|abeg|oya|please)[.! ]*)+$/i, '')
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
  if (/^(?:it|that|this|them)(?:\s*,.*)?$/i.test(withoutBeneficiary)) {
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
  return words.length > 0 && words.every((word) => BARE_ACTION_WORDS.has(word))
}

function isPostReference(value) {
  return /^(?:please\s+)?(?:post|publish|share|send)\s+(?:it|this|that)(?:\s+(?:now|please))?[.!? ]*$/i.test(value)
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function wordCount(value) {
  return normalizeText(value).match(/\b[\w'-]+\b/g)?.length || 0
}



export function linkedInTopicClarificationQuestion(message = '', scheduleIntent = null) {
  const text = normalizeText(message)
  const explicitCount = Number(/\b([2-9]|[12]\d|30)\s+(?:(?:different|distinct|unique|professional)\s+){0,3}(?:linkedin\s+)?posts?\b/i.exec(text)?.[1]) || null
  const durationCount = /\bfor\s+(?:one|a|1)\s+month\b/i.test(text) ? 30
    : /\bfor\s+(?:one|a|1)\s+week\b/i.test(text) ? 7
    : Number(/\b(\d{1,2})[- ]days?\b/i.exec(text)?.[1]) || null
  const count = scheduleIntent?.mode === 'recurring' && scheduleIntent.count > 1
    ? scheduleIntent.count
    : explicitCount || durationCount
  if (count && count > 1) {
    return `What topic should the ${count}-day LinkedIn series be about? Tell me the topic and I will prepare the full ${count}-day plan for your approval — nothing will be posted or scheduled until you approve.`
  }
  return 'What topic should the LinkedIn post be about? Tell me the topic (for example, your business, AI, or a lesson from your work), and whether you want one post or a 7-day series.'
}
