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
import { registerFileTools } from './tools/file-tools.js'
import { registerMotionGraphicsTool } from './tools/motion-graphics.js'
import { registerSkillCreateTool } from './skills/skill-create.js'
import { registerSkillTools } from './skills/tools.js'
import { registerComputerTools } from './computer/tools.js'
import { registerBizBrowserTool } from './tools/biz-browser.js'
import { registerCoderTools } from './tools/coder.js'
import { expireComputerCommands } from './computer/commands.js'
import { registerLinkedInTools } from './linkedin/tools.js'
import { initializeSkills } from './skills/service.js'
import { recoverStaleJobs } from './jobs/service.js'
import { createJobWorker } from './jobs/worker.js'
import { log } from './observability/logger.js'
import { syncAllUsersMcpToolBooks, withUserMcpTools } from './mcp/registry.js'
import { publishDueLinkedInPosts } from './linkedin/scheduler.js'

validateWorkerConfig()
registerWebSearchTool()
registerTimeNowTool()
registerAutomationTool()
registerGmailTools()
registerSheetsTools()
registerCalendarTools()
registerLinkedInTools()
registerFileTools()
registerMotionGraphicsTool()
registerSkillCreateTool()
registerSkillTools()
registerComputerTools()
registerBizBrowserTool()
registerCoderTools()
await initializeSkills()
await pool.query('SELECT 1')
await syncProviderCatalog(providerRegistry)
await syncAgentDefinitions()
await syncToolDefinitions()
await syncAllUsersMcpToolBooks(pool)
log('info', 'job.recovery.completed', await recoverStaleJobs({ database: pool }))
log('info', 'execution.recovery.completed', await recoverStaleExecutions({ database: pool }))
if (!process.env.TAVILY_API_KEY) {
  log('warn', 'tool.web_search.tavily_unconfigured', { message: 'TAVILY_API_KEY is not set; web_search needs a connected Pipedream Brave/Web Search tool or a Tavily key.' })
}

const worker = createJobWorker({
  database: pool,
  registry: providerRegistry,
  withUserContext: ({ userId, database }, operation) => withUserMcpTools(
    { userId, database },
    () => operation(providerRegistry),
  ),
})
let stopping = false
const AUTOMATION_POLL_INTERVAL_MS = 60_000
let scheduledPostsBusy = false
let automationsBusy = false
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
await processComputerCommands()
const scheduledPostsTimer = setInterval(processScheduledPosts, 30_000)
scheduledPostsTimer.unref()
const automationsTimer = setInterval(processAutomations, AUTOMATION_POLL_INTERVAL_MS)
automationsTimer.unref()
const computerCommandsTimer = setInterval(processComputerCommands, 5_000)
computerCommandsTimer.unref()
const shutdown = () => {
  if (stopping) return
  stopping = true
  clearInterval(scheduledPostsTimer)
  clearInterval(automationsTimer)
  clearInterval(computerCommandsTimer)
  worker.stop()
  log('info', 'job.worker.stopping', { workerId: worker.workerId })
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
