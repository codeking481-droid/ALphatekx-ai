import { randomUUID } from 'node:crypto'
import { executeApprovedTool } from '../tools/executor.js'
import { processChatRequest, resumeExecutionAfterApproval } from '../intelligence/orchestrator.js'
import {
  claimNextJob,
  failJob,
  heartbeatJob,
  markRunningJobCancelled,
  setJobProgress,
} from './service.js'
import { log } from '../observability/logger.js'
import { notifyJobPush } from '../notifications/web-push.js'
import {
  claimNextGuestJob,
  completeGuestJob,
  getGuestHistory,
  failGuestJob,
  heartbeatGuestJob,
  markGuestJobCancelled,
  storeGuestArtifactDb,
} from '../guest/jobs.js'
import { createGuestService } from '../guest/service.js'
import { guardClaimedCompletion } from '../intelligence/semantic-verification.js'
import { shouldAutoRetry } from '../observability/never-dead-end.js'
import { finalizeSharedControl } from '../computer/shared-control.js'
import { createProgressCoalescer } from './progress-coalescer.js'

const LEASE_MS = 30_000
const HEARTBEAT_MS = 5_000
const CANCEL_POLL_MS = 250
const MAX_JOB_DURATION_MS = 15 * 60_000

export function createJobWorker({
  database,
  registry,
  workerId = randomUUID(),
  pollIntervalMs = 1_000,
  leaseMs = LEASE_MS,
  heartbeatMs = HEARTBEAT_MS,
  cancelPollMs = CANCEL_POLL_MS,
  maxJobDurationMs = MAX_JOB_DURATION_MS,
  claim = claimNextJob,
  heartbeat = heartbeatJob,
  updateProgress = setJobProgress,
  fail = failJob,
  cancel = markRunningJobCancelled,
  processChat = processChatRequest,
  runApprovedTool = executeApprovedTool,
  resumeApproval = resumeExecutionAfterApproval,
  withUserContext = async (_context, operation) => operation(registry),
  notifyPush = notifyJobPush,
  concurrency = 3,
  claimGuest = claimNextGuestJob,
  heartbeatGuest = heartbeatGuestJob,
  completeGuest = completeGuestJob,
  failGuest = failGuestJob,
  cancelGuest = markGuestJobCancelled,
  processGuest = null,
  maxGuestDurationMs = 10 * 60_000,
  // Read-only cancel checks for the 250ms poll; production wires
  // checkJobLease/checkGuestLease so polling stops writing heartbeat
  // rows. Null keeps the heartbeat fallback (tests, old callers).
  checkLease = null,
  checkGuestLease = null,
  progressIntervalMs = 120,
}) {
  let stopped = false


  async function runNextGuest(laneId = workerId) {
    const job = await claimGuest({ workerId: laneId, leaseMs, database })
    if (!job) return false
    const input = typeof job.input === 'string' ? JSON.parse(job.input) : job.input
    let leaseLost = false
    let guestCancelRequested = false
    let lastGuestProgress = null
    const guestController = new AbortController()
    const guestDeadline = setTimeout(() => {
      guestController.abort(Object.assign(
        new Error('The guest task exceeded its time limit. I tried for as long as guest tasks are allowed; nothing was sent or posted. Tap Retry to run it again.'),
        { name: 'AbortError', code: 'GUEST_TIMEOUT', retryable: true }))
    }, maxGuestDurationMs)
    guestDeadline.unref?.()
    const guestProgress = createProgressCoalescer({
      intervalMs: progressIntervalMs,
      write: (progress) => heartbeatGuest({ jobId: job.id, workerId: laneId, leaseMs, progress, database }).catch(() => {}),
    })
    const guestHeartbeat = async (readOnly = false) => {
      const check = readOnly && checkGuestLease ? checkGuestLease : heartbeatGuest
      // A failed read-only poll proves nothing about the lease; the
      // 5s heartbeat owns lease-loss detection.
      const lease = await check({ jobId: job.id, workerId: laneId, leaseMs, database })
        .catch(() => (readOnly && checkGuestLease ? 'poll_failed' : null))
      if (lease === 'poll_failed') return
      if (!lease) { leaseLost = true; return }
      // Back-compat: injected heartbeats may return boolean.
      if (lease === true) return
      if (lease.cancelRequested && !guestController.signal.aborted) {
        guestCancelRequested = true
        guestController.abort(Object.assign(new Error('Task cancelled by the user.'), {
          name: 'AbortError', code: 'USER_STOPPED', userStopped: true, retryable: false,
        }))
      }
    }
    const timer = setInterval(guestHeartbeat, heartbeatMs)
    timer.unref?.()
    // Fast cancel discovery, separate from the lease heartbeat and
    // never skipped because a heartbeat is in flight.
    const guestCancelTimer = setInterval(() => void guestHeartbeat(true), cancelPollMs)
    guestCancelTimer.unref?.()
    try {
      const history = await getGuestHistory({ tokenHash: job.token_hash, excludeJobId: job.id, database }).catch(() => [])
      const run = processGuest || (({ message, timezone, requestId, onProgress, signal, jobId, history: turns }) =>
        createGuestService({
          registry,
          artifactStore: (artifact) => storeGuestArtifactDb({ ...artifact, database }),
        }).processMessage({ message, timezone, requestId, onProgress, signal, jobId, history: turns }))
      let result
      for (let attempt = 1; ; attempt += 1) {
       try {
        result = await Promise.race([
        run({
        message: input.message,
        history,
        timezone: input.timezone || 'UTC',
        requestId: input.request_id || job.id,
        jobId: job.id,
        signal: guestController.signal,
        onProgress: (progress) => {
          lastGuestProgress = progress
          void guestProgress.push(progress).catch(() => {})
        },
        }),
        new Promise((_, reject) => {
          guestController.signal.addEventListener('abort', () => reject(guestController.signal.reason), { once: true })
        }),
        ])
        break
       } catch (error) {
        if (leaseLost || guestCancelRequested || guestController.signal.aborted || !shouldAutoRetry(error, { attempt, maxAttempts: 3 })) throw error
        lastGuestProgress = { stage: 'recovering', message: `That road hit a snag (${String(error.message || 'error').slice(0, 120)}). Biz is trying another road automatically — attempt ${attempt + 1} of 3.` }
        void guestProgress.push(lastGuestProgress).catch(() => {})
       }
      }
      // Semantic gate: guest mode cannot send/post, so any completion
      // claim in the reply that its own results do not prove is
      // surfaced as plain Partial instead of a fake Done.
      const guestGuard = guardClaimedCompletion({
        status: 'completed',
        text: typeof result?.reply === 'string' ? result.reply : '',
        evidence: [],
        result: result?.results || null,
        corpus: [result?.results || {}, input.message || ''],
        downgradeStatus: 'partial',
        externalOnly: true,
      })
      const guardedResult = guestGuard.blocked
        ? { ...result, reply: `${result.reply}\n\n${guestGuard.plain}`, semanticVerification: guestGuard.verification }
        : result
      await guestProgress.flush().catch(() => {})
      await finalizeSharedControl(job.id, { signal: guestController.signal })
      if (!leaseLost) await completeGuest({ jobId: job.id, workerId: laneId, result: guardedResult, database })
    } catch (error) {
      await guestProgress.flush().catch(() => {})
      await finalizeSharedControl(job.id, { signal: guestController.signal }).catch(() => {})
      if (guestCancelRequested && !leaseLost) {
        await cancelGuest({ jobId: job.id, workerId: laneId, database }).catch(() => {})
      } else if (!leaseLost) {
        const enriched = lastGuestProgress && !error.partial
          ? Object.assign(error, { partial: lastGuestProgress }) : error
        await failGuest({ jobId: job.id, workerId: laneId, error: enriched, database }).catch(() => {})
      }
      log('error', 'guest.job.execution.failed', {
        jobId: job.id, error: { name: error.name || 'Error', message: error.message || 'Guest task failed.' },
      })
    } finally {
      clearInterval(timer)
      clearInterval(guestCancelTimer)
      clearTimeout(guestDeadline)
    }
    return true
  }

  async function runNext(laneId = workerId) {
    const job = await claim({ workerId: laneId, leaseMs, database })
    if (!job) return false
    const controller = new AbortController()
    let cancelRequested = false
    let leaseLost = false
    let heartbeatBusy = false
    const notifyTerminalState = async () => {
      try {
        const result = await notifyPush({ userId: job.user_id, jobId: job.id, database })
        if (result?.failed) {
          log('warn', 'job.push_notification.partial_failure', {
            jobId: job.id,
            failed: result.failed,
            removed: result.removed || 0,
          })
        }
      } catch (error) {
        log('error', 'job.push_notification.failed', {
          jobId: job.id,
          error: { name: error.name || 'Error', message: error.message || 'Push notification failed.' },
        })
      }
    }
    let lastProgress = null
    // Coalesced progress writes: streaming partials/browser steps can
    // fire many times a second; latest-wins at ~8 writes/sec with
    // immediate flush for browser/approval/recovery stages. The
    // in-memory lastProgress (checkpoint for fail records) is exact.
    const progressWriter = createProgressCoalescer({
      intervalMs: progressIntervalMs,
      write: (progress) => Promise.resolve(updateProgress({ jobId: job.id, workerId: laneId, progress, database }))
        .catch((error) => {
          log('warn', 'job.progress_update.failed', {
            jobId: job.id, workerId: laneId,
            error: { name: error.name || 'Error', message: error.message || 'Progress update failed.' },
          })
        }),
    })
    const update = (progress) => {
      if (progress && typeof progress === 'object') lastProgress = progress
      if (progress?.stage === 'biz_browser') {
        const streamId = progress.streamId || progress.stream_id
        if (streamId) {
          log('info', 'job.biz_browser_stream.progress', {
            jobId: job.id,
            workerId: laneId,
            streamId,
            streamUrl: progress.streamUrl || progress.stream_url || null,
            liveFrameUrl: progress.liveFrameUrl || progress.live_frame_url || null,
          })
        }
      }
      // Progress reporting is non-critical: a DB hiccup here must not
      // kill the job (or the worker) — log it and keep executing.
      return progressWriter.push(progress).catch(() => {})
    }
    const heartbeatTimer = setInterval(async () => {
      if (heartbeatBusy) return
      heartbeatBusy = true
      try {
        const lease = await heartbeat({ jobId: job.id, workerId: laneId, leaseMs, database })
        if (!lease) {
          leaseLost = true
          controller.abort(new Error('The worker lease was lost.'))
        } else if (lease.cancelRequested) {
          cancelRequested = true
          controller.abort(Object.assign(new Error('Task cancelled by the user.'), { name: 'AbortError' }))
        }
      } catch (error) {
        leaseLost = true
        log('error', 'job.heartbeat.failed', { jobId: job.id, workerId: laneId, error: { name: error.name, message: error.message } })
        controller.abort(error)
      } finally {
        heartbeatBusy = false
      }
    }, heartbeatMs)
    heartbeatTimer.unref?.()
    // Fast cancel discovery (250ms), independent of heartbeatBusy.
    let cancelPollBusy = false
    const cancelTimer = setInterval(async () => {
      if (cancelPollBusy || controller.signal.aborted) return
      cancelPollBusy = true
      try {
        // Read-only when wired: no heartbeat write 4x/sec, no
        // updated_at churn for SSE watchers to mistake for progress.
        const lease = await (checkLease || heartbeat)({ jobId: job.id, workerId: laneId, leaseMs, database })
        if (!lease) {
          leaseLost = true
          controller.abort(new Error('The worker lease was lost.'))
        } else if (lease.cancelRequested) {
          cancelRequested = true
          controller.abort(Object.assign(new Error('Task cancelled by the user.'), {
            name: 'AbortError', code: 'USER_STOPPED', userStopped: true, retryable: false,
          }))
        }
      } catch { /* lease heartbeat owns failure handling */ } finally {
        cancelPollBusy = false
      }
    }, cancelPollMs)
    cancelTimer.unref?.()
    const timeout = setTimeout(() => {
      controller.abort(Object.assign(new Error('The task exceeded the 15 minute worker limit.'), {
        name: 'AbortError',
        code: 'JOB_TIMEOUT',
      }))
    }, maxJobDurationMs)
    timeout.unref?.()

    try {
      const currentLease = await heartbeat({ jobId: job.id, workerId: laneId, leaseMs, database })
      if (!currentLease) {
        leaseLost = true
        throw new Error('The worker lease was lost before execution started.')
      }
      if (currentLease.cancelRequested) {
        cancelRequested = true
        throw Object.assign(new Error('Task cancelled by the user.'), { name: 'AbortError' })
      }
      const input = parseJobInput(job.input)
      for (let attempt = 1; ; attempt += 1) {
       try {
      await Promise.race([
      withUserContext({ userId: job.user_id, database }, async (userRegistry) => {
        if (job.approval_id) {
          const approvalResult = await runApprovedTool({
            userId: job.user_id,
            approvalId: job.approval_id,
            database,
            signal: controller.signal,
            requestId: input.request_id || job.id,
            jobId: job.id,
            onProgress: update,
          })
          throwIfAborted(controller.signal)
          await resumeApproval({
            userId: job.user_id,
            approvalId: job.approval_id,
            approvalResult,
            registry: userRegistry,
            database,
            jobId: job.id,
            workerId: laneId,
            signal: controller.signal,
            onProgress: update,
          })
        } else {
          await processChat({
            userId: job.user_id,
            requestId: input.request_id || job.id,
            conversationId: input.conversation_id || null,
            projectId: input.project_id || null,
            message: input.message,
            timezone: input.timezone ?? null,
            computerMode: input.computer_mode === 'biz' ? 'biz' : 'laptop',
            automationRunId: input.automation_run_id || null,
            attachments: input.attachments || [],
            clarificationAnswers: input.clarification_answers || [],
            database,
            registry: userRegistry,
            motionRegistry: registry,
            signal: controller.signal,
            jobId: job.id,
            workerId: laneId,
            directMode: input.direct_mode === true,
            // Resume context after a worker kill / stale-lease
            // recovery: the last durable progress, preserved by
            // claim/recover SQL instead of overwritten.
            checkpoint: job.progress?.checkpoint ?? job.progress?.partial ?? null,
            onProgress: update,
          })
        }
      }),
      new Promise((_, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason)
        else controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      }),
      ])
        break
       } catch (error) {
        // Approval executions are consequential: never auto-repeat.
        if (job.approval_id || cancelRequested || leaseLost ||
            !shouldAutoRetry(error, { attempt, maxAttempts: 3 })) throw error
        await update({ stage: 'recovering', message: `That road hit a snag (${String(error.message || 'error').slice(0, 120)}). Biz is trying another road automatically — attempt ${attempt + 1} of 3.`, checkpoint: lastProgress })
       }
      }
      await progressWriter.flush().catch(() => {})
      await notifyTerminalState()
    } catch (error) {
      await progressWriter.flush().catch(() => {})
      await finalizeSharedControl(job.id, { signal: controller.signal }).catch(() => {})
      if (!cancelRequested && !leaseLost) {
        try {
          const currentLease = await heartbeat({ jobId: job.id, workerId: laneId, leaseMs, database })
          if (!currentLease) leaseLost = true
          else if (currentLease.cancelRequested) cancelRequested = true
        } catch (heartbeatError) {
          leaseLost = true
          log('error', 'job.heartbeat.failed', {
            jobId: job.id,
            workerId: laneId,
            error: { name: heartbeatError.name, message: heartbeatError.message },
          })
        }
      }
      if (cancelRequested) {
        // Terminal-state writes are guarded: if the DB is down, the
        // lease expires and stale-job recovery settles the job; the
        // worker itself must survive and take the next job.
        await cancel({ jobId: job.id, workerId: laneId, database }).catch((cancelError) => {
          log('error', 'job.cancel_record.failed', {
            jobId: job.id, workerId: laneId,
            error: { name: cancelError.name || 'Error', message: cancelError.message || 'Cancel record failed.' },
          })
        })
        await notifyTerminalState()
      } else if (!leaseLost) {
        await fail({ jobId: job.id, workerId: laneId, error, partial: lastProgress, database }).catch((failError) => {
          log('error', 'job.fail_record.failed', {
            jobId: job.id, workerId: laneId,
            error: { name: failError.name || 'Error', message: failError.message || 'Fail record failed.' },
          })
        })
        await notifyTerminalState()
        log('error', 'job.execution.failed', {
          jobId: job.id,
          workerId: laneId,
          error: {
            name: error.name || 'Error',
            provider: error.provider || null,
            code: error.code || null,
            upstreamStatus: error.upstreamStatus || null,
            message: error.message || 'Task failed.',
          },
        })
      }
    } finally {
      clearInterval(heartbeatTimer)
      clearInterval(cancelTimer)
      clearTimeout(timeout)
    }
    return true
  }

  async function start() {
    // Concurrent lanes: every chat is now a durable job, so a single
    // slow generation must never queue-block the next message. Each
    // lane claims with its own lease owner; scoped tools are
    // AsyncLocalStorage-isolated per job.
    const lanes = Math.max(1, Math.min(8, Math.floor(concurrency) || 1))
    await Promise.all(Array.from({ length: lanes }, (_, index) =>
      startLane(lanes === 1 ? workerId : `${workerId}-${index + 1}`)))
  }

  async function startLane(laneId) {
    // A claim failure (e.g. database briefly unreachable) must never
    // kill the worker into a PM2 restart loop: log the real reason,
    // back off exponentially, and keep polling. One poison job fails
    // inside runNext and the loop moves on to the next job.
    let consecutiveFailures = 0
    while (!stopped) {
      try {
        const ran = await runNext(laneId) || await runNextGuest(laneId)
        consecutiveFailures = 0
        if (!ran && !stopped) await delay(pollIntervalMs)
      } catch (error) {
        consecutiveFailures += 1
        const backoffMs = Math.min(pollIntervalMs * 2 ** consecutiveFailures, 30_000)
        log('error', 'job.worker.poll_failed', {
          workerId: laneId,
          consecutiveFailures,
          nextDelayMs: backoffMs,
          error: { name: error.name || 'Error', code: error.code || null, message: error.message || 'Job poll failed.' },
        })
        if (!stopped) await delay(backoffMs)
      }
    }
  }

  function stop() {
    stopped = true
  }

  return { runNext, runNextGuest, start, stop, workerId }
}

function parseJobInput(input) {
  let value = input
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch (cause) {
      throw new Error('Stored job input is invalid JSON.', { cause })
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    typeof value.message !== 'string' || !Array.isArray(value.attachments || [])) {
    throw new Error('Stored chat job input is invalid.')
  }
  return value
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  const error = signal.reason instanceof Error ? signal.reason : new Error('The task was cancelled.')
  if (error.name !== 'AbortError') error.name = 'AbortError'
  throw error
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
