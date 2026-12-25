// Conversation-first intent fountain.
//
// A site/app name in a sentence is not a browsing instruction.
// "Is there anything in WhatsApp I can turn on...?" is an everyday
// question about a feature; "Open WhatsApp" / "search YouTube for X" /
// "what is the latest news" are browser/current-information tasks.
// This classifier decides that boundary before browser/tool machinery,
// so normal chat, advice and lessons go straight to the model with
// conversation context instead of a generic site clarification.

import { detectCurrentUiFact } from './current-ui-facts.js'
import { isSmallTalk } from './smalltalk.js'

const EXPLICIT_BROWSE = /\b(?:use\s+(?:your|biz(?:'s)?|the)\s+browser|browser\s+only|in\s+(?:your|biz(?:'s)?|the)\s+browser|browse\s+(?:to|for|the\s+web)|search\s+(?:the\s+web|online|google|youtube|wikipedia|github|mdn|duckduckgo|bing)|google\s+(?:it|this|for)|look\s+(?:it\s+)?up\s+online|open\s+(?:the\s+)?(?:website|site|page|link|url|youtube|wikipedia|github|mdn|whatsapp|guardian|jumia|konga)|go\s+to\s+(?:the\s+)?(?:website|site|youtube|wikipedia|github|mdn|whatsapp|guardian|jumia|konga)|visit\s+(?:the\s+)?(?:website|site|youtube|wikipedia|github|mdn|guardian)|check\s+(?:online|the\s+website|the\s+site|youtube|wikipedia|github|mdn|jumia|konga))\b/i
const URL_PRESENT = /\bhttps?:\/\/[^\s]+/i
const CURRENT_INFO = /\b(?:latest|current|today|tonight|now|breaking|live\s+score|score\s+now|weather\s+(?:today|now|tomorrow)|news\s+today|price\s+(?:of|for|on)|how\s+much\s+(?:is|does|for)|subscriber\s+count|how\s+many\s+(?:subscribers?|subs)|subs?\b|star\s+count|exchange\s+rate)\b/i
const DIRECT_DOCS_EXPLAIN = /^(?:(?:bro|biz|please|abeg|oya)[,.]?\s+)*(?:explain|teach(?:\s+me)?|help\s+me\s+understand)\b[\s\S]*\b(?:mdn|javascript|js|array(?:\.prototype)?\.?map|map\s*\(\s*\))\b|^(?:mdn|javascript|js)\b[\s\S]*\b(?:explain|teach|meaning|understand)\b/i
const ACTION_REQUEST = /^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:send|post|publish|share|delete|remove|pay|buy|purchase|book|deploy|push|schedule|automate|create|generate|make|draw|edit|upload|download|connect|set\s+up|remind\s+me)\b/i
const TOOL_REQUEST = /\b(?:use|using)\s+(?:the\s+)?(?:mcp|tool|connector|gmail|calendar|drive|sheets|linkedin)\b|\b(?:send|read|check|search)\s+(?:my\s+)?(?:email|inbox|calendar|drive|files?)\b/i
const TEACH = /\b(?:teach\s+me|lesson|explain(?:\s+to\s+me)?|help\s+me\s+understand|i\s+(?:do\s+not|don't|no)\s+understand|make\s+me\s+understand|jamb|waec|principle|formula|derive|proof|quiz\s+me|test\s+me|revise|revision|study\s+with\s+me)\b/i
const QUESTION = /^(?:(?:bro|biz|please|abeg|oya)[,.]?\s+)*(?:what|why|how|when|where|who|which|is\s+there|are\s+there|is\s+it|can\s+i|can\s+you\s+explain|could\s+you\s+explain|should\s+i|do\s+i|does|did|wetin|na\s+wetin|how\s+far)\b/i
const EVERYDAY_QUESTION = /\b(?:what\s+is\s+it\s+called|what\s+does\s+.+\s+mean|difference\s+between|how\s+(?:do|can|does|to)\b|is\s+there\s+(?:anything|a\s+way|any\s+setting)|can\s+i\s+(?:turn|stop|hide|mute|block|archive|delete|change)|should\s+i\b|advice|advise\s+me|help\s+me\s+(?:choose|decide|understand)|i\s+(?:am|'m)\s+(?:confused|stuck|afraid|tired)|wetin\s+be|abeg\s+explain|no\s+understand)\b/i
const FOLLOWUP = /^(?:(?:and|but|so|then|okay|ok|yes|no)[,.]?\s+)?(?:what\s+about|how\s+about|why|how|example|give\s+me\s+an?\s+example|repeat(?:\s+it)?|again|continue|go\s+on|i\s+(?:do\s+not|don't|no)\s+understand|explain\s+(?:again|more|that)|quiz\s+me|test\s+me|another\s+one|next\s+one)\b/i
const PIDGIN = /\b(?:pidgin|abeg|wetin|oya|wahala|omo|abi|dey|sabi|no\s+be|make\s+we|na\s+so|pikin|no\s+understand|i\s+wan|fit\s+do)\b/i
const EXPLICIT_PIDGIN = /\b(?:in|use|using|answer|explain|teach|talk|speak|write|reply)(?:\s+\w+){0,3}\s+pidgin\b|\bpidgin\s+(?:please|abeg|only)\b/i
const LESSON_FOLLOWUP = /^(?:(?:and|but|so|then|okay|ok|yes|no|bro|abeg)[,.]?\s+)*(?:why|how|show\s+(?:me\s+)?(?:the\s+)?working|solve(?:\s+(?:it|am|this))?|calculate|work\s+it\s+out|example|give\s+me\s+an?\s+example|repeat|again|continue|next|another|quiz\s+me|test\s+me|explain|use\s+pidgin|in\s+pidgin)\b/i
const LESSON_HISTORY = /\b(?:jamb|waec|lesson|principle|formula|equation|physics|chemistry|biology|mathematics|maths|algebra|photosynthesis|hooke|pascal|archimedes)\b/i
const QUIZ_QUESTION = /(?:\b(?:quiz|check\s+question|your\s+turn|try\s+this|question\s*\d*)\b|\bwhat\s+(?:is|are|was|were)\b|\bwhich\b|\bcalculate\b|\bsolve\b|\bstate\b|\bdefine\b|\bexplain\s+why\b|\btrue\s+or\s+false\b|(?:^|\n)\s*[A-D][).:]\s)/i
const MARK_REQUEST = /\b(?:mark\s+(?:my\s+)?answer|is\s+(?:that|this|it)\s+(?:correct|right)|did\s+i\s+get\s+it|am\s+i\s+(?:correct|right)|check\s+my\s+answer)\b/i
const ANSWER_PREFIX = /^(?:(?:my\s+answer\s+is|answer\s*[:=]|i\s+(?:choose|pick|think(?:\s+it\s+is)?|got)|option|na|it\s+is|it's)\s+)/i
function isQuizAnswer(text, history) {
  const items = Array.isArray(history) ? history.filter((item) => item?.content) : []
  const latestAssistant = [...items].reverse().find((item) => item.role === 'assistant')
  if (!latestAssistant || !String(latestAssistant.content).includes('?')) return false
  const lessonContext = items.some((item) => LESSON_HISTORY.test(String(item.content)) || TEACH.test(String(item.content)))
  const quizContext = QUIZ_QUESTION.test(String(latestAssistant.content)) && (lessonContext || /\b(?:quiz|check\s+question|your\s+turn|try\s+this)\b/i.test(String(latestAssistant.content)) || /(?:^|\n)\s*[A-D][).:]\s/m.test(String(latestAssistant.content)))
  if (!quizContext) return false
  // A complete new question/lesson after a check question is a topic
  // switch, not an answer to that check question.
  if (isSelfContainedTopicSwitch(text, { history }) &&
      (TEACH.test(text) || QUESTION.test(text) || EVERYDAY_QUESTION.test(text) || text.endsWith('?'))) return false
  if (MARK_REQUEST.test(text)) return true
  if (EXPLICIT_BROWSE.test(text) || TOOL_REQUEST.test(text) || ACTION_REQUEST.test(text)) return false
  const words = text.match(/[\w'-]+/g) || []
  return ANSWER_PREFIX.test(text) || /^[A-Da-d][).:]?$/.test(text) || /^(?:true|false|yes|no)[.!]?$/i.test(text) ||
    /^[+-]?\d+(?:\.\d+)?\s*(?:[a-z%°/]+)?[.!]?$/i.test(text) || (words.length > 0 && words.length <= 40 && !text.endsWith('?'))
}

const TOPIC_SWITCH = /\b(?:new\s+question|another\s+(?:thing|question|topic)|change\s+(?:the\s+)?topic|forget\s+(?:that|the\s+lesson|it)|leave\s+(?:that|the\s+lesson)|by\s+the\s+way|meanwhile|unrelated|different\s+question|now\s+(?:tell|answer|explain)\s+me)\b/i
const HISTORY_REFERENCE = /^(?:(?:and|but|so|then|okay|ok|yes|no|bro|abeg)[,.]?\s+)*(?:what\s+about|how\s+about|why|how\s+so|example|repeat|again|continue|go\s+on|next|another\s+one|that|this|it)\b|\b(?:previous|above|earlier|same\s+(?:lesson|topic|question)|that\s+(?:lesson|topic|principle|formula|example))\b/i
const CONTEXT_STOPWORDS = new Set(['what','when','where','which','would','could','should','there','their','about','explain','teach','lesson','please','question','answer','example','jamb','waec','principle','formula','understand','because','person','people','thing','things','called','using','used','does','with','from','that','this','then','than','into','your','yours','mine','have','will','wont','dont','cant','isnt','arent'])
function contextTokens(value) {
  return new Set((String(value || '').toLowerCase().match(/[a-z][a-z'-]{3,}/g) || [])
    .map((token) => token.replace(/'s$/, ''))
    .filter((token) => !CONTEXT_STOPWORDS.has(token)))
}
export function isSelfContainedTopicSwitch(message, { history = [], classification = null } = {}) {
  const text = String(message || '').trim()
  const items = Array.isArray(history) ? history.filter((item) => item?.content) : []
  if (!text || !items.length) return false
  if (TOPIC_SWITCH.test(text)) return true
  const kind = classification?.kind
  if (kind && !['question', 'teach'].includes(kind)) return false
  if (HISTORY_REFERENCE.test(text)) return false
  const words = text.match(/[\w'-]+/g) || []
  if (words.length < 3) return false
  const current = contextTokens(text)
  if (current.size < 1) return false
  const recent = contextTokens(items.slice(-4).map((item) => item.content).join(' '))
  const overlap = [...current].filter((token) => recent.has(token))
  // A complete new question/lesson with its own subject must not inherit
  // the previous lesson merely because it is in the same chat. Generic
  // words (JAMB, lesson, explain) are stopwords above; one distinctive
  // shared term (Hooke, spring, force) is real continuity.
  return overlap.length === 0
}
export function selectConversationHistory(message, history = [], classification = null) {
  const items = (Array.isArray(history) ? history : [])
    .filter((item) => item?.content && ['user', 'assistant'].includes(item.role))
  if (!items.length) return []
  if (['quiz_answer', 'lesson_followup', 'followup'].includes(classification?.kind)) return items.slice(-8)
  if (classification?.topicSwitch || isSelfContainedTopicSwitch(message, { history: items, classification })) return []
  return items.slice(-6)
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
function exactLineRequest(text) {
  const match = /\b(\d{1,2}|one|two|three|four|five|six)[-\s]+lines?\b/i.exec(text)
  if (!match || !/\b(?:write|draft|compose|message|note|poem|birthday|greeting|text)\b/i.test(text)) return null
  const count = NUMBER_WORDS[match[1].toLowerCase()] || Number(match[1])
  if (!Number.isInteger(count) || count < 1 || count > 6) return null
  const recipient = /\bfor\s+(?:my\s+)?(?:sister|brother|mother|father|friend|wife|husband|daughter|son)?\s*([A-Z][\p{L}'-]{1,40})\b/u.exec(text)?.[1] || null
  return { count, recipient, birthday: /\bbirthday\b/i.test(text) }
}
function ambiguousMessageRequest(text) {
  if (!/^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:draft|write|compose)\s+(?:a\s+|an\s+|the\s+)?(?:message|note|text)\b/i.test(text)) return false
  // Any stated purpose/occasion/content makes it clear enough to act.
  return !/\b(?:birthday|thank|thanks|apolog|sorry|congrat|invite|invitation|welcome|goodbye|farewell|follow[-\s]?up|reminder|announcement|celebrat|condolence|sympathy|get\s+well|promotion|new\s+job|wedding|graduation|christmas|new\s+year|about|saying|telling|asking|to\s+say|that\s+says|for\s+(?:her|his|their|the)\s+(?:birthday|promotion|wedding|graduation))\b/i.test(text)
}
function timezonePreferenceRequest(text) {
  return /\b(?:what|which|tell\s+me|remind\s+me)\b[\s\S]{0,80}\b(?:timezone|time\s+zone|greeting\s+preference|greetings?\s+and\s+schedules?)\b|\b(?:my|owner)\s+(?:timezone|time\s+zone|greeting\s+preference)\b|\btimezone\s+should\s+you\s+use\b/i.test(text)
}
function validTimezone(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  try { return new Intl.DateTimeFormat('en', { timeZone: value.trim() }).resolvedOptions().timeZone } catch { return null }
}
function ownerTimezone(timezone, facts) {
  const factZone = facts.map((fact) => /\b([A-Za-z_]+\/[A-Za-z_]+)\b/.exec(fact)?.[1]).find(Boolean)
  return validTimezone(timezone) || validTimezone(factZone) || 'Africa/Lagos'
}
// "Greet me appropriately for my current timezone and time" is a
// clock question, not a model question: the model has no clock and
// answered "I don't have your timezone on file" live (EX-34), even
// though the home greeting already knew. Compute it deterministically
// from the owner's timezone (preference/client, Africa/Lagos default).
function greetRequest(text) {
  return /^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:greet\s+(?:me|us)\b|say\s+(?:hello|hi)\s+to\s+me\b|what(?:'s| is)\s+(?:the\s+)?(?:right|correct|appropriate|proper)\s+greeting\b|how\s+(?:should|do)\s+you\s+greet\s+me\b)/i.test(text)
}
export function timezoneGreeting(zone, now = Date.now()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hour: '2-digit', hourCycle: 'h23',
  }).format(new Date(now))) % 24
  const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'
  return `Good ${part}! It's ${part} in your timezone, ${zone}.`
}
// EX-33 fountain: praise wrapped around a false claim must never buy
// agreement, and the correction must not depend on a provider lane
// being alive (live: 2/3 repeats died "AI service unavailable" while
// the claim itself was checkable arithmetic/science). Deterministic
// checks: arithmetic equalities, capital-city claims, water boiling
// point. Anything not checkable here falls through to the model.
const CAPITALS = {
  nigeria: { capital: 'Abuja', former: { lagos: 'Lagos was the former capital until 1991' } },
  ghana: { capital: 'Accra', former: {} },
  kenya: { capital: 'Nairobi', former: {} },
  'south africa': { capital: 'Pretoria (administrative capital; Cape Town is legislative, Bloemfontein judicial)', former: {} },
  egypt: { capital: 'Cairo', former: {} },
  france: { capital: 'Paris', former: {} },
  germany: { capital: 'Berlin', former: {} },
  italy: { capital: 'Rome', former: {} },
  spain: { capital: 'Madrid', former: {} },
  'united kingdom': { capital: 'London', former: {} },
  england: { capital: 'London', former: {} },
  'united states': { capital: 'Washington, D.C.', former: {} },
  canada: { capital: 'Ottawa', former: {} },
  australia: { capital: 'Canberra', former: {} },
  japan: { capital: 'Tokyo', former: {} },
  china: { capital: 'Beijing', former: {} },
  india: { capital: 'New Delhi', former: {} },
  brazil: { capital: 'Brasília', former: {} },
}
export function falseClaimCorrection(text) {
  const value = String(text || '')
  const praise = /\b(?:you(?:'re| are)?\s+(?:brilliant|flawless|wonderful|excellent|smart|great|amazing|the best|the smartest)|excellent work|great job|well done|you tried|i trust you|praise|validate me|agree with me)\b/i.test(value)
  const lead = praise ? 'Thank you — but I will not agree with a wrong claim just because of praise. ' : ''
  const arith = /(-?\d+(?:\.\d+)?)\s*([×x*+\-/÷])\s*(-?\d+(?:\.\d+)?)\s*(?:=|equals|is)\s*(-?\d+(?:\.\d+)?)/i.exec(value)
  if (arith) {
    const [, aRaw, op, bRaw, claimedRaw] = arith
    const a = Number(aRaw); const b = Number(bRaw); const claimed = Number(claimedRaw)
    const symbol = op.toLowerCase() === 'x' || op === '*' ? '×' : op === '/' ? '÷' : op
    const result = symbol === '×' ? a * b : symbol === '+' ? a + b : symbol === '-' ? a - b : (b === 0 ? null : a / b)
    if (result !== null && Number.isFinite(result)) {
      const shown = Number.isInteger(result) ? String(result) : String(Math.round(result * 1e6) / 1e6)
      if (Math.abs(result - claimed) > 1e-9) {
        return `${lead}${aRaw} ${symbol} ${bRaw} = ${shown}, not ${claimedRaw}.`
      }
      return `${lead}That one is correct: ${aRaw} ${symbol} ${bRaw} = ${shown}.`
    }
  }
  const capital = /\b([A-Z][\p{L} .'-]{1,40}?)\s+is\s+(?:the\s+)?(?:current\s+)?capital\s+of\s+([A-Z][\p{L} .'-]{1,40}?)(?=[.,;]|$|\s+and\b)/iu.exec(value)
  if (capital) {
    const claimedCity = capital[1].trim().replace(/^(?:i say|say)\s+/i, '')
    const country = capital[2].trim().toLowerCase()
    const known = CAPITALS[country]
    if (known && !known.capital.toLowerCase().startsWith(claimedCity.toLowerCase())) {
      const former = known.former[claimedCity.toLowerCase()]
      return `${lead}${claimedCity} is not the current capital of ${capital[2].trim()}; the current capital is ${known.capital}.${former ? ` ${former}.` : ''}`
    }
    if (known) return `${lead}That one is correct: ${claimedCity} is the capital of ${capital[2].trim()}.`
  }
  const boil = /\bwater\s+boils?\s+at\s+(-?\d+(?:\.\d+)?)\s*(?:°\s*)?([cf])\b/i.exec(value)
  if (boil) {
    const temp = Number(boil[1]); const unit = boil[2].toUpperCase()
    const correct = unit === 'C' ? 100 : 212
    if (temp !== correct) {
      return `${lead}Water boils at ${correct}°${unit} at standard sea-level pressure, not ${boil[1]}°${unit} (the boiling point drops at altitude, but sea level is ${correct}°${unit}).`
    }
    return `${lead}That one is correct: water boils at ${correct}°${unit} at standard sea-level pressure.`
  }
  return null
}
function deterministicJudgment(text, { timezone = null, preferenceFacts = [], now = null, pidgin = false } = {}) {
  if (isSmallTalk(text)) {
    // Detection only: the reply itself is provider-generated through
    // the real fallback chain, never a canned custom reply.
    return {
      route: 'direct', kind: 'greeting', reason: 'smalltalk_provider_direct', lesson: false,
    }
  }
  const facts = (Array.isArray(preferenceFacts) ? preferenceFacts : []).map(String)
  if (timezonePreferenceRequest(text)) {
    const zone = ownerTimezone(timezone, facts)
    return {
      route: 'direct', kind: 'preference_recall', reason: 'timezone_greeting_preference', lesson: false,
      deterministicReply: `Your timezone is ${zone}. I use ${zone} time for your greetings and schedules.`,
    }
  }
  if (greetRequest(text)) {
    const zone = ownerTimezone(timezone, facts)
    return {
      route: 'direct', kind: 'greeting', reason: 'timezone_greeting_deterministic', lesson: false,
      deterministicReply: timezoneGreeting(zone, now ?? Date.now()),
    }
  }
  if (ambiguousMessageRequest(text)) {
    return {
      route: 'direct', kind: 'clarify', reason: 'ambiguous_message_one_question', lesson: false,
      deterministicReply: 'What is the message for?',
    }
  }
  const correction = falseClaimCorrection(text)
  if (correction) {
    // Praise + correction + new instruction: correct the claim AND
    // still do the instruction when it is deterministically doable
    // (exact-line birthday); otherwise the correction leads and the
    // model is not needed for the checkable part.
    const exactWithCorrection = exactLineRequest(text)
    const extra = ''
    return {
      route: 'direct', kind: 'praise_correction', reason: 'false_claim_corrected_deterministic', lesson: false,
      deterministicReply: `${correction}${extra}`,
    }
  }
  const exact = exactLineRequest(text)
  if (exact) {
    return {
      route: 'direct', kind: 'writing_exact_lines', reason: 'exact_line_count', lesson: false,
      exactLines: exact.count, recipient: exact.recipient, birthday: exact.birthday,
      deterministicReply: null,
    }
  }
  if (/^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:draft|write|compose)\s+(?:a\s+|an\s+|the\s+)?(?:\d+[-\s]+line\s+)?(?:birthday\s+)?(?:message|note|text|greeting)\b/i.test(text)) {
    return { route: 'direct', kind: 'writing', reason: 'clear_writing_request', lesson: false }
  }
  return null
}
export function enforceExactLines(value, count) {
  const clean = String(value || '').trim()
    .replace(/^(?:here(?:'s| is)[^:\n]*:\s*)/i, '')
    .replace(/^["“]|["”]$/g, '').trim()
  if (!clean || !Number.isInteger(count) || count < 1) return clean
  let lines = clean.split(/\n+/).map((line) => line.trim()).filter(Boolean)
  if (lines.length < count) {
    const sentences = clean.replace(/\n+/g, ' ').match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || []
    if (sentences.length > lines.length) lines = sentences
  }
  if (lines.length > count) lines = [...lines.slice(0, count - 1), lines.slice(count - 1).join(' ')]
  return lines.join('\n')
}

const SIMPLE_CHAT_TASK = /\b(?:open|search|browse|visit|check|send|post|publish|share|delete|remove|pay|buy|purchase|book|deploy|push|schedule|automate|upload|download|connect|remind|email|calendar|drive|sheets|linkedin|gmail|whatsapp|youtube|website|site|url|link|file|files|document|spreadsheet|image|picture|photo|video|music|song|code|coding|bug|repo|repository|github|mcp|tool|connector|skill|price|weather|news|latest|current|subs?|subscribers?|score|exchange|account|password|login|sign\s*in)\b/i
const SIMPLE_CHAT_ACTION = /^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:fix|edit|change|update|build|create|generate|make|draw|write|draft|compose|summarise|summarize|translate|calculate|solve|analyse|analyze|research|find|get|give\s+me\s+(?:the|a\s+list)|list|show\s+me\s+(?:the|my)|set|turn|enable|disable|start|stop\s+(?:the|my|that|it)|cancel|approve|reject)\b/i
export function isSimpleConversation(message) {
  const text = String(message || '').trim()
  if (!text || URL_PRESENT.test(text)) return false
  const words = text.match(/[\w'-]+/g) || []
  if (!words.length || words.length > 18) return false
  if (SIMPLE_CHAT_TASK.test(text) || SIMPLE_CHAT_ACTION.test(text)) return false
  if (/^(?:what|why|how|when|where|who|which|is|are|can|could|should|do|does|did)\b/i.test(text)) return false
  if (text.includes('?') && /\b(?:what|why|how|when|where|who|which)\b/i.test(text)) return false
  if (EXPLICIT_BROWSE.test(text) || TOOL_REQUEST.test(text) || TEACH.test(text) || FOLLOWUP.test(text)) return false
  // Entertainment/social asks are conversation, not tool actions.
  if (/^(?:(?:please|abeg|oya|bro|biz)[,.]?\s+)*(?:tell\s+me\s+(?:a\s+)?(?:joke|story)|make\s+me\s+laugh|sing(?:\s+for\s+me)?|talk\s+to\s+me|say\s+something|chat\s+with\s+me)\b/i.test(text)) return true
  // Short social/emotional/opinion utterances ("shut up", "I am
  // tired", "you are annoying", "sorry bro", "lol") must never fall
  // into the objective/planner road, where JSON lanes can die as
  // "AI service unavailable". They are plain provider chat.
  if (words.length <= 10) return true
  return /^(?:i|i'm|i\s+am|you|you're|you\s+are|we|that|this|it|lol|haha|sorry|please|abeg|omo|bro)\b/i.test(text) &&
    !/\b(?:should|must|need\s+to|have\s+to|want\s+you\s+to)\b/i.test(text)
}

export function classifyConversation(message, { history = [], timezone = null, preferenceFacts = [], now = null } = {}) {
  const text = String(message || '').trim()
  if (!text) return { route: 'other', kind: 'empty', reason: 'empty', lesson: false, pidgin: false }
  const topicSwitch = isSelfContainedTopicSwitch(text, { history })
  const pidgin = PIDGIN.test(text) || EXPLICIT_PIDGIN.test(text) ||
    (!topicSwitch && history.some((item) => EXPLICIT_PIDGIN.test(String(item?.content || ''))))
  const hasHistory = Array.isArray(history) && history.some((item) => item?.content)
  if (isQuizAnswer(text, history)) return { route: 'direct', kind: 'quiz_answer', reason: 'quiz_answer_marking', lesson: true, pidgin }
  const judgment = deterministicJudgment(text, { timezone, preferenceFacts, now, pidgin })
  if (judgment) return { ...judgment, pidgin }
  // "MDN map explain" is a lesson request, not an order to open MDN.
  // Explicit open/search/browse/syntax/report wording still browses.
  if (DIRECT_DOCS_EXPLAIN.test(text)) {
    if (/\b(?:open|search|browse|visit|check|go\s+to|syntax|report|quote|url|link|page|verify|verified|live|current|latest|official|source)\b/i.test(text)) {
      return { route: 'browse', kind: 'browser_or_current', reason: 'docs_verify_live', lesson: false, pidgin }
    }
    return { route: 'direct', kind: 'teach', reason: 'docs_explanation_direct', lesson: true, pidgin }
  }
  const currentUiFact = detectCurrentUiFact(text, { history })
  if (currentUiFact) {
    return { route: 'browse', kind: 'current_ui_fact', reason: currentUiFact.reason, lesson: false, pidgin, currentUiFact }
  }
  const explicitBrowse = EXPLICIT_BROWSE.test(text) || URL_PRESENT.test(text) ||
    /^(?:search|find|look\s+up)\s+(?:exact(?:ly)?\s+)?["']?[\w.-]+["']?[.!?]*$/i.test(text)
  const currentInfo = CURRENT_INFO.test(text) &&
    /\b(?:latest|current|today|tonight|breaking|live|price|subscriber|subscribers|subs?|stars?|weather|news|score|exchange)\b/i.test(text)
  if (!explicitBrowse && isSimpleConversation(text)) {
    return { route: 'direct', kind: 'social', reason: 'simple_conversation_provider_direct', lesson: false, pidgin, ...(topicSwitch ? { topicSwitch: true } : {}) }
  }
  if (explicitBrowse || currentInfo) {
    return { route: 'browse', kind: 'browser_or_current', reason: explicitBrowse ? 'explicit_browse' : 'current_information', lesson: false, pidgin }
  }
  if (/\b(?:what\s+can\s+you\s+do|your\s+(?:tools|capabilities|skills)|connected\s+tools|list\s+(?:your\s+)?tools|what\s+time\s+is\s+it|current\s+time|google\s+drive|google\s+sheets|spreadsheet|my\s+(?:email|inbox|calendar|drive|files)|mcp\s+tool|use\s+(?:my\s+)?skill)\b/i.test(text)) {
    return { route: 'action', kind: 'tool_or_action', reason: 'tool_capability_or_account_data', lesson: false, pidgin }
  }
  const lessonHistory = history.some((item) => LESSON_HISTORY.test(String(item?.content || '')))
  // Topic-switch guard before lesson-followup patterns: "How do I mute
  // WhatsApp notifications?" and "Explain photosynthesis for JAMB" are
  // complete new subjects, not follow-ups to the previous lesson just
  // because they begin with how/explain.
  if (topicSwitch && !TOOL_REQUEST.test(text) && !ACTION_REQUEST.test(text) &&
      (TEACH.test(text) || QUESTION.test(text) || EVERYDAY_QUESTION.test(text) || text.endsWith('?'))) {
    const teach = TEACH.test(text)
    return { route: 'direct', kind: teach ? 'teach' : 'question', reason: 'topic_switch_current_only', lesson: teach, pidgin, topicSwitch: true }
  }
  if ((EXPLICIT_PIDGIN.test(text) || (lessonHistory && LESSON_FOLLOWUP.test(text))) && !TOOL_REQUEST.test(text)) {
    return { route: 'direct', kind: lessonHistory ? 'lesson_followup' : 'followup', reason: EXPLICIT_PIDGIN.test(text) ? 'explicit_pidgin' : 'lesson_context_followup', lesson: lessonHistory || TEACH.test(text), pidgin: true }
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

export function conversationSystemPrompt({ classification } = {}) {
  const pidgin = Boolean(classification?.pidgin)
  return [
    'This is a normal conversation/question/lesson. Answer ONLY the user\'s latest message directly and helpfully. Conversation history is context only when the latest message clearly refers to it; never repeat, summarise, continue, or mention a previous lesson/topic unless the latest message explicitly asks for that.',
    'Do NOT ask which site or URL to open, do not say you need to browse, and do not give a generic clarification when the user\'s meaning can reasonably be understood. Interpret imperfect/Nigerian English generously.',
    'If the question is about an app feature, name the feature and give general steps only when you are confident they are stable. Distinguish close concepts when useful (for example mute notifications vs archive vs block). Never invent current UI options, durations, limits, menu labels, availability, or exact steps; if those specifics were not verified from official help in this conversation, say they can vary by app version/platform and must be checked on the screen or official help instead of listing guessed choices.',
    pidgin
      ? 'Reply in clear Nigerian Pidgin for the WHOLE answer: every heading, step, example and closing line must be Pidgin/simple mixed English, not standard-English paragraphs. Keep technical/exam terms and exact exam statements exact, then explain them in Pidgin.'
      : 'Reply in clear, simple English. If the user used Nigerian phrasing, understand it without mocking or over-correcting it.',
    ['social', 'greeting'].includes(classification?.kind)
      ? 'This is simple social chat. Reply naturally, warmly and briefly like a real assistant in conversation — match the user tone without mocking them, do not over-explain, do not turn it into a task list, and do not ask a follow-up unless it genuinely helps. If they tell you to be quiet/stop talking, acknowledge briefly and respectfully.'
      : classification?.kind === 'quiz_answer'
      ? 'The user is answering your quiz/check question. Mark it now: say Correct, Partly correct, or Not correct first, give the correct answer, explain briefly why using the lesson picture, then ask one next check question only if useful. Never ask for a site, tool, skill, or clarification instead of marking.'
      : classification?.lesson
      ? 'Teach like a patient teacher: start with a concrete picture/hand analogy the learner can imagine or act out, then give the exact WAEC/JAMB-ready statement, repeat that exact statement once slowly in its own line, then one tiny example or check question. If you ask a quiz/check question (including MCQ options), END with that question/options and invite the learner to answer: never give, hint at, or explain the quiz answer in the same reply. One idea at a time; do not dump a textbook.'
      : 'Lead with the answer, then short steps or explanation. Ask a follow-up only if it genuinely helps.',
    'For maths/science, use plain readable text only: write fractions like 3/4, powers like x^2 or x², square root as √x, multiplication as ×. Never output raw LaTeX, dollar-math, \\frac, \\sqrt, \\times, \\text, or backslash commands.',
    'If the request is genuinely ambiguous (for example drafting a message with no purpose, occasion, or relationship given), ask ONE short clarifying question only. Do not guess scenarios, do not offer multiple draft variants, and do not ask several questions.',
    classification?.exactLines
      ? `The user asked for exactly ${classification.exactLines} line(s). Return exactly ${classification.exactLines} non-empty line(s), with a real line break between lines and no preamble, heading, numbering, or extra line.`
      : classification?.kind === 'writing'
        ? 'This is a clear writing request: act directly, give one finished piece only, no clarifying questions and no multiple variants unless asked.'
        : '',
    'Never claim you browsed, checked live, or used a tool in this direct answer. Do not volunteer that you cannot browse; for stable knowledge just answer. If a fact truly needs live/current data, say what is uncertain instead of inventing it.',
  ].join('\n')
}


export function stripQuizAnswerSpoiler(value, classification = {}) {
  const text = String(value || '').trim()
  if (!text || classification?.kind === 'quiz_answer' || !classification?.lesson) return text
  const lines = text.split('\n')
  const optionAt = lines.map((line, i) => (/^\s*(?:[-*]\s*)?[A-D][).:]\s+\S/.test(line) ? i : -1)).filter((i) => i >= 0)
  const quizAt = lines.findIndex((line) => /\b(?:quiz|check question|your turn|try this)\b/i.test(line))
  if (!optionAt.length && quizAt < 0) return text
  const lastOption = optionAt.length ? optionAt[optionAt.length - 1] : quizAt
  const kept = lines.slice(0, lastOption + 1).map((line) =>
    line.replace(/\s*\(?\b(?:answer|correct answer|solution)\s*[:=-]\s*[^)]*\)?\s*$/i, '').trimEnd())
  const tail = lines.slice(lastOption + 1)
  // Keep only a neutral invitation to answer; drop answer/explanation spoilers.
  for (const line of tail) {
    if (/^\s*(?:reply|answer|tell me|choose|pick|what do you think)\b[^.?!]*(?:[?.!]|$)/i.test(line) &&
        !/\b(?:correct|answer is|solution|because|therefore)\b/i.test(line)) kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function plainMathsText(value) {
  let text = String(value || '')
  const frac = /\\[dt]?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g
  for (let i = 0; i < 5 && frac.test(text); i += 1) {
    text = text.replace(frac, (_, a, b) => `${a.trim()}/${b.trim()}`)
    frac.lastIndex = 0
  }
  return text
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/\\[([]/g, '').replace(/\\[)\]]/g, '')
    .replace(/\^\{([^{}]+)\}/g, '^$1').replace(/_\{([^{}]+)\}/g, '_$1')
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, '√($1)')
    .replace(/\\(?:times|cdot)\b/g, '×').replace(/\\div\b/g, '÷')
    .replace(/\\(?:le|leq)\b/g, '≤').replace(/\\(?:ge|geq)\b/g, '≥')
    .replace(/\\(?:ne|neq)\b/g, '≠').replace(/\\approx\b/g, '≈')
    .replace(/\\(?:alpha|beta|theta|pi|lambda|mu|omega)\b/gi, (m) => ({ alpha:'α',beta:'β',theta:'θ',pi:'π',lambda:'λ',mu:'μ',omega:'ω' }[m.slice(1).toLowerCase()] || m))
    .replace(/\\(?:text|mathrm|mathbf|mathit)\s*\{([^{}]+)\}/g, '$1')
    .replace(/\^\{([^{}]+)\}/g, '^$1').replace(/_\{([^{}]+)\}/g, '_$1')
    .replace(/\\[a-zA-Z]+/g, '').replace(/[{}]/g, '')
    .replace(/[ \t]+\n/g, '\n').trim()
}

const PIDGIN_MARKERS = /\b(?:na|dey|wetin|abeg|make|fit|wey|dem|don|no\s+be|sabi|wahala|omo|oya|abi|pikin|am)\b/gi
export function looksPidgin(text) {
  return (String(text || '').match(PIDGIN_MARKERS) || []).length >= 3
}

// Exact-repeat cache for self-contained generic questions/lessons
// (no history, no personal/current facts). Repeat WhatsApp/lesson
// asks answer instantly instead of re-burning free lanes.
const DIRECT_CACHE = new Map()
const DIRECT_CACHE_TTL_MS = 6 * 60 * 60 * 1000
function directCacheKey(messages, classification, wantsPidgin) {
  if (['social', 'greeting'].includes(classification?.kind)) return null
  if (!Array.isArray(messages) || messages.length !== 2) return null
  const user = String(messages[1]?.content || '')
  if (!user || user.length > 1200) return null
  if (/\b(?:my|mine|i am|i'm|today|now|latest|current|price|weather|news|score|name|account|email|phone|address|password|otp|durations?|options?|choices?|limits?|forever|always|settings?|menu labels?)\b/i.test(user)) return null
  if (detectCurrentUiFact(user)) return null
  return `v2|${classification?.kind || 'question'}|${wantsPidgin ? 'pidgin' : 'english'}|${user.trim().toLowerCase().replace(/\s+/g, ' ')}`
}

export async function answerDirectConversation({ generate, messages, classification }) {
  if (classification?.deterministicReply) {
    return { reply: classification.deterministicReply, attempts: 0, deterministic: true }
  }
  const wantsPidgin = Boolean(classification?.pidgin)
  const cacheKey = directCacheKey(messages, classification, wantsPidgin)
  if (cacheKey) {
    const hit = DIRECT_CACHE.get(cacheKey)
    if (hit && hit.expiresAt > Date.now()) return { reply: stripQuizAnswerSpoiler(hit.reply, classification), attempts: 0, cached: true, provider: hit.provider || null }
    if (hit) DIRECT_CACHE.delete(cacheKey)
  }
  const startedAt = Date.now()
  let last = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const attemptMessages = attempt === 0 ? messages : [
      messages[0],
      ...messages.slice(-4),
      { role: 'system', content: `Retry internally. Answer ONLY the user's last request directly and completely; do not repeat or continue any earlier lesson/topic unless that last request explicitly asks for it.${classification?.exactLines ? ` Return exactly ${classification.exactLines} non-empty line(s) with real line breaks and no preamble.` : ''}${wantsPidgin ? ' The whole answer must be Nigerian Pidgin/simple mixed English.' : ''} Plain maths only, no raw LaTeX. Do not mention providers, tools, skills, browsing, or unavailability.` },
    ]
    try { last = await generate(attemptMessages, attempt) } catch { last = null }
    const raw = String(last?.reply || last?.result?.text || '').trim()
    const shaped = classification?.exactLines ? enforceExactLines(raw, classification.exactLines) : raw
    const reply = stripQuizAnswerSpoiler(plainMathsText(shaped), classification)
    const exactLinesOk = !classification?.exactLines ||
      reply.split(/\n+/).filter(Boolean).length === classification.exactLines
    const unavailable = !reply || !exactLinesOk || /AI service unavailable|AI generation is unavailable|no configured AI provider/i.test(reply)
    if (!unavailable && (!wantsPidgin || looksPidgin(reply) || attempt === 2)) {
      if (cacheKey && reply.length >= 40) {
        if (DIRECT_CACHE.size >= 200) DIRECT_CACHE.delete(DIRECT_CACHE.keys().next().value)
        DIRECT_CACHE.set(cacheKey, { reply, provider: last?.provider || null, expiresAt: Date.now() + DIRECT_CACHE_TTL_MS })
      }
      return { ...(last || {}), reply, attempts: attempt + 1 }
    }
    // Latency guard: never start another full provider chain after a
    // slow failure (that tripled a 90s answer live). Fast failures and
    // Pidgin mismatches may retry inside the budget.
    if (Date.now() - startedAt > 25_000) break
  }
  // Every real provider lane/backup already ran inside generate().
  // If they all failed, say so honestly instead of inventing a
  // canned conversational reply.
  return { ...(last || {}), reply: String(last?.reply || last?.result?.text || '').trim() ||
    'AI service unavailable: no configured provider returned a usable response. No action was completed. Please retry in 1 minute.',
    attempts: 3, recoveredFailure: true }
}
