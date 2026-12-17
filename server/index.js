import { validateConfig, config } from './config.js'
import { createServer } from 'node:http'
import { fromNodeHeaders } from 'better-auth/node'
import { auth } from './auth/auth.js'
import { attachBizBrowserStreamServer } from './computer/biz-browser-stream.js'
import { attachMcpRunnerGateway } from './mcp/runner-gateway.js'
import { installProcessGuards } from './observability/process-guards.js'

validateConfig()
installProcessGuards({ name: 'api' })
const [
  { default: app },
  { pool },
  { providerRegistry },
  { syncAgentDefinitions, syncProviderCatalog },
  { syncToolDefinitions },
  { migrate },
  { runApiStartup },
  { initializeSkills },
  { log },
] = await Promise.all([
  import('./http/app.js'),
  import('./db/pool.js'),
  import('./providers/registry.js'),
  import('./providers/sync.js'),
  import('./tools/sync.js'),
  import('./db/migrate.js'),
  import('./api-startup.js'),
  import('./skills/service.js'),
  import('./observability/logger.js'),
])
try {
  const { syncAllUsersMcpToolBooks } = await import('./mcp/registry.js')
  const { hashGuestToken, isValidGuestToken } = await import('./guest/jobs.js')
  const server = createServer(app)
  const bizBrowserStreamServer = attachBizBrowserStreamServer(server, {
    secret: config.authSecret,
    allowedOrigins: config.trustedOrigins,
    authorizeViewer: async (request, jobId) => {
      const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
      const userId = session?.user?.id
      if (userId) {
        const ownership = await pool.query(
          'SELECT 1 FROM jobs WHERE id = $1 AND user_id = $2',
          [jobId, userId],
        )
        if (ownership.rowCount) return userId
      }
      // Guest live view: token arrives in a path-scoped cookie, never
      // the URL; only the guest job's token holder may watch/control.
      const cookie = String(request.headers.cookie || '')
      const guestToken = /(?:^|;\s*)biz_guest_token=([^;]+)/.exec(cookie)?.[1]
      const decoded = guestToken ? decodeURIComponent(guestToken) : ''
      if (!isValidGuestToken(decoded)) return null
      const ownership = await pool.query(
        'SELECT 1 FROM guest_jobs WHERE id = $1 AND token_hash = $2 AND expires_at > now()',
        [jobId, hashGuestToken(decoded)],
      )
      return ownership.rowCount ? `guest-job:${jobId}` : null
    },
  })
  const mcpRunnerGateway = attachMcpRunnerGateway(server)
  app.set('bizBrowserStreamServer', bizBrowserStreamServer)
  app.set('mcpRunnerGateway', mcpRunnerGateway)
  await runApiStartup({
    database: pool,
    migrate,
    initializeSkills,
    syncProviderCatalog,
    providerRegistry,
    syncAgentDefinitions,
    syncToolDefinitions,
    syncMcpToolBooks: syncAllUsersMcpToolBooks,
    startServer: () => server.listen(config.port, config.host, () => {
      log('info', 'api.started', { host: config.host, port: config.port, nodeEnv: config.nodeEnv })
    }),
    log,
  })
  let shuttingDown = false
  const shutdown = (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    log('info', 'api.stopping', { signal })
    // Stop accepting connections, drain in-flight requests, then
    // close the pool. Force-exit after the grace window so PM2 does
    // not have to SIGKILL a hung process.
    const force = setTimeout(() => process.exit(0), 15_000)
    force.unref()
    server.close(async () => {
      clearTimeout(force)
      await pool.end().catch(() => {})
      process.exit(0)
    })
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
} catch (error) {
  log('error', 'api.startup.failed', {
    error: { name: error.name || 'Error', message: error.message || 'Database bootstrap failed.' },
  })
  await pool.end()
  process.exitCode = 1
}
