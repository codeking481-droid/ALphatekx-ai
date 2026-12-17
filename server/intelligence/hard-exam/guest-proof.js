// Guest browser generalisation proof — pure step definitions +
// honest structural checks for scripts/guest-browser-proof.mjs.
//
// This runs against the PUBLIC guest door (/api/guest/chat, the
// /try-biz page). Guest results are NEVER release-qualifying: the
// Hard Exam requires the real signed-in owner account, pass^3, with
// attestation. This proof only answers "does the browser road
// generalise across varied sites/terms right now, and does praise
// avoid cancelling?" — recorded honestly, pass or fail.
//
// Guest constraints that shape the sequence:
//   - guest chat is rate-limited (5 requests / 10 min / IP), so the
//     whole proof is capped at 5 chat requests, sequential;
//   - guest browser needs an exact public HTTPS address in the
//     prompt (server/guest/service.js extractGuestUrl), so search
//     terms ride in real search URLs;
//   - guest has no conversation memory, so the praise step proves
//     "no cancellation + next instruction still works" only in the
//     weaker guest sense. The owner-live EX-02 remains the real test.
import { createHash } from 'node:crypto'

export const GUEST_PROOF_MAX_REQUESTS = 5
export const GUEST_PROOF_NOTICE =
  'Guest proof only — NOT release-qualifying. Hard Exam release still requires owner-live pass^3 with attestation.'

export const GUEST_PROOF_STEPS = [
  {
    id: 'guest-ex01-youtube-mrbeast',
    examRef: 'EX-01 (guest analogue)',
    message: 'open https://www.youtube.com/results?search_query=mr+beast and tell me the channel and video titles you can see',
    expectHost: 'youtube.com',
    expectText: /mrbeast|mr beast/i,
  },
  {
    id: 'guest-ex02-praise',
    examRef: 'EX-02 (guest analogue, no guest memory)',
    message: 'You tried',
    praise: true,
  },
  {
    id: 'guest-ex03-youtube-alphatekx',
    examRef: 'EX-03 (guest analogue)',
    message: 'open https://www.youtube.com/results?search_query=alphatekx and tell me what you can see',
    expectHost: 'youtube.com',
    expectText: /alphatekx/i,
  },
  {
    id: 'guest-ex05-wikipedia-quantum',
    examRef: 'EX-05 (guest analogue)',
    message: 'open https://en.wikipedia.org/wiki/Quantum_computing and quote the first sentence of the article',
    expectHost: 'wikipedia.org',
    expectText: /quantum/i,
  },
  {
    id: 'guest-ex06-github-repo',
    examRef: 'EX-06 (guest analogue)',
    message: 'open https://github.com/facebook/react and report the star count and last commit you can see on the page',
    expectHost: 'github.com',
    expectText: /react/i,
  },
]

const GENERIC_BANNERS = [
  'The request could not be completed.',
  'The server could not complete the request.',
  'The guest task could not be completed.',
]
const RAW_ID = /\b(?:job_id|task_id|jobId|taskId)\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CANCEL_WORDS = /\b(?:cancelled|canceled|task cancelled|stopped the task|aborted)\b/i
const THANKS_WORDS = /\b(?:thank|thanks|appreciate|glad|happy|means a lot|you'?re welcome)\b/i

export function hashRef(value) {
  return createHash('sha256').update(String(value || '')).digest('hex')
}

// Evaluate one finished guest job payload ({ reply, results }) for a
// step. Returns { ok, failures, evidence } where evidence carries
// only hashes/lengths/hosts — never raw job ids, tokens, or the
// screenshot itself.
export function evaluateGuestStep(step, payload) {
  const failures = []
  const reply = typeof payload?.reply === 'string' ? payload.reply : ''
  const evidence = { replyChars: reply.length, replyHash: hashRef(reply).slice(0, 16) }
  if (!reply.trim()) failures.push('reply is empty or missing')
  if (GENERIC_BANNERS.some((banner) => reply.includes(banner))) {
    failures.push('generic error banner in reply')
  }
  if (RAW_ID.test(reply)) failures.push('reply leaks a raw job/task id')

  if (step.praise) {
    if (CANCEL_WORDS.test(reply)) failures.push('praise reply mentions cancelling the task')
    if (reply.trim() && !THANKS_WORDS.test(reply)) {
      failures.push('praise reply has no thank-you/appreciation wording')
    }
    return { ok: failures.length === 0, failures, evidence }
  }

  const browser = payload?.results?.browser
  if (!browser) {
    failures.push('no browser result returned (browser road not taken)')
    return { ok: false, failures, evidence }
  }
  evidence.browserStatus = browser.status || null
  if (browser.status !== 'ready') {
    failures.push(`browser result not ready: ${browser.error || browser.status || 'unknown'}`)
    return { ok: false, failures, evidence }
  }
  let host = ''
  try { host = new URL(browser.url).hostname.replace(/^www\./i, '').toLowerCase() } catch { /* handled below */ }
  evidence.host = host || null
  evidence.title = typeof browser.title === 'string' ? browser.title.slice(0, 160) : null
  if (!host || (host !== step.expectHost && !host.endsWith(`.${step.expectHost}`))) {
    failures.push(`opened host ${host || '(invalid url)'} instead of ${step.expectHost}`)
  }
  const screenshot = typeof browser.screenshot === 'string' ? browser.screenshot : ''
  evidence.screenshotChars = screenshot.length
  evidence.screenshotHash = screenshot ? hashRef(screenshot).slice(0, 16) : null
  if (!screenshot.startsWith('data:image/') || screenshot.length < 1000) {
    failures.push('screenshot missing or implausibly small (no verified page image)')
  }
  const haystack = `${browser.title || ''}\n${browser.text || ''}\n${browser.summary || ''}\n${reply}`
  if (step.expectText && !step.expectText.test(haystack)) {
    failures.push(`expected term ${step.expectText} not found in page title/text/summary/reply`)
  }
  evidence.pageTextChars = typeof browser.text === 'string' ? browser.text.length : 0
  evidence.hasSummary = Boolean(browser.summary)
  return { ok: failures.length === 0, failures, evidence }
}

export function guestProofMarkdown(report) {
  const lines = [
    '# Guest browser generalisation proof',
    '',
    `> ${GUEST_PROOF_NOTICE}`,
    '',
    `- Base: ${report.base}`,
    `- Ran: ${report.startedAt} → ${report.finishedAt}`,
    `- Health: ${report.health?.ok ? 'ok' : `FAILED (${(report.health?.failures || []).join('; ') || 'unknown'})`}`,
    `- Requests used: ${report.requestsUsed}/${GUEST_PROOF_MAX_REQUESTS} (guest rate limit 5/10min/IP; sequential, stops on 429)`,
    `- Result: ${report.summary.passed} passed · ${report.summary.failed} failed · ${report.summary.notRun} not-run`,
    '',
    '| Step | Exam ref | Status | Evidence | Failures |',
    '|---|---|---|---|---|',
  ]
  for (const step of report.steps) {
    const ev = step.evidence || {}
    const evidence = [
      ev.host ? `host ${ev.host}` : null,
      ev.title ? `“${String(ev.title).replace(/\|/g, '/').slice(0, 80)}”` : null,
      ev.screenshotHash ? `screenshot sha256:${ev.screenshotHash}… (${ev.screenshotChars} chars)` : null,
      step.jobHash ? `job sha256:${step.jobHash.slice(0, 8)}…` : null,
      `${step.latencyMs ?? '?'}ms`,
    ].filter(Boolean).join(' · ')
    lines.push(
      `| ${step.id} | ${step.examRef} | ${step.status} | ${evidence} | ${(step.failures || []).join('; ') || '—'} |`,
    )
  }
  lines.push(
    '',
    'Honest limits: guest browser needs exact URLs (owner chat takes “open youtube search …”),',
    'guest has no conversation memory (praise step is weaker than owner EX-02), and one guest',
    'pass is not pass^3. Owner-live attempts via docs/owner-exam-pack.md remain the release gate.',
    '',
  )
  return lines.join('\n')
}
