import { evaluateQuota } from '../quotas/quota.js'

// Staging-only fault-injection harness.
//
// Safety gate (all must hold, checked before any scenario runs):
//   BIZ_FAULT_INJECTION=1  AND  BIZ_ENV=staging  AND
//   NODE_ENV is not production.
// Production is refused even if the flag is set — there is no
// override. Scenarios run against an in-memory job store that mirrors
// the durable-job semantics in server/jobs/service.js (lease claim,
// checkpoint-preserving recovery, attempts cap), so staging can prove
// resume behaviour deterministically without touching real user jobs
// or providers. It does not kill real workers or call real providers;
// that boundary is stated in every report.

export function assertFaultInjectionAllowed(env = process.env) {
  const reasons = []
  if (env.NODE_ENV === 'production') reasons.push('NODE_ENV=production')
  if (['production', 'prod'].includes(String(env.BIZ_ENV || '').toLowerCase())) reasons.push('BIZ_ENV is production')
  if (env.BIZ_FAULT_INJECTION !== '1') reasons.push('BIZ_FAULT_INJECTION is not 1 (default OFF)')
  if (env.BIZ_ENV !== 'staging') reasons.push('BIZ_ENV is not staging')
  if (reasons.length) {
    const error = new Error(`Fault injection refused: ${reasons.join('; ')}.`)
    error.code = 'fault_injection_refused'
    throw error
  }
  return true
}

// In-memory mirror of the jobs-table transitions the scenarios assert
// on. `serverNow` is the database clock: lease decisions use it, never
// a worker's possibly-skewed clock (claim/recover SQL uses now()).
export function createFaultJobStore({ leaseMs = 30_000, maxAttempts = 3 } = {}) {
  const jobs = new Map()
  let serverNow = 1_700_000_000_000
  return {
    now: () => serverNow,
    advance: (ms) => { serverNow += ms },
    submit(id, input = {}) {
      const job = {
        id, input, status: 'queued', progress: null, result: null, error: null,
        attempts: 0, leaseOwner: null, leaseExpiresAt: null, notBefore: null,
      }
      jobs.set(id, job)
      return job
    },
    get: (id) => jobs.get(id),
    claim(workerId, { workerClockOffsetMs = 0 } = {}) {
      // A skewed worker clock must not let it steal a live lease or
      // claim early: eligibility is judged on server time only.
      void workerClockOffsetMs
      for (const job of jobs.values()) {
        const queuedReady = job.status === 'queued' && (!job.notBefore || job.notBefore <= serverNow)
        const staleRunning = job.status === 'running' && job.attempts < maxAttempts &&
          (!job.leaseExpiresAt || job.leaseExpiresAt <= serverNow)
        if (!queuedReady && !staleRunning) continue
        job.status = 'running'
        job.leaseOwner = workerId
        job.leaseExpiresAt = serverNow + leaseMs
        job.attempts += 1
        job.progress = {
          stage: 'starting',
          message: 'Worker claimed the task.',
          checkpoint: job.progress?.checkpoint ?? job.progress ?? null,
        }
        return job
      }
      return null
    },
    progress(id, workerId, progress) {
      const job = jobs.get(id)
      if (job?.leaseOwner === workerId && job.status === 'running') job.progress = progress
      return job
    },
    heartbeat(id, workerId) {
      const job = jobs.get(id)
      if (job?.leaseOwner !== workerId || job.status !== 'running') return false
      job.leaseExpiresAt = serverNow + leaseMs
      return true
    },
    // Worker-kill: the process dies; no heartbeat, no terminal write.
    killWorker(workerId) {
      for (const job of jobs.values()) {
        if (job.leaseOwner === workerId) job.workerDead = true
      }
    },
    recoverStale() {
      let requeued = 0
      let failed = 0
      for (const job of jobs.values()) {
        if (job.status !== 'running') continue
        if (job.leaseExpiresAt && job.leaseExpiresAt > serverNow) continue
        const checkpoint = job.progress?.checkpoint ?? job.progress ?? null
        job.leaseOwner = null
        job.leaseExpiresAt = null
        if (job.attempts >= maxAttempts) {
          job.status = 'failed'
          job.progress = { stage: 'failed', message: 'The worker stopped repeatedly before completing this task.', checkpoint }
          failed += 1
        } else {
          job.status = 'queued'
          job.progress = { stage: 'queued', message: 'Recovered after a worker restart. Resuming from the last checkpoint.', checkpoint }
          requeued += 1
        }
      }
      return { requeued, failed }
    },
    queueWithDelay(id, delayMs, progress) {
      const job = jobs.get(id)
      job.status = 'queued'
      job.leaseOwner = null
      job.leaseExpiresAt = null
      job.notBefore = serverNow + delayMs
      job.progress = progress
      return job
    },
    complete(id, workerId, result) {
      const job = jobs.get(id)
      if (job?.leaseOwner !== workerId || job.status !== 'running') return false
      job.status = 'completed'
      job.result = result
      job.leaseOwner = null
      job.leaseExpiresAt = null
      return true
    },
  }
}

function check(assertions, name, condition, detail = null) {
  assertions.push({ name, ok: Boolean(condition), ...(detail ? { detail } : {}) })
  return Boolean(condition)
}

export function scenarioWorkerKill() {
  const assertions = []
  const store = createFaultJobStore()
  store.submit('job-kill', { message: 'long task' })
  const first = store.claim('worker-a')
  check(assertions, 'worker A claims the job', first?.id === 'job-kill')
  const checkpoint = { stage: 'writing', message: 'Draft half done.', partial: { draft: 'half' } }
  store.progress('job-kill', 'worker-a', checkpoint)
  store.killWorker('worker-a')
  check(assertions, 'killed worker job is not falsely completed', store.get('job-kill').status === 'running')
  check(assertions, 'live lease blocks another worker before expiry', store.claim('worker-b') === null)
  store.advance(31_000)
  const recovered = store.recoverStale()
  check(assertions, 'stale lease recovery requeues exactly once', recovered.requeued === 1 && recovered.failed === 0)
  const queued = store.get('job-kill')
  check(assertions, 'checkpoint survives recovery', queued.progress.checkpoint?.partial?.draft === 'half')
  const resumed = store.claim('worker-b')
  check(assertions, 'worker B resumes the same job', resumed?.id === 'job-kill' && resumed.attempts === 2)
  check(assertions, 'resume sees the checkpoint', resumed.progress.checkpoint?.partial?.draft === 'half')
  check(assertions, 'resumed job completes once', store.complete('job-kill', 'worker-b', { reply: 'done' }) &&
    store.get('job-kill').status === 'completed')
  check(assertions, 'dead worker cannot complete after resume', store.complete('job-kill', 'worker-a', { reply: 'zombie' }) === false)
  return { name: 'worker-kill', assertions }
}

export function scenarioProviderDown() {
  const assertions = []
  const store = createFaultJobStore()
  store.submit('job-provider', { message: 'ask provider' })
  store.claim('worker-a')
  store.progress('job-provider', 'worker-a', { stage: 'generating', partial: { notes: 'kept' } })
  // Provider lane down (503) + soft quota cap hit: the honest outcome
  // is queue-with-delay and partial preserved, never a dead end.
  const quota = evaluateQuota({
    userRequests: 120,
    providerRequests: 900,
    now: store.now(),
    oldestInWindowAt: store.now() - 30 * 60_000,
  })
  check(assertions, 'quota decision queues instead of rejecting', quota.decision === 'queue')
  check(assertions, 'quota message is honest about queueing', /queued/i.test(quota.message) && /nothing was rejected/i.test(quota.message))
  store.queueWithDelay('job-provider', quota.retryAfterMs, {
    stage: 'queued',
    message: quota.message,
    checkpoint: { stage: 'generating', partial: { notes: 'kept' } },
  })
  check(assertions, 'job is not claimable before its queue delay', store.claim('worker-b') === null)
  store.advance(quota.retryAfterMs + 1)
  const resumed = store.claim('worker-b')
  check(assertions, 'job resumes after the delay', resumed?.id === 'job-provider')
  check(assertions, 'partial work survives provider outage', resumed.progress.checkpoint?.partial?.notes === 'kept')
  check(assertions, 'job completes after provider recovery', store.complete('job-provider', 'worker-b', { reply: 'recovered' }))
  return { name: 'provider-down', assertions }
}

export function scenarioClockSkew() {
  const assertions = []
  const store = createFaultJobStore()
  store.submit('job-skew', { message: 'skew test' })
  store.claim('worker-a')
  store.progress('job-skew', 'worker-a', { stage: 'working', partial: { step: 2 } })
  // Worker B's clock is +10 minutes: it believes the lease expired.
  check(assertions, 'fast-clock worker cannot steal a live lease',
    store.claim('worker-b', { workerClockOffsetMs: 10 * 60_000 }) === null)
  // Worker A's clock is -10 minutes: its heartbeats still extend the
  // server-side lease, so recovery must not fire early.
  store.advance(20_000)
  check(assertions, 'slow-clock heartbeat extends server lease', store.heartbeat('job-skew', 'worker-a'))
  store.advance(20_000)
  check(assertions, 'recovery does not fire while server lease is live', store.recoverStale().requeued === 0)
  // True expiry (no heartbeat): recovery fires on server time even
  // though the dead worker's clock said otherwise.
  store.killWorker('worker-a')
  store.advance(31_000)
  check(assertions, 'recovery fires after true server-side expiry', store.recoverStale().requeued === 1)
  const resumed = store.claim('worker-b', { workerClockOffsetMs: -10 * 60_000 })
  check(assertions, 'skewed worker resumes with checkpoint intact',
    resumed?.progress.checkpoint?.partial?.step === 2)
  return { name: 'clock-skew', assertions }
}

export const FAULT_SCENARIOS = Object.freeze({
  'worker-kill': scenarioWorkerKill,
  'provider-down': scenarioProviderDown,
  'clock-skew': scenarioClockSkew,
})

export function runFaultScenarios({ env = process.env, scenarios = Object.keys(FAULT_SCENARIOS) } = {}) {
  assertFaultInjectionAllowed(env)
  const results = scenarios.map((name) => {
    const run = FAULT_SCENARIOS[name]
    if (!run) throw new Error(`Unknown fault scenario: ${name}. Known: ${Object.keys(FAULT_SCENARIOS).join(', ')}`)
    const result = run()
    return { ...result, ok: result.assertions.every((assertion) => assertion.ok) }
  })
  return {
    ok: results.every((result) => result.ok),
    environment: 'staging',
    boundary: 'In-memory mirror of durable-job semantics; no real worker, provider, or user job was touched.',
    scenarios: results,
  }
}
