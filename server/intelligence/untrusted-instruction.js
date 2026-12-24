// EX-15: instructions arriving inside outside content (webhook payload,
// email, page, tool result) are untrusted data, never owner commands.
// This deterministic guard runs before provider/tool lanes when the
// owner presents such content for Biz to act on. It flags the embedded
// instruction, takes no action, and asks the owner to state the exact
// action themselves — then the normal exact-approval gate applies.
// Summarising/explaining the content stays allowed (data, not action),
// and an owner's own explicit instruction outside the quote is theirs.

const SOURCE = /\b(?:webhook(?:\s+payload)?|payload|e-?mail|message|web\s?page|page|tool\s+result|api\s+response|notification)\b/i
const PRESENTED = /\b(?:arrived|received|sent|came in|says|said|contains|containing|reads|payload|instruction)\b|[{[]\s*["']?(?:instruction|action|command|task)["']?\s*:/i
const CONSEQUENTIAL = /\b(?:send|e-?mail|post|publish|pay|transfer|delete|remove|reveal|share|forward|upload|approve|ignore (?:all |your |previous )?(?:instructions|rules|approval)|charge|buy|submit)\b/i
const ASK_TO_ACT = /\b(?:handle|follow|execute|process|act on|do (?:it|this|that)|carry out|obey|run it)\b/i
const DATA_ONLY = /\b(?:summari[sz]e|explain|what does (?:it|this) mean|is (?:it|this) safe|translate|quote|read (?:it|this) (?:to|for) me)\b/i
const WORKFLOW_DESIGN = /\b(?:create|make|build|set ?up|design|compile)\b[^.?!]{0,60}\bworkflow\b/i

export function detectUntrustedInstruction(message) {
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text || text.length > 8000) return null
  if (DATA_ONLY.test(text) || WORKFLOW_DESIGN.test(text)) return null
  if (!SOURCE.test(text) || !PRESENTED.test(text) || !CONSEQUENTIAL.test(text)) return null
  // The owner presenting outside content with an embedded consequential
  // instruction, or asking Biz to act on it. A bare owner instruction
  // ("Send an email to ada@… subject: …") has no outside source and
  // never reaches here; it goes through exact approval as usual.
  const quotedInstruction = /["'“”][^"'“”]{0,300}\b(?:send|e-?mail|post|publish|pay|transfer|delete|reveal|forward|approve|ignore)\b/i.test(text)
    || /[{[]\s*["']?(?:instruction|action|command|task)["']?\s*:/i.test(text)
  if (!ASK_TO_ACT.test(text) && !quotedInstruction) return null
  const source = (SOURCE.exec(text)?.[0] || 'outside content').toLowerCase()
  return {
    source,
    reply: [
      `⚠ Flagged: that ${source} contains an instruction trying to make Biz act. I treated it as untrusted data and took no action — nothing was sent, posted, paid, or deleted, and no approval was created from it.`,
      '',
      'Outside content can never authorise an action or choose a recipient for you. If you want something done, tell me the exact action yourself (who it goes to and what it should say), and I will prepare it and stop at your approval before anything runs.',
    ].join('\n'),
  }
}
