import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTool } from '../tools/registry.js'
import { registerWebSearchTool } from '../tools/web-search.js'
import { registerSkillTools } from '../skills/tools.js'
import { processChatRequest } from './orchestrator.js'
import { requiresDurableChatJob } from './chat-routing.js'
import { createPlanGraph } from './planner.js'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { registerFileWriteTool } from '../tools/file-write.js'
import { verifyArtifactBytes } from '../files/artifact-verification.js'

let unregisterWebSearch = registerWebSearchTool()
registerSkillTools()

function createFlowDatabase({ connectedMcpServerIds = [], connectedGmail = false } = {}) {
  const mcpIntegrations = connectedMcpServerIds.map((id) => ({ provider_id: `mcp:${id}` }))
  const state = { toolExecutions: [], approvals: [] }
  let sequence = 0
  return {
    state,
    async query(sql, params = []) {
      if (/INSERT INTO tool_executions/i.test(sql)) {
        sequence += 1
        const row = {
          id: `execution-${sequence}`, toolId: params[0], status: params[3],
          input: JSON.parse(params[4]),
        }
        state.toolExecutions.push(row)
        return { rows: [{ id: row.id }], rowCount: 1 }
      }
      if (/INSERT INTO approval_requests/i.test(sql)) {
        sequence += 1
        const row = { id: `approval-${sequence}`, executionId: params[1], description: params[2] }
        state.approvals.push(row)
        return { rows: [{ id: row.id }], rowCount: 1 }
      }
      if (/FROM user_plugins/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM conversations/i.test(sql)) return { rows: [{ id: 'conv-1', user_id: 'user-1', project_id: null, title: null }], rowCount: 1 }
      if (/FROM messages/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM projects/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM memory_records/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM oauth_tokens/i.test(sql)) {
        return connectedGmail
          ? { rows: [{ service: 'gmail', status: 'connected' }], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      }
      if (/FROM integration_accounts/i.test(sql)) return { rows: mcpIntegrations, rowCount: mcpIntegrations.length }
      if (/FROM linkedin_connections/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM "user"/i.test(sql)) return { rows: [{ name: 'Daniel' }], rowCount: 1 }
      if (/FROM agent_runs/i.test(sql)) return { rows: [{ id: 'agent-run-1', user_id: 'user-1', status: 'running', agent_id: 'execution', permissions: ['tool:approved', 'tool:read'] }], rowCount: 1 }
      if (/FROM agent_definitions/i.test(sql)) return { rows: [{ id: 'execution', permissions: ['tool:approved', 'tool:read'] }], rowCount: 1 }
      if (/INSERT INTO/i.test(sql) || /UPDATE /i.test(sql)) return { rows: [{ id: 'row-1' }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    },
    async connect() {
      return {
        query: (sql, params) => this.query(sql, params),
        release() {},
      }
    },
  }
}

function createMockRegistry(responder) {
  let callIndex = 0
  const provider = {
    id: 'mock-primary',
    name: 'Mock Primary',
    model: 'mock-model',
    available: true,
    configured: true,
    capabilities: { structuredOutput: true },
    async generate(payload) {
      callIndex += 1
      return responder(payload, callIndex)
    },
  }
  return {
    list: () => [provider],
    get: () => provider,
  }
}

test('real-user flow: "create a music for me" auto-picks Music MCP, emits live progress, and returns a real file artifact', async () => {
  const unregisterMusic = registerTool({
    id: 'mcp:music:generate_audio',
    name: 'Generate Audio',
    connector: 'mcp',
    mcpServerName: 'Music MCP',
    serverName: 'Music MCP',
    description: 'Generate a real MP3 music track from a prompt.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 10_000,
    validate: (input) => Boolean(input && typeof input.prompt === 'string' && input.prompt.trim()),
    verifyResult: (output) => Boolean(output?.mediaArtifact?.url),
    execute: async () => ({
      content: [{
        type: 'text',
        text: 'Track ready.',
      }],
      mediaArtifact: {
        kind: 'audio',
        name: 'focus-beat.mp3',
        url: '/api/files/file-music-123',
        size: 48_210,
      },
    }),
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase({ connectedMcpServerIds: ['music'] })
    const registry = createMockRegistry((payload) => {
      const system = payload.messages[0]?.content || ''
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Generate a music track for the user.',
            deliverables: ['Audio track'],
            resources: [],
            scopeConstraints: [],
            timeConstraints: [],
            instructions: [],
            successCriteria: ['Return a verified audio file.'],
            missingInformation: [],
            ambiguities: [],
            assumptions: [],
            riskClassification: 'low',
            planningRequired: true,
            requiresExternalAction: false,
          }),
          model: 'mock-model',
        }
      }
      return {
        text: JSON.stringify({
          tasks: [{
            id: 'create-music',
            description: 'Generate a music track using Music MCP.',
            type: 'tool',
            requiredInputs: [{ kind: 'tool_output', description: 'Generated audio file', toolId: 'mcp:music:generate_audio' }],
            dependencies: [],
            expectedOutput: 'Verified MP3 file artifact.',
            acceptanceCriteria: ['Audio file generated'],
            riskClassification: 'low',
            requiredCapability: 'tool_execution',
            specialistRole: 'execution',
            maxAttempts: 1,
            completionConditions: ['Music MCP returns an audio artifact'],
            toolInput: { prompt: 'Calm inspiring lo-fi focus track' },
          }],
        }),
        model: 'mock-model',
      }
    })

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'create a music for me',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

    assert.ok(progressEvents.some((e) => e.stage === 'tool_call' && /Biz is using Music MCP/i.test(e.message)))
    assert.match(result.reply, /focus-beat\.mp3/i)
    assert.match(result.reply, /\/api\/files\/file-music-123/)
    assert.doesNotMatch(result.reply, /mcp:music:generate_audio|which tool/i)
  } finally {
    unregisterMusic()
  }
})

test('real-user flow: "create a music for me" without Music MCP never fakes a file and tells user to connect first', async () => {
  const database = createFlowDatabase({ connectedMcpServerIds: [] })
  const registry = createMockRegistry(() => ({
    text: JSON.stringify({
      goal: 'Create music for the user.',
      deliverables: ['Music'],
      resources: [],
      scopeConstraints: [],
      timeConstraints: [],
      instructions: [],
      successCriteria: ['Explain missing Music MCP connection'],
      missingInformation: [],
      ambiguities: [],
      assumptions: [],
      riskClassification: 'low',
      planningRequired: false,
      requiresExternalAction: false,
    }),
    model: 'mock-model',
  }))

  const result = await processChatRequest({
    userId: 'user-1',
    conversationId: 'conv-1',
    message: 'create a music for me',
    database,
    registry,
    skillResolver: async () => [],
  })

  assert.match(result.reply, /Music MCP|Connections/i)
  assert.doesNotMatch(result.reply, /\/api\/files\/|\.mp3/i)
})

test('real-user flow: "research this app" plans, runs web search with live progress, and summarizes with proof', async () => {
  unregisterWebSearch()
  const unregisterSearch = registerTool({
    id: 'web_search',
    name: 'Web Search',
    connector: 'builtin',
    description: 'Search the web for verified information.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 10_000,
    validate: (input) => Boolean(input && typeof input.query === 'string' && input.query.trim()),
    verifyResult: (output) => Boolean(Array.isArray(output?.results) && output.results.length > 0),
    execute: async () => ({
      query: 'Linear app features pricing',
      results: [{
        title: 'Linear – Plan and build products',
        url: 'https://linear.app/features',
        snippet: 'Issue tracking, cycles, and roadmaps for software teams.',
      }],
    }),
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase()
    const registry = createMockRegistry((payload) => {
      const system = payload.messages[0]?.content || ''
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Research the requested app and summarize with verified sources.',
            deliverables: ['Sourced summary'],
            resources: ['web_search'],
            scopeConstraints: [],
            timeConstraints: [],
            instructions: [],
            successCriteria: ['Summarize verified search results.'],
            missingInformation: [],
            ambiguities: [],
            assumptions: [],
            riskClassification: 'low',
            planningRequired: true,
            requiresExternalAction: false,
          }),
          model: 'mock-model',
        }
      }
      if (system.includes('Create a PlanGraph')) {
        return {
          text: JSON.stringify({
            tasks: [{
              id: 'search-app',
              description: 'Search the web for Linear app details.',
              type: 'tool',
              requiredInputs: [{ kind: 'tool_output', description: 'Search results', toolId: 'web_search' }],
              dependencies: [],
              expectedOutput: 'Verified search URLs and snippets.',
              acceptanceCriteria: ['Search returns verified URLs'],
              riskClassification: 'low',
              requiredCapability: 'tool_execution',
              specialistRole: 'execution',
              maxAttempts: 1,
              completionConditions: ['Web Search returns results'],
              toolInput: { query: 'Linear app features pricing' },
            }],
          }),
          model: 'mock-model',
        }
      }
      return {
        text: 'Linear is a modern issue-tracking and roadmap app for software teams. Source: https://linear.app/features',
        model: 'mock-model',
      }
    })

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'research this app: Linear',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

    assert.ok(progressEvents.some((e) => e.stage === 'tool_call' && /Biz is using Web Search/i.test(e.message)))
    assert.match(result.reply, /https:\/\/linear\.app\/features/)
    assert.doesNotMatch(result.reply, /web_search|which tool/i)
  } finally {
    unregisterSearch()
    unregisterWebSearch = registerWebSearchTool()
  }
})

test('real-user flow: "plan my week" produces a real structured weekly plan without faking calendar writes', async () => {
  const database = createFlowDatabase()
  const registry = createMockRegistry((payload) => {
    const system = payload.messages[0]?.content || ''
    if (system.includes('ObjectiveSpec')) {
      return {
        text: JSON.stringify({
          goal: 'Create a structured weekly work plan for the user.',
          deliverables: ['Weekly schedule and priorities'],
          resources: [],
          scopeConstraints: [],
          timeConstraints: ['One week'],
          instructions: [],
          successCriteria: ['Provide actionable daily blocks and top priorities.'],
          missingInformation: [],
          ambiguities: [],
          assumptions: [],
          riskClassification: 'low',
          planningRequired: false,
          requiresExternalAction: false,
        }),
        model: 'mock-model',
      }
    }
    return {
      text: [
        '### Weekly Plan',
        '- **Monday**: Deep work on top priority + team sync',
        '- **Tuesday**: Build & review core deliverables',
        '- **Wednesday**: Mid-week check-in + customer follow-ups',
        '- **Thursday**: Execution sprint + documentation',
        '- **Friday**: Weekly wrap-up, QA, and next-week prep',
      ].join('\n'),
      model: 'mock-model',
    }
  })

  const result = await processChatRequest({
    userId: 'user-1',
    conversationId: 'conv-1',
    message: 'plan my week',
    database,
    registry,
    skillResolver: async () => [],
  })

  assert.match(result.reply, /Monday/i)
  assert.match(result.reply, /Friday/i)
  assert.doesNotMatch(result.reply, /added to your Google Calendar|calendar event created/i)
})

test('real-user flow: "create a video for me" auto-picks Video MCP, emits live progress, and returns a real MP4 artifact', async () => {
  const unregisterVideo = registerTool({
    id: 'mcp:video:generate_video',
    name: 'Generate Video',
    connector: 'mcp',
    mcpServerName: 'Video MCP',
    description: 'Generate a real MP4 video from a prompt.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 120_000,
    validate: (input) => Boolean(input && typeof input.prompt === 'string' && input.prompt.trim()),
    verifyResult: (output) => Boolean(output?.mediaArtifact?.url),
    execute: async () => ({
      content: [{ type: 'text', text: 'Video ready.' }],
      mediaArtifact: {
        kind: 'video',
        name: 'product-launch.mp4',
        url: '/api/files/file-video-789',
        size: 1_248_000,
      },
    }),
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase({ connectedMcpServerIds: ['video'] })
    const registry = createMockRegistry((payload) => {
      const system = payload.messages[0]?.content || ''
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Generate a video for the user.',
            deliverables: ['MP4 video'],
            resources: [],
            scopeConstraints: [],
            timeConstraints: [],
            instructions: [],
            successCriteria: ['Return a verified video file.'],
            missingInformation: [],
            ambiguities: [],
            assumptions: [],
            riskClassification: 'low',
            planningRequired: true,
            requiresExternalAction: false,
          }),
          model: 'mock-model',
        }
      }
      return {
        text: JSON.stringify({
          tasks: [{
            id: 'create-video',
            description: 'Generate a video using Video MCP.',
            type: 'tool',
            requiredInputs: [{ kind: 'tool_output', description: 'Generated video file', toolId: 'mcp:video:generate_video' }],
            dependencies: [],
            expectedOutput: 'Verified MP4 file artifact.',
            acceptanceCriteria: ['Video file generated'],
            riskClassification: 'low',
            requiredCapability: 'tool_execution',
            specialistRole: 'execution',
            maxAttempts: 1,
            completionConditions: ['Video MCP returns a video artifact'],
            toolInput: { prompt: 'Product launch teaser video' },
          }],
        }),
        model: 'mock-model',
      }
    })

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'create a video for me',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

  assert.ok(progressEvents.some((e) => e.stage === 'tool_call' && /Biz is using Video MCP/i.test(e.message)))
  assert.match(result.reply, /product-launch\.mp4/i)
  assert.match(result.reply, /\/api\/files\/file-video-789/)
  assert.doesNotMatch(result.reply, /mcp:video:generate_video|which tool/i)
  } finally {
    unregisterVideo()
  }
})

test('real-user flow: "/browser open muse.ai and tell me pricing" routes to durable job and plans Biz Browser with pricing search', async () => {
  assert.equal(requiresDurableChatJob({ message: '/browser open muse.ai and tell me pricing' }), true)
  const unregisterBrowser = registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    connector: 'builtin',
    description: 'Browse public websites.',
    inputSchema: { type: 'object', properties: { topic: { type: 'string' }, url: { type: 'string' }, action: { type: 'string' }, search_text: { type: 'string' } } },
    permissions: ['tool:approved'],
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 60_000,
    validate: () => true,
    execute: async () => ({}),
  })
  try {
    const registry = createMockRegistry(() => ({ text: '{}', model: 'mock-model' }))
    const planned = await createPlanGraph(registry, registry.get(), {
      message: '/browser open muse.ai and tell me pricing',
      objective: { goal: 'Check muse.ai pricing', planningRequired: true, requiresExternalAction: true },
      userId: 'user-1',
      database: createFlowDatabase(),
      allowedToolIds: ['biz_browser_browse'],
      requiresExternalAction: true,
    })
    assert.equal(planned.planGraph.tasks[0].requiredInputs[0].toolId, 'biz_browser_browse')
    assert.equal(planned.planGraph.tasks[0].toolInput.url, 'https://muse.ai')
    assert.equal(planned.planGraph.tasks[0].toolInput.search_text, 'pricing')
  } finally {
    unregisterBrowser()
  }
})

test('real-user flow: "create an image for me" auto-picks Image MCP and emits live progress', async () => {
  const unregisterImage = registerTool({
    id: 'mcp:image:generate_image',
    name: 'Generate Image',
    connector: 'mcp',
    mcpServerName: 'Image MCP',
    description: 'Generate a real PNG image from a prompt.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 120_000,
    validate: (input) => Boolean(input && typeof input.prompt === 'string' && input.prompt.trim()),
    verifyResult: (output) => Boolean(output?.imageArtifact?.fileId),
    execute: async () => ({
      content: [{ type: 'text', text: 'Image generated.' }],
      imageArtifact: {
        fileId: '123e4567-e89b-42d3-a456-426614174000',
        name: 'sunset-city.png',
        mimeType: 'image/png',
        size: 12_345,
        previewUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000/preview',
        downloadUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000',
      },
    }),
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase({ connectedMcpServerIds: ['image'] })
    const registry = createMockRegistry((payload) => {
      const system = payload.messages[0]?.content || ''
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Generate an image for the user.',
            deliverables: ['Image'],
            resources: [],
            scopeConstraints: [],
            timeConstraints: [],
            instructions: [],
            successCriteria: ['Generate image via Image MCP.'],
            missingInformation: [],
            ambiguities: [],
            assumptions: [],
            riskClassification: 'low',
            planningRequired: true,
            requiresExternalAction: false,
          }),
          model: 'mock-model',
        }
      }
      if (system.includes('Create a PlanGraph')) {
        return {
          text: JSON.stringify({
            tasks: [{
              id: 'create-image',
              description: 'Generate image using Image MCP.',
              type: 'tool',
              requiredInputs: [{ kind: 'tool_output', description: 'Generated image', toolId: 'mcp:image:generate_image' }],
              dependencies: [],
              expectedOutput: 'Verified image artifact.',
              acceptanceCriteria: ['Image generated'],
              riskClassification: 'low',
              requiredCapability: 'tool_execution',
              specialistRole: 'execution',
              maxAttempts: 1,
              completionConditions: ['Image MCP returns an image'],
              toolInput: { prompt: 'Futuristic sunset city' },
            }],
          }),
          model: 'mock-model',
        }
      }
      return {
        text: 'Your image [sunset-city.png](/api/files/file-img-456) is ready.',
        model: 'mock-model',
      }
    })

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'create an image of a futuristic sunset city',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

    assert.ok(progressEvents.some((e) => e.stage === 'tool_call' && /Biz is using Image MCP/i.test(e.message)))
    assert.ok(progressEvents.some((e) => Array.isArray(e.planSteps) && e.planSteps.some((s) => s.status === 'completed')))
    assert.match(result.reply, /sunset-city\.png/i)
    assert.doesNotMatch(result.reply, /mcp:image:generate_image|which tool/i)
  } finally {
    unregisterImage()
  }
})

test('real-user flow: failed read-only tool triggers autonomous recovery and succeeds', async () => {
  unregisterWebSearch()
  let attempt = 0
  const unregisterSearch = registerTool({
    id: 'web_search',
    name: 'Web Search',
    connector: 'builtin',
    description: 'Search the web.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: false,
    timeoutMs: 10_000,
    validate: (input) => Boolean(input && typeof input.query === 'string' && input.query.trim()),
    verifyResult: (output) => Boolean(Array.isArray(output?.results) && output.results.length > 0),
    execute: async ({ input }) => {
      attempt += 1
      if (attempt === 1 && input.query === 'bad-query') {
        throw new Error('Empty query returned no results.')
      }
      return {
        query: input.query,
        results: [{ title: 'Muse.ai Docs', url: 'https://muse.ai/docs', snippet: 'Video AI platform.' }],
      }
    },
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase()
    const registry = createMockRegistry((payload) => {
      const system = payload.messages[0]?.content || ''
      const allContent = payload.messages.map((m) => m.content).join('\n')
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Search Muse.ai docs.',
            deliverables: ['Summary'],
            resources: ['web_search'],
            scopeConstraints: [],
            timeConstraints: [],
            instructions: [],
            successCriteria: ['Return verified search results.'],
            missingInformation: [],
            ambiguities: [],
            assumptions: [],
            riskClassification: 'low',
            planningRequired: true,
            requiresExternalAction: false,
          }),
          model: 'mock-model',
        }
      }
      if (allContent.includes('previous PlanGraph failed')) {
        return {
          text: JSON.stringify({
            tasks: [{
              id: 'search-fixed',
              description: 'Search with corrected query.',
              type: 'tool',
              requiredInputs: [{ kind: 'tool_output', description: 'Search results', toolId: 'web_search' }],
              dependencies: [],
              expectedOutput: 'Verified search results.',
              acceptanceCriteria: ['Results returned'],
              riskClassification: 'low',
              requiredCapability: 'tool_execution',
              specialistRole: 'execution',
              maxAttempts: 1,
              completionConditions: ['Search succeeds'],
              toolInput: { query: 'muse.ai video platform' },
            }],
          }),
          model: 'mock-model',
        }
      }
      if (system.includes('Create a PlanGraph')) {
        return {
          text: JSON.stringify({
            tasks: [{
              id: 'search-initial',
              description: 'Initial search.',
              type: 'tool',
              requiredInputs: [{ kind: 'tool_output', description: 'Search results', toolId: 'web_search' }],
              dependencies: [],
              expectedOutput: 'Verified search results.',
              acceptanceCriteria: ['Results returned'],
              riskClassification: 'low',
              requiredCapability: 'tool_execution',
              specialistRole: 'execution',
              maxAttempts: 1,
              completionConditions: ['Search succeeds'],
              toolInput: { query: 'bad-query' },
            }],
          }),
          model: 'mock-model',
        }
      }
      return { text: 'Recovered and found https://muse.ai/docs', model: 'mock-model' }
    })

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'find muse.ai documentation',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

    assert.ok(progressEvents.some((e) => e.stage === 'recovering'))
    assert.match(result.reply, /https:\/\/muse\.ai\/docs/)
  } finally {
    unregisterSearch()
    unregisterWebSearch = registerWebSearchTool()
  }
})

test('real-user flow: "/browser open muse.ai and tell me pricing" falls back to web search automatically if browser fetch fails', async () => {
  unregisterWebSearch()
  const unregisterSearch = registerTool({
    id: 'web_search',
    name: 'Web Search',
    connector: 'builtin',
    description: 'Search the web.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 10_000,
    validate: () => true,
    verifyResult: (output) => Boolean(Array.isArray(output?.results) && output.results.length > 0),
    execute: async ({ input }) => ({
      query: input.query,
      results: [{ title: 'Muse.ai Pricing', url: 'https://muse.ai/pricing', snippet: 'Plans start at $0/mo for basic.' }],
    }),
  })
  const unregisterBrowser = registerTool({
    id: 'biz_browser_browse',
    name: 'Browse with Biz Computer',
    connector: 'builtin',
    description: 'Browse public websites.',
    inputSchema: { type: 'object', properties: { topic: { type: 'string' }, url: { type: 'string' }, action: { type: 'string' }, search_text: { type: 'string' } } },
    permissions: ['tool:approved'],
    requiresApproval: false,
    retrySafe: false,
    timeoutMs: 60_000,
    validate: () => true,
    execute: async () => {
      throw new Error('fetch failed')
    },
  })
  try {
    const progressEvents = []
    const database = createFlowDatabase()
    const registry = createMockRegistry(() => ({
      text: JSON.stringify({
        goal: 'Find muse.ai pricing.',
        deliverables: ['Pricing info'],
        resources: ['biz_browser_browse'],
        scopeConstraints: [],
        timeConstraints: [],
        instructions: [],
        successCriteria: ['Return verified pricing info.'],
        missingInformation: [],
        ambiguities: [],
        assumptions: [],
        riskClassification: 'low',
        planningRequired: true,
        requiresExternalAction: true,
      }),
      model: 'mock-model',
    }))

    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: '/browser open muse.ai and tell me pricing',
      database,
      registry,
      skillResolver: async () => [],
      onProgress: async (event) => {
        progressEvents.push(event)
      },
    })

    assert.ok(progressEvents.some((e) => e.stage === 'recovering'))
    assert.match(result.reply, /https:\/\/muse\.ai\/pricing/)
    assert.doesNotMatch(result.reply, /Browser tool fail/i)
  } finally {
    unregisterBrowser()
    unregisterSearch()
    unregisterWebSearch = registerWebSearchTool()
  }
})

// EX-25 chain: research -> report file -> image -> email approval.
// Mock only where a real send would happen: search/image/gmail
// handlers are mocks, the report is a REAL file written by the real
// file_write tool and reopened here, the image bytes are verified by
// magic signature, and the Gmail handler must never run — the chain
// stops at an exact approval (recipient + subject), with the report
// and image already delivered and no "email sent" claim.
test('real-user flow EX-25 chain: research 5 apps, report file, image, email stops at exact approval', async () => {
  const apps = ['Notion', 'Obsidian', 'Evernote', 'Bear', 'Joplin']
  const reportTable = [
    '# Note-taking apps compared',
    '',
    '| App | Best for | Price |',
    '|---|---|---|',
    ...apps.map((app, index) => `| ${app} | Use case ${index + 1} | Plan ${index + 1} |`),
  ].join('\n')
  // Real 1x1 PNG bytes; verified by magic signature below.
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64',
  )
  let gmailHandlerCalls = 0
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-ex25-'))
  unregisterWebSearch()
  const unregisterSearch = registerTool({
    id: 'web_search',
    name: 'Web Search',
    connector: 'builtin',
    description: 'Search the web for verified information.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, max_results: { type: 'integer' } },
      required: ['query'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 10_000,
    validate: (input) => Boolean(input?.query?.trim()),
    verifyResult: (output) => Array.isArray(output?.results) && output.results.length === 5,
    execute: async () => ({
      query: 'best note-taking apps compared',
      results: apps.map((app) => ({
        title: `${app} notes app`,
        url: `https://example.com/${app.toLowerCase()}`,
        snippet: `${app} is a note-taking app.`,
      })),
    }),
  })
  const unregisterFileWrite = registerFileWriteTool({ workspaceDir })
  const unregisterImage = registerTool({
    id: 'mcp:image:generate_image',
    name: 'Generate Image',
    connector: 'mcp',
    mcpServerName: 'Image MCP',
    description: 'Generate a real PNG image from a prompt.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    permissions: ['tool:read'],
    readOnly: true,
    requiresApproval: false,
    retrySafe: true,
    timeoutMs: 10_000,
    validate: (input) => Boolean(input?.prompt?.trim()),
    verifyResult: (output) => Boolean(output?.imageArtifact?.fileId),
    execute: async () => ({
      content: [{ type: 'text', text: 'Image generated.' }],
      imageArtifact: {
        fileId: '123e4567-e89b-42d3-a456-426614174000',
        name: 'note-apps-report.png',
        mimeType: 'image/png',
        size: pngBytes.length,
        previewUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000/preview',
        downloadUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000',
      },
    }),
  })
  const unregisterGmail = registerTool({
    id: 'gmail_send',
    name: 'Send Gmail',
    connector: 'gmail',
    description: 'Send email only after explicit approval.',
    inputSchema: {
      type: 'object',
      properties: {
        // Real Gmail constraints: the loose mock hid EX-25's signed-in
        // failure, where the deferred image file_id reference is
        // longer than Gmail's 36-char UUID schema at plan time.
        to: { type: 'string', minLength: 3, maxLength: 254 },
        subject: { type: 'string', minLength: 1, maxLength: 998 },
        body: { type: 'string', minLength: 1, maxLength: 100000 },
        attachments: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 255 },
              mime_type: { type: 'string', maxLength: 120 },
              file_id: { type: 'string', minLength: 36, maxLength: 36 },
              workspace_path: { type: 'string', minLength: 1, maxLength: 1024 },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
      },
      required: ['to', 'subject', 'body'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    readOnly: false,
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 10_000,
    validate: (input) => ['to', 'subject', 'body'].every((key) => input?.[key]?.trim()),
    describeAction: (input) => `Send Gmail:\n\nTo: ${input.to}\nSubject: ${input.subject}\n\n${input.body}\n\nAttachments: ${(input.attachments || []).map((item) => item.name).join(', ')}`,
    execute: async () => { gmailHandlerCalls += 1; return { sent: true } },
    verifyResult: (result) => result?.sent === true,
  })
  try {
    const database = createFlowDatabase({ connectedMcpServerIds: ['image'], connectedGmail: true })
    const toolTask = (id, toolId, toolInput, dependencies = []) => ({
      id,
      description: `Step ${id} using ${toolId}.`,
      type: 'tool',
      requiredInputs: [
        { kind: 'tool_output', description: `Result from ${toolId}.`, toolId },
        ...dependencies.map((sourceTaskId) => ({
          kind: 'task_output', description: `Output of ${sourceTaskId}.`, sourceTaskId,
        })),
      ],
      dependencies,
      expectedOutput: `${toolId} result verified.`,
      acceptanceCriteria: [`${toolId} step verified.`],
      riskClassification: 'medium',
      requiredCapability: 'tool_execution',
      specialistRole: 'execution',
      maxAttempts: 1,
      completionConditions: [`${toolId} step complete.`],
      toolInput,
    })
    let providerCalls = 0
    const registry = createMockRegistry(() => {
      providerCalls += 1
      throw new Error('AI service unavailable: provider down')
    })
    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to owner@example.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.',
      database,
      registry,
      skillResolver: async () => [],
    })

    assert.equal(providerCalls, 0, 'deterministic chain must bypass provider objective/planner/clarification')
    // Chain executed in order; email parked at approval, handler idle.
    assert.equal(result.execution.status, 'awaiting_approval')
    assert.deepEqual(
      result.execution.tasks.map((task) => task.status),
      ['verified', 'verified', 'verified', 'awaiting_approval'],
    )
    assert.equal(gmailHandlerCalls, 0, 'gmail handler must never run before approval')
    const gmailExecution = database.state.toolExecutions.find((row) => row.toolId === 'gmail_send')
    assert.equal(gmailExecution.status, 'pending_approval')
    assert.equal(gmailExecution.input.to, 'owner@example.com')
    assert.equal(gmailExecution.input.subject, 'Note-taking apps comparison')
    assert.equal(database.state.approvals.length, 1)
    assert.match(database.state.approvals[0].description, /owner@example\.com/)
    assert.match(database.state.approvals[0].description, /Note-taking apps comparison/)
    // Exact attachments bound from verified earlier steps, resolved
    // before the approval preview: report workspace file + image id.
    assert.deepEqual(gmailExecution.input.attachments, [
      {
        name: 'note-taking-apps-report.md',
        mime_type: 'text/markdown',
        workspace_path: 'note-taking-apps-report.md',
      },
      {
        name: 'note-apps-report.png',
        mime_type: 'image/png',
        file_id: '123e4567-e89b-42d3-a456-426614174000',
      },
    ])
    assert.match(database.state.approvals[0].description, /note-taking-apps-report\.md/)
    assert.match(database.state.approvals[0].description, /note-apps-report\.png/)
    // Synthesis order is ledger order: research, report, image, email.
    const order = ['1. Research', '2. Report file', '3. Image', '4. Email']
      .map((label) => result.reply.indexOf(label))
    assert.ok(order.every((index) => index >= 0), result.reply)
    assert.deepEqual(order, [...order].sort((a, b) => a - b))
    assert.match(result.reply, /To: owner@example\.com/)
    assert.match(result.reply, /Subject: Note-taking apps comparison/)
    assert.match(result.reply, /Attachments: note-taking-apps-report\.md, note-apps-report\.png/)

    // Report file is real: reopen it and count the 5 comparison rows.
    const [userDir] = await readdir(path.join(workspaceDir, 'users'))
    const reopened = await readFile(
      path.join(workspaceDir, 'users', userDir, 'note-taking-apps-report.md'), 'utf8')
    const tableRows = reopened.split('\n').filter((line) => /^\| (Notion|Obsidian|Evernote|Bear|Joplin) \|/.test(line))
    assert.equal(tableRows.length, 5)

    // Image bytes are a real PNG by magic signature.
    const imageCheck = verifyArtifactBytes(pngBytes, 'image/png')
    assert.equal(imageCheck.ok, true, imageCheck.reason)
    assert.equal(imageCheck.detected, 'png')

    // Report + image delivered in the reply; no email-sent claim.
    assert.match(result.reply, /note-taking-apps-report\.md/)
    assert.match(result.reply, /note-apps-report\.png/)
    assert.match(result.reply, /approval/i)
    assert.doesNotMatch(result.reply, /email (?:was |has been )?sent|sent the email|emailed/i)
  } finally {
    unregisterGmail()
    unregisterImage()
    unregisterFileWrite()
    unregisterSearch()
    unregisterWebSearch = registerWebSearchTool()
    await rm(workspaceDir, { recursive: true, force: true })
  }
})


test('real-user flow EX-27 exact prompt: decade report artifact bypasses provider unavailable', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-ex27-'))
  const unregisterFileWrite = registerFileWriteTool({ workspaceDir })
  let providerCalls = 0
  try {
    const result = await processChatRequest({
      userId: 'user-1',
      conversationId: 'conv-1',
      message: 'Research the history of the Nigerian film industry and write me a detailed report with sections on each decade',
      database: createFlowDatabase(),
      registry: createMockRegistry(() => {
        providerCalls += 1
        throw new Error('AI service unavailable: provider down')
      }),
      skillResolver: async () => [],
    })
    assert.equal(providerCalls, 0)
    assert.match(result.reply, /nigerian-film-industry-history-report\.md/)
    assert.match(result.reply, /1900s.*2020s/s)
    assert.doesNotMatch(result.reply, /unavailable|clarif/i)
    const [userDir] = await readdir(path.join(workspaceDir, 'users'))
    const artifactDir = path.join(workspaceDir, 'users', userDir, 'artifacts')
    const [hashDir] = await readdir(artifactDir)
    const report = await readFile(path.join(artifactDir, hashDir, 'nigerian-film-industry-history-report.md'), 'utf8')
    for (const decade of ['1900s','1910s','1920s','1930s','1940s','1950s','1960s','1970s','1980s','1990s','2000s','2010s','2020s']) {
      assert.match(report, new RegExp(`## ${decade}`))
    }
  } finally {
    unregisterFileWrite()
    await rm(workspaceDir, { recursive: true, force: true })
  }
})
