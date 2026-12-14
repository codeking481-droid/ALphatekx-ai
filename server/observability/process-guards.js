import { log } from './logger.js'

// Phase 4 reliability: a stray rejected promise must not kill the API or
// the job worker (Node's default unhandledRejection behaviour crashes
// the process, which under PM2 looks like unexplained restarts). Log it
// with its real reason and keep serving. An uncaught exception leaves
// the process in an undefined state, so log it, run the graceful
// shutdown hook (jobs stay leased and are reclaimed/resumed by the next
// worker), then exit non-zero for the process manager to restart clean.
export function createProcessGuards({
  name = 'process',
  onFatal = null,
  exit = (code) => process.exit(code),
  logImpl = log,
} = {}) {
  let fatalHandled = false
  const onUnhandledRejection = (reason) => {
    logImpl('error', `${name}.unhandled_rejection`, {
      error: {
        name: reason?.name || 'Error',
        code: reason?.code || null,
        message: reason?.message || String(reason),
      },
    })
  }
  const onUncaughtException = (error) => {
    if (fatalHandled) return
    fatalHandled = true
    logImpl('error', `${name}.uncaught_exception`, {
      error: {
        name: error?.name || 'Error',
        code: error?.code || null,
        message: error?.message || String(error),
      },
    })
    const finish = () => exit(1)
    try {
      const result = onFatal ? onFatal(error) : null
      if (result && typeof result.then === 'function') {
        // Never hang forever in a broken process.
        Promise.race([
          result,
          new Promise((resolve) => setTimeout(resolve, 10_000).unref?.()),
        ]).then(finish, finish)
      } else {
        finish()
      }
    } catch {
      finish()
    }
  }
  return { onUnhandledRejection, onUncaughtException }
}

export function installProcessGuards(options = {}) {
  const guards = createProcessGuards(options)
  process.on('unhandledRejection', guards.onUnhandledRejection)
  process.on('uncaughtException', guards.onUncaughtException)
  return guards
}

// Retry a boot/DB operation with capped exponential backoff instead of
// crashing into a PM2 restart loop when the database is briefly down.
export async function retryWithBackoff(operation, {
  name = 'operation',
  initialDelayMs = 1_000,
  maxDelayMs = 30_000,
  maxAttempts = Infinity,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logImpl = log,
} = {}) {
  let delayMs = initialDelayMs
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation(attempt)
    } catch (error) {
      if (attempt >= maxAttempts) throw error
      logImpl('error', `${name}.retrying`, {
        attempt,
        nextDelayMs: delayMs,
        error: { name: error?.name || 'Error', code: error?.code || null, message: error?.message || String(error) },
      })
      await sleep(delayMs)
      delayMs = Math.min(delayMs * 2, maxDelayMs)
    }
  }
}
