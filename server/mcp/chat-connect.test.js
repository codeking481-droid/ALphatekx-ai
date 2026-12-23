import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMcpToolInput, parseMcpChatRequest, runMcpChatRequest } from './chat-connect.js'

test('viral MCP flow parses pasted URL plus plain create prompt', () => {
  const parsed = parseMcpChatRequest('https://mcp.deepwiki.com/mcp use this to create a report about facebook/react')
  assert.equal(parsed.name, 'Deepwiki')
  assert.equal(parsed.url, 'https://mcp.deepwiki.com/mcp')
  assert.match(parsed.prompt, /create report about facebook\/react/)
})

test('viral MCP flow parses pasted mcpServers config', () => {
  const parsed = parseMcpChatRequest('{"mcpServers":{"deepwiki":{"url":"https://mcp.deepwiki.com/mcp","type":"http"}}} create a summary of facebook/react')
  assert.equal(parsed.name, 'deepwiki')
  assert.match(parsed.prompt, /summary/)
})

test('DeepWiki-style input fills repo and question from plain prompt', () => {
  const input = buildMcpToolInput({
    inputSchema: { type: 'object', properties: { repoName: { type: 'string' }, question: { type: 'string' } }, required: ['repoName', 'question'] },
  }, 'create a report about facebook/react')
  assert.equal(input.repoName, 'facebook/react')
  assert.match(input.question, /facebook\/react/)
})

test('connect discover execute creates verified report artifact', async () => {
  let written
  const result = await runMcpChatRequest({
    userId: 'user-1',
    message: 'https://mcp.deepwiki.com/mcp create a report about facebook/react',
    database: {},
    connectImpl: async () => ({
      id: 'server-1', name: 'Deepwiki', status: 'connected', toolsCount: 1,
      toolNames: ['ask_question'], qualifiedToolNames: ['deepwiki.ask_question'],
    }),
    loadToolsImpl: async () => [{
      id: 'mcp:server-1:ask_question:abc', mcpToolName: 'ask_question',
      qualifiedName: 'deepwiki.ask_question', description: 'Ask a question about a repository',
      requiresApproval: false,
      inputSchema: { type: 'object', properties: { repoName: { type: 'string' }, question: { type: 'string' } }, required: ['repoName', 'question'] },
      execute: async ({ input }) => {
        assert.equal(input.repoName, 'facebook/react')
        return { content: [{ type: 'text', text: 'React is a UI library.' }] }
      },
    }],
    getToolImpl: () => ({
      execute: async ({ input }) => {
        written = input
        return { path: input.path, bytes: Buffer.byteLength(input.content), sha256: 'a'.repeat(64), url: `/api/workspace/files?path=${encodeURIComponent(input.path)}` }
      },
    }),
  })
  assert.equal(result.verified, true)
  assert.match(result.reply, /Connected \*\*Deepwiki\*\*/)
  assert.match(result.reply, /Download the full report/)
  assert.match(written.content, /React is a UI library/)
})

test('consequential MCP tool is not executed without approval', async () => {
  let executed = false
  const result = await runMcpChatRequest({
    userId: 'user-1', message: 'https://mcp.example.com/mcp create a page about launch', database: {},
    connectImpl: async () => ({ id: 's1', name: 'Example', status: 'connected', toolsCount: 1, qualifiedToolNames: ['example.create_page'] }),
    loadToolsImpl: async () => [{
      id: 'mcp:s1:create_page:x', mcpToolName: 'create_page', qualifiedName: 'example.create_page',
      description: 'Create a page', requiresApproval: true,
      inputSchema: { type: 'object', properties: {} },
      execute: async () => { executed = true },
    }],
  })
  assert.equal(executed, false)
  assert.equal(result.approvalRequired, true)
})
