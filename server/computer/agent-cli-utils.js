export const DEFAULT_BIZ_API_URL = 'https://alphatekx-ai.pages.dev'
export const HEADLESS_AGENT_ERROR =
  'Computer agent needs a real desktop (Windows/Mac). Do NOT run on Oracle server - run on your laptop.'

export function parseAgentCliArgs(args) {
  const parsed = { code: null, apiUrl: null }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--code') parsed.code = args[++index] || ''
    else if (argument === '--api-url') parsed.apiUrl = args[++index] || ''
    else throw new Error(`Unknown computer-agent option: ${argument}`)
  }
  if (parsed.code && !/^\d{6}$/.test(parsed.code)) {
    throw new Error('Pairing code must contain six digits.')
  }
  if (parsed.apiUrl !== null && !parsed.apiUrl) throw new Error('--api-url requires a URL.')
  return parsed
}

export function resolveBizApiUrl({ apiUrl, env = process.env } = {}) {
  const configured = apiUrl || env.BIZ_API_URL || env.VITE_API_URL || env.BIZ_COMPUTER_API_URL ||
    DEFAULT_BIZ_API_URL
  let parsed
  try {
    parsed = new URL(configured)
  } catch {
    throw new Error('The Biz API URL must be a valid HTTP(S) URL.')
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
    parsed.search || parsed.hash || !['', '/', '/api'].includes(parsed.pathname.replace(/\/+$/, '') || '/')) {
    throw new Error('The Biz API URL must be an HTTP(S) origin, optionally ending in /api, without credentials or query parameters.')
  }
  return parsed.origin
}

export function isSupportedDesktop(platform = process.platform, env = process.env) {
  if (platform === 'win32') return true
  if (platform === 'darwin') {
    return !env.SSH_CONNECTION || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY)
  }
  return false
}

export function cannotReachBizApiMessage(apiUrl, cause) {
  const detail = cause?.message ? ` (${cause.message})` : ''
  return `Cannot reach Biz API at ${apiUrl}. Check internet / API URL.${detail}`
}

