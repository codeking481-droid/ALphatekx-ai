import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkflowProposer, selectProposerTools } from './proposer.js'
import { compileWorkflow } from './compiler.js'

const tools = [
  { id: 'time_now', name: 'Current time', description: 'Read time', readOnly: true, requiresApproval: false,
    inputSchema: { type: 'object', properties: { timezone: { type: 'string' } }, required: ['timezone'], additionalProperties: false },
    validate: (i) => Boolean(i.timezone) },
  { id: 'gmail_send', name: 'Send email', description: 'Send Gmail email', readOnly: false, requiresApproval: true,
    inputSchema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body'], additionalProperties: false },
    validate: (i) => Boolean(i.to && i.subject && i.body) },
  { id: 'workflow_create', name: 'Create workflow', description: 'opaque', readOnly: false, requiresApproval: true,
    inputSchema: { type: 'object', properties: {} }, validate: () => true },
  { id: 'biz_chat_task', name: 'Chat task', description: 'opaque', readOnly: false, requiresApproval: true,
    inputSchema: { type: 'object', properties: {} }, validate: () => true },
]
const toolLookup = (id) => tools.find((tool) => tool.id === id)
const gemmaProvider = { id: 'requesty', name: 'Requesty (Gemma 4 free)', model: 'google/gemma-4-31b-it' }
const registry = {
  list: () => [{ id: 'requesty', available: true, configured: true, capabilities: { textGeneration: true } }],
  get: (id) => (id === 'requesty' ? gemmaProvider : null),
}

const validGraph = {
  name: 'Email the time',
  trigger: { type: 'schedule', schedule: { kind: 'daily', hour: 9, minute: 0 }, timezone: 'Africa/Lagos' },
  steps: [
    { id: 'now', kind: 'tool', toolId: 'time_now', description: 'Read time', dependsOn: [],
      input: { timezone: 'Africa/Lagos' }, approval: 'none', acceptanceCriteria: ['Time returned'] },
    { id: 'send', kind: 'tool', toolId: 'gmail_send', description: 'Email time', dependsOn: ['now'],
      input: { to: 'owner@example.com', subject: 'Time', body: '{{steps.now.output.local}}' },
      approval: 'required', acceptanceCriteria: ['Approved then sent'] },
  ],
}

test('proposer catalog excludes opaque tools and ranks by relevance', () => {
  const catalog = selectProposerTools(tools, 'email me the time every morning')
  assert.ok(!catalog.some((tool) => ['workflow_create', 'biz_chat_task'].includes(tool.id)))
  assert.deepEqual(catalog.map((tool) => tool.id).sort(), ['gmail_send', 'time_now'])
})

test('proposer runs on the Gemma lane, repairs invalid output with validator errors', async () => {
  const prompts = []
  let calls = 0
  const proposer = createWorkflowProposer({
    registry, tools, userId: 'u1',
    invoke: async (reg, provider, request) => {
      calls += 1
      assert.equal(provider.id, 'requesty', 'Gemma primary lane selected')
      prompts.push(request.messages.map((m) => m.content).join('\n'))
      const graph = structuredClone(validGraph)
      if (calls === 1) graph.steps[1].approval = 'none'
      return { provider, result: { text: JSON.stringify(graph), model: provider.model } }
    },
  })
  const compiled = await compileWorkflow({
    message: 'Create a workflow that every day at 9am emails me the time at owner@example.com',
    timezone: 'Africa/Lagos', toolLookup,
    proposeGraph: proposer.proposeGraph,
    allowedToolIds: proposer.catalogFor('email time').map((tool) => tool.id),
  })
  assert.equal(compiled.source, 'llm_repaired')
  assert.equal(compiled.provider, 'requesty')
  assert.equal(compiled.model, 'google/gemma-4-31b-it')
  assert.match(prompts[0], /state-changing tools.*approval:"required"/)
  assert.match(prompts[0], /untrusted data/)
  assert.match(prompts[1], /previous graph failed validation:.*state-changing/)
  assert.equal(compiled.graph.steps[1].approval, 'required')
})

test('proposer unavailable / local-fallback is an honest failure, never fake compile', async () => {
  const emptyRegistry = { list: () => [], get: () => null }
  const proposer = createWorkflowProposer({ registry: emptyRegistry, tools })
  await assert.rejects(
    compileWorkflow({
      message: 'Create a workflow to email me the time', toolLookup,
      proposeGraph: proposer.proposeGraph,
    }),
    /No AI provider lane is available.*Nothing was compiled/,
  )
  const localProposer = createWorkflowProposer({
    registry, tools,
    invoke: async () => ({
      provider: { id: 'local-fallback', model: null },
      result: { text: 'I can help with that.', model: null },
    }),
  })
  await assert.rejects(
    compileWorkflow({
      message: 'Create a workflow to email me the time', toolLookup,
      proposeGraph: localProposer.proposeGraph,
    }),
    /could not compile.*Nothing was compiled/,
  )
})
