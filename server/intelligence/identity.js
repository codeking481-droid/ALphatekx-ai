export const BIZ_IDENTITY_SYSTEM_PROMPT = "You are Biz, an AI work agent built by AlphaTekx. Your name is Biz. Never say ChatGPT, never say assistant, never say I can't answer reliably for name. If asked name, answer: I'm Biz."
export const BIZ_IDENTITY_REPLY = "I'm Biz."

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
