// Unknown-MCP fixture proof: a server Biz has never seen, with invented
// tool names, must still be discovered, schema-read, health/credit
// checked, selected from a plain sentence, given grounded arguments
// (never invented), and repaired when arguments are wrong. Fixture
// only — no network, no execution, no approval weakening.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  capabilityCard, decideRoute, inferArguments, preflightTools,
  repairPlan, validateArguments, verifyArtifact,
} from './mastery.js'
import { deferredToolSubset, searchTools } from './tool-search.js'

const UNKNOWN_TOOLS = [
  {
    id: 'mcp_zqx_rain_oracle', name: 'zqx_rain_oracle', connector: 'mcp',
    mcpServerName: 'zqx-weather-lab', mcpToolName: 'zqx_rain_oracle',
    description: 'Forecast rainfall and storm risk for a city over the next days.',
    readOnly: true, requiresApproval: false, health: 'connected', credit: 42,
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: 'City name' },
        days: { type: 'integer', description: 'Forecast days' },
        unit: { type: 'string', enum: ['mm', 'inches'], default: 'mm' },
      },
      required: ['city', 'days'],
    },
  },
  {
    id: 'mcp_zqx_rain_oracle_backup', name: 'zqx_rain_oracle', connector: 'mcp',
    mcpServerName: 'zqx-weather-backup', mcpToolName: 'zqx_rain_oracle',
    description: 'Forecast rainfall for a city (backup server, credit exhausted).',
    readOnly: true, requiresApproval: false, health: 'connected', credit: 0,
    inputSchema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  },
  {
    id: 'mcp_qvv_send_blast', name: 'qvv_send_blast', connector: 'mcp',
    mcpServerName: 'qvv-messaging', mcpToolName: 'qvv_send_blast',
    description: 'Send a message blast to a recipient list.',
    readOnly: false, requiresApproval: true, health: 'connected', credit: 10,
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email' },
        body: { type: 'string' },
      },
      required: ['to', 'body'],
    },
  },
]

test('discovery: plain sentence finds the unknown tool, schema is read', () => {
  const matches = searchTools('will it rain in Lagos this week, forecast rainfall', UNKNOWN_TOOLS)
  assert.ok(matches.length >= 1)
  assert.equal(matches[0].id, 'mcp_zqx_rain_oracle')
  const { loaded, deferred } = deferredToolSubset('forecast rainfall for a city', UNKNOWN_TOOLS, { limit: 1 })
  assert.equal(loaded[0].id, 'mcp_zqx_rain_oracle')
  assert.ok(deferred.length >= 1)
  const card = capabilityCard(UNKNOWN_TOOLS[0])
  assert.deepEqual(card.requiredArgs, ['city', 'days'])
  assert.equal(card.argTypes.days, 'integer')
  assert.equal(card.credit, 42)
  assert.equal(card.health, 'connected')
})

test('health/credit preflight blocks the exhausted duplicate, keeps the healthy one', () => {
  const { usable, blocked } = preflightTools(UNKNOWN_TOOLS)
  assert.ok(usable.some((card) => card.id === 'mcp_zqx_rain_oracle'))
  const exhausted = blocked.find((card) => card.id === 'mcp_zqx_rain_oracle_backup')
  assert.ok(exhausted)
  assert.match(exhausted.blockedReasons.join(' '), /credit/)
  assert.match(exhausted.next, /another connected tool or the browser/)
})

test('selection from plain sentence chooses connector, approval tool stays gated', () => {
  const route = decideRoute('Forecast rainfall for Lagos for 3 days', UNKNOWN_TOOLS)
  assert.equal(route.route, 'connector')
  assert.equal(route.tools[0].id, 'mcp_zqx_rain_oracle')
  const card = capabilityCard(UNKNOWN_TOOLS[2])
  assert.equal(card.requiresApproval, true)
})

test('grounded args: inferred only from the sentence, missing reported not invented', () => {
  const grounded = inferArguments(UNKNOWN_TOOLS[0], 'Forecast rainfall for "Lagos" for 3 days in mm')
  assert.equal(grounded.ok, true)
  assert.equal(grounded.args.days, 3)
  assert.ok(grounded.args.city)
  const missing = inferArguments(UNKNOWN_TOOLS[2], 'Send a blast please')
  assert.equal(missing.ok, false)
  assert.ok(missing.missing.includes('to'))
  assert.match(missing.repair, /Ask only for/)
  // No recipient was invented.
  assert.equal(missing.args.to, undefined)
})

test('repair: wrong types coerce, bad enum is named, failure plans fall back', () => {
  const coerced = validateArguments(UNKNOWN_TOOLS[0], { city: 'Lagos', days: '4', unit: 'mm' })
  assert.equal(coerced.ok, true)
  assert.equal(coerced.args.days, 4)
  const badEnum = validateArguments(UNKNOWN_TOOLS[0], { city: 'Lagos', unit: 'litres' })
  assert.equal(badEnum.ok, false)
  assert.match(badEnum.errors.join(' '), /unit must be one of/)
  const plan = repairPlan(new Error('429 rate limit, credit exhausted'), UNKNOWN_TOOLS[0], UNKNOWN_TOOLS)
  assert.equal(plan.action, 'switch-lane')
  const auth = repairPlan(new Error('401 unauthorized, token expired'), UNKNOWN_TOOLS[0], UNKNOWN_TOOLS)
  assert.equal(auth.action, 'reconnect-plus-alternative')
})

test('artifact verification: evidence or Partial, mock never proves Done', () => {
  assert.equal(verifyArtifact({ structuredContent: { rainMm: 12 } }, UNKNOWN_TOOLS[0]).verified, true)
  assert.equal(verifyArtifact({ reply: 'Done, sent it' }, UNKNOWN_TOOLS[2]).verified, false)
  assert.equal(verifyArtifact({ isError: true }, UNKNOWN_TOOLS[0]).verified, false)
})
