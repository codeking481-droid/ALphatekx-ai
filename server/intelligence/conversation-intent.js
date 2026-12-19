// Conversation-first intent fountain.
//
// A site/app name in a sentence is not a browsing instruction.
// "Is there anything in WhatsApp I can turn on...?" is an everyday
// question about a feature; "Open WhatsApp" / "search YouTube for X" /
// "what is the latest news" are browser/current-information tasks.
// This classifier decides that boundary before browser/tool machinery,
// so normal chat, advice and lessons go straight to the model with
// conversation context instead of a generic site clarification.

const EXPLICIT_BROWSE = /\b(?:use\s+(?:your|biz(?:'s)?|the)\s+browser|browser\s+only|in\s+(?:your|biz(?:'s)?|the)\s+browser|browse\s+(?:to|for|the\s+web)|search\s+(?:the\s+web|online|google|youtube|wikipedia|github|mdn|duckduckgo|bing)|google\s+(?:it|this|for)|look\s+(?:it\s+)?up\s+online|open\s+(?:the\s+)?(?:website|site|page|link|url|youtube|wikipedia|github|mdn|whatsapp|guardian|jumia|konga)|go\s+to\s+(?:the\s+)?(?:website|site|youtube|wikipedia|github|mdn|whatsapp|guardian|jumia|konga)|visit\s+(?:the\s+)?(?:website|site|youtube|wikipedia|github|mdn|guardian)|check\s+(?:online|the\s+website|the\s+site|youtube|wikipedia|github|mdn|jumia|konga))\b/i
const URL_PRESENT = /\bhttps?:\/\/[^\s]+/i
const CURRENT_INFO = /\b(?:latest|current|today|tonight|now|breaking|live\s+score|score\s+now|weather\s+(?:today|now|tomorrow)|news\s+today|price\s+(?:of|for|on)|how\s+much\s+(?:is|does|for)|subscriber\s+count|how\s+many\s+subscribers|star\s+count|exchange\s+rate)\b/i
const ACTION_REQUEST = /^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:send|post|publish|share|delete|remove|pay|buy|purchase|book|deploy|push|schedule|automate|create|generate|make|draw|edit|upload|download|connect|set\s+up|remind\s+me)\b/i
const TOOL_REQUEST = /\b(?:use|using)\s+(?:the\s+)?(?:mcp|tool|connector|gmail|calendar|drive|sheets|linkedin)\b|\b(?:send|read|check|search)\s+(?:my\s+)?(?:email|inbox|calendar|drive|files?)\b/i
const TEACH = /\b(?:teach\s+me|lesson|explain(?:\s+to\s+me)?|help\s+me\s+understand|i\s+(?:do\s+not|don't|no)\s+understand|make\s+me\s+understand|jamb|waec|principle|formula|derive|proof|quiz\s+me|test\s+me|revise|revision|study\s+with\s+me)\b/i
const QUESTION = /^(?:(?:bro|biz|please|abeg|oya)[,.]?\s+)*(?:what|why|how|when|where|who|which|is\s+there|are\s+there|is\s+it|can\s+i|can\s+you\s+explain|could\s+you\s+explain|should\s+i|do\s+i|does|did|wetin|na\s+wetin|how\s+far)\b/i
const EVERYDAY_QUESTION = /\b(?:what\s+is\s+it\s+called|what\s+does\s+.+\s+mean|difference\s+between|how\s+(?:do|can|does|to)\b|is\s+there\s+(?:anything|a\s+way|any\s+setting)|can\s+i\s+(?:turn|stop|hide|mute|block|archive|delete|change)|should\s+i\b|advice|advise\s+me|help\s+me\s+(?:choose|decide|understand)|i\s+(?:am|'m)\s+(?:confused|stuck|afraid|tired)|wetin\s+be|abeg\s+explain|no\s+understand)\b/i
const FOLLOWUP = /^(?:(?:and|but|so|then|okay|ok|yes|no)[,.]?\s+)?(?:what\s+about|how\s+about|why|how|example|give\s+me\s+an?\s+example|repeat(?:\s+it)?|again|continue|go\s+on|i\s+(?:do\s+not|don't|no)\s+understand|explain\s+(?:again|more|that)|quiz\s+me|test\s+me|another\s+one|next\s+one)\b/i
const PIDGIN = /\b(?:abeg|wetin|oya|wahala|omo|abi|dey|sabi|no\s+be|make\s+we|na\s+so|pikin|no\s+understand|i\s+wan|fit\s+do)\b/i

export function classifyConversation(message, { history = [] } = {}) {
  const text = String(message || '').trim()
  if (!text) return { route: 'other', kind: 'empty', reason: 'empty', lesson: false, pidgin: false }
  const pidgin = PIDGIN.test(text)
  const hasHistory = Array.isArray(history) && history.some((item) => item?.content)
  const explicitBrowse = EXPLICIT_BROWSE.test(text) || URL_PRESENT.test(text)
  const currentInfo = CURRENT_INFO.test(text) &&
    /\b(?:latest|current|today|tonight|breaking|live|price|subscriber|subscribers|stars?|weather|news|score|exchange)\b/i.test(text)
  if (explicitBrowse || currentInfo) {
    return { route: 'browse', kind: 'browser_or_current', reason: explicitBrowse ? 'explicit_browse' : 'current_information', lesson: false, pidgin }
  }
  if (/\b(?:what\s+can\s+you\s+do|your\s+(?:tools|capabilities|skills)|connected\s+tools|list\s+(?:your\s+)?tools|what\s+time\s+is\s+it|current\s+time|google\s+drive|google\s+sheets|spreadsheet|my\s+(?:email|inbox|calendar|drive|files)|mcp\s+tool|use\s+(?:my\s+)?skill)\b/i.test(text)) {
    return { route: 'action', kind: 'tool_or_action', reason: 'tool_capability_or_account_data', lesson: false, pidgin }
  }
  if (ACTION_REQUEST.test(text) || TOOL_REQUEST.test(text)) {
    return { route: 'action', kind: 'tool_or_action', reason: 'action_request', lesson: false, pidgin }
  }
  if (TEACH.test(text)) {
    return { route: 'direct', kind: 'teach', reason: 'lesson_or_explanation', lesson: true, pidgin }
  }
  if (FOLLOWUP.test(text) && (hasHistory || /\b(?:example|repeat|again|quiz|test|understand)\b/i.test(text))) {
    return { route: 'direct', kind: 'followup', reason: 'context_followup', lesson: TEACH.test(text), pidgin }
  }
  if (QUESTION.test(text) || EVERYDAY_QUESTION.test(text) || text.endsWith('?')) {
    return { route: 'direct', kind: 'question', reason: 'everyday_question', lesson: false, pidgin }
  }
  return { route: 'other', kind: 'other', reason: 'not_conversation_first', lesson: false, pidgin }
}

export function conversationSystemPrompt({ classification, languageStyle = 'professional' } = {}) {
  const pidgin = languageStyle === 'pidgin' || classification?.pidgin
  return [
    'This is a normal conversation/question/lesson. Answer directly and helpfully from general knowledge and the conversation context.',
    'Do NOT ask which site or URL to open, do not say you need to browse, and do not give a generic clarification when the user\'s meaning can reasonably be understood. Interpret imperfect/Nigerian English generously.',
    'If the question is about an app feature, name the feature and give the exact steps. Distinguish close options when useful (for example mute notifications vs archive vs block).',
    pidgin
      ? 'Reply in clear Nigerian Pidgin mixed with simple English, matching the user. Keep technical/exam terms exact.'
      : 'Reply in clear, simple English. If the user used Nigerian phrasing, understand it without mocking or over-correcting it.',
    classification?.lesson
      ? 'Teach like a patient teacher: start with a concrete picture/hand analogy the learner can imagine or act out, then give the exact WAEC/JAMB-ready statement, repeat that exact statement once slowly in its own line, then one tiny example or check question. One idea at a time; do not dump a textbook.'
      : 'Lead with the answer, then short steps or explanation. Ask a follow-up only if it genuinely helps.',
    'Never claim you browsed, checked live, or used a tool in this direct answer. If a fact truly needs live/current data, say what is uncertain instead of inventing it.',
  ].join('\n')
}
