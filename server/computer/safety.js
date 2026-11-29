export const COMPUTER_TOOL_IDS = Object.freeze([
  'computer_screenshot',
  'computer_click',
  'computer_type',
  'computer_scroll',
  'computer_open_app',
  'computer_key',
])

export const ALLOWED_APPS = Object.freeze([
  'Notepad',
  'Calculator',
  'Chrome',
  'Edge',
  'Paint',
  'File Explorer',
])

const BLOCKED_APP_NAMES = /\b(?:terminal|powershell|cmd|command prompt|registry|settings)\b/i
const DANGEROUS_LABELS = /\b(?:pay|buy|checkout|delete|format|send money)\b/i
const SECRET_TEXT = /\b(?:password|passphrase|api[_ -]?key|secret|access token|refresh token)\b(?:\s*(?:is|[:=])\s*|\s+)\S+|\bpassword\d+\b|bearer\s+[a-z0-9._~+/-]{8,}/i
const BLOCKED_KEYS = new Set(['ctrl+alt+del', 'alt+f4', 'win+r', 'win+x'])
const SUPPORTED_KEYS = new Set([
  'esc', 'escape', 'tab', 'enter', 'space', 'up', 'down', 'left', 'right',
  'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+a', 'ctrl+s',
  'alt+tab', 'shift+tab',
])

export function validateComputerInput(toolId, input) {
  if (!COMPUTER_TOOL_IDS.includes(toolId) || !input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Computer action input is invalid.'
  }
  if (toolId === 'computer_screenshot') return Object.keys(input).length ? 'Screenshot takes no input.' : null
  if (toolId === 'computer_click') {
    if (!isNormalizedCoordinate(input.x) || !isNormalizedCoordinate(input.y) ||
      !['left', 'right'].includes(input.button || 'left') ||
      (input.target_label !== undefined && (typeof input.target_label !== 'string' || input.target_label.length > 120))) {
      return 'Click requires screen coordinates from 0 to 1000, a left/right button, and an optional short target label.'
    }
    if (input.target_label && DANGEROUS_LABELS.test(input.target_label)) {
      return 'This button is blocked for safety.'
    }
    return null
  }
  if (toolId === 'computer_type') {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500 ||
      (input.press_enter !== undefined && typeof input.press_enter !== 'boolean')) {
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
    if (!ALLOWED_APPS.includes(input.app_name)) return 'Only Notepad, Calculator, Chrome, Edge, Paint, and File Explorer can be opened.'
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
