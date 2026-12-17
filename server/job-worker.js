import { validateWorkerConfig } from './config.js'
import { pool } from './db/pool.js'
import { providerRegistry } from './providers/registry.js'
import { syncAgentDefinitions, syncProviderCatalog } from './providers/sync.js'
import { recoverStaleExecutions } from './tools/executor.js'
import { syncToolDefinitions } from './tools/sync.js'
import { registerWebSearchTool } from './tools/web-search.js'
import { registerTimeNowTool } from './tools/time-now.js'
import { executeAutomationStep, registerAutomationTool } from './automations/service.js'
import { registerGmailTools } from './tools/gmail.js'
import { registerSheetsTools } from './tools/sheets.js'
import { registerCalendarTools } from './tools/calendar.js'
import { processDueAutomations } from './automations/service.js'
import { registerWorkflowTool, processDueWorkflows, processQueuedWorkflowRuns, recoverWorkflowRuns } from './workflows/service.js'
import { registerFileTools } from './tools/file-tools.js'
import { registerMotionGraphicsTool } from './tools/motion-graphics.js'
import { registerMorningBriefTool } from './briefing/service.js'
import { registerProactivityTool } from './proactivity/service.js'
import { flushNotificationDigest } from './notifications/dispatch.js'
import { registerMusicTool } from './music/service.js'
import { registerSkillCreateTool } from './skills/skill-create.js'
import { registerSkillTools } from './skills/tools.js'
import { registerComputerTools } from './computer/tools.js'
import { registerBizBrowserTool } from './tools/biz-browser.js'
import { registerCoderTools } from './tools/coder.js'
import { expireComputerCommands } from './computer/commands.js'
import { registerLinkedInTools } from './linkedin/tools.js'
import { initializeSkills } from './skills/service.js'
import { recoverStaleJobs } from './jobs/service.js'
import { recoverStaleGuestJobs } from './guest/jobs.js'
import { createJobWorker } from './jobs/worker.js'
import { log } from './observability/logger.js'
import { installProcessGuards, retryWithBackoff } from './observability/process-guards.js'
import { syncAllUsersMcpToolBooks, withUserMcpTools } from './mcp/registry.js'
import { publishDueLinkedInPosts } from './linkedin/scheduler.js'
import { withUserProviderRegistry } from './settings/byok.js'

validateWorkerConfig()
installProcessGuards({ name: 'job-worker' })
registerWebSearchTool()
registerTimeNowTool()
registerAutomationTool()
registerWorkflowTool()
registerGmailTools()
registerSheetsTools()
registerCalendarTools()
registerLinkedInTools()
registerFileTools()
registerMotionGraphicsTool()
registerMorningBriefTool()
registerProactivityTool()
registerMusicTool()
registerSkillCreateTool()
registerSkillTools()
registerComputerTools()
registerBizBrowserTool()
registerCoderTools()
await initializeSkills()
// Boot must survive a briefly-unavailable database instead of
// crash-looping under PM2: retry with capped backoff, logging why.
await retryWithBackoff(async () => {
  await pool.query('SELECT 1')
  await syncProviderCatalog(providerRegistry)
  await syncAgentDefinitions()
  await syncToolDefinitions()
  await syncAllUsersMcpToolBooks(pool)
  log('info', 'job.recovery.completed', await recoverStaleJobs({ database: pool }))
  log('info', 'guest.job.recovery.completed', await recoverStaleGuestJobs({ database: pool }))
  log('info', 'execution.recovery.completed', await recoverStaleExecutions({ database: pool }))
}, { name: 'job-worker.boot' })
if (!process.env.TAVILY_API_KEY) {
  log('warn', 'tool.web_search.tavily_unconfigured', { message: 'TAVILY_API_KEY is not set; web_search needs a connected Pipedream Brave/Web Search tool or a Tavily key.' })
}

const worker = createJobWorker({
  database: pool,
  registry: providerRegistry,
  withUserContext: ({ userId, database }, operation) => withUserMcpTools(
    { userId, database },
    () => withUserProviderRegistry(
      { userId, database, registry: providerRegistry },
      operation,
    ),
  ),
})
let stopping = false
const AUTOMATION_POLL_INTERVAL_MS = 60_000
let scheduledPostsBusy = false
let automationsBusy = false
let workflowsBusy = false
let computerCommandsBusy = false
const processComputerCommands = async () => {
  if (computerCommandsBusy || stopping) return
  computerCommandsBusy = true
  try {
    const expired = await expireComputerCommands({ database: pool })
    if (expired) log('warn', 'computer.commands.expired', { count: expired })
  } catch (error) {
    log('error', 'computer.commands.expiration_failed', { error: { name: error.name, message: error.message } })
  } finally {
    computerCommandsBusy = false
  }
}
const processAutomations = async () => {
  if (automationsBusy || stopping) return
  automationsBusy = true
  try {
    const result = await processDueAutomations({
      database: pool,
      runStep: ({ automation, ...stepContext }) => withUserMcpTools(
        { userId: automation.user_id, database: pool },
        () => executeAutomationStep({ ...stepContext, automation, database: pool }),
      ),
    })
    if (result.length) log('info', 'automations.processed', { count: result.length, success: result.filter((item) => item.status === 'success').length })
  } catch (error) {
    log('error', 'automations.failed', { message: error.message })
  } finally {
    automationsBusy = false
  }
}

const processWorkflows = async () => {
  if (workflowsBusy || stopping) return
  workflowsBusy = true
  try {
    const wrapUser = (userId, operation) => withUserMcpTools({ userId, database: pool }, operation)
    const queued = await processQueuedWorkflowRuns({ database: pool, wrapUser })
    const due = await processDueWorkflows({ database: pool, wrapUser })
    const recovered = await recoverWorkflowRuns({ database: pool, wrapUser })
    if (queued.length || due.length || recovered.length) {
      log('info', 'workflows.processed', { queued: queued.length, due: due.length, recovered: recovered.length })
    }
  } catch (error) {
    log('error', 'workflows.failed', { message: error.message })
  } finally {
    workflowsBusy = false
  }
}

const processScheduledPosts = async () => {
  if (scheduledPostsBusy || stopping) return
  scheduledPostsBusy = true
  try {
    const result = await publishDueLinkedInPosts({ database: pool })
    if (result.published || result.failed) log('info', 'linkedin.scheduled_posts.processed', result)
  } catch (error) {
    log('error', 'linkedin.scheduled_posts.failed', { error: { name: error.name, message: error.message } })
  } finally {
    scheduledPostsBusy = false
  }
}
await processScheduledPosts()
await processAutomations()
await processWorkflows()
await processComputerCommands()
let staleRecoveryBusy = false
const processStaleRecovery = async () => {
  if (staleRecoveryBusy || stopping) return
  staleRecoveryBusy = true
  try {
    const recovered = await recoverStaleJobs({ database: pool })
    if (recovered.cancelled || recovered.requeued || recovered.failed) {
      log('info', 'job.recovery.completed', recovered)
    }
    const guestRecovered = await recoverStaleGuestJobs({ database: pool })
    if (guestRecovered.requeued || guestRecovered.failed) {
      log('info', 'guest.job.recovery.completed', guestRecovered)
    }
    const executionsRecovered = await recoverStaleExecutions({ database: pool })
    if (executionsRecovered.uncertainTools || executionsRecovered.interruptedAgents || executionsRecovered.uncertainAgents) {
      log('info', 'execution.recovery.completed', executionsRecovered)
    }
  } catch (error) {
    log('error', 'job.recovery.failed', { error: { name: error.name, message: error.message } })
  } finally {
    staleRecoveryBusy = false
  }
}
let digestFlushBusy = false
const processDigestFlush = async () => {
  if (digestFlushBusy || stopping) return
  digestFlushBusy = true
  try {
    // Batched routine notifications: one summary push, budget-checked,
    // after a 10-minute coalescing window (exam 47).
    const result = await flushNotificationDigest({ database: pool })
    if (result.flushed) log('info', 'notifications.digest_flushed', result)
  } catch (error) {
    log('error', 'notifications.digest_flush_failed', { message: error.message })
  } finally {
    digestFlushBusy = false
  }
}
const digestFlushTimer = setInterval(processDigestFlush, 60_000)
digestFlushTimer.unref()
const staleRecoveryTimer = setInterval(processStaleRecovery, 60_000)
staleRecoveryTimer.unref()
const scheduledPostsTimer = setInterval(processScheduledPosts, 30_000)
scheduledPostsTimer.unref()
const automationsTimer = setInterval(processAutomations, AUTOMATION_POLL_INTERVAL_MS)
automationsTimer.unref()
const workflowsTimer = setInterval(processWorkflows, AUTOMATION_POLL_INTERVAL_MS)
workflowsTimer.unref()
const computerCommandsTimer = setInterval(processComputerCommands, 5_000)
computerCommandsTimer.unref()
const SHUTDOWN_GRACE_MS = Number(process.env.WORKER_SHUTDOWN_GRACE_MS || 25_000)
const shutdown = () => {
  if (stopping) return
  stopping = true
  clearInterval(scheduledPostsTimer)
  clearInterval(automationsTimer)
  clearInterval(workflowsTimer)
  clearInterval(computerCommandsTimer)
  clearInterval(staleRecoveryTimer)
  clearInterval(digestFlushTimer)
  // Stop claiming new jobs; the in-flight job gets a grace window to
  // finish. If it cannot, we exit anyway and its lease expires, so
  // stale-job recovery requeues it for the next worker (resume, not
  // fail). Keep PM2 kill_timeout above this grace window.
  worker.stop()
  log('info', 'job.worker.stopping', { workerId: worker.workerId, graceMs: SHUTDOWN_GRACE_MS })
  setTimeout(() => {
    log('warn', 'job.worker.shutdown_grace_expired', { workerId: worker.workerId })
    process.exit(0)
  }, SHUTDOWN_GRACE_MS).unref()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

log('info', 'job.worker.started', { workerId: worker.workerId })
try {
  await worker.start()
} catch (error) {
  log('error', 'job.worker.failed', { error: { name: error.name, message: error.message } })
  process.exitCode = 1
} finally {
  await pool.end()
}
