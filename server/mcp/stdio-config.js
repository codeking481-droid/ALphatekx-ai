const MAX_ENV_ENTRIES = 32
const MAX_ARGUMENTS = 64
const BLOCKED_ENV_NAMES = new Set([
  'COMSPEC',
  'DYLD_INSERT_LIBRARIES',
  'LD_PRELOAD',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
])

export function validateStdioServerConfig({ serverName, command, args = [], env = {} } = {}) {
  if (typeof serverName !== 'string' || !serverName.trim() || serverName.length > 100) {
    throw new Error('Local MCP server name is invalid.')
  }
  if (typeof command !== 'string' || !command.trim() || command.length > 1024 || /[\0\r\n]/.test(command)) {
    throw new Error('Local MCP command is invalid.')
  }
  if (!Array.isArray(args) || args.length > MAX_ARGUMENTS ||
    args.some((argument) => typeof argument !== 'string' || argument.length > 4096 || /[\0\r\n]/.test(argument))) {
    throw new Error('Local MCP command arguments are invalid.')
  }
  if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > MAX_ENV_ENTRIES) {
    throw new Error('Local MCP environment must be an object with at most 32 entries.')
  }
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || BLOCKED_ENV_NAMES.has(name.toUpperCase()) ||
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
