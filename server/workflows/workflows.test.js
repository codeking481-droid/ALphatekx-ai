import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateWorkflowGraph, graphHash, resolveTemplate, classifyStepError,
  validateTriggerInput, approvalPreview, assertReplayFromStep,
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

test('deterministic compiler: daily time summary email pauses at approval', async () => {
  const message = 'Create a workflow: every day at 9am Africa/Lagos, read the current time, summarise it, then email the summary to owner@example.com subject: Daily time. Stop at approval before sending.'
  const compiled = await compileWorkflow({ message, timezone: 'Africa/Lagos', toolLookup })
  assert.equal(compiled.source, 'deterministic')
  assert.deepEqual(compiled.graph.trigger, {
    type: 'schedule', schedule: { kind: 'daily', hour: 9, minute: 0 }, timezone: 'Africa/Lagos',
  })
  assert.deepEqual(compiled.graph.steps.map((step) => step.id),
    ['current_time', 'summary', 'send_email', 'done'])
  assert.equal(compiled.graph.steps[2].approval, 'required')
  assert.equal(compiled.graph.steps[2].input.body, '{{steps.summary.output.text}}')
})

test('replay starts only at terminal step with proven prefix', () => {
  const graph = validateWorkflowGraph(baseGraph(), { toolLookup })
  assert.equal(assertReplayFromStep({
    graph,
    stepRuns: [
      { step_id: 'now', status: 'verified', output: { local: '09:00' } },
      { step_id: 'send', status: 'cancelled' },
    ],
    fromStep: 'send',
  }).targetIndex, 1)
  assert.throws(() => assertReplayFromStep({
    graph,
    stepRuns: [
      { step_id: 'now', status: 'verified' },
      { step_id: 'send', status: 'awaiting_approval' },
    ],
    fromStep: 'send',
  }), /only from a failed/)
  assert.throws(() => assertReplayFromStep({
    graph,
    stepRuns: [
      { step_id: 'now', status: 'dead_letter' },
      { step_id: 'send', status: 'cancelled' },
    ],
    fromStep: 'send',
  }), /unproven earlier/)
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
      return { status: 'verified', output: { sent: true, messageId: 'msg-1' }, evidence: [{ kind: 'tool_execution', toolId: 'gmail_send', executionId: 'exec-1', status: 'completed' }] }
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
      return { status: 'verified', output: { sent: true, messageId: 'msg-1' }, evidence: [{ kind: 'tool_execution', toolId: 'gmail_send', executionId: 'exec-1', status: 'completed' }] }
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

test('compiler: unseen NL variants via proposer (schedule, webhook, multi-step, conditional)', async () => {
  const variants = [
    {
      message: 'Create a workflow that every weekday at 7:30am reads the time and emails it to me',
      graph: {
        name: 'Weekday time email',
        trigger: { type: 'schedule', schedule: { kind: 'cron', expression: '30 7 * * 1-5' }, timezone: 'Africa/Lagos' },
        steps: baseGraph().steps,
      },
      check: (g) => g.trigger.schedule.expression === '30 7 * * 1-5',
    },
    {
      message: 'Make a workflow: when a webhook sends name and amount, only email me if amount is over 5000',
      graph: {
        name: 'Big payment alert',
        trigger: { type: 'webhook' },
        triggerInputSchema: {
          type: 'object',
          properties: { name: { type: 'string' }, amount: { type: 'number' } },
          required: ['name', 'amount'], additionalProperties: false,
        },
        steps: [{
          id: 'alert', kind: 'tool', toolId: 'gmail_send', description: 'Email the owner about a big payment',
          dependsOn: [],
          input: { to: 'owner@example.com', subject: 'Big payment', body: '{{trigger.name}} paid {{trigger.amount}}' },
          approval: 'required',
          when: { source: 'trigger.amount', op: 'gt', value: 5000 },
          acceptanceCriteria: ['Email approved then sent only above threshold'],
        }],
      },
      check: (g) => g.steps[0].when.op === 'gt',
    },
    {
      message: 'Build a workflow with three steps: time, summary, then email the summary',
      graph: {
        name: 'Three step',
        trigger: { type: 'manual' },
        steps: [
          baseGraph().steps[0],
          {
            id: 'shape', kind: 'transform', description: 'Shape summary', dependsOn: ['now'],
            input: { text: 'Time is {{steps.now.output.local}}' }, acceptanceCriteria: ['Shaped'],
          },
          {
            id: 'send', kind: 'tool', toolId: 'gmail_send', description: 'Email summary',
            dependsOn: ['shape'],
            input: { to: 'a@example.com', subject: 'Summary', body: '{{steps.shape.output.text}}' },
            approval: 'required', acceptanceCriteria: ['Approved then sent'],
          },
        ],
      },
      check: (g) => g.steps.length === 3,
    },
  ]
  for (const variant of variants) {
    const compiled = await compileWorkflow({
      message: variant.message, timezone: 'Africa/Lagos', toolLookup,
      allowedToolIds: ['time_now', 'gmail_send'],
      proposeGraph: async () => JSON.stringify(variant.graph),
    })
    assert.equal(compiled.source, 'llm', variant.message)
    assert.ok(variant.check(compiled.graph), variant.message)
    assert.match(compiled.preview.text, /Graph hash: [a-f0-9]{64}/)
  }
  // Webhook taint is surfaced in the preview.
  const webhook = await compileWorkflow({
    message: variants[1].message, toolLookup, allowedToolIds: ['gmail_send'],
    proposeGraph: async () => variants[1].graph,
  })
  assert.equal(webhook.preview.steps[0].untrustedInput, true)
  assert.match(webhook.preview.text, /untrusted trigger data/)
  assert.match(webhook.preview.text, /only if trigger\.amount gt 5000/)
})

test('compiler: repair loop feeds validator errors back, bounded, then honest failure', async () => {
  const seen = []
  const repaired = await compileWorkflow({
    message: 'email me the time workflow', toolLookup, allowedToolIds: ['time_now', 'gmail_send'],
    proposeGraph: async ({ repairErrors, previousGraph, attempt }) => {
      seen.push({ repairErrors, attempt, hadPrevious: Boolean(previousGraph) })
      const graph = baseGraph()
      if (attempt === 0) { graph.steps[1].approval = 'none'; graph.steps[1].toolId = 'gmail_send' }
      if (attempt === 1) graph.steps[0].toolId = 'not_a_tool'
      return graph
    },
  })
  assert.equal(repaired.source, 'llm_repaired')
  assert.equal(repaired.attempts, 3)
  assert.match(seen[1].repairErrors.join(' '), /state-changing/)
  assert.equal(seen[1].hadPrevious, true)
  assert.match(seen[2].repairErrors.join(' '), /unknown tool/)

  let calls = 0
  await assert.rejects(
    compileWorkflow({
      message: 'broken workflow', toolLookup,
      proposeGraph: async () => { calls += 1; return '{"name": broken json' },
    }),
    /still failed validation after 3 attempt.*Nothing was stored/,
  )
  assert.equal(calls, 3, 'repair loop is bounded at 3 attempts')

  // Missing-input honesty: no repair burn, reason surfaced.
  calls = 0
  await assert.rejects(
    compileWorkflow({
      message: 'workflow to email the report', toolLookup,
      proposeGraph: async () => { calls += 1; return { error: 'missing: recipient email address' } },
    }),
    /missing: recipient email address.*Nothing was stored/,
  )
  assert.equal(calls, 1)

  // Provider failure is honest, never a fake compile.
  await assert.rejects(
    compileWorkflow({
      message: 'workflow to do a thing', toolLookup,
      proposeGraph: async () => { throw new Error('lane timeout') },
    }),
    /proposer could not run: lane timeout.*Nothing was compiled/,
  )
  // A tool outside the allowed catalog cannot be compiled in.
  await assert.rejects(
    compileWorkflow({
      message: 'workflow', toolLookup, allowedToolIds: ['time_now'],
      proposeGraph: async () => baseGraph(),
    }),
    /not in the allowed tool set/,
  )
})

test('deterministic templates: webhook fields and scheduled search, no LLM', async () => {
  const webhook = await compileWorkflow({
    message: 'When a webhook arrives with fields name, email then summarise it',
    timezone: 'Africa/Lagos', toolLookup,
  })
  assert.equal(webhook.source, 'deterministic')
  assert.equal(webhook.graph.trigger.type, 'webhook')
  assert.equal(webhook.graph.triggerInputSchema.additionalProperties, false)
  assert.deepEqual(webhook.graph.triggerInputSchema.required, ['name', 'email'])

  const searchTools = { web_search: { id: 'web_search', name: 'Search', readOnly: true, requiresApproval: false,
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    validate: (i) => Boolean(i.query) } }
  const search = await compileWorkflow({
    message: 'Every day 9am search the web for diesel price in Lagos then summarise',
    timezone: 'Africa/Lagos', toolLookup: (id) => searchTools[id],
  })
  assert.equal(search.source, 'deterministic')
  assert.equal(search.graph.trigger.type, 'schedule')
  assert.equal(search.graph.steps[0].input.query, 'diesel price in Lagos')
})

test('conditional steps: when gate skips with proof, dependents cascade, match runs', async () => {
  const graph = {
    name: 'Conditional alert',
    trigger: { type: 'webhook' },
    triggerInputSchema: {
      type: 'object', properties: { amount: { type: 'number' } },
      required: ['amount'], additionalProperties: false,
    },
    steps: [
      {
        id: 'alert', kind: 'tool', toolId: 'gmail_send', description: 'Alert owner',
        dependsOn: [], input: { to: 'a@example.com', subject: 'Big', body: 'Amount {{trigger.amount}}' },
        approval: 'required', when: { source: 'trigger.amount', op: 'gt', value: 5000 },
        acceptanceCriteria: ['Approved then sent'],
      },
      {
        id: 'note', kind: 'transform', description: 'Note the alert', dependsOn: ['alert'],
        input: { text: 'alerted: {{steps.alert.output.sent}}' }, acceptanceCriteria: ['Noted'],
      },
    ],
  }
  let dispatched = 0
  const skippedRun = await executeWorkflowGraph({
    graph, toolLookup, triggerInput: { amount: 100 },
    dispatchTool: async () => { dispatched += 1; return { status: 'verified', output: { sent: true } } },
  })
  assert.equal(skippedRun.status, 'completed')
  assert.equal(dispatched, 0, 'conditional consequential step must not dispatch below threshold')
  assert.deepEqual(skippedRun.steps.map((s) => s.status), ['skipped_condition', 'skipped_condition'])

  const matchedRun = await executeWorkflowGraph({
    graph, toolLookup, triggerInput: { amount: 9000 }, dryRun: true,
    dispatchTool: async () => { dispatched += 1; return { status: 'verified', output: {} } },
  })
  assert.equal(matchedRun.status, 'dry_run')
  assert.equal(matchedRun.steps[0].status, 'mocked')
  assert.equal(matchedRun.steps[0].output.wouldInput.body, 'Amount 9000')

  const badWhen = structuredClone(graph)
  badWhen.steps[0].when = { source: 'trigger.amount', op: 'maybe', value: 1 }
  assert.throws(() => validateWorkflowGraph(badWhen, { toolLookup }), /when\.op/)
  const badSchedule = { ...baseGraph(), trigger: { type: 'schedule', schedule: { kind: 'daily', hour: 99 } } }
  assert.throws(() => validateWorkflowGraph(badSchedule, { toolLookup }), /hour must be 0-23/)
})

test('deterministic templates never drop conditions or extra actions', () => {
  assert.equal(compileDeterministic(
    'When a webhook arrives with fields amount then summarise it only if amount is over 5000',
    'Africa/Lagos', toolLookup), null)
  assert.equal(compileDeterministic(
    'Every day 9am tell me the time and email it to me', 'Africa/Lagos', toolLookup), null)
  assert.ok(compileDeterministic('Every day 9am tell me the time', 'Africa/Lagos', toolLookup))
})

test('validator catches whole transform object into a string field (repair-able)', () => {
  const graph = {
    name: 'Typed', trigger: { type: 'manual' },
    steps: [
      { id: 'shape', kind: 'transform', description: 'Shape', dependsOn: [],
        input: { text: 'hello' }, acceptanceCriteria: ['Shaped'] },
      { id: 'send', kind: 'tool', toolId: 'gmail_send', description: 'Send', dependsOn: ['shape'],
        input: { to: 'a@example.com', subject: 'Hi', body: '{{steps.shape.output}}' },
        approval: 'required', acceptanceCriteria: ['Approved then sent'] },
    ],
  }
  assert.throws(() => validateWorkflowGraph(graph, { toolLookup }), /whole output object/)
  graph.steps[1].input.body = '{{steps.shape.output.missing}}'
  assert.throws(() => validateWorkflowGraph(graph, { toolLookup }), /only produces keys: text/)
  graph.steps[1].input.body = '{{steps.shape.output.text}}'
  assert.ok(validateWorkflowGraph(graph, { toolLookup }))
})

test('EX-18 webhook idempotency derives from event id or exact payload, header wins', async () => {
  const { webhookIdempotencyKey } = await import('./service.js')
  const workflow = { id: 'wf-1', version: { id: 'v-1' } }
  assert.equal(webhookIdempotencyKey({ workflow, payload: { event_id: 'evt-9' } }), 'webhook-event:evt-9')
  assert.equal(webhookIdempotencyKey({ workflow, payload: { id: 42 } }), 'webhook-event:42')
  const a = webhookIdempotencyKey({ workflow, payload: { amount: 5000, name: 'Ada' } })
  const b = webhookIdempotencyKey({ workflow, payload: { name: 'Ada', amount: 5000 } })
  assert.equal(a, b)
  assert.notEqual(a, webhookIdempotencyKey({ workflow, payload: { amount: 6000, name: 'Ada' } }))
  assert.equal(webhookIdempotencyKey({ workflow, payload: {}, idempotencyKey: 'hdr-1' }), 'hdr-1')
})

test('findWorkflowRunForApproval joins step runs, never a steps column', async () => {
  const { findWorkflowRunForApproval } = await import('./service.js')
  let seen = null
  const database = {
    async query(sql, values) {
      seen = { sql, values }
      return { rows: [{ id: 'run-1', status: 'awaiting_approval' }] }
    },
  }
  const run = await findWorkflowRunForApproval({
    userId: 'owner', approvalId: 'approval-1', database,
  })
  assert.equal(run.id, 'run-1')
  assert.deepEqual(seen.values, ['owner', 'approval-1'])
  assert.match(seen.sql, /FROM workflow_step_runs s/)
  assert.match(seen.sql, /s\.approval_id = \$2/)
  assert.doesNotMatch(seen.sql, /jsonb_array_elements\(COALESCE\(steps/)
})
