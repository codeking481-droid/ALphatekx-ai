import { hostname, homedir } from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectMcpRunner } from './runner-client.js'

const CONFIG_FILE = path.join(homedir(), '.alphatekx', 'mcp-runner.json')

export async function startMcpRunner({
  args = process.argv.slice(2),
  env = process.env,
  fetchImpl = fetch,
  WebSocketClass,
  logger = console,
  configFile = CONFIG_FILE,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const options = parseRunnerArgs(args)
  let credentials
  if (options.pairCode) {
    const apiUrl = normalizeApiUrl(options.apiUrl || env.BIZ_API_URL || env.VITE_API_URL)
    if (!apiUrl) throw new Error('Provide --api-url or set BIZ_API_URL before pairing the local MCP runner.')
    credentials = await claimRunnerPairing({
      apiUrl,
      code: options.pairCode,
      fetchImpl,
    })
    await saveRunnerCredentials(configFile, credentials)
    logger.log(`MCP runner paired with Biz for ${credentials.runnerName}.`)
  } else {
    credentials = await loadRunnerCredentials(configFile)
    if (options.apiUrl) credentials.apiUrl = normalizeApiUrl(options.apiUrl)
  }

  let stopped = false
  let activeConnection = null
  const stop = () => {
    stopped = true
    activeConnection?.close()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    while (!stopped) {
      try {
        const connection = await connectMcpRunner({
          url: createRunnerSocketUrl(credentials.apiUrl, credentials.pairingId),
          pairingId: credentials.pairingId,
          token: credentials.token,
          ...(WebSocketClass ? { WebSocketClass } : {}),
          logger,
        })
        activeConnection = connection
        logger.log('MCP runner connected to Biz. Local servers run only on this laptop.')
        await connection.waitUntilClosed()
        activeConnection = null
        if (!stopped) logger.error('MCP runner disconnected. Reconnecting shortly.')
      } catch (error) {
        if (!stopped) logger.error(error.message || 'MCP runner connection failed.')
      }
      if (!stopped) await sleep(5000)
    }
  } finally {
    activeConnection?.close()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

export async function claimRunnerPairing({ apiUrl, code, fetchImpl = fetch }) {
  if (typeof code !== 'string' || !/^\d{8}$/.test(code)) {
    throw new Error('MCP runner pairing code must contain eight digits.')
  }
  const response = await fetchImpl(`${apiUrl}/api/mcp/runner/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, runner_name: hostname() || 'Laptop' }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `MCP runner pairing failed (HTTP ${response.status}).`)
  const credentials = {
    apiUrl,
    pairingId: data.pairingId,
    token: data.token,
    runnerName: data.runnerName || hostname() || 'Laptop',
  }
  validateRunnerCredentials(credentials)
  return credentials
}

export async function saveRunnerCredentials(file, credentials) {
  validateRunnerCredentials(credentials)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, `${JSON.stringify(credentials)}\n`, { mode: 0o600 })
}

export async function loadRunnerCredentials(file) {
  let credentials
  try {
    credentials = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('This laptop is not paired. Start the command shown in Biz Connections with --pair-code.')
    }
    if (error instanceof SyntaxError) throw new Error('The saved MCP runner pairing file is invalid.')
    throw error
  }
  validateRunnerCredentials(credentials)
  return credentials
}

export function normalizeApiUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('MCP runner API URL must be a valid HTTP or HTTPS origin.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.search || url.hash || url.pathname !== '/' && url.pathname !== '') {
    throw new Error('MCP runner API URL must be an HTTP or HTTPS origin without credentials or a path.')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const isLoopback = hostname === 'localhost' || hostname === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  if (url.protocol === 'http:' && !isLoopback) {
    throw new Error('Use HTTPS for the MCP runner API except for a localhost development server.')
  }
  return url.origin
}

export function createRunnerSocketUrl(apiUrl, pairingId) {
  const api = new URL(normalizeApiUrl(apiUrl))
  api.protocol = api.protocol === 'https:' ? 'wss:' : 'ws:'
  api.pathname = `/api/mcp/runner/${encodeURIComponent(pairingId)}`
  return api.toString()
}

function parseRunnerArgs(args) {
  const options = {}
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--pair-code') options.pairCode = args[++index]
    else if (args[index] === '--api-url') options.apiUrl = args[++index]
    else if (args[index] === '--help' || args[index] === '-h') {
      throw new Error('Usage: npm run mcp:runner -- [--pair-code 12345678] [--api-url https://api.example.com]')
    } else {
      throw new Error(`Unknown MCP runner option: ${args[index]}`)
    }
  }
  return options
}

function validateRunnerCredentials(credentials) {
  if (!credentials || typeof credentials !== 'object' ||
    typeof credentials.pairingId !== 'string' || !/^[a-f0-9-]{36}$/i.test(credentials.pairingId) ||
    typeof credentials.token !== 'string' || credentials.token.length < 32 || credentials.token.length > 200 ||
    typeof credentials.runnerName !== 'string' || !normalizeApiUrl(credentials.apiUrl)) {
    throw new Error('The saved MCP runner pairing file has invalid credentials.')
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startMcpRunner().catch((error) => {
    console.error(error.message || 'MCP runner failed.')
    process.exitCode = 1
  })
}
