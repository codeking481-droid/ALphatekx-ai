// Coarse, on-device context hint for the single sponsored card. Only the
// category + sensitive flag leave the browser for ad serving — never the
// conversation text, and advertisers receive aggregate counts only.
const SENSITIVE = [
  /\b(password|passcode|api key|secret|private key|otp|one[- ]time code|seed phrase|recovery code)\b/i,
  /\b(bvn|nin|passport|bank account|card number|cvv|pin code|sort code|routing number)\b/i,
  /\b(suicide|self[- ]harm|kill myself|end my life)\b/i,
  /\b(cancer|diagnosis|symptom|pregnan|mental health|depression|anxiety|therapy|medication|disease|illness)\b/i,
  /\b(sexual|porn|erotic|nude)\b/i,
  /\b(under 18|minor|child|children|teenager|school kid)\b/i,
  /\b(confidential|do not share|private data|sensitive data)\b/i,
]
/** @type {[string, RegExp][]} */
const CATEGORIES = [
  ['education', /\b(exam|jamb|waec|study|school|university|lesson|homework|student|learn|math|physics|chemistry)\b/i],
  ['beauty', /\b(skin|skincare|makeup|beauty|hair|salon|facial|acne|glow)\b/i],
  ['business', /\b(business|startup|marketing|sales|customer|website|brand|advertis|company|shop|store)\b/i],
  ['technology', /\b(code|coding|software|app|ai|computer|phone|programming|developer|tech)\b/i],
  ['finance', /\b(money|budget|invest|bank|loan|salary|finance|stock|crypto|payment)\b/i],
  ['travel', /\b(travel|flight|hotel|trip|visa|holiday|vacation|airport)\b/i],
  ['food', /\b(food|recipe|cook|restaurant|meal|baking|kitchen)\b/i],
  ['entertainment', /\b(movie|music|video|game|gaming|song|film|entertainment)\b/i],
  ['sports', /\b(football|soccer|basketball|sport|fitness|gym|workout|running)\b/i],
  ['home', /\b(home|house|apartment|renovation|plumbing|roof|cleaning|furniture)\b/i],
  ['shopping', /\b(buy|shop|price|discount|deal|product|order)\b/i],
  ['health_wellness', /\b(wellness|sleep|nutrition|vitamin|healthy|exercise)\b/i],
]

export function adContextFor(text = '') {
  const value = String(text || '')
  if (SENSITIVE.some((pattern) => pattern.test(value))) return { contextHint: 'general', sensitive: true }
  for (const [category, pattern] of CATEGORIES) {
    if (pattern.test(value)) return { contextHint: category, sensitive: false }
  }
  return { contextHint: 'general', sensitive: false }
}
