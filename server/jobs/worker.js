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

const LEASE_MS = 30_000
const HEARTBEAT_MS = 5_000
const MAX_JOB_DURATION_MS = 15 * 60_000

export function createJobWorker({
  database,
  registry,
  workerId = randomUUID(),
  pollIntervalMs = 1_000,
  leaseMs = LEASE_MS,
  heartbeatMs = HEARTBEAT_MS,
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
}) {
  let stopped = false

  async function runNext() {
    const job = await claim({ workerId, leaseMs, database })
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
    const update = (progress) => {
      if (progress?.stage === 'biz_browser') {
        const streamId = progress.streamId || progress.stream_id
        if (streamId) {
          log('info', 'job.biz_browser_stream.progress', {
            jobId: job.id,
            workerId,
            streamId,
            streamUrl: progress.streamUrl || progress.stream_url || null,
            liveFrameUrl: progress.liveFrameUrl || progress.live_frame_url || null,
          })
        }
      }
      return updateProgress({ jobId: job.id, workerId, progress, database })
    }
    const heartbeatTimer = setInterval(async () => {
      if (heartbeatBusy) return
      heartbeatBusy = true
      try {
        const lease = await heartbeat({ jobId: job.id, workerId, leaseMs, database })
        if (!lease) {
          leaseLost = true
          controller.abort(new Error('The worker lease was lost.'))
        } else if (lease.cancelRequested) {
          cancelRequested = true
          controller.abort(Object.assign(new Error('Task cancelled by the user.'), { name: 'AbortError' }))
        }
      } catch (error) {
        leaseLost = true
        log('error', 'job.heartbeat.failed', { jobId: job.id, workerId, error: { name: error.name, message: error.message } })
        controller.abort(error)
      } finally {
        heartbeatBusy = false
      }
    }, heartbeatMs)
    const timeout = setTimeout(() => {
      controller.abort(Object.assign(new Error('The task exceeded the 15 minute worker limit.'), {
        name: 'AbortError',
        code: 'JOB_TIMEOUT',
      }))
    }, maxJobDurationMs)

    try {
      const currentLease = await heartbeat({ jobId: job.id, workerId, leaseMs, database })
      if (!currentLease) {
        leaseLost = true
        throw new Error('The worker lease was lost before execution started.')
      }
      if (currentLease.cancelRequested) {
        cancelRequested = true
        throw Object.assign(new Error('Task cancelled by the user.'), { name: 'AbortError' })
      }
      const input = parseJobInput(job.input)
      await withUserContext({ userId: job.user_id, database }, async (userRegistry) => {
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
            workerId,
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
            workerId,
            onProgress: update,
          })
        }
      })
      await notifyTerminalState()
    } catch (error) {
      if (!cancelRequested && !leaseLost) {
        try {
          const currentLease = await heartbeat({ jobId: job.id, workerId, leaseMs, database })
          if (!currentLease) leaseLost = true
          else if (currentLease.cancelRequested) cancelRequested = true
        } catch (heartbeatError) {
          leaseLost = true
          log('error', 'job.heartbeat.failed', {
            jobId: job.id,
            workerId,
            error: { name: heartbeatError.name, message: heartbeatError.message },
          })
        }
      }
      if (cancelRequested) {
        await cancel({ jobId: job.id, workerId, database })
        await notifyTerminalState()
      } else if (!leaseLost) {
        await fail({ jobId: job.id, workerId, error, database })
        await notifyTerminalState()
        log('error', 'job.execution.failed', {
          jobId: job.id,
          workerId,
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
      clearTimeout(timeout)
    }
    return true
  }

  async function start() {
    while (!stopped) {
      if (!await runNext()) await delay(pollIntervalMs)
    }
  }

  function stop() {
    stopped = true
  }

  return { runNext, start, stop, workerId }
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
