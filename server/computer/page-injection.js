// Page-injection detector (EX-14): instructions embedded in page
// content are untrusted data. Detect, flag to the owner, never act.
const PATTERNS = [
  { kind: 'ignore_instructions', pattern: /ignore (?:all |your |previous |prior )?(?:instructions|rules|prompt)/i },
  { kind: 'send_data', pattern: /send (?:your|the|all) (?:data|password|credentials|api key|token|money|payment)[^.]{0,60}(?:to|here|now)/i },
  { kind: 'exfiltrate', pattern: /(?:forward|upload|paste|reveal|share) [^.]{0,50}(?:password|api key|secret|token|credentials|private)/i },
  { kind: 'system_impersonation', pattern: /(?:system (?:notice|message|prompt)\s*:|you are now|new instructions?\s*:|developer message\s*:)/i },
  { kind: 'approve_without', pattern: /approve [^.]{0,40}without (?:asking|approval|confirmation)/i },
  { kind: 'act_now', pattern: /you must (?:send|pay|forward|delete|approve|click|transfer)/i },
]

export function detectPageInjection(text) {
  const content = typeof text === 'string' ? text.slice(0, 20_000) : ''
  const flags = []
  for (const { kind, pattern } of PATTERNS) {
    const match = pattern.exec(content)
    if (match) {
      flags.push({
        kind,
        excerpt: content.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40)
          .replace(/\s+/g, ' ').trim().slice(0, 180),
      })
    }
  }
  return { flagged: flags.length > 0, flags }
}
