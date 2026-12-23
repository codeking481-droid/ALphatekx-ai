import test from 'node:test'
import assert from 'node:assert/strict'
import Jimp from 'jimp'
import { Readable } from 'node:stream'
import { completeAgentTask } from '../agents/manager.js'
import { decryptCredential, encryptCredential } from '../integrations/credential-vault.js'
import { getTool, listTools, withScopedTools } from '../tools/registry.js'
import { buildMcpTestResult, connectMcpConfig, connectMcpServer, listMcpServers, loadUserMcpTools, refreshAllMcpToolBooks, refreshMcpServer, setMcpToolEnabled, withUserMcpTools } from './registry.js'

const serverId = 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e'

test('per-user MCP tools share the registry and retain generic approval policy', async () => {
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Workspace',
    url: 'https://mcp.example.com/mcp',
    apiKey: 'secret-key',
    tools: [
      { name: 'search_pages', description: 'Search pages', inputSchema: { type: 'object', properties: {} }, requiresApproval: false },
      { name: 'create_page', description: 'Create a page', inputSchema: { type: 'object', properties: {} }, requiresApproval: true },
      { name: 'hidden_page', description: 'Read a hidden page', inputSchema: { type: 'object', properties: {} }, requiresApproval: false, enabled: false },
    ],
  }))
  const database = {
    async query(_sql, params) {
      assert.deepEqual(params, ['user-1'])
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const calls = []
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async (request) => {
      calls.push(request)
      return { content: [{ type: 'text', text: 'ok' }] }
    },
  })

  await withScopedTools(tools, async () => {
    const listed = listTools().filter(({ connector }) => connector === 'mcp')
    assert.equal(listed.length, 2)
    assert.equal(listed.some(({ name }) => name.includes('hidden_page')), false)
    assert.equal(listed.find(({ id }) => id.includes('search_pages')).requiresApproval, false)
    assert.equal(listed.find(({ id }) => id.includes('create_page')).requiresApproval, true)
    assert.equal(listed.find(({ id }) => id.includes('search_pages')).readOnly, true)
    assert.equal(listed.find(({ id }) => id.includes('create_page')).readOnly, false)
    assert.equal(listed.find(({ id }) => id.includes('search_pages')).mcpServerName, 'Workspace')
    assert.equal(listed.find(({ id }) => id.includes('search_pages')).mcpToolName, 'search_pages')
    assert.ok(listed.every((tool) => !JSON.stringify(tool).includes('secret-key')))

    const createTool = listed.find(({ id }) => id.includes('create_page'))
    assert.deepEqual(await getTool(createTool.id).execute({ input: { title: 'Launch' } }), {
      content: [{ type: 'text', text: 'ok' }],
    })
  })
  assert.equal(calls[0].toolName, 'create_page')
  assert.equal(calls[0].apiKey, 'secret-key')
})

test('loading scoped user MCP tools does not sync the full application catalog on every chat', async () => {
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Workspace',
    url: 'https://mcp.example.com/mcp',
    apiKey: 'secret-key',
    tools: [{
      name: 'search_pages',
      description: 'Search pages',
      inputSchema: { type: 'object', properties: {} },
      requiresApproval: false,
    }],
  }))
  const database = {
    async query(sql) {
      if (sql.includes('FROM integration_accounts')) {
        return {
          rows: [{
            provider_id: `mcp:${serverId}`,
            encrypted_credentials: sealed.value,
            credential_key_version: sealed.version,
          }],
        }
      }
      throw new Error(`Tool loading should not write application tool definitions: ${sql}`)
    },
  }
  await withUserMcpTools({ userId: 'user-1', database }, async () => {
    assert.ok(listTools().some(({ connector, mcpToolName }) =>
      connector === 'mcp' && mcpToolName === 'search_pages'))
  })
})

test('users can disable MCP tools and down-server errors name their connector', async () => {
  const credentials = {
    serverId,
    name: 'Workspace',
    url: 'https://mcp.example.com/mcp',
    apiKey: '',
    headers: {},
    tools: [{
      name: 'search_pages',
      description: 'Search pages',
      inputSchema: { type: 'object', properties: {} },
      requiresApproval: false,
    }],
  }
  let sealed = encryptCredential(JSON.stringify(credentials))
  const database = {
    async query(sql, values) {
      if (sql.includes('SELECT provider_id, encrypted_credentials')) {
        return { rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }] }
      }
      if (sql.includes('SELECT encrypted_credentials')) {
        assert.deepEqual(values, ['user-1', `mcp:${serverId}`])
        return { rows: [{ encrypted_credentials: sealed.value, credential_key_version: sealed.version }] }
      }
      if (sql.includes('UPDATE integration_accounts')) {
        sealed = { value: values[2], version: values[3] }
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  await setMcpToolEnabled({ userId: 'user-1', serverId, toolName: 'search_pages', enabled: false, database })
  const disabledTools = await loadUserMcpTools({ userId: 'user-1', database })
  assert.equal(disabledTools.length, 0)

  credentials.tools[0].enabled = true
  sealed = encryptCredential(JSON.stringify(credentials))
  const failingTools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
  })
  await withScopedTools(failingTools, async () => {
    const tool = listTools().find(({ connector }) => connector === 'mcp')
    await assert.rejects(
      getTool(tool.id).execute({ input: {} }),
      /MCP server Workspace is offline; tool search_pages failed: connect ECONNREFUSED/,
    )
  })

  const httpFailureTools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => {
      throw Object.assign(new Error('MCP server returned HTTP 503 Service Unavailable.'), { status: 503 })
    },
  })
  await withScopedTools(httpFailureTools, async () => {
    const tool = listTools().find(({ connector }) => connector === 'mcp')
    await assert.rejects(
      getTool(tool.id).execute({ input: {} }),
      /MCP server Workspace is offline; tool search_pages failed: MCP server returned HTTP 503 Service Unavailable/,
    )
  })
})

test('MCP connection failure is saved with a sanitized Failed status', async () => {
  let savedCredentials
  const database = {
    async query(sql, values) {
      if (sql.includes('SELECT provider_id')) return { rows: [] }
      assert.match(sql, /INSERT INTO integration_accounts/)
      savedCredentials = JSON.parse(decryptCredential({
        value: values[2],
        version: values[3],
      }))
      return { rowCount: 1 }
    },
  }
  const result = await connectMcpServer({
    userId: 'user-1',
    name: 'Pipedream',
    url: 'https://mcp.example.com/mcp',
    apiKey: '',
    headers: {},
    database,
    validateUrlImpl: async (url) => ({ url: new URL(url), addresses: [{ address: '93.184.216.34', family: 4 }] }),
    discoverServerImpl: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
  })
  assert.equal(result.status, 'failed')
  assert.match(result.lastError, /ECONNREFUSED/)
  assert.equal(savedCredentials.connectionStatus, 'failed')
  assert.equal(savedCredentials.tools.length, 0)
})

test('connecting an MCP server deduplicates aliases and saves friendly names in the Tool Book', async () => {
  const inserts = []
  const database = {
    async query(sql, values) {
      if (sql.includes('SELECT provider_id')) return { rows: [] }
      if (sql.includes('INSERT INTO integration_accounts')) return { rowCount: 1, rows: [] }
      if (sql.includes('INSERT INTO tool_definitions')) {
        inserts.push({ sql, values })
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected Tool Book query: ${sql}`)
    },
  }
  const server = await connectMcpServer({
    userId: 'user-1', name: 'Music MCP', url: 'https://music.example.com/mcp', database,
    validateUrlImpl: async (value) => ({ url: new URL(value) }),
    listToolsImpl: async () => [
      { name: 'music_mcp__generateaudio_18a1abc7', description: 'Generate music audio', inputSchema: { type: 'object', properties: {} } },
      { name: 'music__generateaudio_18a1abc7', description: 'Duplicate generate music audio', inputSchema: { type: 'object', properties: {} } },
      { name: 'image_mcp__isolatespeech_9c1501e7', description: 'Isolate speech', inputSchema: { type: 'object', properties: {} } },
    ],
  })
  assert.equal(server.status, 'connected')
  assert.equal(server.toolsCount, 2)
  assert.equal(inserts.length, 2)
  assert.ok(inserts.every(({ sql }) => /ON CONFLICT \(id\) DO UPDATE/.test(sql)))
  assert.ok(inserts.every(({ values }) => values[2] === 'Music MCP'))
  assert.ok(inserts.some(({ values }) => values[1] === 'Generate Audio'))
  assert.ok(inserts.some(({ values }) => values[1] === 'Isolate Speech'))
  assert.ok(inserts.every(({ values }) => !/music_mcp__|image_mcp__|18a1abc7|9c1501e7/.test(values[1])))
})

test('Connections Tool Book refresh visits every server when Connections loads', async () => {
  const servers = ['Tool One', 'Tool Two'].map((name, index) => {
    const credentials = encryptCredential(JSON.stringify({
      serverId: `00000000-0000-4000-8000-00000000000${index + 1}`,
      name, url: `https://${name.toLowerCase().replace(' ', '')}.example.com/mcp`, tools: [],
    }))
    return {
      provider_id: `mcp:${index}`,
      encrypted_credentials: credentials.value,
      credential_key_version: credentials.version,
    }
  })
  const refreshed = []
  const result = await refreshAllMcpToolBooks({
    userId: 'user-1',
    database: { query: async () => ({ rows: servers }) },
    refreshImpl: async ({ serverId }) => { refreshed.push(serverId); return { id: serverId, status: 'connected' } },
  })
  assert.equal(refreshed.length, 2)
  assert.equal(result.length, 2)
})

test('MCP config import accepts remote HTTP and stdio entries without sending stdio to cloud tools', async () => {
  const connected = []
  const result = await connectMcpConfig({
    userId: 'user-1',
    config: {
      mcpServers: {
        github: { url: 'https://mcp.example.com/github', type: 'http', headers: { 'X-API-Key': 'secret' } },
        images: { url: 'https://mcp.example.com/images' },
      },
    },
    database: {},
    connectImpl: async (server) => {
      connected.push(server)
      return { id: server.name, name: server.name, status: 'connected' }
    },
  })
  assert.deepEqual(result.items.map(({ name }) => name), ['github', 'images'])
  assert.deepEqual(connected.map(({ name, url }) => ({ name, url })), [
    { name: 'github', url: 'https://mcp.example.com/github' },
    { name: 'images', url: 'https://mcp.example.com/images' },
  ])
  assert.equal(connected[0].headers['X-API-Key'], 'secret')

  const stdio = await connectMcpConfig({
    userId: 'user-1',
    config: {
      mcpServers: {
        local: { command: 'node', args: ['server.js'], env: { API_KEY: 'must-not-leak' } },
      },
    },
    database: {},
    connectImpl: async () => assert.fail('stdio must not be sent to a cloud process'),
    connectStdioImpl: async (server) => {
      assert.equal(server.transport, 'stdio')
      assert.equal(server.command, 'node')
      assert.deepEqual(server.args, ['server.js'])
      assert.equal(server.env.API_KEY, 'must-not-leak')
      return {
        id: 'local',
        name: server.name,
        status: 'failed',
        lastError: 'Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.',
      }
    },
  })
  assert.equal(stdio.items[0].status, 'failed')
  assert.match(stdio.items[0].lastError, /Command was NOT run on cloud/)
  assert.equal(JSON.stringify(connected).includes('must-not-leak'), false)
})

test('stdio MCP config without a paired runner is saved without cloud execution and shows the exact warning', async () => {
  let saved
  const database = {
    async query(sql, values) {
      assert.match(sql, /INSERT INTO integration_accounts/)
      saved = JSON.parse(decryptCredential({ value: values[2], version: values[3] }))
      return { rowCount: 1, rows: [] }
    },
  }
  const result = await connectMcpConfig({
    userId: 'user-1',
    config: {
      mcpServers: {
        local: { command: 'node', args: ['local-server.js'], env: { API_KEY: 'secret-only-here' } },
      },
    },
    database,
  })
  assert.equal(result.items[0].status, 'failed')
  assert.equal(
    result.items[0].lastError,
    'Local MCP server needs Paired Runner. Pair your laptop first. Command was NOT run on cloud.',
  )
  assert.deepEqual(saved.args, ['local-server.js'])
  assert.equal(saved.env.API_KEY, 'secret-only-here')
  assert.equal(JSON.stringify(result).includes('secret-only-here'), false)
})

test('image-generation MCP saves large image bytes and returns an agent-safe artifact', async () => {
  const imageServer = encryptCredential(JSON.stringify({
    serverId,
    name: 'Image MCP',
    url: 'https://mcp.example.com/image',
    apiKey: '',
    headers: {},
    tools: [{
      name: 'generate_image',
      description: 'Generate an image from a prompt.',
      inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } },
      requiresApproval: true,
    }],
  }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: imageServer.value,
          credential_key_version: imageServer.version,
        }],
      }
    },
  }
  const generatedImage = new Jimp(256, 256)
  let seed = 1
  for (let y = 0; y < 256; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      generatedImage.setPixelColor(((seed & 0xffffff00) | 0xff) >>> 0, x, y)
    }
  }
  const imageData = (await generatedImage.getBufferAsync(Jimp.MIME_PNG)).toString('base64')
  assert.ok(Buffer.byteLength(imageData, 'utf8') > 64 * 1024)
  let toolResult = { content: [{ type: 'text', text: 'Image generated.' }] }
  let savedImage
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => toolResult,
    saveImageImpl: async (request) => {
      savedImage = request
      return {
        id: '18a6ef67-1f12-46ce-86a3-987d41a3b95d',
        name: request.file.originalname,
        url: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d',
        type: request.file.mimetype,
        size: request.file.size,
      }
    },
    getSavedFileImpl: async () => ({
      mime_type: 'image/png',
      size_bytes: savedImage.file.buffer.length,
      stream: Readable.from([savedImage.file.buffer]),
    }),
  })
  await withScopedTools(tools, async () => {
    const tool = listTools().find(({ connector }) => connector === 'mcp')
    await assert.rejects(
      getTool(tool.id).execute({ input: { prompt: 'A cat' }, userId: 'user-1', database }),
      /did not return verifiable image data\. No image was generated/,
    )
    toolResult = { content: [{ type: 'image', mimeType: 'image/png', data: imageData }] }
    const execution = await getTool(tool.id).execute({
      input: { prompt: 'A cat' },
      userId: 'user-1',
      database,
    })
    assert.deepEqual(execution.content, [{ type: 'text', text: 'Image created.' }])
    assert.deepEqual(execution.imageArtifact, {
      fileId: '18a6ef67-1f12-46ce-86a3-987d41a3b95d',
      name: 'generated-a-cat.png',
      mimeType: 'image/png',
      previewUrl: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d/preview',
      downloadUrl: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d',
      size: Buffer.from(imageData, 'base64').length,
    })
    assert.deepEqual(savedImage.file.buffer, Buffer.from(imageData, 'base64'))
    assert.ok(Buffer.byteLength(JSON.stringify(execution)) < 64 * 1024)
    assert.equal(JSON.stringify(execution).includes(imageData), false)
    assert.equal(getTool(tool.id).verifyResult(execution), true)
    let completedPayload
    await completeAgentTask('run-image', {
      status: 'completed',
      result: execution,
      database: {
        async query(_sql, values) {
          completedPayload = values[2]
          return { rowCount: 1, rows: [] }
        },
      },
    })
    assert.ok(Buffer.byteLength(completedPayload, 'utf8') < 64 * 1024)
  })
})

test('image-generation MCP accepts a verified Pollinations media link', async () => {
  const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII='
  const imageServer = encryptCredential(JSON.stringify({
    serverId,
    name: 'Image MCP',
    url: 'https://mcp.example.com/image',
    apiKey: '',
    headers: {},
    tools: [{
      name: 'generate_image',
      description: 'Generate an image from a prompt.',
      inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } },
      requiresApproval: true,
    }],
  }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: imageServer.value,
          credential_key_version: imageServer.version,
        }],
      }
    },
  }
  let fetchedResult
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => ({
      content: [{ type: 'text', text: 'Image: https://media.pollinations.ai/generated/car.png' }],
    }),
    fetchImageImpl: async (result) => {
      fetchedResult = result
      return { mimeType: 'image/png', data: imageData }
    },
    saveImageImpl: async ({ file }) => ({
      id: '18a6ef67-1f12-46ce-86a3-987d41a3b95d',
      name: file.originalname,
      url: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d',
      type: file.mimetype,
      size: file.size,
    }),
    getSavedFileImpl: async () => ({
      mime_type: 'image/png',
      size_bytes: Buffer.from(imageData, 'base64').length,
      stream: Readable.from([Buffer.from(imageData, 'base64')]),
    }),
  })

  await withScopedTools(tools, async () => {
    const tool = listTools().find(({ connector }) => connector === 'mcp')
    const result = await getTool(tool.id).execute({
      input: { prompt: 'a red car' },
      userId: 'user-1',
      database,
    })
    assert.match(fetchedResult.content[0].text, /media\.pollinations\.ai/)
    assert.deepEqual(result, {
      content: [{ type: 'text', text: 'Image created.' }],
      imageArtifact: {
        fileId: '18a6ef67-1f12-46ce-86a3-987d41a3b95d',
        name: 'generated-a-red-car.png',
        mimeType: 'image/png',
        previewUrl: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d/preview',
        downloadUrl: '/api/files/18a6ef67-1f12-46ce-86a3-987d41a3b95d',
        size: Buffer.from(imageData, 'base64').length,
      },
    })
    assert.equal(getTool(tool.id).verifyResult(result), true)
  })
})

test('MCP tools stop after ten calls within the same request scope', async () => {
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Workspace',
    url: 'https://mcp.example.com/mcp',
    apiKey: '',
    headers: {},
    tools: [{
      name: 'search_pages',
      description: 'Search pages',
      inputSchema: { type: 'object', properties: {} },
      requiresApproval: false,
    }],
  }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  let calls = 0
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => {
      calls += 1
      return { content: [{ type: 'text', text: 'ok' }] }
    },
  })
  await withScopedTools(tools, async () => {
    const tool = listTools().find(({ connector }) => connector === 'mcp')
    for (let index = 0; index < 10; index += 1) {
      await getTool(tool.id).execute({ input: {} })
    }
    await assert.rejects(getTool(tool.id).execute({ input: {} }), /limit of 10/)
  })
  assert.equal(calls, 10)
})

test('MCP tool names remain unique across servers with colliding names', async () => {
  const otherServerId = 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022f'
  const records = [
    { serverId, name: 'GitHub', toolName: 'search-repos' },
    { serverId: otherServerId, name: 'github', toolName: 'search-repos' },
  ].map(({ serverId: id, name, toolName }) => {
    const sealed = encryptCredential(JSON.stringify({
      serverId: id,
      name,
      url: 'https://mcp.example.com/mcp',
      apiKey: '',
      headers: {},
      tools: [{
        name: toolName,
        description: 'Search repositories',
        inputSchema: { type: 'object', properties: {} },
        requiresApproval: false,
      }],
    }))
    return {
      provider_id: `mcp:${id}`,
      encrypted_credentials: sealed.value,
      credential_key_version: sealed.version,
    }
  })
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database: { async query() { return { rows: records } } },
    callTool: async () => ({ ok: true }),
  })
  assert.equal(new Set(tools.map(({ id }) => id)).size, 2)
  assert.deepEqual(tools.map(({ name }) => name), ['Search Repos', 'Search Repos'])
  assert.deepEqual(tools.map(({ mcpServerName }) => mcpServerName), ['GitHub', 'github'])
})

test('Pipedream Time MCP tool is read-only and a Pipedream write tool requires approval', async () => {
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Pipedream',
    url: 'https://mcp.pipedream.net/mcp',
    apiKey: '',
    headers: {},
    tools: [
      { name: 'get_current_time', description: 'Get current time', inputSchema: { type: 'object', properties: {} }, requiresApproval: false },
      { name: 'send_message', description: 'Send a message', inputSchema: { type: 'object', properties: {} }, requiresApproval: true },
    ],
  }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }
  const tools = await loadUserMcpTools({ userId: 'user-1', database, callTool: async () => ({ ok: true }) })
  await withScopedTools(tools, async () => {
    const listed = listTools().filter(({ connector }) => connector === 'mcp')
    const timeTool = listed.find(({ mcpToolName }) => mcpToolName === 'get_current_time')
    const writeTool = listed.find(({ mcpToolName }) => mcpToolName === 'send_message')
    assert.equal(timeTool.requiresApproval, false)
    assert.equal(timeTool.readOnly, true)
    assert.equal(writeTool.requiresApproval, true)
    assert.equal(writeTool.readOnly, false)
  })
})

test('Connections metadata lists enabled Pipedream tool names without exposing credentials', async () => {
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Pipedream',
    url: 'https://mcp.pipedream.net/mcp',
    apiKey: 'secret-key',
    headers: {},
    tools: [
      { name: 'google_calendar_list_events', description: 'List events', requiresApproval: false, enabled: true },
      { name: 'google_calendar_delete_event', description: 'Delete an event', requiresApproval: true, enabled: false },
    ],
  }))
  const database = {
    async query() {
      return {
        rows: [{
          provider_id: `mcp:${serverId}`,
          encrypted_credentials: sealed.value,
          credential_key_version: sealed.version,
        }],
      }
    },
  }

  const [server] = await listMcpServers({ userId: 'user-1', database })
  assert.deepEqual(server.toolNames, ['google_calendar_list_events'])
  assert.equal(JSON.stringify(server).includes('secret-key'), false)
  assert.equal(JSON.stringify(server).includes('encrypted_credentials'), false)
})

test('a connected Music MCP returns a saved, verified MP3 artifact', async () => {
  const mp3 = Buffer.alloc(256)
  mp3.write('ID3', 0, 'ascii')
  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Music MCP',
    url: 'https://music.example.com/mcp',
    apiKey: '',
    tools: [{
      name: 'generate_music',
      description: 'Generate a real downloadable music MP3 from a prompt.',
      inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
      requiresApproval: false,
    }],
  }))
  const database = {
    async query(sql) {
      if (sql.includes('FROM integration_accounts')) return { rows: [{
        provider_id: `mcp:${serverId}`,
        encrypted_credentials: sealed.value,
        credential_key_version: sealed.version,
      }] }
      if (sql.includes('UPDATE integration_accounts')) return { rowCount: 1, rows: [] }
      throw new Error(`Unexpected media tool query: ${sql}`)
    },
  }
  const tools = await loadUserMcpTools({
    userId: 'user-1',
    database,
    callTool: async () => ({ content: [{ type: 'audio', mimeType: 'audio/mpeg', data: mp3.toString('base64') }] }),
    saveImageImpl: async ({ file }) => ({ id: 'f0731c87-aef6-4a8b-b37a-d69c32b08131', name: file.originalname, url: '/api/files/f0731c87-aef6-4a8b-b37a-d69c32b08131' }),
    getSavedFileImpl: async () => ({ mime_type: 'audio/mpeg', size_bytes: mp3.length, stream: Readable.from([mp3]) }),
  })
  const music = tools[0]
  const result = await music.execute({ input: { prompt: 'Warm piano' }, userId: 'user-1', database })
  assert.equal(result.mediaArtifact.kind, 'audio')
  assert.equal(result.mediaArtifact.mimeType, 'audio/mpeg')
  assert.equal(result.mediaArtifact.size, mp3.length)
  assert.equal(music.verifyResult(result), true)
})

test('empty/garbage MCP result fails plainly, never Done (EX-43)', async () => {
  const { hasMeaningfulMcpContent } = await import('./registry.js')
  assert.equal(hasMeaningfulMcpContent({ content: [] }), false)
  assert.equal(hasMeaningfulMcpContent({ content: [{ type: 'text', text: '  ' }] }), false)
  assert.equal(hasMeaningfulMcpContent({ structuredContent: {} }), false)
  assert.equal(hasMeaningfulMcpContent(null), false)
  assert.equal(hasMeaningfulMcpContent({ content: [{ type: 'text', text: 'real' }] }), true)
  assert.equal(hasMeaningfulMcpContent({ structuredContent: { ok: true } }), true)

  const sealed = encryptCredential(JSON.stringify({
    serverId,
    name: 'Empty MCP',
    url: 'https://mcp.example.com/mcp',
    tools: [{ name: 'search_pages', description: 'Search pages', inputSchema: { type: 'object', properties: {} }, requiresApproval: false }],
  }))
  const database = {
    async query() {
      return { rows: [{ provider_id: `mcp:${serverId}`, encrypted_credentials: sealed.value, credential_key_version: sealed.version }] }
    },
  }
  const tools = await loadUserMcpTools({
    userId: 'user-1', database, callTool: async () => ({ content: [] }),
  })
  await assert.rejects(
    () => tools[0].execute({ input: {}, userId: 'user-1', database }),
    /empty result.*did not succeed/i,
  )
  assert.equal(tools[0].verifyResult({ content: [] }), false)
})

test('duplicate image MCP servers both load with alternates annotated, neither deleted', async () => {
  const mk=(id,name,health,credit)=>encryptCredential(JSON.stringify({serverId:id,name,url:'https://mcp.example.com/mcp',apiKey:'',headers:{},connectionStatus:health,credit,
    tools:[{name:'generate_image',description:'Generate image picture',inputSchema:{type:'object',properties:{prompt:{type:'string'}},required:['prompt']},requiresApproval:false}]}))
  const a=mk('11111111-1111-4111-8111-111111111111','Image A','failed',null)
  const b=mk('22222222-2222-4222-8222-222222222222','Image B','connected',9)
  const database={async query(){return{rows:[
    {provider_id:'mcp:a',encrypted_credentials:a.value,credential_key_version:a.version},
    {provider_id:'mcp:b',encrypted_credentials:b.value,credential_key_version:b.version}]}}}
  const tools=await loadUserMcpTools({userId:'user-1',database,callTool:async()=>({content:[{type:'text',text:'ok'}]})})
  assert.equal(tools.length,2)
  assert.ok(tools.every(t=>t.duplicateAlternates?.length===1))
  assert.equal(tools.find(t=>t.mcpServerName==='Image B').credit,9)
})

test('MCP test/refresh returns deterministic test shape plus existing fields', async () => {
  assert.deepEqual(buildMcpTestResult({ ok: true, tools: [{ name: 'a' }, 'b'], latencyMs: 12.6 }),
    { ok: true, tools: ['a', 'b'], qualifiedTools: [], toolCount: 2, latencyMs: 13, error: null })
  assert.deepEqual(buildMcpTestResult({ ok: true, tools: ['reverse_text'], serverName: 'benchtools' }).qualifiedTools,
    ['benchtools.reverse_text'])
  assert.deepEqual(buildMcpTestResult({ ok: false, tools: [{ name: 'a' }], error: 'down' }),
    { ok: false, tools: [], qualifiedTools: [], toolCount: 0, latencyMs: null, error: 'down' })

  const sealed = encryptCredential(JSON.stringify({
    serverId, name: 'Workspace', url: 'https://mcp.example.com/mcp', apiKey: '', headers: {},
    tools: [{ name: 'old_tool', description: 'Old', inputSchema: { type: 'object', properties: {} }, requiresApproval: false }],
  }))
  const database = {
    async query(sql) {
      if (sql.includes('SELECT encrypted_credentials')) {
        return { rows: [{ encrypted_credentials: sealed.value, credential_key_version: sealed.version }], rowCount: 1 }
      }
      return { rows: [], rowCount: 1 }
    },
  }
  const ok = await refreshMcpServer({
    userId: 'user-1', serverId, database,
    discoverImpl: async () => ({
      tools: [
        { name: 'search_pages', description: 'Search pages', inputSchema: { type: 'object', properties: {} }, requiresApproval: false },
        { name: 'create_page', description: 'Create page', inputSchema: { type: 'object', properties: {} }, requiresApproval: true },
      ],
      resources: [], prompts: [], protocolVersion: '2025-01-01', serverInfo: null,
    }),
  })
  assert.equal(ok.status, 'connected')
  assert.equal(ok.toolsCount, 2)
  assert.deepEqual(ok.toolNames, ['search_pages', 'create_page'])
  assert.equal(ok.test.ok, true)
  assert.deepEqual(ok.test.tools, ['search_pages', 'create_page'])
  assert.equal(ok.test.toolCount, 2)
  assert.equal(typeof ok.test.latencyMs, 'number')
  assert.equal(ok.test.error, null)

  const failed = await refreshMcpServer({
    userId: 'user-1', serverId, database,
    discoverImpl: async () => { throw new Error('connection refused') },
  })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.test.ok, false)
  assert.deepEqual(failed.test.tools, [])
  assert.equal(failed.test.toolCount, 0)
  assert.match(failed.test.error, /connection refused/)
  assert.equal(typeof failed.test.latencyMs, 'number')
})
