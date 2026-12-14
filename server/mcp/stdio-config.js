const MAX_ENV_ENTRIES = 32
const MAX_ARGUMENTS = 64
const BLOCKED_ENV_NAMES = new Set([
  'BASH_ENV',
  'COMSPEC',
  'ENV',
  'JAVA_TOOL_OPTIONS',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PATH',
  'PATHEXT',
  'PERL5OPT',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'RUBYOPT',
  'SHELLOPTS',
  'SYSTEMROOT',
  'WINDIR',
  '_JAVA_OPTIONS',
])
const BLOCKED_ENV_PREFIXES = ['DYLD_', 'LD_']

// Local stdio MCP servers may only be launched through a known language or
// package runner. Arbitrary executables (shells, curl, rm, custom binaries)
// are rejected at config-import time on the cloud and again on the paired
// laptop runner before spawn, so a pasted/imported MCP config can never turn
// into arbitrary command execution on the user's machine.
export const ALLOWED_STDIO_COMMANDS = Object.freeze([
  'bun',
  'bunx',
  'deno',
  'docker',
  'node',
  'npx',
  'python',
  'python3',
  'uv',
  'uvx',
])

// Flags that turn an allowed runner into inline-code or shell execution.
const BLOCKED_ARGUMENTS = {
  bun: [/^-e$/, /^--eval(?:=|$)/, /^-p$/, /^--print(?:=|$)/],
  bunx: [/^-e$/, /^--eval(?:=|$)/, /^-p$/, /^--print(?:=|$)/],
  deno: [/^eval$/, /^repl$/],
  docker: [
    /^--privileged(?:=|$)/,
    /^--cap-add(?:=|$)/,
    /^--device(?:=|$)/,
    /^--pid(?:=|$)/,
    /^--security-opt(?:=|$)/,
    /^--network(?:=host$|$)/,
    /^--net(?:=host$|$)/,
    /^--ipc(?:=|$)/,
    /^--uts(?:=|$)/,
    /^--cgroupns(?:=|$)/,
    /^--runtime(?:=|$)/,
  ],
  node: [
    /^-e$/,
    /^--eval(?:=|$)/,
    /^-p$/,
    /^--print(?:=|$)/,
    /^-r$/,
    /^--require(?:=|$)/,
    /^--import(?:=|$)/,
    /^--loader(?:=|$)/,
    /^--experimental-loader(?:=|$)/,
    /^--inspect(?:-brk|-port)?(?:=|$)/,
    /^--env-file(?:=|$)/,
  ],
  npx: [/^-c$/, /^--call(?:=|$)/, /^--shell(?:=|$)/],
  python: [/^-c$/, /^--command(?:=|$)/],
  python3: [/^-c$/, /^--command(?:=|$)/],
  uv: [],
  uvx: [],
}

export function stdioCommandBaseName(command) {
  if (typeof command !== 'string') return ''
  const base = command.trim().split(/[\\/]/).filter(Boolean).pop() || ''
  return base.toLowerCase().replace(/\.(?:exe|com)$/i, '')
}

export function validateStdioServerConfig({ serverName, command, args = [], env = {} } = {}) {
  if (typeof serverName !== 'string' || !serverName.trim() || serverName.length > 100) {
    throw new Error('Local MCP server name is invalid.')
  }
  if (typeof command !== 'string' || !command.trim() || command.length > 1024 ||
    /[\0\r\n;&|`$<>(){}[\]!*?'"~#]/.test(command)) {
    throw new Error('Local MCP command is invalid.')
  }
  const baseName = stdioCommandBaseName(command)
  // npx.cmd is resolved to node + npx-cli.js by the Windows runner; every
  // other batch/script launcher needs a shell and stays blocked.
  const runnerName = baseName === 'npx.cmd' ? 'npx' : baseName
  if (!ALLOWED_STDIO_COMMANDS.includes(runnerName)) {
    throw new Error(
      `Local MCP command "${baseName || command}" is not allowed. Use one of: ${ALLOWED_STDIO_COMMANDS.join(', ')}.`,
    )
  }
  if (!Array.isArray(args) || args.length > MAX_ARGUMENTS ||
    args.some((argument) => typeof argument !== 'string' || argument.length > 4096 || /[\0\r\n]/.test(argument))) {
    throw new Error('Local MCP command arguments are invalid.')
  }
  const blockedPatterns = BLOCKED_ARGUMENTS[runnerName] || []
  for (const argument of args) {
    if (/\$\(|`/.test(argument) || blockedPatterns.some((pattern) => pattern.test(argument))) {
      throw new Error(`Local MCP command argument "${argument.slice(0, 64)}" is blocked for ${runnerName}.`)
    }
  }
  if (runnerName === 'docker' && args[0] !== 'run') {
    throw new Error('Local MCP docker servers must use "docker run".')
  }
  if (runnerName === 'deno' && args[0] !== 'run') {
    throw new Error('Local MCP deno servers must use "deno run".')
  }
  if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > MAX_ENV_ENTRIES) {
    throw new Error('Local MCP environment must be an object with at most 32 entries.')
  }
  for (const [name, value] of Object.entries(env)) {
    const upperName = name.toUpperCase()
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || BLOCKED_ENV_NAMES.has(upperName) ||
      BLOCKED_ENV_PREFIXES.some((prefix) => upperName.startsWith(prefix)) ||
      typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value)) {
      throw new Error(`Local MCP environment variable "${name}" is invalid or blocked.`)
    }
  }
  return {
    serverName: serverName.trim(),
    command,
    args: [...args],
    env: { ...env },
  }
}
