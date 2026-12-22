import { audit } from '../observability/audit.js'
import { containsSensitiveMemoryData } from './service.js'

const EXPLICIT_MEMORY_PREFIX = /^(?:biz\s*[,:\-]\s*)?(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:remember|save|note|store|keep\s+in\s+mind|don['’]?t\s+forget|do\s+not\s+forget)(?:\s+(?:that|this))?(?:\s*:)?\s+/i
const EXPLICIT_MEMORY_REQUEST_PREFIX = /^(?:biz\s*[,:\-]\s*)?(?:i\s+(?:want|need)\s+you\s+to|make\s+sure\s+you)\s+(?:remember|save|note|store|keep\s+in\s+mind)(?:\s+(?:that|this))?(?:\s*:)?\s+/i

function unwrapExplicitMemoryClause(rawClause) {
  let clause = String(rawClause || '').trim().replace(/[.!?]+$/, '').trim()
  let explicit = false
  if (EXPLICIT_MEMORY_PREFIX.test(clause) || EXPLICIT_MEMORY_REQUEST_PREFIX.test(clause)) {
    explicit = true
    clause = clause.replace(EXPLICIT_MEMORY_PREFIX, '').replace(EXPLICIT_MEMORY_REQUEST_PREFIX, '').trim()
  }
  const trailing = /^(.+?)[,;]?\s+(?:please\s+)?(?:remember|save|note|store)\s+(?:it|this|that)$/i.exec(clause)
  if (trailing) {
    explicit = true
    clause = trailing[1].trim()
  }
  return { clause, explicit }
}

function cleanCodeWordValue(value) {
  return String(value || '')
    .trim()
    .replace(/\s*[,;]?\s+(?:and\s+)?(?:please\s+)?(?:save|add|store|keep)\s+(?:it|this|that)\b.*$/i, '')
    .replace(/\s*[,;]?\s+(?:and\s+)?(?:please\s+)?(?:confirm|tell\s+me|let\s+me\s+know)\b.*$/i, '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/[.!]+$/, '')
    .trim()
}

function codeWordValue(clause) {
  const patterns = [
    /^(?:my\s+|the\s+)?code\s*word\s*(?:is|:|=|-)\s*(.+)$/i,
    /^(?:this\s+|the\s+)?code\s+for\s+later\s*(?:is|:|=|-)\s*(.+)$/i,
    /^this\s+code\s*(?:is|:|=|-)\s*(.+)$/i,
    /^(.+?)\s+is\s+(?:my|the)\s+code\s*word$/i,
    /^(.+?)\s+as\s+(?:my|the)\s+code\s*word$/i,
    /^(.+?)\s+as\s+(?:the\s+)?code\s+for\s+later$/i,
    /^(?:the\s+)?code\s*word\s+(?:i\s+(?:want|asked)\s+you\s+to\s+remember\s+)?is\s+(.+)$/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(clause)
    if (match) return cleanCodeWordValue(match[1]) || null
  }
  return null
}

/**
 * Meta-instructions about the act of saving/confirming are not memories.
 * The legacy parser stripped "Save" from "Save it to your memory and
 * confirm once saved" and stored the remaining instruction tail as an
 * approved fact. Reject that whole class, in both new extraction and
 * recall of already-stored legacy rows.
 */
export function isMemoryMetaFragment(content) {
  const text = String(content || '').trim().replace(/[.!?]+$/, '').trim()
  if (!text) return true
  return /^(?:it|this|that)\s+(?:to|in)\s+your\s+memory\b/i.test(text) ||
    /^(?:add|save|store|put|keep)\s+(?:it|this|that)\s+(?:to|in)\s+(?:your\s+)?memory\b/i.test(text) ||
    /^(?:please\s+)?confirm\s+(?:once|when|after|that\b|you\b|it\b)/i.test(text) ||
    /^(?:please\s+)?(?:tell\s+me|let\s+me\s+know)\s+(?:once|when|after)\b/i.test(text) ||
    /^confirm\s+once\s+(?:saved|remembered|you\s+have\s+(?:saved|remembered))\b/i.test(text)
}

export function extractDurableMemories(message) {
  if (typeof message !== 'string' || !message.trim()) return []
  const candidates = []
  const sentences = message.match(/[^.!?\n]+(?:[.!?]+|$)/g) || [message]
  for (const sentence of sentences) {
    const clauses = sentence.split(/,(?=\s*(?:I\b|my\b|we\b|our\b))/i)
    for (const rawClause of clauses) {
      const { clause, explicit: explicitRemember } = unwrapExplicitMemoryClause(rawClause)
      if (!clause || clause.length > 280 || containsSensitiveMemoryData(clause)) continue
      if (isMemoryMetaFragment(clause) || isMemoryMetaFragment(rawClause)) continue
      const preference = /^(?:I|we)\s+(like|prefer|enjoy|dislike|avoid)\s+(.+)$/i.exec(clause)
      const project = /^(?:my|our)\s+(?:business|project)\s+is\s+(.+)$/i.exec(clause) ||
        /^(?:I am|I'm|we are|we're)\s+(?:building|developing|working on|launching|creating)\s+(.+)$/i.exec(clause)
      const fact = /^(?:I|we)\s+(sell|work as|work in|specialize in|specialise in)\s+(.+)$/i.exec(clause)
      const name = /^(?:my name is|call me)\s+(.+)$/i.exec(clause)
      const lesson = /^(?:I|we)\s+(?:learned|learnt)(?:\s+that)?\s+(.+)$/i.exec(clause)
      const outcome = /^what\s+(worked|failed)(?:\s+for me)?\s*(?::|is|was)?\s+(.+)$/i.exec(clause)

      const codeWord = codeWordValue(clause)
      if (codeWord && explicitRemember) {
        candidates.push({ kind: 'fact', content: `Code word: ${codeWord}`, explicit: true })
      } else if (preference) {
        const verb = preference[1].toLowerCase() === 'like' ? 'Likes'
          : preference[1].toLowerCase() === 'prefer' ? 'Prefers'
            : preference[1].toLowerCase() === 'enjoy' ? 'Enjoys'
              : preference[1].toLowerCase() === 'dislike' ? 'Dislikes' : 'Avoids'
        candidates.push({ kind: 'preference', content: `${verb} ${preference[2].trim()}` })
      } else if (project) {
        const prefix = /^(?:my|our)\s+business/i.test(project[0]) ? 'Business'
          : /^(?:my|our)\s+project/i.test(project[0]) ? 'Project' : 'Working on'
        candidates.push({ kind: 'project', content: `${prefix}: ${project[1].trim()}` })
      } else if (fact) {
        const verb = fact[1].toLowerCase() === 'sell' ? 'Sells'
          : fact[1].toLowerCase() === 'work as' ? 'Works as'
            : fact[1].toLowerCase() === 'work in' ? 'Works in' : 'Specializes in'
        candidates.push({ kind: 'fact', content: `${verb} ${fact[2].trim()}` })
      } else if (name) {
        candidates.push({ kind: 'fact', content: `Name: ${name[1].trim()}` })
      } else if (lesson) {
        candidates.push({ kind: 'lesson-learned', content: `Learned: ${lesson[1].trim()}` })
      } else if (outcome) {
        const label = outcome[1][0].toUpperCase() + outcome[1].slice(1).toLowerCase()
        candidates.push({ kind: 'lesson-learned', content: `${label}: ${outcome[2].trim()}` })
      } else if (explicitRemember && clause.length >= 3) {
        // Preserve exact values such as mango-731; only sentence-case prose.
        const content = /\s/.test(clause) ? clause[0].toUpperCase() + clause.slice(1) : clause
        candidates.push({ kind: 'fact', content, explicit: true })
      }
      if (explicitRemember && candidates.length) candidates[candidates.length - 1].explicit = true
    }
  }
  const unique = new Map()
  for (const candidate of candidates) {
    const content = candidate.content.replace(/\s+/g, ' ').trim().slice(0, 280)
    if (!content || containsSensitiveMemoryData(content)) continue
    unique.set(`${candidate.kind}:${content.toLowerCase()}`, { kind: candidate.kind, content, explicit: candidate.explicit === true })
  }
  return [...unique.values()]
}

export async function saveAutomaticMemories({ userId, message, projectId = null, database }) {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw Object.assign(new Error('A signed-in user is required to access memory.'), { status: 401 })
  }
  if (!database || typeof database.query !== 'function') throw new TypeError('Automatic memories require a database client.')
  if (projectId) {
    const project = await database.query('SELECT 1 FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    if (!project.rowCount) projectId = null
  }
  const candidates = extractDurableMemories(message)
  const saved = []
  for (const memory of candidates) {
    // Explicit "remember ..." is account-level by default so a fresh chat
    // (any project) can recall it; inferred facts stay project-scoped.
    const memoryProjectId = memory.kind === 'preference' || memory.explicit ? null : projectId
    const explicit = memory.explicit === true
    const existing = await database.query(
      explicit
        ? `SELECT id, kind, content, source, project_id, status, provenance, created_at, decided_at
           FROM memory_records
           WHERE user_id = $1 AND kind = $3 AND lower(content) = lower($4)
           ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC
           LIMIT 1`
        : `SELECT id, kind, content, source, project_id, status, provenance, created_at, decided_at
           FROM memory_records
           WHERE user_id = $1 AND project_id IS NOT DISTINCT FROM $2
             AND kind = $3 AND lower(content) = lower($4)
           LIMIT 1`,
      [userId, memoryProjectId, memory.kind, memory.content],
    )
    if (existing.rowCount) {
      const row = existing.rows[0]
      // An explicit owner instruction must promote an earlier inferred
      // pending copy; otherwise the save looks successful but approved-only
      // recall in a fresh chat can never see it.
      if (explicit && (row.status !== 'approved' || row.project_id !== null || row.source !== 'chat:explicit')) {
        const { rows } = await database.query(
          `UPDATE memory_records
           SET status = 'approved', source = 'chat:explicit', project_id = NULL,
               provenance = $3::jsonb, decided_at = now(), updated_at = now()
           WHERE id = $1 AND user_id = $2
           RETURNING id, kind, content, source, project_id, status, provenance, created_at, decided_at`,
          [row.id, userId, JSON.stringify({ origin: 'explicit_user_remember', approval: 'explicit_user_instruction' })],
        )
        if (rows[0]) saved.push(rows[0])
      }
      continue
    }
    const { rows } = await database.query(
      `INSERT INTO memory_records (user_id, kind, content, source, project_id, status, provenance, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, CASE WHEN $6 = 'pending' THEN NULL ELSE now() END)
       RETURNING id, kind, content, source, project_id, status, provenance, created_at, decided_at`,
      [userId, memory.kind, memory.content, explicit ? 'chat:explicit' : 'chat:auto', memoryProjectId,
        explicit ? 'approved' : 'pending',
        JSON.stringify(explicit
          ? { origin: 'explicit_user_remember', approval: 'explicit_user_instruction' }
          : { origin: 'inferred_from_chat', approval: 'pending_owner_decision' })],
    )
    if (rows[0]) saved.push(rows[0])
  }
  if (saved.length) {
    await audit({
      userId,
      event: 'memory.write_proposed_or_saved',
      resourceType: 'memory',
      details: { count: saved.length, kinds: [...new Set(saved.map(({ kind }) => kind))], statuses: [...new Set(saved.map(({ status }) => status))] },
    }, database)
  }
  return saved
}

/** Explicit save request ("Remember my code word is mango-731"). */
export function explicitMemoryRequest(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  const explicit = extractDurableMemories(message).filter((m) => m.explicit)
  return explicit.length ? explicit : null
}

function normalizeRecallText(message) {
  return String(message || '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * Exact-only output instruction ("reply with the exact code only",
 * "just the code word", "no extra words"). When present, a recall reply
 * is the stored value alone — no sentence wrapper, heading, or bullets —
 * so a strict exact-match check sees exactly what was saved.
 */
export function wantsExactOnlyReply(message) {
  const text = normalizeRecallText(message)
  if (!text) return false
  return /\bexact(?:ly)?\s+only\b/.test(text) ||
    /\bonly\s+(?:the\s+|my\s+|that\s+)(?:exact\s+)?(?:code\s*word|code|answer|value|word|reply|response)\b/.test(text) ||
    /\b(?:code\s*word|code|answer|value)\s+only\b/.test(text) ||
    /\bjust\s+(?:the\s+|my\s+|that\s+)?(?:exact\s+)?(?:code\s*word|code|answer|value)\b/.test(text) ||
    /\b(?:reply|answer|respond|return|give|send)\b[^?.!]{0,40}\bonly\b/.test(text) ||
    /\b(?:tell|show|give|remind)\s+me\s+only\b/.test(text) ||
    /\bnothing\s+else\b/.test(text) ||
    /\bno\s+extra\s+(?:words|text|explanation)\b/.test(text) ||
    /\bwithout\s+(?:any\s+)?(?:extra|other)\s+(?:words|text)\b/.test(text)
}

function stripExactOnlyClause(text) {
  return text
    .replace(/[?.!,;]\s*(?:please\s+)?(?:reply|answer|respond|return|give|send)\b[^?.!]*\bonly\b[^?.!]*[?.!]?$/, '')
    .replace(/[?.!,;]\s*(?:exact(?:ly)?\s+only|(?:the\s+)?exact\s+(?:code\s*word|code|answer|value)\s+only|nothing\s+else|no\s+extra\s+(?:words|text|explanation))[?.!]?$/, '')
    .replace(/\s+(?:exact(?:ly)?\s+only|nothing\s+else)[?.!]?$/, '')
    .trim()
}

function specificMemoryAttribute(message) {
  const text = stripExactOnlyClause(normalizeRecallText(message)).replace(/[?.!]+$/, '')
  const patterns = [
    /^(?:biz\s*[,:\-]\s*)?(?:please\s+)?(?:tell|show|give|remind)\s+me\s+(?:only\s+|just\s+)?(?:what\s+is\s+)?my\s+(.+)$/,
    /^(?:biz\s*[,:\-]\s*)?what(?:'s| is| was)\s+my\s+(.+)$/,
    /^(?:biz\s*[,:\-]\s*)?wetin\s+(?:be\s+)?my\s+(.+)$/,
    /^(?:biz\s*[,:\-]\s*)?do\s+you\s+remember\s+my\s+(.+)$/,
    /^(?:biz\s*[,:\-]\s*)?can\s+you\s+remember\s+my\s+(.+)$/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (!match) continue
    const attribute = match[1].trim()
      .replace(/\s+(?:again|please|only)$/i, '')
      .trim()
    if (!attribute || attribute.length > 80) continue
    if (/^(?:name|full name|profile name)$/.test(attribute)) continue
    if (/^code\s*word$/.test(attribute)) continue
    // Questions about current state or general knowledge are not memory
    // recall merely because they contain "my" ("What is my IP address?").
    if (/\b(?:ip address|location|balance|score|result|exam|jamb|waec|time|date|weather|phone number|email address)\b/.test(attribute)) continue
    return attribute
  }
  return null
}

function isCodeRecallQuestion(text) {
  const memoryContext = /\b(?:memory|remember|remembered|saved?|save|asked|earlier chat|for later|check|look up)\b/.test(text)
  const programmingContext = /\b(?:function|file|error|program|script|website|app)\b/.test(text)
  // Exact-only shorthand is a recall instruction on its own: "Reply with
  // the exact code only", "Answer only with my code word", "Just the code
  // word please". Programming-code requests stay out of the memory lane.
  if (!programmingContext && wantsExactOnlyReply(text) && /\bcode(?:\s*word)?\b/.test(text)) return true
  if (/^(?:just\s+|only\s+)?(?:my\s+|the\s+)?code\s*word(?:\s+please)?[?.!]*$/.test(text)) return true
  if (/\bcode\s*word\b/.test(text) && (
    /\?/.test(text) ||
    /\b(?:what|wetin|tell|show|give|remind|recall|remember|saved?|ask(?:ed)?)\b/.test(text) ||
    /^code\s*word$/.test(text.replace(/[?.!]+$/, ''))
  )) return true
  if (/\bcode\s+for\s+later\b/.test(text) && memoryContext) return true
  if (/\b(?:exact|saved)\s+code\b/.test(text) &&
    (memoryContext || (/\?/.test(text) && !/\b(?:function|file|error|program|script|website|app)\b/.test(text)))) return true
  if (/\bcode\s+(?:i|you)\s+(?:asked|told|saved|remembered)\b/.test(text)) return true
  if (/\bwhat(?:'s| is| was)\s+(?:that|the)\s+(?:exact\s+)?code\b/.test(text) && memoryContext) return true
  if (/\b(?:tell|show|give|remind)\s+me\s+(?:the\s+|that\s+|my\s+)?(?:exact\s+)?code\b/.test(text) && memoryContext) return true
  return false
}

export function isMemoryRecallQuestion(message) {
  if (typeof message !== 'string' || !message.trim()) return false
  const text = normalizeRecallText(message)
  // A declaration is a save/inference, not a recall question. The explicit
  // save lane runs first; a bare declaration must not trigger old recall.
  if (/^(?:my|the)\s+code\s*word\s+(?:is|:|=)\s+\S+/i.test(text)) return false
  if (/^(?:please\s+)?remember\s+(?:this\s+)?code\s+for\s+later\s*(?:is|:|=|-)\s+\S+/i.test(text)) return false

  if (isCodeRecallQuestion(text)) return true

  const broadPatterns = [
    /\bwhat\s+(?:do|did|can)\s+you\s+(?:remember|know)\s+(?:about\s+me|of\s+me)?\b/,
    /\bwhat\s+have\s+you\s+(?:remembered|saved|noted|stored)\b/,
    /\bwhat\s+(?:did|have)\s+i\s+(?:ask|tell|asked|told)\s+you\s+to\s+(?:remember|save|note|store|keep)\b/,
    /\bwhat\s+(?:did|have)\s+i\s+(?:ask|tell|asked|told)\s+you\s+to\s+remember\b/,
    /\bremind\s+me\s+(?:what|of\s+what)\s+i\s+(?:asked|told)\s+you\s+to\s+(?:remember|save|note|store|keep)\b/,
    /\b(?:show|list|tell\s+me)\s+(?:me\s+)?(?:everything|anything|all|what)\s+you\s+(?:remember|have\s+saved|saved|noted|stored)\b/,
    /\b(?:show|list)\s+(?:me\s+)?my\s+(?:saved\s+)?memories\b/,
    /\bwhat(?:'s| is)\s+(?:in\s+)?your\s+memory\b/,
    /\bwhat\s+is\s+saved\s+(?:for\s+me|in\s+your\s+memory)\b/,
    /\bwhat\s+did\s+you\s+(?:save|note|store)\s+for\s+me\b/,
    /\bdid\s+i\s+ask\s+you\s+to\s+(?:remember|save|note|store)\s+(?:anything|something)?\b/,
    /\bdo\s+you\s+remember\s+(?:me|anything\s+about\s+me|what\s+i\s+(?:asked|told)\s+you|that\s+i\s+asked\s+you)\b/,
    /\b(?:please\s+)?(?:check|search|look\s+in|look\s+up)\s+(?:your\s+)?(?:saved\s+)?memory\b/,
    /\bwetin\s+you\s+(?:remember|save|note)\s+(?:about\s+me|for\s+me)?\b/,
  ]
  if (broadPatterns.some((pattern) => pattern.test(text))) return true
  return Boolean(specificMemoryAttribute(message))
}

function approvedMemories(memories) {
  const seen = new Set()
  const approved = []
  for (const memory of memories || []) {
    if (!memory || typeof memory.content !== 'string' || !memory.content.trim()) continue
    if (memory.status && memory.status !== 'approved') continue
    if (isMemoryMetaFragment(memory.content)) continue
    const codeValue = storedCodeWord(memory)
    const normalized = codeValue ? { ...memory, content: `Code word: ${codeValue}` } : memory
    const key = normalized.content.trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    approved.push(normalized)
  }
  return approved
}

function memoryTimestamp(memory) {
  const value = memory.updated_at || memory.decided_at || memory.created_at
  const time = value ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : 0
}

function storedCodeWord(memory) {
  const content = String(memory.content || '').trim()
  const patterns = [
    /^code\s*word\s*(?:is|:|=|-)\s*(.+)$/i,
    /^(?:my|the)\s+code\s*word\s+(?:is|:|=|-)\s*(.+)$/i,
    /^(?:this\s+|the\s+)?code\s+for\s+later\s*(?:is|:|=|-)\s*(.+)$/i,
    /^this\s+code\s*(?:is|:|=|-)\s*(.+)$/i,
    /^(.+?)\s+is\s+(?:my|the)\s+code\s*word$/i,
    /^(.+?)\s+as\s+(?:the\s+)?code\s+for\s+later$/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(content)
    if (match) return cleanCodeWordValue(match[1]) || null
  }
  return null
}

function specificMemoryValue(attribute, memories) {
  const wanted = attribute.toLowerCase().replace(/\s+/g, ' ').trim()
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`^${escaped}\\s*(?:is|:|=|-)\\s*(.+)$`, 'i'),
    new RegExp(`^(?:my|the)\\s+${escaped}\\s+(?:is|:|=)\\s*(.+)$`, 'i'),
    new RegExp(`^(.+?)\\s+is\\s+(?:my|the)\\s+${escaped}$`, 'i'),
  ]
  const ranked = [...memories].sort((a, b) =>
    memoryTimestamp(b) - memoryTimestamp(a) ||
    Number(b.source === 'chat:explicit') - Number(a.source === 'chat:explicit'))
  for (const memory of ranked) {
    const content = memory.content.trim()
    for (const pattern of patterns) {
      const match = pattern.exec(content)
      if (match) return match[1].trim().replace(/[.!]+$/, '').trim()
    }
    // Preference memories are stored as "Likes blue" / "Prefers concise".
    if (/^(?:favou?rite|preferred)\b/.test(wanted)) {
      const preference = /^(?:likes|prefers|enjoys)\s+(.+)$/i.exec(content)
      if (preference && wanted.split(/\s+/).some((word) => word.length > 3 && content.toLowerCase().includes(word))) {
        return preference[1].trim()
      }
    }
  }
  return null
}

/**
 * Deterministic owner recall from approved memories only. Explicitly
 * requested memories answer "what did I ask you to remember"; broad
 * "what do you remember" may include other owner-approved memories.
 * Pending/inferred memories are never exposed. A specific attribute with
 * no saved value returns null so ordinary conversation can still answer
 * from profile/general context instead of a false memory denial.
 */
export function memoryRecallReply(message, memories = []) {
  if (!isMemoryRecallQuestion(message)) return null
  const approved = approvedMemories(memories)
  const explicit = approved.filter((m) => m.source === 'chat:explicit')
  const text = normalizeRecallText(message)
  const exactOnly = wantsExactOnlyReply(message)

  if (isCodeRecallQuestion(text)) {
    const hits = approved
      .map((memory) => ({ memory, value: storedCodeWord(memory) }))
      .filter(({ value }) => value)
      .sort((a, b) =>
        memoryTimestamp(b.memory) - memoryTimestamp(a.memory) ||
        Number(b.memory.source === 'chat:explicit') - Number(a.memory.source === 'chat:explicit'))
    return hits.length
      ? (exactOnly ? hits[0].value : `Your code word is ${hits[0].value}.`)
      : "You haven't asked me to remember a code word yet. Say 'Remember my code word is ...' and I'll save it for every chat."
  }

  const attribute = specificMemoryAttribute(message)
  if (attribute) {
    const value = specificMemoryValue(attribute, explicit.length ? explicit : approved) ||
      specificMemoryValue(attribute, approved)
    return value ? (exactOnly ? value : `Your ${attribute} is ${value}.`) : null
  }

  const askedToRemember = /\b(?:ask|asked|tell|told)\s+you\s+to\s+(?:remember|save|note|store|keep)\b/.test(text) ||
    /\bwhat\s+did\s+you\s+(?:save|note|store)\s+for\s+me\b/.test(text)
  const pool = askedToRemember ? explicit : approved
  if (!pool.length) {
    return askedToRemember
      ? "I don't have anything saved that you asked me to remember yet. Tell me 'Remember ...' and I'll keep it across chats."
      : "I don't have any approved memories saved for you yet. Tell me 'Remember ...' and I'll keep it across chats."
  }
  if (exactOnly) return pool.slice(0, 12).map((m) => m.content.trim()).join('\n')
  const lines = pool.slice(0, 12).map((m) => `- ${m.content.trim()}`)
  return askedToRemember
    ? `Here's what you asked me to remember:\n${lines.join('\n')}`
    : `Here's what I remember:\n${lines.join('\n')}`
}
