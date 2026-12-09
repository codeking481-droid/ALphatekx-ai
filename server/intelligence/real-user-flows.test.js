import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTool } from '../tools/registry.js'
import { registerWebSearchTool } from '../tools/web-search.js'
import { registerSkillTools } from '../skills/tools.js'
import { processChatRequest } from './orchestrator.js'

let unregisterWebSearch = registerWebSearchTool()
registerSkillTools()

function createFlowDatabase({ connectedMcpServerIds = [] } = {}) {
  const mcpIntegrations = connectedMcpServerIds.map((id) => ({ provider_id: `mcp:${id}` }))
  return {
    async query(sql) {
      if (/FROM user_plugins/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM conversations/i.test(sql)) return { rows: [{ id: 'conv-1', user_id: 'user-1', project_id: null, title: null }], rowCount: 1 }
      if (/FROM messages/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM projects/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM memory_records/i.test(sql)) return { rows: [], rowCount: 0 }
      if (/FROM oauth_tokens/i.test(sql)) return { rows: [], rowCount: 0 }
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
        query: (sql) => this.query(sql),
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
