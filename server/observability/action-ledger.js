import { createHash } from 'node:crypto'

// Unified browser / computer / terminal action ledger.
//
// Every consequential surface Biz drives (live browser, paired
// computer, coder terminal checks) records the same shape: what ran,
// on which surface, how long it took, how it ended, and bounded,
// redacted proof of the outcome. Entries are hash-chained so a
// checkpoint snapshot can be verified after a worker restart and a
// tampered or truncated ledger is detected instead of trusted.
//
// Proof is deliberately structural, never raw payloads: no typed
// text, no screenshot bytes, no stdout/stderr, no URL query strings
// (they carry tokens), no file contents. A screenshot is proved by
// presence + dimensions + byte length; a terminal run by check
// names/statuses/exit codes; a browser run by host+path and title.

export const ACTION_SURFACES = Object.freeze(['browser', 'computer', 'terminal', 'tool'])

export function actionSurface(toolId = '') {
  const id = String(toolId || '')
  if (id.startsWith('biz_browser_') || id === 'web_search' || id.startsWith('browser_')) return 'browser'
  if (id.startsWith('computer_')) return 'computer'
  if (id.startsWith('coder_') || id.startsWith('github_') || id.startsWith('cloudflare_')) return 'terminal'
  return 'tool'
}

function boundedText(value, max = 160) {
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, max) : null
}

function safeUrlProof(value) {
  if (typeof value !== 'string' || !value) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return null
    // Host + path only: query/fragment routinely carry session tokens.
    return `${url.host}${url.pathname}`.slice(0, 240)
  } catch {
    return null
  }
}

function screenshotProof(result) {
  const shot = result?.screenshot
  if (!shot || typeof shot !== 'object') return null
  const data = typeof shot.data === 'string' ? shot.data : null
  return {
    present: Boolean(data),
    mimeType: boundedText(shot.mimeType || shot.mime_type, 40),
    // Byte length proves a real frame landed without storing the frame.
    approxBytes: data ? Math.floor((data.length * 3) / 4) : 0,
    width: Number.isInteger(result?.screen_size?.width) ? result.screen_size.width : null,
    height: Number.isInteger(result?.screen_size?.height) ? result.screen_size.height : null,
  }
}

function checksProof(result) {
  const raw = Array.isArray(result?.checks)
    ? result.checks
    : Array.isArray(result?.checks?.checks) ? result.checks.checks : null
  if (!raw) return null
  return raw.slice(0, 10).map((check) => ({
    name: boundedText(check?.name || check?.check || check?.script, 60),
    status: boundedText(check?.status, 30),
    exitCode: Number.isInteger(check?.exitCode ?? check?.exit_code)
      ? (check.exitCode ?? check.exit_code) : null,
  }))
}

function filesProof(result) {
  const raw = Array.isArray(result?.files) ? result.files
    : Array.isArray(result?.changedFiles) ? result.changedFiles : null
  if (!raw) return null
  return {
    count: raw.length,
    names: raw.slice(0, 10)
      .map((file) => boundedText(typeof file === 'string' ? file : file?.path || file?.name, 120))
      .filter(Boolean),
  }
}

/** Bounded, redacted proof extracted from a tool result. */
export function actionProof(toolId, result) {
  if (!result || typeof result !== 'object') return { resultPresent: result != null }
  const proof = { resultPresent: true }
  const url = safeUrlProof(result.finalUrl || result.final_url || result.url || result.currentUrl)
  if (url) proof.url = url
  const title = boundedText(result.title || result.pageTitle)
  if (title) proof.title = title
  const screenshot = screenshotProof(result)
  if (screenshot) proof.screenshot = screenshot
  if (Array.isArray(result.windows)) proof.windowCount = result.windows.length
  const checks = checksProof(result)
  if (checks) proof.checks = checks
  const files = filesProof(result)
  if (files) proof.files = files
  if (typeof result.status === 'string') proof.resultStatus = boundedText(result.status, 60)
  if (Number.isInteger(result.exitCode ?? result.exit_code)) {
    proof.exitCode = result.exitCode ?? result.exit_code
  }
  if (Array.isArray(result.steps)) proof.stepCount = result.steps.length
  if (Array.isArray(result.results)) proof.resultCount = result.results.length
  proof.resultKeys = Object.keys(result).slice(0, 20)
  return proof
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function entryHash(entry, prevHash) {
  const { hash: _hash, prevHash: _prev, ...rest } = entry
  return createHash('sha256').update(`${prevHash || ''}\n${canonical(rest)}`).digest('hex').slice(0, 32)
}

const MAX_ENTRIES = 50

/**
 * Append-only ledger for one execution. `record` returns the entry;
 * `snapshot` is the checkpoint form (bounded, hash-chained) that can
 * ride job progress / audit details and be re-verified on resume.
 */
export function createActionLedger({ toolId, executionId = null, jobId = null, now = () => Date.now() } = {}) {
  const entries = []
  const surface = actionSurface(toolId)
  return {
    surface,
    record(state, details = {}) {
      const entry = {
        sequence: entries.length + 1,
        at: new Date(now()).toISOString(),
        surface,
        toolId: toolId || null,
        executionId,
        ...(jobId ? { jobId } : {}),
        state,
        ...(Number.isFinite(details.durationMs) ? { durationMs: Math.max(0, Math.round(details.durationMs)) } : {}),
        ...(Number.isInteger(details.attempt) ? { attempt: details.attempt } : {}),
        ...(details.uncertain !== undefined ? { uncertain: details.uncertain === true } : {}),
        ...(details.code ? { code: boundedText(String(details.code), 60) } : {}),
        ...(details.proof ? { proof: details.proof } : {}),
      }
      entry.prevHash = entries.at(-1)?.hash || null
      entry.hash = entryHash(entry, entry.prevHash)
      entries.push(entry)
      if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
      return entry
    },
    entries: () => [...entries],
    snapshot() {
      const last = entries.at(-1) || null
      return {
        version: 1,
        surface,
        toolId: toolId || null,
        executionId,
        state: last?.state || 'pending',
        durationMs: last?.durationMs ?? null,
        uncertain: last?.uncertain === true,
        proof: last?.proof || null,
        entryCount: entries.length,
        headHash: last?.hash || null,
        entries: [...entries],
      }
    },
  }
}

/** Verify a checkpoint snapshot's hash chain. Never throws. */
export function verifyActionLedger(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.entries)) {
    return { valid: false, reason: 'missing_entries' }
  }
  let prevHash = null
  for (const [index, entry] of snapshot.entries.entries()) {
    if (!entry || typeof entry !== 'object') return { valid: false, reason: 'bad_entry', index }
    // A bounded snapshot may start mid-chain; only link-check entries
    // whose predecessor is present.
    if (index > 0 && entry.prevHash !== prevHash) return { valid: false, reason: 'chain_break', index }
    if (entryHash(entry, entry.prevHash) !== entry.hash) return { valid: false, reason: 'hash_mismatch', index }
    prevHash = entry.hash
  }
  if (snapshot.headHash !== prevHash && snapshot.entries.length) {
    return { valid: false, reason: 'head_mismatch' }
  }
  return { valid: true, entryCount: snapshot.entries.length, headHash: prevHash }
}
