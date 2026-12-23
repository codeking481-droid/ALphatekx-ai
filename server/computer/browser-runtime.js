import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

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

// Shared real-browse context (fountain fix 2026-12-17): EVERY browse lane
// (plain read, agent task, retained-session actions, desktop daemon) opens
// pages the same way a real desktop Chrome in Lagos would — JavaScript ON
// (JS-off rendered YouTube and every modern SPA blank; Oracle probe:
// JS-off blank, JS-on real page in ~5.5s), en-NG locale, Africa/Lagos
// timezone, 1280x800 viewport the screencast fits without shrinking, and a
// user-agent coherent with the ACTUAL Chromium build (never a hardcoded
// version, never HeadlessChrome). Downloads stay blocked and service
// workers stay blocked; network safety lives in egress-guard.js, not in
// crippling the page.
export const BIZ_BROWSER_VIEWPORT = { width: 1280, height: 800 }
export const BIZ_BROWSER_LOCALE = 'en-NG'
export const BIZ_BROWSER_TIMEZONE = 'Africa/Lagos'

// Coherent UA from the real Chromium version string ("131.0.6778.204" from
// browser.version(), or "Chromium 131.0.6778.204" from --version). Chrome's
// reduced UA carries only the major version. Unknown version -> null, and
// the caller omits the override rather than inventing one.
export function coherentUserAgent(chromiumVersion) {
  const match = /(\d+)\.\d+\.\d+\.\d+/.exec(String(chromiumVersion || ''))
  if (!match) return null
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${match[1]}.0.0.0 Safari/537.36`
}

export function bizBrowserContextOptions({ viewport = BIZ_BROWSER_VIEWPORT, chromiumVersion = null, userAgent = null } = {}) {
  const ua = userAgent || coherentUserAgent(chromiumVersion)
  return {
    viewport: { ...viewport },
    javaScriptEnabled: true,
    acceptDownloads: false,
    serviceWorkers: 'block',
    locale: BIZ_BROWSER_LOCALE,
    timezoneId: BIZ_BROWSER_TIMEZONE,
    colorScheme: 'dark',
    extraHTTPHeaders: { 'accept-language': 'en-NG,en;q=0.9' },
    ...(ua ? { userAgent: ua } : {}),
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
    `--lang=${BIZ_BROWSER_LOCALE}`,
    // DNS-level deny for local names (defense in depth behind the
    // per-request public-HTTPS guard and the pinned-IP egress proxy in
    // egress-guard.js, which removes the rebinding TOCTOU window).
    '--host-resolver-rules=MAP localhost ~NOTFOUND, MAP *.localhost ~NOTFOUND, MAP *.local ~NOTFOUND, MAP *.internal ~NOTFOUND, MAP *.home.arpa ~NOTFOUND',
    // UDP must not walk around the TCP CONNECT proxy: no QUIC, and
    // WebRTC may only use proxied paths (no direct UDP to private/LAN
    // candidates from page script).
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    // No hyperlink-auditing pings to arbitrary (possibly private) URLs.
    '--no-pings',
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
  const guest = typeof userId !== 'string' || GUEST_IDS.has(userId.trim().toLowerCase())
  // Guest ephemeral profile: without the host egress layer Playwright's
  // /tmp profile is fine; with it, Chromium runs as bizbrowser and
  // cannot write an ubuntu-owned /tmp profile (live launch failure
  // 2026-12-17), so guests get a unique hashed dir under the
  // bizbrowser-owned root instead. Never reused across guests.
  if (guest && !env.BIZ_BROWSER_PROFILE_ROOT?.trim()) return null
  const root = profileRoot ||
    env.BIZ_BROWSER_PROFILE_ROOT?.trim() ||
    path.resolve(process.cwd(), 'workspace', 'biz-browser-profiles')
  const dirName = guest
    ? createHash('sha256').update(`guest-ephemeral:${randomUUID()}`).digest('hex')
    : createHash('sha256').update(userId).digest('hex')
  const resolvedRoot = path.resolve(root)
  const dir = path.join(resolvedRoot, dirName)
  if (!dir.startsWith(resolvedRoot + path.sep)) return null
  return dir
}

// Ephemeral (read-only) profile: Playwright's launch() temp profile
// lives in the APP user's /tmp, but Chromium runs as bizbrowser via
// the wrapper and cannot create its SingletonLock there (live failure
// 2026-12-18: every signed-in read-only task died "could not open its
// saved browser profile"). So ephemeral lanes get a UNIQUE profile
// dir under the bizbrowser-owned root, removed on close. No root
// configured (local dev/tests) -> null, caller uses plain launch().
export function resolveEphemeralBizBrowserProfileDir({ env = process.env, profileRoot } = {}) {
  const root = profileRoot || env.BIZ_BROWSER_PROFILE_ROOT?.trim()
  if (!root) return null
  const resolvedRoot = path.resolve(root)
  const dir = path.join(resolvedRoot, `eph-${randomUUID().replaceAll('-', '')}`)
  return dir.startsWith(resolvedRoot + path.sep) ? dir : null
}

const PROFILE_DIR_NAME = /^(?:[a-f0-9]{64}|eph-[a-f0-9]{32})$/

async function runProfileHelper(env, args) {
  const helper = env.BIZ_BROWSER_PROFILE_HELPER?.trim()
  if (!helper) return false
  await execFileAsync('sudo', ['-n', helper, ...args], { timeout: 30_000 })
  return true
}

// Remove an ephemeral profile dir after its browser closed. Only
// eph-* dirs are removable here; per-user profiles never are.
export async function removeEphemeralBizBrowserProfileDir(profileDir, { env = process.env } = {}) {
  if (!profileDir || !/^eph-[a-f0-9]{32}$/.test(path.basename(profileDir))) return false
  try {
    await rm(profileDir, { recursive: true, force: true })
    return true
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') throw error
    return runProfileHelper(env, ['--remove', path.basename(profileDir)])
  }
}

// Clear Singleton* locks ONLY when no Chromium process owns the
// profile (helper re-checks as root; local fallback checks nothing
// and is only reached when the app user owns the dir).
export async function clearStaleBizBrowserProfileLock(profileDir, { env = process.env } = {}) {
  if (!profileDir || !PROFILE_DIR_NAME.test(path.basename(profileDir))) return false
  try {
    return await runProfileHelper(env, ['--clear-lock', path.basename(profileDir)])
  } catch {
    for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      await rm(path.join(profileDir, name), { force: true }).catch(() => {})
    }
    return true
  }
}

// Create (or tighten) a per-user profile dir: owner-only 0700, and a
// symlinked profile dir is refused so one user cannot plant a link into
// another user's profile (exam task 24). The parent root is tightened
// too when we create it. Ownership transfer to the dedicated browser OS
// user is an operator step (scripts/browser-egress/), not app code.
export async function ensureBizBrowserProfileDir(profileDir, { env = process.env } = {}) {
  if (!profileDir) return null
  const parent = path.dirname(profileDir)
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
  } catch (error) {
    // Host egress layer: profile root is owned by the dedicated browser
    // user, so the app user cannot mkdir inside it. Fall back to the
    // narrow root-owned helper (validates the sha256 dir name itself).
    const helper = env.BIZ_BROWSER_PROFILE_HELPER?.trim()
    if (error?.code !== 'EACCES' || !helper) throw error
    await execFileAsync('sudo', ['-n', helper, path.basename(profileDir)], {
      timeout: 10_000,
    })
  }
  const stat = await lstat(profileDir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Biz Browser profile path is not a real directory; refusing to launch.')
  }
  await chmod(profileDir, 0o700).catch(() => {})
  return profileDir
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
    acquire(signal, { onWait } = {}) {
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
        const willWait = active >= limit || waiters.some((item) => !item.settled)
        waiters.push(waiter)
        if (willWait && typeof onWait === 'function') {
          // Position includes this waiter; progress is best-effort
          // and must never break queueing.
          try {
            const notice = onWait(waiters.filter((item) => !item.settled).length)
            notice?.catch?.(() => {})
          } catch { /* progress only */ }
        }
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
