import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { validateStdioServerConfig } from './stdio-config.js'

const MAX_LINE_BYTES = 1024 * 1024
const MAX_STDIO_TIMEOUT_MS = 30_000
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26'])

export async function runStdioMcpRequest({
  serverName,
  command,
  args = [],
  env = {},
  method,
  toolName,
  toolArguments = {},
  timeoutMs = MAX_STDIO_TIMEOUT_MS,
  signal = null,
  spawnImpl = spawn,
} = {}) {
  if (signal?.aborted) throw new Error('Local MCP request was cancelled before it started.')
  const config = validateStdioRequest({ serverName, command, args, env, method, toolName, toolArguments, timeoutMs })
  const executable = resolveStdioCommand({ command: config.command, args: config.args })
  const child = spawnImpl(executable.command, executable.args, {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: getChildEnvironment(config.env),
  })
  return runProcessRequest({ child, config, timeoutMs, signal })
}

export function resolveStdioCommand({
  command,
  args = [],
  platform = process.platform,
  execPath = process.execPath,
  exists = existsSync,
} = {}) {
  if (platform !== 'win32') return { command, args: [...args] }
  const baseName = path.win32.basename(command).toLowerCase()
  if (baseName === 'npx' || baseName === 'npx.cmd') {
    const npxScript = path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js')
    if (!exists(npxScript)) {
      throw new Error('The local Node.js installation does not include npx-cli.js; install Node.js with npm or use a direct executable.')
    }
    return { command: execPath, args: [npxScript, ...args] }
  }
  if (/\.(?:cmd|bat)$/i.test(baseName)) {
    throw new Error('Windows .cmd and .bat MCP commands are blocked because they require a shell; use node or an executable directly.')
  }
  return { command, args: [...args] }
}

function validateStdioRequest({ serverName, command, args, env, method, toolName, toolArguments, timeoutMs }) {
  const server = validateStdioServerConfig({ serverName, command, args, env })
  if (!['tools/list', 'tools/call'].includes(method)) {
    throw new Error('Local MCP runner supports only tools/list and tools/call.')
  }
  if (method === 'tools/call' &&
    (typeof toolName !== 'string' || !toolName || toolName.length > 100 ||
      !toolArguments || typeof toolArguments !== 'object' || Array.isArray(toolArguments))) {
    throw new Error('Local MCP tool call arguments are invalid.')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_STDIO_TIMEOUT_MS) {
    throw new TypeError(`Local MCP timeout must be between 1 and ${MAX_STDIO_TIMEOUT_MS} milliseconds.`)
  }
  return { ...server, method, toolName, toolArguments }
}

async function runProcessRequest({ child, config, timeoutMs, signal }) {
  const pending = new Map()
  let buffer = ''
  let settled = false
  let requestId = 0
  let failure
  const timeout = setTimeout(() => {
    failure = new Error(`Local MCP server "${config.serverName}" timed out after ${timeoutMs} ms.`)
    rejectAll(failure)
    terminate(child)
  }, timeoutMs)
  const abort = () => {
    failure = new Error('Local MCP request was cancelled before it completed.')
    rejectAll(failure)
    terminate(child)
  }
  const rejectAll = (error) => {
    if (settled) return
    settled = true
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  const onData = (chunk) => {
    buffer += chunk.toString('utf8')
    if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
      rejectAll(new Error('Local MCP server exceeded the 1 MiB stdout message limit.'))
      terminate(child)
      return
    }
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '')
      buffer = buffer.slice(newline + 1)
      if (!line.trim()) continue
      let response
      try {
        response = JSON.parse(line)
      } catch {
        rejectAll(new Error('Local MCP server wrote non-JSON data to stdout; send diagnostics to stderr.'))
        terminate(child)
        return
      }
      if (response && response.jsonrpc === '2.0' && response.id !== undefined) {
        pending.get(String(response.id))?.resolve(response)
        pending.delete(String(response.id))
      }
    }
  }
  const onExit = (code, signal) => {
    if (!settled) {
      rejectAll(failure || new Error(
        `Local MCP server "${config.serverName}" exited before replying (code ${code ?? 'none'}, signal ${signal || 'none'}).`,
      ))
    }
  }
  child.stdout.on('data', onData)
  child.on('error', (error) => rejectAll(new Error(
    `Local MCP server "${config.serverName}" could not start: ${sanitize(error.message, config.env)}.`,
  )))
  child.on('exit', onExit)
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()

  const sendRequest = (method, params = {}) => {
    const id = String(++requestId)
    const response = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    const message = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
    child.stdin.write(message, (error) => {
      if (error) pending.get(id)?.reject(new Error(`Local MCP server "${config.serverName}" stdin failed.`))
    })
    return response.then((value) => {
      if (value.error) {
        const code = Number.isInteger(value.error.code) ? ` (${value.error.code})` : ''
        const messageText = typeof value.error.message === 'string'
          ? sanitize(value.error.message, config.env).slice(0, 500)
          : 'server error'
        throw new Error(`Local MCP request ${method} failed${code}: ${messageText}`)
      }
      if (!value.result || typeof value.result !== 'object' || Array.isArray(value.result)) {
        throw new Error(`Local MCP server returned an invalid ${method} result.`)
      }
      return value.result
    })
  }
  const sendNotification = (method) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
  }

  try {
    if (settled) throw failure
    const initialize = await sendRequest('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'Biz Local MCP Runner', version: '1.0.0' },
    })
    if (!SUPPORTED_PROTOCOL_VERSIONS.has(initialize.protocolVersion) ||
      !initialize.capabilities || typeof initialize.capabilities !== 'object' || Array.isArray(initialize.capabilities)) {
      throw new Error(`Local MCP server "${config.serverName}" returned an invalid initialize response.`)
    }
    sendNotification('notifications/initialized')
    const result = config.method === 'tools/list'
      ? await sendRequest('tools/list')
      : await sendRequest('tools/call', { name: config.toolName, arguments: config.toolArguments })
    settled = true
    return result
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    child.stdout.off('data', onData)
    child.off('exit', onExit)
    child.stdin.end()
    await stopProcess(child)
  }
}

function getChildEnvironment(overrides) {
  const env = {}
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (typeof process.env[name] === 'string') env[name] = process.env[name]
  }
  return { ...env, ...overrides }
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  terminate(child)
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 100)),
  ])
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL')
    } catch {
      throw new Error('Local MCP runner could not stop the child process.')
    }
  }
}

function terminate(child) {
  try {
    return child.kill('SIGTERM')
  } catch {
    return false
  }
}

function sanitize(message, env) {
  let safe = String(message || 'The local MCP process failed.')
  for (const value of Object.values(env)) {
    if (value) safe = safe.split(value).join('[REDACTED]')
  }
  return safe
}

