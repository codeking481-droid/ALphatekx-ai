import { resolveLinkedInPostIntent } from './linkedin-post-intent.js'
import { routingDecision } from './intent-router.js'
import { log } from '../observability/logger.js'

const INFORMATIONAL_QUESTION = /^(?:what is|what are|what does|why|how do i|how can i|how does|how to|when should|where can i|who is|can i|should i|tell me how|explain how|teach me how|show me how|i want to learn how)\b/i
const DURABLE_SIDE_EFFECT = /^(?:(?:please|can you|could you|i want you to|i need you to|go ahead and)\s+)*(?:deploy|push|send|delete|remove|destroy|pay|purchase|transfer|book)\b/i
const EXTERNAL_POST = /\b(?:post|publish|share)\b[\s\S]{0,100}\b(?:facebook|instagram|linkedin|twitter|x|tiktok)\b|\b(?:facebook|instagram|linkedin|twitter|x|tiktok)\b[\s\S]{0,100}\b(?:post|publish|share)\b/i
const SCHEDULED_POST = /\b(?:post|publish|share)\b[\s\S]{0,100}\b(?:daily|weekly|every\s+day|every\s+week|for\s+(?:one|a|\d+)\s+(?:days?|weeks?))\b|\b(?:automate|schedule)\b[\s\S]{0,80}\b(?:post(?:ing)?|publish(?:ing)?|share(?:ing)?)\b/i
const EMAIL_SEND = /^(?:(?:please|can you|could you|i want you to|i need you to|i want to|i need to)\s+)*send\b[\s\S]{0,80}\b(?:email|e-mail)\b/i
const AUTOMATION_REQUEST = /\b(?:automate|create|build|set up|schedule|run)\b[\s\S]{0,80}\b(?:automation|workflow)\b/i
const CALENDAR_WRITE = /^(?:(?:please|can you|could you|i want you to|i need you to|i want to|i need to)\s+)*(?:create|schedule|reschedule|cancel|delete)\b[\s\S]{0,80}\b(?:calendar|meeting|event|appointment)\b/i
const DESKTOP_ACTION = /\b(?:click|type into|open|close|move|resize|take a screenshot|control)\b[\s\S]{0,70}\b(?:my\s+)?(?:laptop|computer|desktop|screen|window|app|browser)\b|\b(?:on|using)\s+my\s+(?:laptop|computer|desktop)\b/i
const BROWSER_SLASH_COMMAND = /^\/browser\s+/i

export function requiresDurableChatJob({ message, computerMode = 'laptop' } = {}) {
  if (typeof message !== 'string' || !message.trim()) return false
  const text = message.trim()
  const linkedInSeries = /\blinkedin\b/i.test(text) &&
    (/\b(?:[2-9]|[12]\d|30)\s+(?:(?:different|distinct|unique|professional)\s+){0,3}(?:linkedin\s+)?posts?\b/i.test(text) ||
      /\bfor\s+(?:one|a|1)\s+(?:week|month)\b/i.test(text) ||
      /\b(?:\d+\s+per\s+day|daily|every\s+day)\b/i.test(text))
  // "Do not post until I approve" must not make a 30-draft series run
  // synchronously; it is durable approval work. Draft-only wording only
  // suppresses durability for a single ordinary draft.
  if (!linkedInSeries &&
      /\b(?:do not|don't|never|just draft|draft only|only draft)\b/i.test(text) &&
      !/(?:^|[.!?]\s*)(?:please\s+)?post it\b/i.test(text)) return false
  const decision = routingDecision(text, { computerMode })
  log('info', 'chat.routing.decision', {
    kind: decision.kind,
    route: decision.route,
    reason: decision.reason,
    confidence: decision.confidence,
    requiresApproval: decision.requiresApproval,
  })
  if (decision.durable) return true
  if (['chat', 'planning', 'writing', 'clarify'].includes(decision.kind) &&
    !EXTERNAL_POST.test(text) && !DURABLE_SIDE_EFFECT.test(text)) return false
  if (BROWSER_SLASH_COMMAND.test(text)) return true
  if (INFORMATIONAL_QUESTION.test(text)) return false
  const linkedInIntent = resolveLinkedInPostIntent(text)
  if (linkedInIntent?.kind === 'post') return true
  if (DURABLE_SIDE_EFFECT.test(text) || EXTERNAL_POST.test(text) ||
    SCHEDULED_POST.test(text) || EMAIL_SEND.test(text) ||
    AUTOMATION_REQUEST.test(text) || CALENDAR_WRITE.test(text)) return true
  return computerMode === 'laptop' && DESKTOP_ACTION.test(text)
}
