// Exact-only output instruction ("reply with the exact code only",
// "just the answer", "no extra words"). Mirrors the server memory lane
// (server/memory/auto-save.js wantsExactOnlyReply): when the latest user
// message asks for the exact value only, nothing else may be attached
// to that answer — including the sponsored card or its age prompt.
const EXACT_ONLY = [
  /\bexact(?:ly)?\s+only\b/i,
  /\bonly\s+(?:the\s+|my\s+|that\s+)(?:exact\s+)?(?:code\s*word|code|answer|value|word|reply|response)\b/i,
  /\b(?:code\s*word|code|answer|value)\s+only\b/i,
  /\bjust\s+(?:the\s+|my\s+|that\s+)?(?:exact\s+)?(?:code\s*word|code|answer|value)\b/i,
  /\b(?:reply|answer|respond|return|give|send)\b[^?.!]{0,40}\bonly\b/i,
  /\b(?:tell|show|give|remind)\s+me\s+only\b/i,
  /\bnothing\s+else\b/i,
  /\bno\s+extra\s+(?:words|text|explanation)\b/i,
  /\bwithout\s+(?:any\s+)?(?:extra|other)\s+(?:words|text)\b/i,
]

export function wantsExactOnlyReply(text = '') {
  const value = String(text || '')
  if (!value.trim()) return false
  return EXACT_ONLY.some((pattern) => pattern.test(value))
}
