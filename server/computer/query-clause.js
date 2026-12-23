// Query-extraction fountain, shared by every lane (guest, signed-in,
// planner goals, deterministic steps, recipes). Instruction clauses
// are not search terms: "search deep sea volcanoes. Search only — do
// not open any video" must search only "deep sea volcanoes" in EVERY
// lane. Signed-in exam task 4 leaked the whole instruction because
// "Search only" was not a recognised clause start and each lane kept
// its own copy of the regex. One copy now; fix here, fixed everywhere.
//
// Only split before an instruction start, so real queries containing
// "and" ("rock and roll", "fish and chips") survive whole. Bare
// strong phrases ("tell me", "do not", "search only") split even
// without punctuation; single ambiguous verbs need a separator.
const INSTRUCTION_START = String.raw`(?:search(?:\s+results)?\s+only|results?\s+only|quote|tell|report|show|open|scroll|click|type|enter|press|tap|select|submit|fill|compare|give|list|find|check|read|explain|summari[sz]e|do\s+not|don't|never|only|make\s+sure|ensure|remember|what|which|how\s+many|if\s+(?:a|the|you)|in\s+(?:your|the)\s+browser|as\s+you\s+go|(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:exact\s+)?(?:result\s+)?(?:titles?|results?|urls?|links?))\b`
const SEPARATED_CLAUSE = new RegExp(
  String.raw`\s*(?:,|;|[.!?]\s+|\s+[—–]\s+|\band\b|\bthen\b|\bafter\s+that\b)\s*(?:then\s+|please\s+)?(${INSTRUCTION_START}[\s\S]*)$`, 'i')
const BARE_CLAUSE = /\s+((?:tell\s+me|show\s+me|give\s+me|do\s+not|don't|never\s+(?:open|play|buy|submit)|search(?:\s+results)?\s+only|results?\s+only|only\s+(?:list|show|report|return|titles?|results?)\b|(?:tell|report|show|list|give|state|return|open|check|find)\s+(?:me\s+|us\s+)?(?:the\s+)?(?:exact\s+)?(?:first|top|result|titles?|urls?|links?|subscriber|subs?|channel|videos?|syntax|return|price|seller|availability|headlines?|summary|description|stars?|count|name|date|time|section|usability|banner|edition)\b|(?:list|show|give|report|return)\s+(?:me\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b|(?:subscriber\s+count|sub\s+count|subs?|subscribers?)(?:\s+(?:and\s+)?(?:latest\s+)?(?:video\s+)?(?:titles?|videos?))?$|(?:first|top)\s+(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:exact\s+)?(?:result\s+)?(?:titles?|results?|urls?|links?)(?:\s+only)?$|(?:latest\s+)?(?:video\s+)?(?:titles?|videos?)$|(?:titles?|syntax|return\s+value|price|seller|availability|headlines?|summary|usability)(?:\s+only)?$)[\s\S]*)$/i

// "the exact word alphatekx" / "exact term X" / "the word X" are
// instructions ABOUT the query, never part of it. Live regression:
// the descriptor leaked into q=the%20exact%20word%20alphatekx, then
// relevance filtering demanded results containing exact+word+term
// and claimed zero of ten organic titles. One fountain strips it in
// every lane; web lanes additionally quote the remainder so exact
// inclusion (never near-spellings) is enforced by the engine/filter.
const EXACT_DESCRIPTOR = /^(?:(?:the\s+)?exact(?:ly)?\s+(?:word|term|phrase|spelling|name|text)|the\s+(?:word|term|phrase))\s*[:\-]?\s+(.+)$/i
const EXACT_SINGLE = /^exact(?:ly)?\s+["'“”]?([\w][\w.-]{0,80})["'“”]?$/i
export function exactDescriptorTerm(value, clean = (v) => String(v || '').trim()) {
  const raw = clean(value)
  let term = clean(EXACT_DESCRIPTOR.exec(raw)?.[1] || EXACT_SINGLE.exec(raw)?.[1] || '')
  if (!term) return ''
  // The descriptor's term stops where the reporting instruction
  // starts: "the exact word alphatekx only, list the first five…"
  // leaked the scope word into the quoted query ("alphatekx only")
  // because the comma clause split left "only" glued to the term.
  const clause = [SEPARATED_CLAUSE.exec(term), BARE_CLAUSE.exec(term)]
    .filter((match) => match && match.index >= 1)
    .sort((a, b) => a.index - b.index)[0]
  if (clause) term = clean(term.slice(0, clause.index))
  // Trailing scope "only" after an exact word/term is an instruction
  // ("search the exact word X only"), never part of the term — unless
  // the user quoted it as part of an exact phrase.
  if (!/^["'“”]/.test(term)) term = term.replace(/\s+only$/i, '').trim()
  return term.replace(/^[.!?]+|[.!?]+$/g, '').trim()
}
export function hasExactDescriptor(value, clean = (v) => String(v || '').trim()) {
  const raw = clean(value)
  return EXACT_DESCRIPTOR.test(raw) || EXACT_SINGLE.test(raw)
}
export function stripExactDescriptor(value, clean = (v) => String(v || '').trim()) {
  return exactDescriptorTerm(value, clean) || clean(value)
}
/**
 * Split a cleaned search value into { query, clause }. `clean` is the
 * caller's normaliser, applied to both halves.
 */
export function splitInstructionClause(value, clean = (v) => String(v || '').trim()) {
  const raw = clean(value)
  const matches = [SEPARATED_CLAUSE.exec(raw), BARE_CLAUSE.exec(raw)]
    .filter((match) => match && match.index >= 1)
    .sort((a, b) => a.index - b.index)
  const match = matches[0]
  if (!match) return { query: stripExactDescriptor(raw, clean), clause: '' }
  return { query: stripExactDescriptor(clean(raw.slice(0, match.index)), clean), clause: clean(match[1]) }
}

export function stripInstructionClauses(value, clean) {
  return splitInstructionClause(value, clean).query
}
