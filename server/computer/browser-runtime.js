import { createHash } from 'node:crypto'
import path from 'node:path'

// Resource limits sized for the co-tenant Oracle VM (1 CPU / ~5.8 GiB RAM
// shared with the API, worker, Postgres and Ollama): one Chromium task at a
// time, one retained session, capped renderer memory, idle reaping.
// Every limit is env-tunable with a safe default.
export function getBizBrowserLimits(env = process.env) {
  return {
    maxConcurrent: clampInt(env.BIZ_BROWSER_MAX_CONCURRENT, 1, 1, 4),
    maxSessions: clampInt(env.BIZ_BROWSER_MAX_SESSIONS, 1, 1, 4),
    maxPages: clampInt(env.BIZ_BROWSER_MAX_PAGES, 2, 1, 5),
    idleTimeoutMs: clampInt(env.BIZ_BROWSER_IDLE_TIMEOUT_MS, 60_000, 5_000, 600_000),
    maxMemoryMb: clampInt(env.BIZ_BROWSER_MAX_MEMORY_MB, 512, 128, 2_048),
  }
}

export function bizBrowserLaunchArgs(env = process.env) {
  const { maxMemoryMb } = getBizBrowserLimits(env)
  const heapMb = Math.max(64, Math.floor(maxMemoryMb / 2))
  return [
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    // DNS-level deny for local names (defense in depth behind the
    // per-request public-HTTPS guard; rebinding TOCTOU residual is
    // documented in the Duet report — full egress firewall needs a
    // dedicated browser user/container).
    '--host-resolver-rules=MAP localhost ~NOTFOUND, MAP *.localhost ~NOTFOUND, MAP *.local ~NOTFOUND, MAP *.internal ~NOTFOUND',
    '--renderer-process-limit=1',
    `--js-flags=--max-old-space-size=${heapMb}`,
  ]
}

const GUEST_IDS = new Set(['', 'guest', 'anonymous'])

// Persistent per-user Chromium profile so logins survive restarts. The
// directory name is a hash of the user id: stable across restarts, different
// per user, and a hostile userId (path traversal etc.) can never escape the
// profile root. Guests get no profile (ephemeral context).
export function resolveBizBrowserProfileDir(userId, { env = process.env, profileRoot } = {}) {
  if (typeof userId !== 'string' || GUEST_IDS.has(userId.trim().toLowerCase())) return null
  const root = profileRoot ||
    env.BIZ_BROWSER_PROFILE_ROOT?.trim() ||
    path.resolve(process.cwd(), 'workspace', 'biz-browser-profiles')
  const dirName = createHash('sha256').update(userId).digest('hex')
  const resolvedRoot = path.resolve(root)
  const dir = path.join(resolvedRoot, dirName)
  if (!dir.startsWith(resolvedRoot + path.sep)) return null
  return dir
}

// FIFO queue capping how many browser tasks run at once (default 1, so two
// users can never launch two Chromiums on the small VM simultaneously).
export function createBrowserTaskQueue({ maxConcurrent = 1, maxWaiting = 8 } = {}) {
  let limit = Math.max(1, maxConcurrent)
  let active = 0
  const waiters = []

  const pump = () => {
    while (active < limit && waiters.length) {
      const waiter = waiters.shift()
      if (waiter.settled) continue
      waiter.settled = true
      active += 1
      waiter.resolve(() => {
        active -= 1
        pump()
      })
    }
  }

  return {
    get activeCount() { return active },
    get waitingCount() { return waiters.filter((waiter) => !waiter.settled).length },
    setMaxConcurrent(value) {
      limit = Math.max(1, value)
      pump()
    },
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(signal.reason || new Error('Biz Browser was cancelled.'))
      // Bounded queue: beyond the cap, fail honestly instead of piling
      // unbounded work onto the small shared VM.
      if (waiters.filter((waiter) => !waiter.settled).length >= maxWaiting) {
        return Promise.reject(Object.assign(
          new Error('Biz Browser is busy with queued tasks. Try again in a few minutes.'),
          { status: 429 },
        ))
      }
      return new Promise((resolve, reject) => {
        const waiter = { resolve, settled: false }
        if (signal) {
          waiter.onAbort = () => {
            if (waiter.settled) return
            waiter.settled = true
            reject(signal.reason || new Error('Biz Browser was cancelled while queued.'))
          }
          signal.addEventListener('abort', waiter.onAbort, { once: true })
          waiter.resolve = (release) => {
            signal.removeEventListener('abort', waiter.onAbort)
            resolve(release)
          }
        }
        waiters.push(waiter)
        pump()
      })
    },
    async run(task, signal) {
      const release = await this.acquire(signal)
      try {
        return await task()
      } finally {
        release()
      }
    },
  }
}

function clampInt(value, fallback, minimum, maximum) {
  const number = Number(value)
  if (!Number.isFinite(number) || value === undefined || value === '') return fallback
  return Math.max(minimum, Math.min(maximum, Math.round(number)))
}
