import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateWorkflowGraph, graphHash, resolveTemplate, classifyStepError,
  validateTriggerInput, approvalPreview,
} from './graph.js'
import { compileWorkflow, compileDeterministic } from './compiler.js'
import { executeWorkflowGraph } from './executor.js'

const tools = {
  time_now: {
    id: 'time_now', name: 'Current time', readOnly: true, requiresApproval: false, retrySafe: true,
    inputSchema: { type: 'object', properties: { timezone: { type: 'string' } }, required: ['timezone'], additionalProperties: false },
    validate: (i) => typeof i.timezone === 'string',
  },
  gmail_send: {
    id: 'gmail_send', name: 'Send email', readOnly: false, requiresApproval: true, retrySafe: false,
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body'], additionalProperties: false,
    },
    validate: (i) => Boolean(i.to && i.subject && i.body),
  },
  flaky_read: {
    id: 'flaky_read', name: 'Flaky read', readOnly: true, requiresApproval: false, retrySafe: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    validate: () => true,
  },
}
const toolLookup = (id) => tools[id]

const baseGraph = () => ({
  name: 'Time then email',
  trigger: { type: 'manual' },
  steps: [
    {
      id: 'now', kind: 'tool', toolId: 'time_now', description: 'Read time',
      dependsOn: [], input: { timezone: 'Africa/Lagos' }, approval: 'none',
      acceptanceCriteria: ['Time returned'],
    },
    {
      id: 'send', kind: 'tool', toolId: 'gmail_send', description: 'Email the time',
      dependsOn: ['now'],
      input: { to: 'a@example.com', subject: 'Time', body: 'It is {{steps.now.output.local}}' },
      approval: 'required', acceptanceCriteria: ['Email approved then sent'],
    },
  ],
})

test('validator accepts typed output passing into a state-changing step with approval', () => {
  const graph = validateWorkflowGraph(baseGraph(), { toolLookup })
  assert.equal(graph.steps.length, 2)
  assert.match(approvalPreview(graph, { toolLookup }).text, /Graph hash: [a-f0-9]{64}/)
})

test('validator rejects opaque chat steps, missing approval, cycles, unknown tools, undeclared refs', () => {
  const opaque = baseGraph(); opaque.steps[0] = { ...opaque.steps[0], toolId: 'biz_chat_task' }
  assert.throws(() => validateWorkflowGraph(opaque, { toolLookup }), /opaque/)
  const noApproval = baseGraph(); noApproval.steps[1].approval = 'none'
  assert.throws(() => validateWorkflowGraph(noApproval, { toolLookup }), /state-changing/)
  const cycle = baseGraph(); cycle.steps[0].dependsOn = ['send']
  assert.throws(() => validateWorkflowGraph(cycle, { toolLookup }), /cycle|references/)
  const unknown = baseGraph(); unknown.steps[0].toolId = 'nope'
  assert.throws(() => validateWorkflowGraph(unknown, { toolLookup }), /unknown tool/)
  const undeclared = baseGraph(); undeclared.steps[1].dependsOn = []
  assert.throws(() => validateWorkflowGraph(undeclared, { toolLookup }), /does not depend/)
  const malformed = baseGraph(); malformed.steps[1].input.body = '{{steps.now}}'
  assert.throws(() => validateWorkflowGraph(malformed, { toolLookup }), /malformed/)
})

test('graph hash is stable across key ordering and changes on edit', () => {
  const a = baseGraph()
  const b = JSON.parse(JSON.stringify(a))
  b.steps = b.steps.map((s) => Object.fromEntries(Object.entries(s).reverse()))
  assert.equal(graphHash(a), graphHash(b))
  b.steps[1].input.to = 'other@example.com'
  assert.notEqual(graphHash(a), graphHash(b))
})

test('typed resolution preserves types for whole references, stringifies embedded', () => {
  const out = resolveTemplate(
    { count: '{{steps.a.output.count}}', label: 'n={{steps.a.output.count}}', who: '{{trigger.name}}' },
    { stepOutputs: { a: { count: 7 } }, triggerInput: { name: 'Ada' } },
  )
  assert.deepEqual(out, { count: 7, label: 'n=7', who: 'Ada' })
  assert.throws(() => resolveTemplate('{{steps.a.output.missing}}', { stepOutputs: { a: {} } }), /did not resolve/)
})

test('trigger input is schema-gated and size-capped', () => {
  const schema = {
    type: 'object', properties: { email: { type: 'string' } },
    required: ['email'], additionalProperties: false,
  }
  assert.deepEqual(validateTriggerInput(schema, { email: 'a@b.c' }), { email: 'a@b.c' })
  assert.throws(() => validateTriggerInput(schema, {}), /does not match/)
  assert.throws(() => validateTriggerInput(schema, { email: 'a@b.c', evil: 'x' }), /does not match/)
  assert.throws(() => validateTriggerInput(schema, { email: 'x'.repeat(20_000) }), /16 KB/)
})

test('deterministic compiler: scheduled time workflow, no LLM', async () => {
  const graph = compileDeterministic('Every day 9am tell me the time', 'Africa/Lagos', toolLookup)
  assert.equal(graph.trigger.type, 'schedule')
  assert.deepEqual(graph.steps.map((s) => s.id), ['current_time', 'summary'])
  const compiled = await compileWorkflow({ message: 'Every day 9am tell me the time', timezone: 'Africa/Lagos', toolLookup })
  assert.equal(compiled.source, 'deterministic')
})

test('compiler: proposer graph is validator-gated with one repair, then honest failure', async () => {
  let calls = 0
  const repaired = await compileWorkflow({
    message: 'email me the time', toolLookup,
    proposeGraph: async ({ repairErrors }) => {
      calls += 1
      const graph = baseGraph()
      if (!repairErrors) graph.steps[1].approval = 'none'
      return graph
    },
  })
  assert.equal(calls, 2)
  assert.equal(repaired.source, 'llm_repaired')
  await assert.rejects(
    compileWorkflow({ message: 'x', toolLookup, proposeGraph: async () => ({ name: 'x', steps: [] }) }),
    /invalid/,
  )
  await assert.rejects(
    compileWorkflow({ message: 'do the vague thing', toolLookup }),
    /could not compile/,
  )
})

test('executor awaits steps and passes typed output into the next step', async () => {
  const seen = []
  const result = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup,
    dispatchTool: async ({ step, input }) => {
      seen.push([step.id, input])
      if (step.id === 'now') return { status: 'verified', output: { local: '09:00', timezone: 'Africa/Lagos' } }
      return { status: 'verified', output: { sent: true } }
    },
  })
  assert.equal(result.status, 'completed')
  assert.equal(seen[1][1].body, 'It is 09:00')
  assert.deepEqual(result.steps.map((s) => s.status), ['verified', 'verified'])
})

test('dry-run mocks state-changing steps and never dispatches them', async () => {
  const dispatched = []
  const result = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup, dryRun: true,
    dispatchTool: async ({ step }) => {
      dispatched.push(step.id)
      return { status: 'verified', output: { local: '09:00' } }
    },
  })
  assert.equal(result.status, 'dry_run')
  assert.deepEqual(dispatched, ['now'])
  assert.equal(result.steps[1].status, 'mocked')
  assert.equal(result.steps[1].output.wouldInput.body, 'It is 09:00')
})

test('approval pause parks the run; later steps do not run', async () => {
  const result = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup,
    dispatchTool: async ({ step }) => step.id === 'now'
      ? { status: 'verified', output: { local: '09:00' } }
      : { status: 'pending_approval', approvalId: 'appr-1' },
  })
  assert.equal(result.status, 'awaiting_approval')
  assert.equal(result.steps[1].approvalId, 'appr-1')
})

test('retry classification: transient read retries, timeout-after-send never retries', async () => {
  const graph = {
    name: 'Flaky', trigger: { type: 'manual' },
    steps: [{
      id: 'read', kind: 'tool', toolId: 'flaky_read', description: 'Read',
      dependsOn: [], input: {}, approval: 'none',
      retry: { maxAttempts: 3, backoffMs: 0 }, acceptanceCriteria: ['Read done'],
    }],
  }
  let calls = 0
  const ok = await executeWorkflowGraph({
    graph, toolLookup, sleepFn: async () => {},
    dispatchTool: async () => {
      calls += 1
      if (calls < 3) throw Object.assign(new Error('upstream 503'), { status: 503 })
      return { status: 'verified', output: { ok: true } }
    },
  })
  assert.equal(ok.status, 'completed')
  assert.equal(ok.steps[0].attempts, 3)

  let sendCalls = 0
  const uncertain = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup, sleepFn: async () => {},
    dispatchTool: async ({ step }) => {
      if (step.id === 'now') return { status: 'verified', output: { local: '09:00' } }
      sendCalls += 1
      throw Object.assign(new Error('timed out after send'), { code: 'TIMEOUT_AFTER_SEND', uncertain: true })
    },
  })
  assert.equal(uncertain.status, 'uncertain')
  assert.equal(sendCalls, 1)
  assert.equal(classifyStepError(
    Object.assign(new Error('x'), { status: 429 }), { step: { kind: 'tool' }, tool: tools.gmail_send },
  ).retryable, false, 'state-changing transient must not auto-retry')
})

test('terminal failure dead-letters; replay skips proven steps; stop cancels', async () => {
  const failed = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup,
    dispatchTool: async () => { throw Object.assign(new Error('bad request'), { status: 400 }) },
  })
  assert.equal(failed.status, 'dead_letter')

  const dispatched = []
  const replayed = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup,
    provenOutputs: { now: { local: '08:00' } },
    dispatchTool: async ({ step, input }) => {
      dispatched.push([step.id, input.body])
      return { status: 'verified', output: { sent: true } }
    },
  })
  assert.equal(replayed.status, 'completed')
  assert.equal(replayed.steps[0].status, 'skipped_proven')
  assert.deepEqual(dispatched, [['send', 'It is 08:00']])

  const stopped = await executeWorkflowGraph({
    graph: baseGraph(), toolLookup,
    checkControl: async () => ({ stop: true }),
    dispatchTool: async () => { throw new Error('must not dispatch') },
  })
  assert.equal(stopped.status, 'cancelled')
})
