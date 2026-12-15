import test from 'node:test'
import assert from 'node:assert/strict'
import {
  callMcpTool,
  createPinnedLookup,
  discoverMcpServer,
  listMcpTools,
  mcpToolRequiresApproval,
  MCP_OPERATION_TIMEOUT_MS,
  normalizeMcpTool,
  validateMcpHeaders,
  validateMcpUrl,
} from './client.js'

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

test('MCP URL validation rejects non-HTTPS and private DNS destinations', async () => {
  await assert.rejects(validateMcpUrl('http://example.com/mcp', { lookup: publicLookup }), /public HTTPS/)
  await assert.rejects(validateMcpUrl('https://example.com/mcp', {
    lookup: async () => [{ address: '10.1.2.3', family: 4 }],
  }), /only to public/)
  await assert.rejects(validateMcpUrl('https://localhost/mcp', { lookup: publicLookup }), /public HTTPS/)
  await assert.rejects(validateMcpUrl('https://example.com/mcp?token=secret', { lookup: publicLookup }), /query, or fragment/)
})

test('MCP custom headers accept encrypted credential values but reject unsafe transport headers', () => {
  assert.deepEqual(validateMcpHeaders({ 'X-API-Key': 'private-value' }), { 'X-API-Key': 'private-value' })
  assert.throws(() => validateMcpHeaders({ Host: '127.0.0.1' }), /blocked or invalid/)
  assert.throws(() => validateMcpHeaders({ 'X-API-Key': 'one', 'x-api-key': 'two' }), /blocked or invalid/)
})

test('Streamable HTTP client follows paginated tools/list cursors', async () => {
  const cursors = []
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } },
        }),
      }
    }
    if (request.method === 'notifications/initialized') {
      return { status: 202, headers: {}, body: '' }
    }
    if (request.method !== 'tools/list') throw new Error(`Unexpected method ${request.method}`)
    cursors.push(request.params.cursor ?? null)
    const result = request.params.cursor
      ? { tools: [{ name: 'second_tool', inputSchema: { type: 'object', properties: {} } }] }
      : { tools: [{ name: 'first_tool', inputSchema: { type: 'object', properties: {} } }], nextCursor: 'page-2' }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }
  }

  const tools = await listMcpTools({
    url: 'https://mcp.example.com/mcp',
    requestImpl,
    lookup: publicLookup,
  })

  assert.deepEqual(cursors, [null, 'page-2'])
  assert.deepEqual(tools.map((tool) => tool.name), ['first_tool', 'second_tool'])
})

test('Streamable HTTP client uses the server-negotiated protocol version after initialization', async () => {
  const methods = []
  const requestImpl = async ({ body, headers, method }) => {
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    methods.push({ method: request.method, protocolVersion: headers['MCP-Protocol-Version'] })
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } },
        }),
      }
    }
    if (request.method === 'notifications/initialized') {
      return { status: 202, headers: {}, body: '' }
    }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } }),
    }
  }

  await listMcpTools({
    url: 'https://mcp.example.com/mcp',
    requestImpl,
    lookup: publicLookup,
  })

  assert.deepEqual(methods, [
    { method: 'initialize', protocolVersion: '2025-11-25' },
    { method: 'notifications/initialized', protocolVersion: '2025-06-18' },
    { method: 'tools/list', protocolVersion: '2025-06-18' },
  ])
})

test('Streamable HTTP client parses multiline SSE responses and ignores empty keepalives', async () => {
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } },
        }),
      }
    }
    if (request.method === 'notifications/initialized') {
      return { status: 202, headers: {}, body: '' }
    }
    if (request.method === 'tools/list') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } }),
      }
    }
    const response = JSON.stringify({
      jsonrpc: '2.0',
      id: request.id,
      result: { content: [{ type: 'text', text: 'SSE result' }] },
    })
    const splitAt = response.indexOf(',"result"')
    return {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `: keepalive\r\n\r\nid: prime\r\ndata:\r\n\r\nid: result-1\r\ndata: ${response.slice(0, splitAt)}\r\ndata: ${response.slice(splitAt)}\r\n\r\n`,
    }
  }

  const result = await callMcpTool({
    url: 'https://mcp.example.com/mcp',
    toolName: 'query',
    input: {},
    requestImpl,
    lookup: publicLookup,
  })

  assert.deepEqual(result.content, [{ type: 'text', text: 'SSE result' }])
})

test('pinned MCP lookup supports Node single-address and all-address callbacks', async () => {
  const lookup = createPinnedLookup([{ address: '93.184.216.34', family: 4 }])
  const single = await new Promise((resolve, reject) => {
    lookup('mcp.example', {}, (error, address, family) => error ? reject(error) : resolve({ address, family }))
  })
  const all = await new Promise((resolve, reject) => {
    lookup('mcp.example', { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses))
  })
  assert.deepEqual(single, { address: '93.184.216.34', family: 4 })
  assert.deepEqual(all, [{ address: '93.184.216.34', family: 4 }])
})

test('Streamable HTTP client initializes a session and classifies MCP tools generically', async () => {
  const calls = []
  const requestImpl = async ({ body, method }) => {
    calls.push({ method, request: body ? JSON.parse(body) : null })
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: { 'mcp-session-id': 'session-1' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } },
        }),
      }
    }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          tools: [
            { name: 'search_pages', inputSchema: { type: 'object', properties: {} } },
            { name: 'create_page', description: 'Create a page', inputSchema: { type: 'object', properties: {} } },
            { name: 'resolve-library-id', description: 'Resolve a package name to a library ID.', inputSchema: { type: 'object', properties: {} } },
            { name: 'ask_wiki_question', description: 'Ask a question about repository documentation.', inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }),
    }
  }

  const tools = await listMcpTools({
    url: 'https://mcp.example.com/mcp',
    requestImpl,
    lookup: publicLookup,
  })

  assert.deepEqual(tools.map(({ name, requiresApproval }) => ({ name, requiresApproval })), [
    { name: 'search_pages', requiresApproval: false },
    { name: 'create_page', requiresApproval: true },
    { name: 'resolve-library-id', requiresApproval: false },
    { name: 'ask_wiki_question', requiresApproval: false },
  ])
  assert.equal(calls[0].request.method, 'initialize')
  assert.equal(calls[1].request.method, 'notifications/initialized')
  assert.equal(calls[2].request.method, 'tools/list')
  assert.equal(calls[2].method, 'POST')
  assert.equal(calls[3].method, 'DELETE')
})

test('fake MCP server completes an initialized tools/call request', async () => {
  const methods = []
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    methods.push(request.method)
    if (request.method === 'notifications/initialized') {
      return { status: 202, headers: {}, body: '' }
    }
    const result = request.method === 'initialize'
      ? { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } }
      : { content: [{ type: 'text', text: `hello ${request.params.arguments.name}` }] }
    return {
      status: 200,
      headers: request.method === 'initialize' ? { 'mcp-session-id': 'session-call' } : {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }
  }
  const result = await callMcpTool({
    url: 'https://mcp.example.com/mcp',
    toolName: 'greet',
    input: { name: 'Biz' },
    requestImpl,
    lookup: publicLookup,
  })
  assert.deepEqual(result.content, [{ type: 'text', text: 'hello Biz' }])
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/call'])
})

test('fake-image-mcp-for-protocol-test returns its fixture image tool result', async () => {
  const methods = []
  const imageData = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>Cat</title></svg>').toString('base64')
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    methods.push(request.method)
    if (request.method === 'notifications/initialized') return { status: 202, headers: {}, body: '' }
    const result = request.method === 'initialize'
      ? {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-image-mcp-for-protocol-test', version: '1' },
        }
      : request.method === 'tools/list'
        ? {
            tools: [{
              name: 'generate_image',
              description: 'Generate an image.',
              inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
            }],
          }
        : {
            content: [{ type: 'image', data: imageData, mimeType: 'image/svg+xml' }],
          }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }
  }
  const tools = await listMcpTools({
    url: 'https://mcp.example.com/image',
    requestImpl,
    lookup: publicLookup,
  })
  const imageTool = tools.find(({ name }) => name === 'generate_image')
  assert.ok(imageTool)
  const result = await callMcpTool({
    url: 'https://mcp.example.com/image',
    toolName: imageTool.name,
    input: { prompt: 'A cat' },
    requestImpl,
    lookup: publicLookup,
  })
  assert.deepEqual(result.content, [{
    type: 'image',
    data: imageData,
    mimeType: 'image/svg+xml',
  }])
  assert.equal(Buffer.from(result.content[0].data, 'base64').toString('utf8').includes('<title>Cat</title>'), true)
  assert.deepEqual(methods, [
    'initialize',
    'notifications/initialized',
    'tools/list',
    'initialize',
    'notifications/initialized',
    'tools/call',
  ])
})

test('MCP discovery follows initialize order and lists supported resources and prompts', async () => {
  const methods = []
  const requestImpl = async ({ body, method, headers }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    methods.push({ method: request.method, protocolVersion: headers['MCP-Protocol-Version'] })
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: 'fake', version: '1' },
          },
        }),
      }
    }
    if (request.method === 'notifications/initialized') return { status: 202, headers: {}, body: '' }
    const result = {
      'tools/list': { tools: [{ name: 'search', inputSchema: { type: 'object', properties: {} } }] },
      'resources/list': { resources: [{ uri: 'file:///readme', name: 'Readme' }] },
      'prompts/list': { prompts: [{ name: 'summarize', description: 'Summarize' }] },
    }[request.method]
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }
  }
  const result = await discoverMcpServer({
    url: 'https://mcp.example.com/mcp',
    requestImpl,
    lookup: publicLookup,
  })
  assert.deepEqual(methods.map(({ method }) => method), [
    'initialize',
    'notifications/initialized',
    'tools/list',
    'resources/list',
    'prompts/list',
  ])
  assert.ok(methods.slice(1).every(({ protocolVersion }) => protocolVersion === '2025-11-25'))
  assert.deepEqual(result.tools.map(({ name }) => name), ['search'])
  assert.deepEqual(result.resources.map(({ uri }) => uri), ['file:///readme'])
  assert.deepEqual(result.prompts.map(({ name }) => name), ['summarize'])
})

test('Pipedream Time and write tools receive the correct approval policy', async () => {
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    if (request.method === 'initialize') {
      return {
        status: 200,
        headers: { 'mcp-session-id': 'time-session' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'Pipedream', version: '1' } },
        }),
      }
    }
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          tools: [
            { name: 'get_current_time', description: 'Get the current Pipedream time', inputSchema: { type: 'object', properties: {} } },
            { name: 'send_message', description: 'Send a message', inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }),
    }
  }

  const tools = await listMcpTools({
    url: 'https://mcp.pipedream.net/mcp',
    requestImpl,
    lookup: publicLookup,
  })

  assert.deepEqual(tools.map(({ name, requiresApproval }) => ({ name, requiresApproval })), [
    { name: 'get_current_time', requiresApproval: false },
    { name: 'send_message', requiresApproval: true },
  ])
})

test('MCP read calls have a 30-second deadline and retry one transient failure', async () => {
  assert.equal(MCP_OPERATION_TIMEOUT_MS, 30_000)
  let initializeAttempts = 0
  const methods = []
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    methods.push(request.method)
    if (request.method === 'initialize') {
      initializeAttempts += 1
      if (initializeAttempts === 1) {
        throw Object.assign(new Error('MCP server returned HTTP 503 Service Unavailable.'), { status: 503 })
      }
      return {
        status: 200,
        headers: { 'mcp-session-id': 'retry-session' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } },
        }),
      }
    }
    const result = request.method === 'tools/call'
      ? { content: [{ type: 'text', text: 'resolved' }] }
      : {}
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }
  }
  const result = await callMcpTool({
    url: 'https://mcp.example.com/mcp',
    toolName: 'resolve-library-id',
    input: { libraryName: 'react' },
    requestImpl,
    lookup: publicLookup,
    retries: 1,
  })

  assert.deepEqual(result.content, [{ type: 'text', text: 'resolved' }])
  assert.equal(initializeAttempts, 2)
  assert.deepEqual(methods, [
    'initialize',
    'initialize',
    'notifications/initialized',
    'tools/call',
  ])
})

test('MCP calls abort at their operation deadline and retain server execution errors', async () => {
  let requestCount = 0
  await assert.rejects(callMcpTool({
    url: 'https://mcp.example.com/mcp',
    toolName: 'query-docs',
    input: { query: 'useState' },
    lookup: publicLookup,
    timeoutMs: 10,
    retries: 1,
    requestImpl: ({ signal }) => {
      requestCount += 1
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
  }))
  assert.equal(requestCount, 1)

  await assert.rejects(callMcpTool({
    url: 'https://mcp.example.com/mcp',
    toolName: 'query-docs',
    input: { query: 'useState' },
    lookup: publicLookup,
    requestImpl: async ({ body, method }) => {
      if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
      if (!body) return { status: 202, headers: {}, body: '' }
      const request = JSON.parse(body)
      const result = request.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } }
        : request.method === 'tools/call'
          ? { isError: true, content: [{ type: 'text', text: 'Library ID does not exist.' }] }
          : {}
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
      }
    },
  }), /MCP tool query-docs reported an execution error: Library ID does not exist\./)
})

test('MCP approval classification fails closed for consequential verbs and destructive annotations', () => {
  const consequential = [
    ['charge_customer', 'Get a payment from a customer'],
    ['refund_payment', 'Find and refund a payment'],
    ['deploy_site', 'Read the config and deploy the site'],
    ['upload_file', 'Get a file and upload it'],
    ['cancel_subscription', 'Check then cancel a subscription'],
    ['book_meeting', 'Find a slot and book it'],
    ['share_document', 'View and share a document'],
    ['get_status', 'Get status, then restart the service'],
  ]
  for (const [name, description] of consequential) {
    assert.equal(mcpToolRequiresApproval(name, description), true, name)
    assert.equal(normalizeMcpTool({
      name,
      description,
      inputSchema: { type: 'object', properties: {} },
    }).requiresApproval, true, name)
  }
  // Server annotations can raise, never lower, the approval requirement.
  assert.equal(mcpToolRequiresApproval('get_report', 'Get a report', { destructiveHint: true }), true)
  assert.equal(mcpToolRequiresApproval('get_report', 'Get a report', { readOnlyHint: false }), true)
  assert.equal(mcpToolRequiresApproval('delete_report', 'Delete a report', { readOnlyHint: true }), true)
  assert.equal(mcpToolRequiresApproval('search_pages', 'Search pages'), false)
  assert.equal(mcpToolRequiresApproval('get_current_time', 'Get current time'), false)
  assert.equal(mcpToolRequiresApproval('mystery_tool', 'Does a thing'), true)
})

test('MCP timeout above old 30s cap clamps instead of throwing; media generation needs no approval', async () => {
  assert.equal(mcpToolRequiresApproval('generateImage', 'Generate an image from a prompt'), false)
  assert.equal(mcpToolRequiresApproval('generate_and_post_image', 'Generate an image and post it'), true)
  const requestImpl = async ({ body, method }) => {
    if (method === 'DELETE') return { status: 200, headers: {}, body: '' }
    if (!body) return { status: 202, headers: {}, body: '' }
    const request = JSON.parse(body)
    if (request.method === 'initialize') return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'mock' } } }) }
    return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'ok' }] } }) }
  }
  const result = await callMcpTool({ url: 'https://example.com/mcp', toolName: 'generateImage', input: { prompt: 'a car' }, requestImpl, lookup: publicLookup, timeoutMs: 120_000, retries: 5 })
  assert.equal(result.content[0].text, 'ok')
})
