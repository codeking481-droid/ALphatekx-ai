import { executeComputerTool } from './commands.js'
import { validateComputerInput } from './safety.js'
import { registerTool } from '../tools/registry.js'

const EMPTY_SCHEMA = { type: 'object', properties: {}, additionalProperties: false }
const COORDINATE_SCHEMA = { type: 'integer', minimum: 0, maximum: 1000 }

export function registerComputerTools() {
  const disposers = []
  disposers.push(registerTool({
    id: 'computer_screenshot',
    name: 'Computer Screenshot',
    description: 'Capture the current Windows desktop through the paired local Biz agent; read-only, no approval required.',
    inputSchema: EMPTY_SCHEMA,
    validate: (input) => validateComputerInput('computer_screenshot', input) === null,
    permissions: ['tool:read'],
    requiresApproval: false,
    readOnly: true,
    retrySafe: true,
    timeoutMs: 10000,
    verifyResult: (result) => validScreenshotResult(result),
    execute: ({ userId, input, signal, executionId, database }) => {
      if (signal?.aborted) throw signal.reason || new Error('Computer screenshot was cancelled.')
      return executeComputerTool({ userId, toolId: 'computer_screenshot', input, executionId, database })
    },
    auditDetails: () => ({ screenshot_requested: true }),
  }))
  disposers.push(registerTool({
    id: 'computer_click',
    name: 'Computer Click',
    description: 'Click exactly once at a normalized screen coordinate after approval in Biz Approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        x: COORDINATE_SCHEMA,
        y: COORDINATE_SCHEMA,
        button: { type: 'string', enum: ['left', 'right'], default: 'left' },
        target_label: { type: 'string', maxLength: 120 },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
    validate: (input) => validateComputerInput('computer_click', input) === null,
    validationMessage: (input) => validateComputerInput('computer_click', input),
    permissions: ['tool:approved'],
    requiresApproval: true,
    readOnly: false,
    retrySafe: false,
    timeoutMs: 10000,
    describeAction: (input) => `Before action: review the screenshot in Approvals.\nI will click at (${input.x}, ${input.y})${input.target_label ? ` on "${input.target_label}"` : ' on the visible target'} with the ${input.button || 'left'} button.\nApprove?`,
    auditDetails: (input) => ({ x: input.x, y: input.y, button: input.button || 'left', target_label: input.target_label || null }),
    execute: executeHandler('computer_click'),
  }))
  disposers.push(registerTool({
    id: 'computer_type',
    name: 'Computer Type',
    description: 'Type at most 500 non-secret characters in a verified safe GUI app after approval in Biz Approvals. Never type passwords or secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 500 },
        press_enter: { type: 'boolean', default: false },
      },
      required: ['text'],
      additionalProperties: false,
    },
    validate: (input) => validateComputerInput('computer_type', input) === null,
    validationMessage: (input) => validateComputerInput('computer_type', input),
    permissions: ['tool:approved'],
    requiresApproval: true,
    readOnly: false,
    retrySafe: false,
    timeoutMs: 10000,
    describeAction: (input) => `Before action: review the screenshot in Approvals.\nI will type ${input.text.length} characters${input.press_enter ? ' and press Enter' : ''} in the active verified safe app.\nThe text will be shown here before you approve.\n\n${input.text}\n\nApprove?`,
    auditDetails: (input) => ({ text_length: input.text.length, press_enter: input.press_enter === true }),
    execute: executeHandler('computer_type'),
  }))
  disposers.push(registerTool({
    id: 'computer_scroll',
    name: 'Computer Scroll',
    description: 'Scroll exactly once at a normalized screen coordinate after approval in Biz Approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        x: COORDINATE_SCHEMA,
        y: COORDINATE_SCHEMA,
        direction: { type: 'string', enum: ['up', 'down'] },
        amount: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['x', 'y', 'direction', 'amount'],
      additionalProperties: false,
    },
    validate: (input) => validateComputerInput('computer_scroll', input) === null,
    validationMessage: (input) => validateComputerInput('computer_scroll', input),
    permissions: ['tool:approved'],
    requiresApproval: true,
    readOnly: false,
    retrySafe: false,
    timeoutMs: 10000,
    describeAction: (input) => `Before action: review the screenshot in Approvals.\nI will scroll ${input.direction} ${input.amount} step(s) at (${input.x}, ${input.y}).\nApprove?`,
    auditDetails: (input) => ({ x: input.x, y: input.y, direction: input.direction, amount: input.amount }),
    execute: executeHandler('computer_scroll'),
  }))
  disposers.push(registerTool({
    id: 'computer_open_app',
    name: 'Computer Open App',
    description: 'Open exactly one allowlisted GUI app after approval in Biz Approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        app_name: { type: 'string', enum: ['Notepad', 'Calculator', 'Chrome', 'Edge', 'Paint', 'File Explorer'] },
      },
      required: ['app_name'],
      additionalProperties: false,
    },
    validate: (input) => validateComputerInput('computer_open_app', input) === null,
    validationMessage: (input) => validateComputerInput('computer_open_app', input),
    permissions: ['tool:approved'],
    requiresApproval: true,
    readOnly: false,
    retrySafe: false,
    timeoutMs: 10000,
    describeAction: (input) => `Before action: review the screenshot in Approvals.\nI will open ${input.app_name} only.\nApprove?`,
    auditDetails: (input) => ({ app_name: input.app_name }),
    execute: executeHandler('computer_open_app'),
  }))
  disposers.push(registerTool({
    id: 'computer_key',
    name: 'Computer Key',
    description: 'Press one allowlisted safe key or combination after approval in Biz Approvals.',
    inputSchema: {
      type: 'object',
      properties: { keys: { type: 'string', minLength: 1, maxLength: 32 } },
      required: ['keys'],
      additionalProperties: false,
    },
    validate: (input) => validateComputerInput('computer_key', input) === null,
    validationMessage: (input) => validateComputerInput('computer_key', input),
    permissions: ['tool:approved'],
    requiresApproval: true,
    readOnly: false,
    retrySafe: false,
    timeoutMs: 10000,
    describeAction: (input) => `Before action: review the screenshot in Approvals.\nI will press ${input.keys} once.\nApprove?`,
    auditDetails: (input) => ({ keys: input.keys }),
    execute: executeHandler('computer_key'),
  }))
  return () => disposers.reverse().forEach((dispose) => dispose())
}

function executeHandler(toolId) {
  return ({ userId, input, signal, executionId, database }) => {
    if (signal?.aborted) throw signal.reason || new Error('Computer action was cancelled.')
    return executeComputerTool({ userId, toolId, input, executionId, database })
  }
}

function validScreenshotResult(result) {
  return result?.success === true &&
    result.screenshot?.mimeType === 'image/png' &&
    typeof result.screenshot.data === 'string' &&
    Number.isInteger(result.screen_size?.width) &&
    Number.isInteger(result.screen_size?.height)
}
