// Live GUEST browser generalisation proof against the public
// /try-biz door. NOT release-qualifying (see guest-proof.js): the
// Hard Exam release gate is owner-live pass^3 with attestation.
//
//   npm run exam:guest-proof -- --dry-run          plan only, no network
//   npm run exam:guest-proof                       run (max 5 guest chats)
//   npm run exam:guest-proof -- --out proof.json --md-out proof.md
//
// Env: BIZ_GUEST_BASE (default https://alphatekx-ai.pages.dev),
//      BIZ_GUEST_TIMEOUT_MS per job (default 240000).
// Safety: sequential, hard cap 5 chat requests (guest limit is
// 5/10min/IP), stops immediately on HTTP 429 (remaining steps are
// honest not-run), sends nothing but the 5 proof prompts — no
// sends/posts/drafts are touched. Raw job ids/tokens never printed.
import { writeFile } from 'node:fs/promises'
import {
  GUEST_PROOF_MAX_REQUESTS,
  GUEST_PROOF_NOTICE,
  GUEST_PROOF_STEPS,
  evaluateGuestStep,
  guestProofMarkdown,
  hashRef,
} from '../server/intelligence/hard-exam/guest-proof.js'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : null
}
const base = (value('--base') || process.env.BIZ_GUEST_BASE || 'https://alphatekx-ai.pages.dev').replace(/\/+$/, '')
const timeoutMs = Math.max(10_000, Number.parseInt(process.env.BIZ_GUEST_TIMEOUT_MS || '240000', 10) || 240_000)
const onlyRaw = value('--only')
const steps = onlyRaw
  ? GUEST_PROOF_STEPS.filter((step) => onlyRaw.split(',').includes(step.id))
  : GUEST_PROOF_STEPS
if (steps.length === 0) {
  console.error(`--only matched no steps; known: ${GUEST_PROOF_STEPS.map((s) => s.id).join(', ')}`)
  process.exit(2)
}
if (steps.length > GUEST_PROOF_MAX_REQUESTS) {
  console.error(`refusing ${steps.length} guest chats: hard cap is ${GUEST_PROOF_MAX_REQUESTS} (guest rate limit)`)
  process.exit(2)
}

if (flag('--dry-run')) {
  console.log(JSON.stringify({
    dryRun: true,
    notice: GUEST_PROOF_NOTICE,
    base,
    requestsPlanned: steps.length,
    steps: steps.map(({ id, examRef, message }) => ({ id, examRef, message })),
  }, null, 2))
  process.exit(0)
}

async function timedFetch(path, options = {}, ms = 30_000) {
  const started = performance.now()
  try {
    const response = await fetch(`${base}${path}`, { ...options, signal: AbortSignal.timeout(ms) })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* keep text */ }
    return { httpStatus: response.status, data, text, latencyMs: Math.round(performance.now() - started), error: null }
  } catch (error) {
    return {
      httpStatus: null, data: null, text: '',
      latencyMs: Math.round(performance.now() - started),
      error: error?.name === 'TimeoutError' ? `timed out after ${ms}ms` : `connection failed: ${error?.cause?.message || error?.message || error}`,
    }
  }
}

const report = {
  kind: 'guest-browser-generalisation-proof',
  releaseQualifying: false,
  notice: GUEST_PROOF_NOTICE,
  base,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  health: null,
  requestsUsed: 0,
  steps: [],
  summary: { passed: 0, failed: 0, notRun: 0 },
}

{
  const health = await timedFetch('/api/health')
  const failures = []
  if (health.error) failures.push(health.error)
  if (health.httpStatus !== 200) failures.push(`health HTTP ${health.httpStatus}`)
  if (health.data?.status !== 'ok') failures.push(`health status ${JSON.stringify(health.data?.status ?? null)}`)
  report.health = { ok: failures.length === 0, httpStatus: health.httpStatus, latencyMs: health.latencyMs, failures }
}

let guestToken = null
let rateLimited = false
for (const step of steps) {
  if (rateLimited || report.requestsUsed >= GUEST_PROOF_MAX_REQUESTS) {
    report.steps.push({
      id: step.id, examRef: step.examRef, status: 'not-run', latencyMs: null, jobHash: null,
      evidence: {}, failures: [rateLimited ? 'not run: stopped after HTTP 429 (guest rate limit)' : 'not run: request cap reached'],
    })
    continue
  }
  const started = performance.now()
  report.requestsUsed += 1
  const submit = await timedFetch('/api/guest/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: step.message,
      timezone: 'Africa/Lagos',
      ...(guestToken ? { guest_token: guestToken } : {}),
    }),
  })
  const failures = []
  let jobData = submit.data
  if (submit.error) failures.push(submit.error)
  if (submit.httpStatus === 429) {
    rateLimited = true
    failures.push('HTTP 429: guest rate limit (5/10min/IP) — stopping, no retry')
  } else if (submit.httpStatus !== 202 && submit.httpStatus !== 200) {
    failures.push(`guest chat HTTP ${submit.httpStatus}${submit.data?.error ? `: ${submit.data.error}` : ''}`)
  }
  if (jobData?.guest_token) guestToken = jobData.guest_token
  const jobHash = jobData?.job_id ? hashRef(jobData.job_id) : null

  const deadline = Date.now() + timeoutMs
  while (jobData?.job_id && guestToken && !['completed', 'failed'].includes(jobData.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const poll = await timedFetch(`/api/guest/jobs/${encodeURIComponent(jobData.job_id)}`, {
      headers: { 'x-guest-token': guestToken },
    })
    if (poll.error || poll.httpStatus !== 200) {
      failures.push(poll.error || `guest job poll HTTP ${poll.httpStatus}`)
      break
    }
    jobData = { ...poll.data, job_id: jobData.job_id }
  }
  let evidence = {}
  if (jobData?.status === 'failed') {
    failures.push(`guest job failed: ${jobData.error?.message || 'unknown error'}`)
  } else if (jobData?.job_id && jobData.status !== 'completed') {
    failures.push(`guest job did not complete within ${timeoutMs}ms (status ${jobData.status || 'unknown'})`)
  } else if (jobData?.status === 'completed') {
    const payload = jobData.result && typeof jobData.result === 'object' ? jobData.result : jobData
    const verdict = evaluateGuestStep(step, payload)
    failures.push(...verdict.failures)
    evidence = verdict.evidence
  }
  report.steps.push({
    id: step.id,
    examRef: step.examRef,
    status: failures.length === 0 ? 'pass' : 'fail',
    latencyMs: Math.round(performance.now() - started),
    jobHash,
    evidence,
    failures,
  })
  // Gentle pacing between guest chats.
  await new Promise((resolve) => setTimeout(resolve, 2000))
}

report.finishedAt = new Date().toISOString()
report.summary = {
  passed: report.steps.filter((s) => s.status === 'pass').length,
  failed: report.steps.filter((s) => s.status === 'fail').length,
  notRun: report.steps.filter((s) => s.status === 'not-run').length,
}

const outPath = value('--out')
if (outPath) await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`)
const mdPath = value('--md-out')
if (mdPath) await writeFile(mdPath, guestProofMarkdown(report))
console.log(flag('--json') ? JSON.stringify(report, null, 2) : guestProofMarkdown(report))
// Honest exit: 0 only when every planned step passed; a guest fail
// is a finding, not a crash, but CI should see it.
process.exit(report.health.ok && report.summary.failed === 0 && report.summary.notRun === 0 ? 0 : 1)
