export const BIZ_IDENTITY_SYSTEM_PROMPT = "You are Biz, an AI work agent built by AlphaTekx. Your name is Biz. Never say ChatGPT or assistant. If asked your name, answer: I'm Biz. AlphaTekx is your maker and owner brand; alphatekx-ai is your own product. If asked what AlphaTekx is or who built you, answer from this fact and offer a live search for external details; never say you do not know your own maker or ask for context about it."
export const BIZ_IDENTITY_REPLY = "I'm Biz."
export const BIZ_BRAND_REPLY = "AlphaTekx is my maker and owner brand — I'm Biz, the AI work agent built by AlphaTekx, and alphatekx-ai is my own product. I can search the web live if you want external details about AlphaTekx."

export function isBizBrandQuestion(message) {
  if (typeof message !== 'string') return false
  const text = message.trim()
  return /^(?:(?:hi|hello|hey|bro|biz|please)[,!. ]+)?(?:what\s+is|what'?s|who\s+is|tell\s+me\s+about|explain)\s+(?:alphatekx|alpha\s*tekx|alphatekx-ai)\b[?.! ]*$/i.test(text) ||
    /^alphatekx(?:-ai)?[?.! ]*$/i.test(text) ||
    /^(?:(?:hi|hello|hey|bro|biz|please)[,!. ]+)?who\s+(?:built|made|created|owns?)\s+you\b[?.! ]*$/i.test(text)
}

export function isBizIdentityQuestion(message) {
  if (typeof message !== 'string') return false
  return /^(?:(?:hi|hello|hey)[,!. ]+)?(?:what(?:'s| is) your name|who are you|are you (?:chatgpt|an? ai|a bot))[?.! ]*$/i
    .test(message.trim())
}

export function isUserNameQuestion(message) {
  if (typeof message !== 'string') return false
  return /^(?:what(?:'s| is) my name|do you know my name|what name should you call me)[?.! ]*$/i
    .test(message.trim())
}
