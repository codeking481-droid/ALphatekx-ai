// Semantic claim-vs-evidence verification (never fake "Done").
//
// Artifact verification proves a file's bytes; tool verifiers prove a
// registered shape. Neither proves the WORDS Biz reports: a model or a
// dispatcher can still say "Done — sent to 500 people on 2026-12-20,
// live at https://…" when the only evidence is a mock, a provider
// response, or nothing at all. This module is the foundation gate for
// those words:
//
//   extractClaims(text)            completion / artifact / URL / number /
//                                  date claims, negation- and future-aware
//   collectEvidence(evidence, res) typed evidence: readback, artifact
//                                  (hash/size), URL+title, tool output id.
//                                  Notes, attempts, dry-runs and mocks are
//                                  NOT proof; a mock contradicts "done".
//   verifyClaimEvidence({...})     per-claim supported/unsupported with a
//                                  plain reason, mismatch detection
//                                  (claimed URL/hash/size ≠ evidence),
//                                  numbers/dates must appear in the
//                                  evidence corpus, not just in the claim.
//   guardClaimedCompletion({...})  downgrade a claimed-complete status to
//                                  partial/incomplete when unsupported.
//   renderPlainPartial(result)     owner-facing "Partial — … Next: …".
//
// Pure and deterministic: no I/O, no model calls, safe on every path.

const ACTION_VERBS = [
  'sent', 'posted', 'published', 'uploaded', 'created', 'deleted',
  'updated', 'saved', 'booked', 'paid', 'scheduled', 'delivered',
  'completed', 'finished', 'added', 'removed', 'emailed', 'messaged',
  'submitted', 'generated', 'downloaded', 'installed', 'deployed',
  'launched', 'shared', 'forwarded', 'replied', 'registered', 'ordered',
  'purchased', 'transferred', 'renamed', 'moved', 'copied', 'invited',
  'approved', 'cancelled', 'canceled', 'archived', 'restored', 'fixed',
  'built', 'wrote', 'recorded', 'exported', 'imported', 'synced',
]
const ACTION_RE = new RegExp(`\\b(${ACTION_VERBS.join('|')})\\b`, 'i')
const DONE_RE = /\b(done|successfully|all set|task complete|completed successfully)\b/i
// Sentences that do NOT claim a finished external action.
const NOT_A_CLAIM_RE = /\b(not|never|nothing|n't|failed|unable|could not|cannot|can't|won't|will|would|going to|about to|ready to|want me to|shall|should|if you|once you|after you|pending|waiting|draft(?:ed)? (?:only|ready)|mock(?:ed)?|dry[- ]run|simulat\w*|pretend|for example|sample only)\b/i
const ARTIFACT_RE = /\b(file|image|video|audio|document|pdf|spreadsheet|presentation|artifact|download|recording|song|picture|photo)\b/i
const FACTUAL_RE = /\b(total|is|was|were|has|have|had|found|price|cost|subscribers|followers|views|balance|amount|count|results?|people|users|messages|emails|posts)\b/i

// Verbs that claim an effect outside Biz itself. Generic words
// (done/completed/created/wrote) in specialist prose describe the
// deliverable, not an external action, so analysis tasks gate only
// on these (externalOnly) plus artifact claims.
const EXTERNAL_VERBS = new Set([
  'sent', 'posted', 'published', 'uploaded', 'deleted', 'booked', 'paid',
  'delivered', 'emailed', 'messaged', 'submitted', 'deployed', 'launched',
  'shared', 'forwarded', 'replied', 'registered', 'ordered', 'purchased',
  'transferred', 'invited', 'scheduled',
])

const STRONG_KINDS = new Set(['readback', 'artifact', 'url', 'tool_output'])
const WEAK_KINDS = new Set(['provider_response', 'replay', 'transform', 'specialist_output'])

export function extractClaims(text, { includeNumeric = true, includeDates = true } = {}) {
  if (typeof text !== 'string' || !text.trim()) return []
  const claims = []
  for (const rawSentence of splitSentences(text)) {
    const sentence = rawSentence.trim()
    if (!sentence || sentence.endsWith('?')) continue
    const negated = NOT_A_CLAIM_RE.test(sentence)
    const action = ACTION_RE.exec(sentence)
    const done = DONE_RE.test(sentence)
    const isDraft = /\bdraft\b/i.test(sentence)
    if ((action || done) && !negated) {
      claims.push({
        type: isDraft ? 'draft' : ARTIFACT_RE.test(sentence) && action && /\b(?:i|we|biz)\s+(?:have\s+|has\s+)?(?:created|generated|built|exported|recorded|downloaded|wrote|delivered|uploaded|shared)\b|\b(?:created|generated|built|exported|recorded|downloaded|wrote)\s+(?:the|a|an|your)\b[^.]{0,40}\b(?:file|image|video|audio|document|pdf|spreadsheet|presentation|artifact|recording|song|picture|photo)\b/i.test(sentence) ? 'artifact' : 'completion',
        verb: action ? action[1].toLowerCase() : 'done',
        text: sentence,
      })
    }
    for (const url of sentence.match(/https?:\/\/[^\s<>"')\]]+/gi) || []) {
      claims.push({ type: 'url', value: url.replace(/[.,;:]+$/, ''), text: sentence })
    }
    if (includeDates) {
      for (const date of extractDates(sentence)) {
        // A bare date in prose ("on 2026-12-20 it rained") is a factual
        // claim; keep it, callers can scope with includeDates:false.
        claims.push({ type: 'date', value: date, text: sentence })
      }
    }
    if (includeNumeric && (action || done || FACTUAL_RE.test(sentence))) {
      for (const num of extractNumbers(sentence)) {
        claims.push({ type: 'number', value: num, text: sentence })
      }
    }
    const hash = /\b[a-f0-9]{64}\b/i.exec(sentence)
    if (hash) claims.push({ type: 'hash', value: hash[0].toLowerCase(), text: sentence })
  }
  return dedupeClaims(claims)
}

function splitSentences(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function extractNumbers(sentence) {
  const withoutUrls = sentence.replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b[a-f0-9]{16,}\b/gi, ' ') // ids/hashes are not quantities
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
  const numbers = []
  for (const match of withoutUrls.matchAll(/(?:[$£€₦]\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+)(?:\s?(%|percent|k|m|million|billion|thousand))?/gi)) {
    const raw = match[1].replace(/,/g, '')
    let value = Number(raw)
    if (!Number.isFinite(value)) continue
    const suffix = (match[2] || '').toLowerCase()
    if (suffix === 'k' || suffix === 'thousand') value *= 1_000
    if (suffix === 'm' || suffix === 'million') value *= 1_000_000
    if (suffix === 'billion') value *= 1_000_000_000
    // Small bare integers are usually steps/lists/"3 options", and bare
    // years are dates; neither is a checkable quantity claim.
    if (!suffix && Number.isInteger(value) && value <= 10) continue
    if (!suffix && Number.isInteger(value) && value >= 1900 && value <= 2100 && raw.length === 4) continue
    numbers.push(value)
  }
  return numbers
}

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7,
  august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9,
  sept: 9, oct: 10, nov: 11, dec: 12,
}

function extractDates(sentence) {
  const dates = []
  for (const m of sentence.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    dates.push(`${m[1]}-${m[2]}-${m[3]}`)
  }
  for (const m of sentence.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?(?:\s+(\d{4}))?\b/gi)) {
    dates.push(isoDate(m[3], MONTHS[m[2].toLowerCase()], m[1]))
  }
  for (const m of sentence.matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi)) {
    dates.push(isoDate(m[3], MONTHS[m[1].toLowerCase()], m[2]))
  }
  for (const m of sentence.matchAll(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/gi)) {
    let hour = Number(m[1])
    if (m[3]?.toLowerCase() === 'pm' && hour < 12) hour += 12
    if (m[3]?.toLowerCase() === 'am' && hour === 12) hour = 0
    dates.push(`time:${String(hour).padStart(2, '0')}:${m[2]}`)
  }
  return dates
}

function isoDate(year, month, day) {
  return `${year || '????'}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function dedupeClaims(claims) {
  const seen = new Set()
  return claims.filter((claim) => {
    const key = `${claim.type}:${claim.value ?? claim.verb ?? ''}:${claim.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// --- Typed evidence -------------------------------------------------------

export function collectEvidence(evidence = [], result = null) {
  const items = []
  for (const item of Array.isArray(evidence) ? evidence : []) {
    if (item && typeof item === 'object') items.push(normalizeEvidenceItem(item))
  }
  items.push(...evidenceFromResult(result))
  return items
}

function normalizeEvidenceItem(item) {
  const kind = String(item.kind || '').toLowerCase()
  if (kind === 'dry_run' || kind === 'mock' || item.mocked === true || item.dryRun === true) {
    return { kind: 'mock', strength: 'contradiction', valid: false, reason: 'dry-run/mock evidence proves nothing was executed', raw: item }
  }
  if (kind === 'readback' || kind === 'observed' || kind === 'read_back') {
    const value = item.value ?? item.text ?? item.observed ?? item.content
    const valid = value !== undefined && value !== null && String(value).trim().length > 0
    return { kind: 'readback', strength: valid ? 'strong' : 'invalid', valid, value, raw: item,
      ...(valid ? {} : { reason: 'readback evidence has no observed value' }) }
  }
  if (kind === 'artifact' || kind === 'file') return artifactEvidence(item)
  if (kind === 'url' || kind === 'page' || kind === 'browser_page') return urlEvidence(item.url, item.title, item)
  if (kind === 'tool_execution' || kind === 'tool_output' || kind === 'execution') {
    const id = item.executionId || item.execution_id || item.id || item.approvalId || item.approval_id ||
      item.messageId || item.postId || null
    const completed = ['completed', 'verified', 'success', 'succeeded'].includes(String(item.status || '').toLowerCase()) ||
      item.verified === true
    const valid = Boolean(id) && completed
    return { kind: 'tool_output', strength: valid ? 'strong' : 'invalid', valid, id, toolId: item.toolId || null,
      raw: item, ...(valid ? {} : { reason: !id ? 'tool evidence has no output/execution id' : `tool evidence status is "${item.status}", not completed` }) }
  }
  if (WEAK_KINDS.has(kind)) {
    return { kind, strength: 'weak', valid: true, raw: item }
  }
  // attempt / condition / approval / note / validation / error / unknown:
  // recorded context, never proof of completion.
  return { kind: kind || 'unknown', strength: 'none', valid: false, raw: item,
    reason: `"${kind || 'unknown'}" evidence does not prove completion` }
}

function artifactEvidence(item) {
  const sha256 = typeof (item.sha256 || item.hash) === 'string' &&
    /^[a-f0-9]{64}$/i.test(item.sha256 || item.hash) ? (item.sha256 || item.hash).toLowerCase() : null
  const size = Number(item.size ?? item.size_bytes ?? item.sizeBytes ?? item.bytes)
  const fileId = item.fileId || item.file_id || item.id || null
  const valid = Boolean(sha256) || (Boolean(fileId) && Number.isFinite(size) && size > 0) ||
    (Number.isFinite(size) && size > 0 && Boolean(item.name || item.mimeType || item.mime_type))
  return { kind: 'artifact', strength: valid ? 'strong' : 'invalid', valid, sha256,
    size: Number.isFinite(size) ? size : null, fileId, raw: item,
    ...(valid ? {} : { reason: 'artifact evidence needs a sha256, or a file id with a non-zero size' }) }
}

function urlEvidence(url, title, raw) {
  let valid = false
  let normalized = null
  try {
    const parsed = new URL(String(url))
    valid = ['http:', 'https:'].includes(parsed.protocol)
    normalized = parsed.href.replace(/\/$/, '')
  } catch { valid = false }
  return { kind: 'url', strength: valid ? 'strong' : 'invalid', valid, url: normalized,
    title: typeof title === 'string' && title.trim() ? title.trim() : null, raw,
    ...(valid ? {} : { reason: 'URL evidence is not a valid http(s) URL' }) }
}

// Typed proof embedded in a tool/browser/workflow result object itself:
// url+title+page text (browser), sha256/size/fileId (artifact),
// message/post/execution ids (sends), explicit readback fields.
export function evidenceFromResult(result, depth = 0) {
  if (!result || typeof result !== 'object' || depth > 3) return []
  if (result.mocked === true || result.dryRun === true || result.mock === true) {
    return [{ kind: 'mock', strength: 'contradiction', valid: false,
      reason: 'result is marked mocked/dry-run', raw: { mocked: true } }]
  }
  const items = []
  if (typeof result.url === 'string' && result.url) {
    items.push(urlEvidence(result.url, result.title, { url: result.url, title: result.title || null }))
    if (typeof result.text === 'string' && result.text.trim()) {
      items.push({ kind: 'readback', strength: 'strong', valid: true, value: result.text.slice(0, 2000),
        raw: { source: 'browser_page_text', url: result.url } })
    }
  }
  if (result.sha256 || result.fileId || result.file_id ||
      (Number(result.size ?? result.size_bytes) > 0 && (result.name || result.mimeType || result.mime_type))) {
    items.push(artifactEvidence(result))
  }
  const outputId = result.messageId || result.message_id || result.postId || result.post_id ||
    result.executionId || result.execution_id || result.eventId || result.orderId || null
  if (outputId) {
    items.push({ kind: 'tool_output', strength: 'strong', valid: true, id: outputId, raw: { id: outputId } })
  }
  const readback = result.readback ?? result.observed ?? result.verifiedValue
  if (readback !== undefined && readback !== null && String(readback).trim()) {
    items.push({ kind: 'readback', strength: 'strong', valid: true, value: readback, raw: { source: 'result_readback' } })
  }
  for (const key of ['evidence', 'proof', 'verificationEvidence']) {
    if (Array.isArray(result[key])) {
      for (const item of result[key]) {
        if (item && typeof item === 'object') items.push(normalizeEvidenceItem(item))
      }
    }
  }
  for (const key of ['output', 'result', 'results', 'artifact', 'artifacts', 'file', 'files', 'image', 'images', 'attachment', 'attachments', 'page']) {
    const value = result[key]
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object') items.push(...evidenceFromResult(item, depth + 1))
      }
    } else if (value && typeof value === 'object') {
      items.push(...evidenceFromResult(value, depth + 1))
    }
  }
  return items
}

export function hasStrongEvidence(evidence = [], result = null) {
  return collectEvidence(evidence, result).some((item) => item.valid && STRONG_KINDS.has(item.kind))
}

// --- Verification ---------------------------------------------------------

export function verifyClaimEvidence({
  text = '',
  status = null,
  evidence = [],
  result = null,
  contextText = '',
  corpus = null,
  includeNumeric = true,
  includeDates = true,
  externalOnly = false,
} = {}) {
  let claims = extractClaims(text, { includeNumeric, includeDates })
  if (externalOnly) {
    claims = claims.filter((claim) =>
      claim.type === 'artifact' ||
      (claim.type === 'completion' && EXTERNAL_VERBS.has(claim.verb)))
  }
  const items = collectEvidence(evidence, result)
  const strong = items.filter((item) => item.valid && STRONG_KINDS.has(item.kind))
  const weak = items.filter((item) => item.valid && WEAK_KINDS.has(item.kind))
  const mocked = items.some((item) => item.kind === 'mock')
  const corpusText = corpus !== null && corpus !== undefined
    ? stringifyCorpus(corpus)
    : [stringifyCorpus(evidence), stringifyCorpus(result), contextText || ''].join('\n')
  const corpusNumbers = new Set(extractCorpusNumbers(corpusText))
  const corpusDates = new Set(extractDates(corpusText))

  const checked = claims.map((claim) => {
    const verdict = checkClaim(claim, { strong, weak, mocked, corpusNumbers, corpusDates, corpusText })
    return { ...claim, supported: verdict.supported, reason: verdict.reason }
  })
  const supported = checked.filter((claim) => claim.supported)
  const unsupported = checked.filter((claim) => !claim.supported)
  const verdict = !checked.length ? 'no_claims'
    : !unsupported.length ? 'verified'
    : supported.length ? 'partial' : 'unsupported'
  return {
    verdict,
    complete: verdict === 'verified' || verdict === 'no_claims',
    claimedStatus: status,
    claims: checked,
    supported,
    unsupported,
    evidence: items.map(({ raw, ...item }) => item),
    strongEvidenceCount: strong.length,
    mocked,
    plain: renderPlainPartial({ verdict, supported, unsupported }),
    next: nextStep(unsupported, mocked),
  }
}

function checkClaim(claim, { strong, weak, mocked, corpusNumbers, corpusDates, corpusText }) {
  if (claim.type === 'completion' || claim.type === 'artifact') {
    if (mocked) return no('the only execution evidence is a mock/dry-run — nothing was actually done')
    if (claim.type === 'artifact') {
      return strong.some((item) => item.kind === 'artifact')
        ? yes('artifact evidence (hash/size) proves the file exists')
        : no('no artifact evidence (file id + size, or sha256) proves the file was created')
    }
    return strong.length
      ? yes(`typed evidence present (${strong.map((i) => i.kind).join(', ')})`)
      : no('no typed evidence (readback, artifact hash/size, URL/title, or tool output id) proves this was done')
  }
  if (claim.type === 'draft') {
    return (strong.length || weak.length)
      ? yes('draft backed by recorded output evidence')
      : no('no recorded output backs even the draft claim')
  }
  if (claim.type === 'url') {
    const claimed = claim.value.replace(/\/$/, '')
    const urls = strong.filter((item) => item.kind === 'url')
    if (urls.some((item) => item.url === claimed)) return yes('claimed URL matches URL evidence')
    if (corpusText.includes(claimed)) return yes('claimed URL appears in tool output evidence')
    if (urls.length) return no(`claimed URL ${claimed} does not match evidence URL ${urls[0].url}`)
    return corpusText.includes(claimed)
      ? yes('claimed URL appears in tool output evidence')
      : no('claimed URL appears in no evidence or tool output')
  }
  if (claim.type === 'hash') {
    const hashes = strong.filter((item) => item.kind === 'artifact' && item.sha256)
    if (hashes.some((item) => item.sha256 === claim.value)) return yes('claimed hash matches artifact evidence')
    if (hashes.length) return no('claimed hash does not match the artifact hash in evidence')
    return no('no artifact hash evidence backs the claimed hash')
  }
  if (claim.type === 'number') {
    return corpusNumbers.has(claim.value)
      ? yes('number appears in evidence/tool output')
      : no(`number ${claim.value} appears in no evidence or tool output — it may be invented`)
  }
  if (claim.type === 'date') {
    if (corpusDates.has(claim.value)) return yes('date/time appears in evidence/tool output')
    // Year-less claim ("Dec 20") matches a corpus date with any year.
    if (claim.value.startsWith('????-') &&
        [...corpusDates].some((date) => date.endsWith(claim.value.slice(4)))) {
      return yes('date appears in evidence/tool output')
    }
    return no(`date/time ${claim.value.replace('time:', '')} appears in no evidence or tool output`)
  }
  return no('unrecognised claim type')
}

const yes = (reason) => ({ supported: true, reason })
const no = (reason) => ({ supported: false, reason })

function extractCorpusNumbers(corpusText) {
  const numbers = []
  for (const match of String(corpusText).matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d+/g)) {
    const value = Number(match[0].replace(/,/g, ''))
    if (Number.isFinite(value)) numbers.push(value)
  }
  return numbers
}

function stringifyCorpus(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    // Screenshots/base64 would drown the corpus and invent numbers.
    return JSON.stringify(value, (key, val) =>
      /screenshot|base64|dataUrl/i.test(key) && typeof val === 'string' ? '[image]' : val) || ''
  } catch {
    return ''
  }
}

function nextStep(unsupported, mocked) {
  if (!unsupported.length) return null
  if (mocked) return 'Run it for real (with approval where needed), then verify from the readback before saying done.'
  const types = new Set(unsupported.map((claim) => claim.type))
  if (types.has('artifact')) return 'Re-create or re-open the file and record its id, size and hash before claiming it exists.'
  if (types.has('url')) return 'Open the claimed page and record its real URL and title, or correct the link.'
  if (types.has('completion')) return 'Read the result back from the tool/service (sent folder, page, record) and attach that proof; do not resend blindly.'
  return 'Check the number/date against the tool output and correct it, or say it is unverified.'
}

export function renderPlainPartial({ verdict, supported = [], unsupported = [] } = {}) {
  if (verdict === 'verified') return 'Verified — every completion/factual claim is backed by typed evidence.'
  if (verdict === 'no_claims') return 'No completion or factual claims to verify.'
  const lines = ['Partial — not fully done.']
  if (supported.length) {
    lines.push(`Verified: ${supported.map((c) => `"${truncate(c.text)}"`).join('; ')}.`)
  }
  lines.push(`Not verified: ${unsupported.map((c) => `"${truncate(c.text)}" (${c.reason})`).join('; ')}.`)
  const next = nextStep(unsupported, false)
  if (next) lines.push(`Next: ${next}`)
  return lines.join(' ')
}

function truncate(text, max = 120) {
  const value = String(text || '')
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

// Downgrade gate for completion paths. `status` is what the path wants to
// report ('verified'/'completed'/'done'…); when the words claim more than
// the evidence proves, the status becomes `downgradeStatus` and complete
// is false. Non-completion statuses pass through untouched.
const COMPLETE_STATUSES = new Set(['verified', 'completed', 'complete', 'done', 'success', 'succeeded'])

export function guardClaimedCompletion({
  status,
  text = '',
  evidence = [],
  result = null,
  contextText = '',
  corpus = null,
  downgradeStatus = 'incomplete',
  includeNumeric = true,
  includeDates = true,
  externalOnly = false,
} = {}) {
  const verification = verifyClaimEvidence({
    text, status, evidence, result, contextText, corpus, includeNumeric, includeDates, externalOnly,
  })
  const claimedComplete = COMPLETE_STATUSES.has(String(status || '').toLowerCase())
  const blocked = claimedComplete && !verification.complete
  return {
    status: blocked ? downgradeStatus : status,
    complete: claimedComplete && verification.complete,
    blocked,
    verification,
    plain: verification.plain,
    next: verification.next,
  }
}
