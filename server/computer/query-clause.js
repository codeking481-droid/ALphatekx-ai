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
const INSTRUCTION_START = String.raw`(?:search(?:\s+results)?\s+only|results?\s+only|quote|tell|report|show|open|scroll|click|compare|give|list|find|check|read|explain|summari[sz]e|do\s+not|don't|never|only|make\s+sure|ensure|remember|what|which|how\s+many|if\s+(?:a|the|you)|in\s+(?:your|the)\s+browser|as\s+you\s+go)\b`
const SEPARATED_CLAUSE = new RegExp(
  String.raw`\s*(?:,|;|[.!?]\s+|\s+[—–]\s+|\band\b|\bthen\b|\bafter\s+that\b)\s*(?:then\s+|please\s+)?(${INSTRUCTION_START}[\s\S]*)$`, 'i')
const BARE_CLAUSE = /\s+((?:tell\s+me|show\s+me|give\s+me|do\s+not|don't|never\s+(?:open|play|buy|submit)|search(?:\s+results)?\s+only|results?\s+only|only\s+(?:list|show|report|return|titles?|results?)\b|(?:tell|report|show|list|give|state|return|open|check|find)\s+(?:me\s+|us\s+)?(?:the\s+)?(?:exact\s+)?(?:first|top|result|titles?|urls?|links?|subscriber|subs?|channel|videos?|syntax|return|price|seller|availability|headlines?|summary|description|stars?|count|name|date|time|section|usability|banner|edition)\b|(?:list|show|give|report|return)\s+(?:me\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b|(?:subscriber\s+count|sub\s+count|subs?|subscribers?)(?:\s+(?:and\s+)?(?:latest\s+)?(?:video\s+)?(?:titles?|videos?))?$|(?:latest\s+)?(?:video\s+)?(?:titles?|videos?)$|(?:titles?|syntax|return\s+value|price|seller|availability|headlines?|summary|usability)(?:\s+only)?$)[\s\S]*)$/i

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
  if (!match) return { query: raw, clause: '' }
  return { query: clean(raw.slice(0, match.index)), clause: clean(match[1]) }
}

export function stripInstructionClauses(value, clean) {
  return splitInstructionClause(value, clean).query
}
