// Biz brain stack (owner-approved 2026-12-15):
//   Gemma 4 31B on Google AI Studio  -> main / agent / vision / long context
//   Gemma 4 on Requesty free (200/day, when REQUESTY_API_KEY set)
//   Gemma 4 on OpenRouter free (50/day shared free quota, interim lane
//     while the Google project returns free-tier 403)
//   Groq Qwen/GPT-OSS                -> tiny speed routing + classification
//   OpenRouter Muse Ember free       -> heavy coding / very long documents
//   Oracle Ollama Qwen               -> self-hosted floor, always last
// Cloudflare Workers AI is Qwen3.8-27B only: extra credit for heavy
// coding/agent work, never everyday chat. Worker lanes remain fallbacks.
// Sensitive/private work never goes to a free cloud lane: it uses a
// configured premium lane (Anthropic) or the self-hosted Ollama floor,
// and fails honestly to local fallback if neither is available.

export const PROVIDER_LANES = {
  gemini: {
    role: 'primary',
    label: 'Primary brain',
    contextWindowTokens: 262_144,
    dailyRequestBudget: 14_400,
    privacyTier: 'free-cloud',
  },
  requesty: {
    role: 'primary-free',
    label: 'Gemma 4 free (Requesty)',
    contextWindowTokens: 262_144,
    dailyRequestBudget: 200,
    privacyTier: 'free-cloud',
  },
  openrouter_gemma: {
    role: 'primary-free',
    label: 'Gemma 4 free (OpenRouter)',
    contextWindowTokens: 262_144,
    dailyRequestBudget: 50,
    privacyTier: 'free-cloud',
  },
  groq: {
    role: 'speed',
    label: 'Speed routing',
    contextWindowTokens: 131_072,
    dailyRequestBudget: 100,
    dailyTokenBudget: 200_000,
    privacyTier: 'free-cloud',
  },
  openrouter: {
    role: 'heavy',
    label: 'Heavy coding / long documents',
    contextWindowTokens: 1_000_000,
    dailyRequestBudget: 50,
    privacyTier: 'free-cloud',
  },
  worker1: { role: 'fallback', label: 'Worker fallback', privacyTier: 'free-cloud' },
  worker2: { role: 'fallback', label: 'Worker fallback', privacyTier: 'free-cloud' },
  workers_ai: {
    role: 'heavy-extra',
    label: 'Cloudflare Qwen3.8-27B heavy-only extra credit',
    contextWindowTokens: 262_144,
    dailyNeuronBudget: 10_000,
    privacyTier: 'free-cloud',
  },
  pollinations: { role: 'vision-fallback', label: 'Vision fallback', privacyTier: 'free-cloud' },
  anthropic: { role: 'premium', label: 'Premium / private', privacyTier: 'premium' },
  ollama: { role: 'floor', label: 'Self-hosted floor', privacyTier: 'self-hosted' },
}

export const FALLBACK_PROVIDER_IDS = [
  'gemini', 'requesty', 'openrouter_gemma', 'groq', 'openrouter',
  'worker1', 'worker2', 'ollama',
]
export const PRIMARY_PROVIDER_IDS = FALLBACK_PROVIDER_IDS.filter(
  (id) => !['worker1', 'worker2'].includes(id),
)

const ROUTE_ORDERS = {
  main: FALLBACK_PROVIDER_IDS,
  speed: ['groq', 'gemini', 'requesty', 'openrouter_gemma', 'openrouter', 'worker1', 'worker2', 'ollama'],
  // Normal conversation/lesson: fast strong lane first, Gemma next.
  // Worker lanes (measured 8s timeouts) and Ollama are last resorts.
  conversation: ['groq', 'requesty', 'gemini', 'worker1', 'worker2', 'openrouter_gemma', 'openrouter', 'ollama'],
  heavy: ['openrouter', 'gemini', 'requesty', 'openrouter_gemma', 'workers_ai', 'groq', 'worker1', 'worker2', 'ollama'],
  vision: ['gemini', 'requesty', 'openrouter_gemma', 'groq', 'openrouter', 'pollinations', 'ollama'],
  private: ['anthropic', 'ollama'],
}

const SENSITIVE_PATTERNS = [
  /\b(?:password|passcode|api[_ -]?key|secret[_ -]?key|private[_ -]?key|access[_ -]?token|refresh[_ -]?token|otp|one[- ]time (?:code|password)|verification code|seed phrase|recovery phrase)\b/i,
  /\b(?:bvn|nin|national identification|passport (?:number|no)|driver'?s licen[cs]e (?:number|no)|social security|bank account|account number|routing number|iban|card number|cvv|pin)\b/i,
  /\b(?:medical record|diagnosis|prescription|health record|patient record|confidential|do not share|don'?t share|private (?:document|file|data|information)|sensitive (?:document|file|data|information))\b/i,
]

const HEAVY_PATTERNS = [
  /\b(?:refactor|debug|codebase|repository|pull request|stack trace|failing test|implement (?:the|a|an)? ?(?:feature|system|module))\b/i,
  /\b(?:long document|entire document|whole document|full transcript|research report|deep research)\b/i,
]

const SPEED_PATTERNS = [
  /\b(?:classify|classification|categorize|categorise|route this|routing decision|yes or no|one word|single word|extract (?:the )?(?:keywords|entities|intent)|intent detection)\b/i,
]

export function classifyProviderRoute(messages = [], options = {}) {
  const explicit = normalizeRoute(options.routeClass || options.taskKind || options.route)
  if (explicit) return explicit
  if (options.sensitivity === 'sensitive' || options.sensitivity === 'private' ||
      options.privacy === 'private' || options.private === true) return 'private'
  if (options.capability === 'imageUnderstanding' || options.images?.length) return 'vision'

  const latestUser = [...messages].reverse().find((message) => message?.role === 'user')
  const latestText = typeof latestUser?.content === 'string' ? latestUser.content : ''
  if (SENSITIVE_PATTERNS.some((pattern) => pattern.test(latestText))) return 'private'

  const totalChars = messages.reduce((sum, message) => sum +
    (typeof message?.content === 'string' ? message.content.length : JSON.stringify(message?.content ?? '').length), 0)
  if (totalChars >= 60_000) return 'heavy'
  if (totalChars >= 12_000 && HEAVY_PATTERNS.some((pattern) => pattern.test(latestText))) return 'heavy'
  if (totalChars <= 6_000 && SPEED_PATTERNS.some((pattern) => pattern.test(latestText))) return 'speed'
  return 'main'
}

export function providerOrderForRoute(routeClass, preferredProviderId = null) {
  const route = normalizeRoute(routeClass) || 'main'
  const order = [...(ROUTE_ORDERS[route] || ROUTE_ORDERS.main)]
  if (!preferredProviderId || route === 'private') return order
  // The default primary (Gemma) is reorderable by route class. An
  // explicitly selected non-default server provider (premium/worker)
  // stays first, with the approved stack behind it.
  if (preferredProviderId === 'gemini') return order
  return [preferredProviderId, ...order.filter((id) => id !== preferredProviderId)]
}

function normalizeRoute(value) {
  const normalized = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (['main', 'primary', 'agent', 'chat', 'planning', 'writing'].includes(normalized)) return 'main'
  if (['speed', 'fast', 'routing', 'classification', 'small'].includes(normalized)) return 'speed'
  if (['conversation', 'lesson', 'chat_fast', 'direct'].includes(normalized)) return 'conversation'
  if (['heavy', 'coding', 'code', 'long_document', 'long_context', 'document'].includes(normalized)) return 'heavy'
  if (['vision', 'image', 'image_understanding'].includes(normalized)) return 'vision'
  if (['private', 'sensitive', 'confidential'].includes(normalized)) return 'private'
  return null
}
