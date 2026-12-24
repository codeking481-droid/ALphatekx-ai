// Deterministic small-talk fountain.
//
// Greetings and "how are you" are not model questions. They must never
// wait on (or die with) a provider lane: owner live failure was
// "how are you doing" -> "AI service unavailable" while every free lane
// was rate-limited. One shared matcher serves signed-in chat, guest
// chat, and the provider fallback chain so the roads cannot drift.

const ADDRESS = String.raw`(?:\s+(?:bro|biz|man|my\s+guy|friend|there|today|now|please|abeg))*`
const GREET_PREFIX = String.raw`(?:(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening|day)|morning|afternoon|evening)(?:\s+(?:bro|biz|man|my\s+guy|friend|there))?[\s,!.]*)?`

function normalize(message) {
  return String(message || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .trim().replace(/\s+/g, ' ').replace(/[!?.…,]+$/g, '').toLowerCase()
}

// A signed-in display name is often a channel/brand ("YouTube
// Algorithm"), not a person. Addressing the owner by it ("I am doing
// well, YouTube") is wrong, so any name containing a platform, role or
// organisation word yields no form of address at all. One shared
// cleaner serves context, smalltalk and the provider fallback road.
const NON_PERSON_WORDS = new Set([
  'good', 'great', 'hello', 'hi', 'hey', 'user', 'guest', 'admin', 'test',
  'biz', 'google', 'unknown', 'youtube', 'algorithm', 'channel', 'official',
  'studio', 'studios', 'media', 'digital', 'tv', 'music', 'gaming', 'news',
  'academy', 'school', 'business', 'company', 'team', 'support', 'tv',
  'entertainment', 'records', 'production', 'productions', 'ministry',
  'church', 'foundation', 'agency', 'solutions', 'technology', 'tech',
  'online', 'global', 'study', 'academy', 'world', 'king', 'queen', 'boss', 'officialtv',
])

export function cleanPreferredName(profileName) {
  if (typeof profileName !== 'string') return null
  const words = profileName.trim().split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}]+|[^\p{L}'-]+$/gu, ''))
    .filter(Boolean)
  if (!words.length) return null
  if (words.some((word) => NON_PERSON_WORDS.has(word.toLowerCase()))) return null
  // Handles/usernames (digits, underscores, no vowel structure) are not
  // a form of address either.
  const first = words[0]
  if (/\d|_/.test(first) || first.length < 2) return null
  return first
}

function cleanName(preferredName) {
  return cleanPreferredName(preferredName) || ''
}

export function isSmallTalk(message) {
  return deterministicSmallTalkReply(message) !== null
}

export function deterministicSmallTalkReply(message, {
  languageStyle = 'professional', preferredName = null, pidgin = false,
} = {}) {
  const text = normalize(message)
  if (!text) return null
  const usePidgin = pidgin || languageStyle === 'pidgin' ||
    /\b(?:how\s+far|how\s+body|you\s+dey|wetin\s+dey|abeg)\b/i.test(text)
  const name = cleanName(preferredName)

  // How-are-you family, with natural address/filler variants. Anchored:
  // "how are you doing X" (a task question) never matches.
  if (new RegExp(`^${GREET_PREFIX}(?:how\\s+(?:are|r)\\s+(?:you|u)(?:\\s+(?:doing|feeling|keeping))?|how(?:'s|\\s+is|\\s+s)\\s+(?:it\\s+going|everything|life|your\\s+day)|how\\s+do\\s+you\\s+do|how\\s+far|how\\s+body|wetin\\s+dey(?:\\s+happen)?|you\\s+dey\\s+(?:okay|ok|fine|well)|are\\s+you\\s+(?:okay|ok|alright|fine|well|good)|hope\\s+(?:you(?:'re|\\s+are)|u\\s+are)\\s+(?:okay|ok|alright|fine|well|good)|what(?:'s|\\s+is)\\s+up|sup)${ADDRESS}$`, 'i').test(text)) {
    return usePidgin
      ? 'I dey okay, ready to help. How you dey? Wetin you want make I do?'
      : `I am doing well${name ? `, ${name}` : ''} — ready to help. How are you doing? What would you like me to do?`
  }
  if (new RegExp(`^(?:hi|hello|hey|yo|good\\s+(?:morning|afternoon|evening|day)|morning|afternoon|evening)${ADDRESS}$`, 'i').test(text)) {
    return usePidgin
      ? 'Hi, I dey here, ready to help. Wetin you want make I do?'
      : `Hello${name ? ` ${name}` : ''}, how can I help you today?`
  }
  if (/^(?:are you mad|are you angry|you mad|you dey vex)$/i.test(text)) {
    return usePidgin
      ? 'No, I no mad. I dey here, ready to help. Wetin we go work on?'
      : 'No, I am not angry. I am here and ready to help. What should we work on?'
  }
  if (/^(?:are you smart|you smart|you sabi)$/i.test(text)) {
    return usePidgin
      ? 'Yes, I try my best. I fit use all your connected tools. Wetin you want make I do?'
      : 'I will do my best and use the tools connected to your account. What would you like me to do?'
  }
  if (/^(?:help|help me|can you help me|i need help)$/i.test(text)) {
    return usePidgin
      ? 'I dey here to help with writing, research, files, coding, and your connected tools. Wetin you need?'
      : 'I can help with writing, research, files, coding, and your connected tools. What do you need?'
  }
  // Praise/feedback is conversation, never a cancel/stop command
  // (owner: "You tried" -> "Task cancelled").
  if (/^(?:you tried|nice(?: one| work| job)?|good (?:job|work)|well done|great(?: job| work)?|perfect|excellent|amazing|thank you|thanks|thank you so much|i love it|love it|that'?s (?:good|great|perfect|nice)|e make sense|na so|correct|exactly|wow)(?: bro| man| my guy)?$/i.test(text)) {
    return usePidgin
      ? 'Thank you! I dey here — wetin you want make I do next?'
      : 'Thank you! What would you like me to do next?'
  }
  return null
}
