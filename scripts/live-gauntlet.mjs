// Live gauntlet: exercises a RUNNING Biz server through the public guest
// route, the same door a first-time visitor uses. This is not a unit test —
// it needs a live server with a configured AI provider.
//
// Usage:
//   npm run eval:live
//   BIZ_LIVE_BASE=https://example.com BIZ_LIVE_REPEATS=1 npm run eval:live
//
// Env:
//   BIZ_LIVE_BASE       base URL (default http://127.0.0.1:3001)
//   BIZ_LIVE_REPEATS    repeats per prompt (default 2)
//   BIZ_LIVE_TIMEOUT_MS per-request timeout (default 180000)
//
// Note: /api/guest/chat is rate-limited to 5 requests / 10 minutes / IP, so
// the default 2 repeats x 4 prompts (8 calls) can trip the guest limit on a
// shared/public deployment. Use BIZ_LIVE_REPEATS=1 there, or wait out the
// window. A 429 is reported as a failure with that reason, never hidden.
//
// Guest payload shape (server/http/app.js + server/guest/jobs.js):
//   POST /api/guest/chat { message, timezone } -> 202 { job_id, guest_token }
//   GET  /api/guest/jobs/:id (x-guest-token) -> poll until completed/failed,
//        result: { reply, results, blocked? }
//   GET  /api/health -> { status: 'ok', database, providers, ... }

const base = (process.env.BIZ_LIVE_BASE || 'http://127.0.0.1:3001').replace(/\/+$/, '')
const repeats = Math.max(1, Number.parseInt(process.env.BIZ_LIVE_REPEATS || '2', 10) || 2)
const timeoutMs = Math.max(1_000, Number.parseInt(process.env.BIZ_LIVE_TIMEOUT_MS || '180000', 10) || 180_000)

const GENERIC_BANNER = 'The request could not be completed.'
const RAW_TASK_ID = /\b(?:job_id|task_id|jobId|taskId)\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const DAY_CONTENT = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|day\s*[1-7])\b/i
const PRIORITY_CONTENT = /\b(?:priorit\w*|deep work|time block|block|checkpoint|review|milestone)\b/i

const PROMPTS = [
  {
    id: 'week-plan',
    message: 'Plan my work week end-to-end with deep work blocks, priorities, and review checkpoints.',
    check(reply) {
      const hasPlan = DAY_CONTENT.test(reply) && PRIORITY_CONTENT.test(reply)
      const honestClarify = reply.includes('?') && /\b(?:what|which|how many|tell me|share)\b/i.test(reply)
      return hasPlan || honestClarify
        ? []
        : ['week plan has neither day/priority content nor an honest clarifying question']
    },
  },
  {
    id: 'linkedin-draft-week',
    message: 'Write 7 different drafts for LinkedIn about building Biz, an autonomous AI assistant — one draft for each day of one week. Drafts only, do not post anything.',
    check(reply, data) {
      const linkedin = data?.results?.linkedin
      if (!linkedin) return ['LinkedIn draft result missing from guest response']
      if (linkedin.status !== 'ready') return [`LinkedIn drafts not ready: ${linkedin.error || linkedin.status}`]
      if (!Array.isArray(linkedin.drafts) || linkedin.drafts.length < 1) return ['LinkedIn drafts empty']
      return []
    },
  },
  {
    id: 'chat-hello',
    message: 'Hello Biz, who are you and what can you do for me today?',
    check: () => [],
  },
  {
    id: 'writing',
    message: 'Write a short, warm product announcement (about 120 words) for Biz, an autonomous AI assistant that can chat, connect tools, and automate work.',
    check: () => [],
  },
]

async function timedFetch(path, options = {}) {
  const started = performance.now()
  try {
    const response = await fetch(`${base}${path}`, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* non-JSON body kept as text */ }
    return {
      httpStatus: response.status,
      data,
      text,
      latencyMs: Math.round(performance.now() - started),
      error: null,
    }
  } catch (error) {
    return {
      httpStatus: null,
      data: null,
      text: '',
      latencyMs: Math.round(performance.now() - started),
      error: error?.name === 'TimeoutError'
        ? `timed out after ${timeoutMs}ms`
        : `connection failed: ${error?.cause?.message || error?.message || error}`,
    }
  }
}

const scoreboard = {
  base,
  repeats,
  timeoutMs,
  startedAt: new Date().toISOString(),
  health: null,
  results: [],
  summary: { total: 0, passed: 0, failed: 0 },
  ok: false,
}

{
  const health = await timedFetch('/api/health')
  const failures = []
  if (health.error) failures.push(health.error)
  if (health.httpStatus !== 200) failures.push(`health returned HTTP ${health.httpStatus}`)
  if (health.data?.status !== 'ok') failures.push(`health status is ${JSON.stringify(health.data?.status ?? null)}, expected "ok"`)
  scoreboard.health = {
    ok: failures.length === 0,
    httpStatus: health.httpStatus,
    latencyMs: health.latencyMs,
    status: health.data?.status ?? null,
    database: health.data?.database ?? null,
    providers: health.data?.providers ?? null,
    failures,
  }
}

for (let repeat = 1; repeat <= repeats; repeat += 1) {
  for (const prompt of PROMPTS) {
    const result = await timedFetch('/api/guest/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: prompt.message, timezone: 'Africa/Lagos' }),
    })
    const failures = []
    if (result.error) failures.push(result.error)
    if (result.httpStatus === 429) {
      failures.push('HTTP 429: guest rate limit (5 requests / 10 minutes / IP) — lower BIZ_LIVE_REPEATS or wait out the window')
    } else if (result.httpStatus !== 202 && result.httpStatus !== 200) {
      failures.push(`guest chat returned HTTP ${result.httpStatus}${result.data?.error ? `: ${result.data.error}` : ''}`)
    }
    // Durable guest job: poll with the guest token until terminal.
    let jobData = result.data
    const deadline = Date.now() + timeoutMs
    while (jobData?.job_id && jobData?.guest_token &&
      !['completed', 'failed'].includes(jobData.status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      const poll = await timedFetch(`/api/guest/jobs/${jobData.job_id}`, {
        headers: { 'x-guest-token': jobData.guest_token },
      })
      if (poll.error || poll.httpStatus !== 200) {
        failures.push(poll.error || `guest job poll returned HTTP ${poll.httpStatus}`)
        break
      }
      jobData = { ...poll.data, job_id: jobData.job_id, guest_token: jobData.guest_token }
    }
    if (jobData?.status === 'failed') {
      failures.push(`guest job failed: ${jobData.error?.message || JSON.stringify(jobData.error || {})}`)
    } else if (jobData?.job_id && jobData.status !== 'completed') {
      failures.push(`guest job did not complete within ${timeoutMs}ms (status ${jobData.status})`)
    }
    const payload = jobData?.result && typeof jobData.result === 'object' ? jobData.result : jobData
    const reply = typeof payload?.reply === 'string' ? payload.reply : ''
    if (!reply.trim()) failures.push('reply is empty or missing')
    if (reply.includes(GENERIC_BANNER) || result.text.includes(GENERIC_BANNER)) {
      failures.push(`generic banner text present: "${GENERIC_BANNER}"`)
    }
    if (RAW_TASK_ID.test(reply)) failures.push('reply leaks a raw task/job ID')
    if (reply.trim()) failures.push(...prompt.check(reply, payload))

    scoreboard.results.push({
      prompt: prompt.id,
      repeat,
      ok: failures.length === 0,
      httpStatus: result.httpStatus,
      latencyMs: result.latencyMs,
      replyChars: reply.length,
      failures,
      replyPreview: reply.slice(0, 240),
    })
  }
}

scoreboard.summary.total = scoreboard.results.length
scoreboard.summary.passed = scoreboard.results.filter((entry) => entry.ok).length
scoreboard.summary.failed = scoreboard.summary.total - scoreboard.summary.passed
scoreboard.ok = scoreboard.health.ok && scoreboard.summary.failed === 0

console.log(JSON.stringify(scoreboard, null, 2))
process.exit(scoreboard.ok ? 0 : 1)
