import { registerTool } from './registry.js'

export const TIME_NOW_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    timezone: {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      description: 'IANA timezone, for example America/Chicago.',
    },
  },
  required: ['timezone'],
  additionalProperties: false,
}

export function isTimeNowRequest(message) {
  return typeof message === 'string' &&
    /\b(?:what(?:'s| is)? the time|what time (?:is it|now)|current time|time now)\b/i.test(message)
}

export function isPipedreamTimeRequest(message) {
  return typeof message === 'string' &&
    /\bpipedream\b/i.test(message) &&
    /\b(?:time|clock|hour|timezone)\b/i.test(message)
}

export function registerTimeNowTool() {
  return registerTool({
    id: 'time_now',
    name: 'Current time',
    connector: 'builtin',
    description: 'Return the confirmed current time and timezone. This is a read-only tool and does not require approval.',
    inputSchema: TIME_NOW_INPUT_SCHEMA,
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 5_000,
    validate: (input) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return false
      if (Object.keys(input).length !== 1 || typeof input.timezone !== 'string') return false
      try {
        new Intl.DateTimeFormat('en', { timeZone: input.timezone })
        return true
      } catch {
        return false
      }
    },
    execute: ({ input = {}, signal = null }) => {
      if (signal?.aborted) throw Object.assign(new Error('Time lookup was cancelled.'), { code: 'TOOL_INTERRUPTED' })
      const timezone = typeof input.timezone === 'string' ? input.timezone.trim() : ''
      if (!timezone) {
        throw Object.assign(new Error('Please provide your timezone (for example, Africa/Lagos). No time was returned.'), {
          code: 'TIMEZONE_REQUIRED',
          uncertain: false,
        })
      }
      try {
        new Intl.DateTimeFormat('en', { timeZone: timezone })
      } catch {
        throw Object.assign(new Error(`Unknown timezone: ${timezone}`), {
          code: 'INVALID_TIMEZONE',
          uncertain: false,
        })
      }
      const now = new Date()
      return {
        iso: now.toISOString(),
        timezone,
        local: new Intl.DateTimeFormat('en', {
          timeZone: timezone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).format(now),
        source: 'tool',
      }
    },
    verifyResult: (result) => Boolean(
      result &&
      typeof result.iso === 'string' &&
      typeof result.timezone === 'string' &&
      typeof result.local === 'string' &&
      result.source === 'tool' &&
      Number.isFinite(Date.parse(result.iso)),
    ),
  })
}
