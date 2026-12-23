import test from 'node:test'
import assert from 'node:assert/strict'
import { getTool, registerTool } from '../tools/registry.js'
import { registerMotionGraphicsTool } from '../tools/motion-graphics.js'
import { createMotionGraphicsPlan, createPlanGraph } from './planner.js'

function task(id, overrides = {}) {
  return {
    id,
    description: `Complete ${id}.`,
    type: 'analysis',
    requiredInputs: [{ kind: 'user_request', description: 'The current request.' }],
    dependencies: [],
    expectedOutput: `${id} output`,
    acceptanceCriteria: [`${id} output satisfies the requested condition.`],
    riskClassification: 'low',
    requiredCapability: 'reasoning',
    specialistRole: 'general',
    maxAttempts: 2,
    completionConditions: [`${id} output is present.`],
    ...overrides,
  }
}

test('planner requests a structured graph and validates model-generated output', async () => {
  const graph = {
    tasks: [
      task('first'),
      task('second', {
        dependencies: ['first'],
        requiredInputs: [{ kind: 'task_output', description: 'First task output', sourceTaskId: 'first' }],
      }),
    ],
  }
  let invocation
  const provider = {
    id: 'planner-provider',
    model: 'planner-model',
    capabilities: { structuredOutput: true },
    async generate(value) {
      invocation = value
      return { text: JSON.stringify(graph), model: 'planner-model' }
    },
  }
  const registry = { list: () => [], get: () => null }
  const result = await createPlanGraph(registry, provider, {
    message: 'Research then analyze.',
    objective: { goal: 'Research then analyze', deliverables: ['Analysis'] },
    userId: 'user-1',
    database: { async query() { return { rowCount: 1 } } },
  })

  assert.deepEqual(result.planGraph, graph)
  assert.equal(invocation.jsonSchema.properties.tasks.type, 'ARRAY')
  assert.match(invocation.messages[0].content, /Do not make independent tasks sequential/)
  assert.match(invocation.messages[0].content, /acceptanceCriteria and completionConditions must each be JSON arrays/)
  assert.match(invocation.messages[0].content, /Return the whole graph wrapped as/)
})

test('planner deterministically selects Biz Browser for a direct website and pricing request', async () => {
  let modelCalls = 0
  const provider = {
    id: 'planner-provider',
    model: 'planner-model',
    capabilities: { structuredOutput: true },
    async generate() { modelCalls += 1; return { text: '{}' } },
  }
  const browserTool = registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    description: 'Open public websites in an isolated browser.',
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string' }, url: { type: 'string' }, action: { type: 'string' } },
      required: ['topic', 'url', 'action'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    validate: (input) => Boolean(input?.url),
    execute: async () => ({}),
  })
  try {
    const result = await createPlanGraph({ list: () => [], get: () => null }, provider, {
      message: 'Open muse.ai and tell me pricing.',
      objective: { goal: 'Open muse.ai and report live pricing.' },
      allowedToolIds: ['biz_browser_browse'],
      requiresExternalAction: true,
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })
    assert.equal(modelCalls, 0)
    assert.equal(result.planGraph.tasks[0].requiredInputs[0].toolId, 'biz_browser_browse')
    assert.equal(result.planGraph.tasks[0].toolInput.url, 'https://muse.ai')
  } finally {
    browserTool()
  }
})

test('browser-only multi-site prompt cannot be hijacked by an MCP video tool', async () => {
  let modelCalls = 0
  const provider = {
    id: 'planner-provider', model: 'planner-model', capabilities: {},
    async generate() { modelCalls += 1; return { text: '{}' } },
  }
  const unregisterBrowser = registerTool({
    id: 'biz_browser_browse', name: 'Browse with Biz Computer', description: 'Browse public sites.',
    inputSchema: { type: 'object', properties: { topic: { type: 'string' }, url: { type: 'string' }, action: { type: 'string' }, goal: { type: 'string' }, steps: { type: 'array' } }, additionalProperties: false },
    permissions: ['tool:approved'], requiresApproval: false, readOnly: true,
    validate: (input) => Boolean(input?.goal), execute: async () => ({}),
  })
  const unregisterMcp = registerTool({
    id: 'mcp_read_video_session', name: 'Read Video Session', description: 'Read a video session.', connector: 'mcp',
    inputSchema: { type: 'object', properties: { session_id: { type: 'string' } }, required: ['session_id'], additionalProperties: false },
    permissions: ['tool:read'], requiresApproval: false, readOnly: true,
    validate: (input) => Boolean(input?.session_id), execute: async () => ({}),
  })
  try {
    const result = await createPlanGraph({ list: () => [], get: () => null }, provider, {
      message: 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count. Then open Wikipedia, search Nigeria, scroll to Economy. Then open GitHub, search alphatekx-ai, tell me its main language. Do not log in, do not buy anything, do not submit any form.',
      objective: { goal: 'Three browser answers.' },
      allowedToolIds: ['mcp_read_video_session'],
      requiresExternalAction: true,
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })
    assert.equal(modelCalls, 0)
    assert.equal(result.planGraph.tasks.length, 1)
    assert.equal(result.planGraph.tasks[0].requiredInputs[0].toolId, 'biz_browser_browse')
    assert.deepEqual(result.planGraph.tasks[0].toolInput.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])
  } finally {
    unregisterBrowser()
    unregisterMcp()
  }
})

test('motion graphics are generated as standalone HTML, then validated as an animation tool task', async () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const html = '<!doctype html><html><head><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Biz Launch</h1></body></html>'
    let invocation
    const provider = {
      id: 'motion-provider',
      model: 'motion-model',
      capabilities: { structuredOutput: false },
      async generate(request) {
        invocation = request
        return { text: html, model: 'motion-model' }
      },
    }
    const registry = {
      list: () => [{ id: provider.id, available: true, capabilities: provider.capabilities }],
      get: (id) => id === provider.id ? provider : null,
    }
    const result = await createMotionGraphicsPlan(registry, provider, {
      message: 'Create a motion graphics intro for Biz.',
      objective: { goal: 'Create an animated Biz intro.' },
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })

    assert.match(invocation.messages[0].content, /Output only the complete HTML document/)
    assert.match(invocation.messages[0].content, /genuine motion/)
    assert.match(invocation.messages[0].content, /coherent sequence of visible animated story beats/)
    assert.equal(result.planGraph.tasks[0].requiredInputs[0].toolId, 'motion_graphics_create')
    assert.equal(result.planGraph.tasks[0].toolInput.html, html)
    assert.equal(getTool('motion_graphics_create').validate(result.planGraph.tasks[0].toolInput), true)
  } finally {
    unregister()
  }
})

test('motion generation keeps relevant Skill guidance but excludes unrelated system and tool context', async () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const html = '<!doctype html><html><head><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Christmas</h1></body></html>'
    let invocation
    const provider = {
      id: 'motion-context-provider',
      model: 'motion-context-model',
      capabilities: { structuredOutput: false },
      async generate(request) {
        invocation = request
        return { text: html, model: 'motion-context-model' }
      },
    }
    const registry = {
      list: () => [{ id: provider.id, available: true, capabilities: provider.capabilities }],
      get: (id) => id === provider.id ? provider : null,
    }
    const result = await createMotionGraphicsPlan(registry, provider, {
      message: 'Create a motion graphics video for Christmas.',
      objective: { goal: 'Create a Christmas animation.' },
      contextMessages: [
        { role: 'system', content: 'You are Biz. Keep actions approval-first.' },
        { role: 'system', content: 'Connected: Motion Graphics, Files. Not connected: Gmail, Calendar, Sheets.' },
        { role: 'system', content: 'Currently registered tools: dozens of tools unrelated to motion.' },
        { role: 'system', content: 'Matched optional skill motion-graphics@1.0.0. Creation types: file, animation. Suggested tools: motion_graphics_create.\nSKILL.md instructions:\nCreate a standalone, original HTML animation.' },
        { role: 'user', content: 'Create a Christmas animation.' },
        { role: 'assistant', content: 'I will make a looping Christmas animation.' },
      ],
      attachmentContext: 'Use the supplied emerald logo.',
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })

    const messages = invocation.messages
    assert.ok(messages.some((item) => item.content.includes('Matched optional skill motion-graphics@1.0.0')))
    assert.ok(messages.some((item) => item.content.startsWith('Connected: Motion Graphics, Files.')))
    assert.ok(messages.some((item) => item.content === 'Create a Christmas animation.'))
    assert.ok(messages.some((item) => item.content.includes('Use the supplied emerald logo.')))
    assert.equal(messages.some((item) => item.content.includes('Currently registered tools:')), false)
    assert.equal(messages.some((item) => item.content.includes('Keep actions approval-first.')), false)
    assert.equal(result.planGraph.tasks[0].requiredInputs[0].toolId, 'motion_graphics_create')
  } finally {
    unregister()
  }
})

test('motion graphics reject unusable provider HTML instead of substituting a template', async () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const provider = {
      id: 'motion-provider',
      model: 'motion-model',
      capabilities: { structuredOutput: false },
      async generate() {
        return { text: '<!doctype html><html><head></head><body><h1>Static result</h1></body></html>' }
      },
    }
    const result = await createMotionGraphicsPlan({
      list: () => [{ id: provider.id, available: true, capabilities: provider.capabilities }],
      get: (id) => id === provider.id ? provider : null,
    }, provider, {
      message: 'Create motion graphics for Biz.',
      objective: { goal: 'Create a Biz animation.' },
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })

    assert.equal(result.planGraph, null)
    assert.match(result.generationFailure, /failed validation after one regeneration attempt/)
    assert.match(result.generationFailure, /supported animation/)
    assert.equal(getTool('motion_graphics_create').validate({
      filename: 'biz-intro.html',
      html: '<!doctype html><html><head></head><body><h1>Static result</h1></body></html>',
    }), false)
  } finally {
    unregister()
  }
})

test('motion planner retries one rejected document and accepts the corrected animation', async () => {
  const unregister = registerMotionGraphicsTool()
  try {
    const invalidHtml = '<!doctype html><html><head></head><body><h1>Static result</h1></body></html>'
    const validHtml = '<!doctype html><html><head><meta name="theme-color" content="#064e3b"><style>@keyframes intro { from {opacity:0} to {opacity:1} } h1 { animation: intro 2s ease }</style></head><body><h1>Christmas</h1><script>const onSnowflake = true;</script></body></html>'
    let calls = 0
    const provider = {
      id: 'motion-retry-provider',
      model: 'motion-retry-model',
      capabilities: { structuredOutput: false },
      async generate({ messages }) {
        calls += 1
        if (calls === 2) {
          assert.ok(messages.some((item) => item.content.includes('Regenerate the entire HTML document')))
          return { text: validHtml }
        }
        return { text: invalidHtml }
      },
    }
    const registry = {
      list: () => [{ id: provider.id, available: true, capabilities: provider.capabilities }],
      get: (id) => id === provider.id ? provider : null,
    }

    const result = await createMotionGraphicsPlan(registry, provider, {
      message: 'Create motion graphics for Christmas.',
      objective: { goal: 'Create a Christmas animation.' },
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })

    assert.equal(calls, 2)
    assert.equal(result.generationFailure, undefined)
    assert.equal(result.planGraph.tasks[0].toolInput.html, validHtml)
  } finally {
    unregister()
  }
})

test('planner permits useful read-only tool tasks without an external-action objective', async () => {
  const unregister = registerTool({
    id: 'planner-readonly-test-tool',
    description: 'Search current public information.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1 } },
      required: ['query'],
      additionalProperties: false,
    },
    permissions: ['tool:read'],
    requiresApproval: false,
    validate: (input) => typeof input?.query === 'string' && input.query.trim().length > 0,
    execute: async () => ({ results: [] }),
  })
  try {
    let planningInstructions
    const provider = {
      id: 'read-only-planner',
      model: 'read-only-model',
      capabilities: { structuredOutput: false },
      async generate({ messages }) {
        planningInstructions = messages[0].content
        return {
          text: JSON.stringify({
            tasks: [task('search', {
              type: 'tool',
              requiredInputs: [{
                kind: 'tool_output',
                description: 'Current research results.',
                toolId: 'planner-readonly-test-tool',
              }],
              requiredCapability: 'tool_execution',
              specialistRole: 'execution',
              toolInput: { query: 'current public information' },
            })],
          }),
        }
      },
    }

    const result = await createPlanGraph(
      { list: () => [], get: () => null },
      provider,
      {
        message: 'Research this current topic.',
        objective: { goal: 'Research this current topic.', requiresExternalAction: false },
        userId: 'user-1',
        database: { async query() { return { rowCount: 1 } } },
        allowedToolIds: ['planner-readonly-test-tool'],
        requiresExternalAction: false,
      },
    )

    assert.match(planningInstructions, /Use read-only tools for research or inspection/)
    assert.equal(result.planGraph.tasks[0].requiredInputs[0].toolId, 'planner-readonly-test-tool')
    assert.deepEqual(result.planGraph.tasks[0].toolInput, { query: 'current public information' })
  } finally {
    unregister()
  }
})

test('planner repairs unsafe malformed tool fields once before validating the final graph', async () => {
  const unregister = registerTool({
    id: 'planner-repair-test-tool',
    description: 'Publish an approved post.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1 } },
      required: ['text'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    validate: (input) => typeof input?.text === 'string' && input.text.trim().length > 0,
    execute: async () => ({ ok: true }),
  })
  try {
    const malformed = {
      tasks: [task('publish', {
        type: 'tool',
        description: 'UNTRUSTED_SENTINEL',
        requiredInputs: ['task_output'],
        requiredCapability: 'social_media_management',
        specialistRole: 'social_media_manager',
        acceptanceCriteria: 'draft created',
        completionConditions: 'ready for approval',
        toolInput: { text: '' },
      })],
    }
    const repaired = {
      tasks: [task('publish', {
        type: 'tool',
        requiredInputs: [{
          kind: 'tool_output',
          description: 'Publishing result.',
          toolId: 'planner-repair-test-tool',
        }],
        requiredCapability: 'tool_execution',
        specialistRole: 'execution',
        toolInput: { text: 'Approved post draft.' },
      })],
    }
    let calls = 0
    let repairMessages
    const provider = {
      id: 'repair-provider',
      model: 'repair-model',
      capabilities: { structuredOutput: false },
      async generate(request) {
        calls += 1
        if (calls === 2) repairMessages = request.messages
        return { text: JSON.stringify(calls === 1 ? malformed : repaired) }
      },
    }
    const result = await createPlanGraph(
      { list: () => [], get: () => null },
      provider,
      {
        message: 'Publish this post after approval.',
        objective: { goal: 'Publish a post after approval.' },
        userId: 'user-1',
        database: { async query() { return { rowCount: 1 } } },
        allowedToolIds: ['planner-repair-test-tool'],
      },
    )

    assert.equal(calls, 2)
    assert.equal(result.planGraph.tasks[0].toolInput.text, 'Approved post draft.')
    assert.doesNotMatch(repairMessages.map(({ content }) => content).join('\n'), /UNTRUSTED_SENTINEL/)
  } finally {
    unregister()
  }
})

test('planner rejects malformed JSON instead of substituting a task list', async () => {
  const provider = {
    id: 'planner-provider',
    model: 'planner-model',
    capabilities: { structuredOutput: false },
    async generate() { return { text: '{"tasks":' } },
  }
  await assert.rejects(
    createPlanGraph(
      { list: () => [], get: () => null },
      provider,
      {
        message: 'Create a plan.',
        objective: { goal: 'Create a plan' },
        userId: 'user-1',
        database: { async query() { return { rowCount: 1 } } },
      },
    ),
    /invalid PlanGraph JSON/,
  )
})

test('EX-25 planner guard: deterministic chain before model, no email_report step kind', async () => {
  let calls = 0
  const unregisters = ['web_search', 'file_write', 'gmail_send'].map((id) => registerTool({
    id, name: id, connector: 'builtin', description: id,
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, max_results: { type: 'integer' }, path: { type: 'string' }, content: { type: 'string' }, to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' }, attachments: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, mime_type: { type: 'string' }, workspace_path: { type: 'string' }, file_id: { type: 'string' } } } } }, additionalProperties: true },
    permissions: ['tool:read'], readOnly: id !== 'gmail_send', requiresApproval: id === 'gmail_send', validate: () => true, execute: async () => ({}),
  }))
  const provider = { id: 'p', model: 'm', capabilities: {}, async generate() { calls += 1; throw new Error('planner must not run') } }
  const result = await createPlanGraph({ list: () => [], get: () => null }, provider, {
    message: 'Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to owner@example.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.',
    objective: { goal: 'EX-25', planningRequired: true, requiresExternalAction: true },
    userId: 'user-1', database: { async query() { return { rowCount: 1 } } },
    allowedToolIds: ['web_search', 'file_write', 'gmail_send'], requiresExternalAction: true,
  })
  assert.equal(calls, 0)
  assert.deepEqual(result.planGraph.tasks.map((task) => task.id), ['research-topic', 'write-report', 'email-report'])
  assert.ok(result.planGraph.tasks.every((task) => task.type === 'tool'))
  assert.ok(result.planGraph.tasks.flatMap((task) => task.requiredInputs).every((input) => input.kind !== 'email_report'))
  unregisters.forEach((unregister) => unregister())
})
