export const COMPUTER_TOOL_IDS = Object.freeze([
  'computer_screenshot',
  'computer_click',
  'computer_type',
  'computer_scroll',
  'computer_open_app',
  'computer_open_file',
  'computer_open_url',
  'computer_key',
  'computer_list_windows',
])

export const ALLOWED_APPS = Object.freeze([
  'Notepad',
  'Calculator',
  'Chrome',
  'Edge',
  'Paint',
  'File Explorer',
  'VS Code',
])

const BLOCKED_APP_NAMES = /\b(?:terminal|powershell|cmd|command prompt|registry|settings)\b/i
const DANGEROUS_LABELS = /\b(?:pay|buy|checkout|delete|format|send money)\b/i
const SECRET_TEXT = /\b(?:password|passphrase|api[_ -]?key|secret|access token|refresh token)\b(?:\s*(?:is|[:=])\s*|\s+)\S+|\bpassword\d+\b|bearer\s+[a-z0-9._~+/-]{8,}/i
const BLOCKED_KEYS = new Set(['ctrl+alt+del', 'alt+f4', 'win+r', 'win+x'])
const SUPPORTED_KEYS = new Set([
  'esc', 'escape', 'tab', 'enter', 'space', 'up', 'down', 'left', 'right',
  'ctrl+c', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+a', 'ctrl+s',
  'alt+tab', 'shift+tab',
])

export function validateComputerInput(toolId, input) {
  if (!COMPUTER_TOOL_IDS.includes(toolId) || !input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Computer action input is invalid.'
  }
  if (toolId === 'computer_screenshot' || toolId === 'computer_list_windows') {
    return Object.keys(input).length ? 'This computer action takes no input.' : null
  }
  if (toolId === 'computer_click') {
    const hasCoordinates = input.x !== undefined || input.y !== undefined
    const hasLabel = typeof input.target_label === 'string' && Boolean(input.target_label.trim())
    if ((hasCoordinates && (!isNormalizedCoordinate(input.x) || !isNormalizedCoordinate(input.y))) ||
      (!hasCoordinates && !hasLabel) ||
      !['left', 'right'].includes(input.button || 'left') ||
      (input.target_label !== undefined && (typeof input.target_label !== 'string' || input.target_label.length > 120))) {
      return 'Click requires normalized screen coordinates or a visible target label, a left/right button, and an optional short target label.'
    }
    if (input.target_label && DANGEROUS_LABELS.test(input.target_label)) {
      return 'This button is blocked for safety.'
    }
    return null
  }
  if (toolId === 'computer_type') {
    if (input.press_enter !== undefined) return 'Typing and pressing Enter are separate approved actions.'
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500) {
      return 'Type requires non-empty text of at most 500 characters.'
    }
    if (SECRET_TEXT.test(input.text)) return 'Never type passwords or secrets. Type sensitive information yourself.'
    return null
  }
  if (toolId === 'computer_scroll') {
    if (!isNormalizedCoordinate(input.x) || !isNormalizedCoordinate(input.y) ||
      !['up', 'down'].includes(input.direction) ||
      !Number.isInteger(input.amount) || input.amount < 1 || input.amount > 10) {
      return 'Scroll requires screen coordinates from 0 to 1000, direction up/down, and amount from 1 to 10.'
    }
    return null
  }
  if (toolId === 'computer_open_app') {
    if (typeof input.app_name !== 'string' || BLOCKED_APP_NAMES.test(input.app_name)) {
      return 'This app is blocked for safety.'
    }
    if (!ALLOWED_APPS.includes(input.app_name)) return 'Only allowlisted GUI apps can be opened.'
    return null
  }
  if (toolId === 'computer_open_file') {
    if (typeof input.path !== 'string' || !input.path.trim() || input.path.length > 1024 ||
      input.path.includes('\0') || /^[\\/]/.test(input.path) ||
      /^[a-z]:/i.test(input.path) || input.path.split(/[\\/]+/).some((part) => part === '..' || part === '.')) {
      return 'Open file requires a safe relative path inside the configured local workspace.'
    }
    return null
  }
  if (toolId === 'computer_open_url') {
    if (typeof input.url !== 'string' || input.url.length > 2000) return 'Open URL requires a valid HTTP(S) URL.'
    try {
      const url = new URL(input.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        return 'Only credential-free HTTP(S) URLs can be opened.'
      }
    } catch {
      return 'Open URL requires a valid HTTP(S) URL.'
    }
    return null
  }
  if (typeof input.keys !== 'string' || input.keys.length > 32) return 'Key combination is invalid.'
  const keys = normalizeKeyCombo(input.keys)
  if (BLOCKED_KEYS.has(keys)) return 'This key combination is blocked for safety.'
  if (!SUPPORTED_KEYS.has(keys)) return 'This key combination is not allowed.'
  return null
}

export function normalizeKeyCombo(value) {
  return value.trim().toLowerCase().replace(/\s+/g, '').replace(/control/g, 'ctrl').replace(/escape/g, 'esc')
}

export function isDangerousComputerLabel(label) {
  return typeof label === 'string' && DANGEROUS_LABELS.test(label)
}

export function isSecretText(value) {
  return typeof value === 'string' && SECRET_TEXT.test(value)
}

export function isNormalizedCoordinate(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1000
}
