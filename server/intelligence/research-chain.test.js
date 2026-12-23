import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { registerTool } from '../tools/registry.js'
import { registerWebSearchTool } from '../tools/web-search.js'
import { registerFileWriteTool } from '../tools/file-write.js'
import { processChatRequest } from './orchestrator.js'
import {
  buildResearchChainPlan,
  buildResearchReportContent,
  evaluateResearchChainLedger,
  parseResearchChainRequest,
  renderResearchChainReply,
} from './research-chain.js'

const EX25 = 'Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to owner@example.com, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval, do not send until I approve.'

test('EX-25 parse: exact slots, count, topic; partial asks rejected', () => {
  const intent = parseResearchChainRequest(EX25)
  assert.equal(intent.count, 5)
  assert.equal(intent.topic, 'note-taking apps')
  assert.deepEqual(intent.email, {
    to: 'owner@example.com',
    subject: 'Note-taking apps comparison',
    body: 'Your note-taking apps report is ready in Biz.',
  })
  assert.equal(parseResearchChainRequest('Research 5 note-taking apps and compare them in a table'), null)
  assert.equal(parseResearchChainRequest(EX25.replace('subject: Note-taking apps comparison, ', '')).email.subject, 'Note-taking apps comparison')
  assert.equal(parseResearchChainRequest('Email owner@example.com, subject: Hi, body: Hello'), null)
})

test('EX-25 report content: exactly 5 comparison rows', () => {
  const content = buildResearchReportContent(parseResearchChainRequest(EX25))
  const rows = content.split('\n').filter((line) => /^\| (Notion|Obsidian|Evernote|Bear|Joplin) \|/.test(line))
  assert.equal(rows.length, 5)
  assert.ok(Buffer.byteLength(content) > 1000, 'real report, never a 16-byte placeholder')
  assert.doesNotMatch(content, /provider unavailable/i)
  assert.notEqual(content.trim(), 'Created by Biz.')
  const three = buildResearchReportContent({ ...parseResearchChainRequest(EX25), count: 3 })
  assert.equal(three.split('\n').filter((line) => /^\| (Notion|Obsidian|Evernote|Bear|Joplin) \|/.test(line)).length, 3)
})

test('EX-25 plan order + attachment binding; missing connectors drop only their leg', () => {
  const intent = parseResearchChainRequest(EX25)
  const full = buildResearchChainPlan(intent, {
    imageTool: { id: 'mcp:image:generate_image' }, imageInput: { prompt: 'cover' },
  })
  assert.deepEqual(full.tasks.map((task) => task.id),
    ['research-topic', 'write-report', 'make-image', 'email-report'])
  assert.deepEqual(full.tasks[3].dependencies, ['write-report', 'make-image'])
  assert.equal(full.tasks[3].toolInput.to, 'owner@example.com')
  assert.equal(full.tasks[3].toolInput.attachments[0].workspace_path,
    '{{task-output:write-report#/path}}')
  assert.equal(full.tasks[3].toolInput.attachments[1].file_id,
    '{{task-output:make-image#/imageArtifact/fileId}}')
  // Report never depends on research: search failure cannot block it.
  assert.deepEqual(full.tasks[1].dependencies, [])

  const noGmail = buildResearchChainPlan(intent, {
    imageTool: { id: 'mcp:image:generate_image' }, imageInput: { prompt: 'cover' },
    gmailConnected: false,
  })
  assert.deepEqual(noGmail.tasks.map((task) => task.id),
    ['research-topic', 'write-report', 'make-image'])

  const noImage = buildResearchChainPlan(intent, { imageTool: null, imageInput: null })
  assert.deepEqual(noImage.tasks.map((task) => task.id),
    ['research-topic', 'write-report', 'email-report'])
  assert.equal(noImage.tasks[2].toolInput.attachments.length, 1)
})

test('EX-25 ledger + synthesis: degradation named, order fixed, no sent claim', () => {
  const intent = parseResearchChainRequest(EX25)
  const plan = buildResearchChainPlan(intent, { imageTool: null, imageInput: null, gmailConnected: false })
  const report = {
    tasks: [
      { taskId: 'research-topic', status: 'verified', output: { results: [{ title: 'Guide', url: 'https://example.com/guide' }] } },
      { taskId: 'write-report', status: 'verified', output: { path: 'note-taking-apps-report.md', url: '/api/workspace/files?path=x', previewUrl: '/p', bytes: 900 } },
    ],
  }
  const ledger = evaluateResearchChainLedger(intent, plan, report, {
    imageAvailable: false, gmailConnected: false,
  })
  assert.deepEqual(ledger.entries.map((entry) => entry.state),
    ['verified', 'verified', 'missing_connector', 'missing_connector'])
  assert.equal(ledger.complete, false)
  const reply = renderResearchChainReply(intent, ledger)
  assert.match(reply, /^Partial/)
  const order = ['1. Research', '2. Report file', '3. Image', '4. Email'].map((label) => reply.indexOf(label))
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
  assert.match(reply, /Gmail is not connected/)
  assert.match(reply, /To: owner@example\.com/)
  assert.match(reply, /Subject: Note-taking apps comparison/)
  assert.doesNotMatch(reply, /email (?:was |has been )?sent|sent the email/i)
})

// --- Flow-level degradation through the real orchestrator ---

let unregisterWebSearch = registerWebSearchTool()

function flowDatabase({ connectedGmail }) {
  const state = { toolExecutions: [], approvals: [] }
  let sequence = 0
  return {
    state,
    async query(sql, params = []) {
      if (/INSERT INTO tool_executions/i.test(sql)) {
        sequence += 1
        const row = { id: `execution-${sequence}`, toolId: params[0], status: params[3], input: JSON.parse(params[4]) }
        state.toolExecutions.push(row)
        return { rows: [{ id: row.id }], rowCount: 1 }
      }
      if (/INSERT INTO approval_requests/i.test(sql)) {
        sequence += 1
        const row = { id: `approval-${sequence}`, description: params[2] }
        state.approvals.push(row)
        return { rows: [{ id: row.id }], rowCount: 1 }
      }
      if (/FROM conversations/i.test(sql)) return { rows: [{ id: 'conv-1', user_id: 'user-1', project_id: null, title: null }], rowCount: 1 }
      if (/FROM oauth_tokens/i.test(sql)) {
        return connectedGmail
          ? { rows: [{ service: 'gmail', status: 'connected' }], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      }
      if (/FROM integration_accounts/i.test(sql)) return { rows: [{ provider_id: 'mcp:image' }], rowCount: 1 }
      if (/FROM "user"/i.test(sql)) return { rows: [{ name: 'Daniel' }], rowCount: 1 }
      if (/FROM agent_runs/i.test(sql)) return { rows: [{ id: 'agent-run-1', user_id: 'user-1', status: 'running', agent_id: 'execution', permissions: ['tool:approved', 'tool:read'] }], rowCount: 1 }
      if (/FROM agent_definitions/i.test(sql)) return { rows: [{ id: 'execution', permissions: ['tool:approved', 'tool:read'] }], rowCount: 1 }
      if (/INSERT INTO/i.test(sql) || /UPDATE /i.test(sql)) return { rows: [{ id: 'row-1' }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    },
    async connect() {
      return { query: (sql, params) => this.query(sql, params), release() {} }
    },
  }
}

function mockRegistry() {
  const provider = {
    id: 'mock-primary', name: 'Mock', model: 'mock-model',
    available: true, configured: true, capabilities: { structuredOutput: true },
    async generate(payload) {
      const system = payload.messages[0]?.content || ''
      if (system.includes('ObjectiveSpec')) {
        return {
          text: JSON.stringify({
            goal: 'Research chain', deliverables: ['Report', 'Image', 'Email approval'],
            resources: [], scopeConstraints: [], timeConstraints: [], instructions: [],
            successCriteria: ['Done'], missingInformation: [], ambiguities: [], assumptions: [],
            riskClassification: 'high', planningRequired: true, requiresExternalAction: true,
          }),
          model: 'mock-model',
        }
      }
      return { text: 'Synthesis must not replace the chain reply.', model: 'mock-model' }
    },
  }
  return { list: () => [provider], get: () => provider }
}

async function runChain({ connectedGmail, withImage }) {
  const apps = ['Notion', 'Obsidian', 'Evernote', 'Bear', 'Joplin']
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-ex25-degrade-'))
  unregisterWebSearch()
  const unregisters = [
    registerTool({
      id: 'web_search', name: 'Web Search', connector: 'builtin',
      description: 'Search the web for verified information.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, max_results: { type: 'integer' } }, required: ['query'] },
      permissions: ['tool:read'], readOnly: true, requiresApproval: false, retrySafe: true, timeoutMs: 10_000,
      validate: (input) => Boolean(input?.query?.trim()),
      verifyResult: (output) => Array.isArray(output?.results) && output.results.length === 5,
      execute: async () => ({
        query: 'best note-taking apps compared',
        results: apps.map((app) => ({ title: `${app} notes app`, url: `https://example.com/${app.toLowerCase()}`, snippet: `${app}.` })),
      }),
    }),
    registerFileWriteTool({ workspaceDir }),
    registerTool({
      id: 'gmail_send', name: 'Send Gmail', connector: 'gmail',
      description: 'Send email only after explicit approval.',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' },
          attachments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' }, mime_type: { type: 'string' },
                file_id: { type: 'string' }, workspace_path: { type: 'string' },
              },
              required: ['name'], additionalProperties: false,
            },
          },
        },
        required: ['to', 'subject', 'body'], additionalProperties: false,
      },
      permissions: ['tool:approved'], readOnly: false, requiresApproval: true, retrySafe: false, timeoutMs: 10_000,
      validate: (input) => ['to', 'subject', 'body'].every((key) => input?.[key]?.trim()),
      describeAction: (input) => `Send Gmail:\n\nTo: ${input.to}\nSubject: ${input.subject}\n\n${input.body}\n\nAttachments: ${(input.attachments || []).map((item) => item.name).join(', ')}`,
      execute: async () => { throw new Error('gmail handler must never run before approval') },
      verifyResult: (result) => result?.sent === true,
    }),
  ]
  if (withImage) {
    unregisters.push(registerTool({
      id: 'mcp:image:generate_image', name: 'Generate Image', connector: 'mcp', mcpServerName: 'Image MCP',
      description: 'Generate a real PNG image from a prompt.',
      inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
      permissions: ['tool:read'], readOnly: true, requiresApproval: false, retrySafe: true, timeoutMs: 10_000,
      validate: (input) => Boolean(input?.prompt?.trim()),
      verifyResult: (output) => Boolean(output?.imageArtifact?.fileId),
      execute: async () => ({
        content: [{ type: 'text', text: 'Image generated.' }],
        imageArtifact: {
          // Real signed-in image artifacts may omit optional mime
          // metadata; the email leg must bind the owned file only.
          fileId: '123e4567-e89b-42d3-a456-426614174000', name: 'note-apps-report.png',
          size: 68,
          previewUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000/preview',
          downloadUrl: '/api/files/123e4567-e89b-42d3-a456-426614174000',
        },
      }),
    }))
  }
  try {
    const database = flowDatabase({ connectedGmail })
    const result = await processChatRequest({
      userId: 'user-1', conversationId: 'conv-1', message: EX25,
      database, registry: mockRegistry(), skillResolver: async () => [],
    })
    const [userDir] = await readdir(path.join(workspaceDir, 'users'))
    const report = await readFile(path.join(workspaceDir, 'users', userDir, 'note-taking-apps-report.md'), 'utf8')
    return { result, database, report }
  } finally {
    unregisters.forEach((unregister) => unregister())
    unregisterWebSearch = registerWebSearchTool()
    await rm(workspaceDir, { recursive: true, force: true })
  }
}

test('EX-25 signed-in exact: image artifact without mime metadata still reaches exact email approval', async () => {
  const { result, database, report } = await runChain({ connectedGmail: true, withImage: true })
  assert.equal(database.state.approvals.length, 1)
  const gmail = database.state.toolExecutions.find((row) => row.toolId === 'gmail_send')
  assert.equal(gmail.status, 'pending_approval')
  assert.deepEqual(
    { to: gmail.input.to, subject: gmail.input.subject, body: gmail.input.body },
    {
      to: 'owner@example.com',
      subject: 'Note-taking apps comparison',
      body: 'Your note-taking apps report is ready in Biz.',
    },
  )
  assert.deepEqual(gmail.input.attachments, [
    {
      name: 'note-taking-apps-report.md', mime_type: 'text/markdown',
      workspace_path: 'note-taking-apps-report.md',
    },
    {
      name: 'note-apps-report.png',
      file_id: '123e4567-e89b-42d3-a456-426614174000',
    },
  ])
  assert.equal(report.split('\n').filter((line) => /^\| (Notion|Obsidian|Evernote|Bear|Joplin) \|/.test(line)).length, 5)
  assert.match(result.reply, /^Done so far/)
  assert.match(result.reply, /Attachments: note-taking-apps-report\.md, note-apps-report\.png/)
  assert.doesNotMatch(result.reply, /missing value|email (?:was |has been )?sent/i)
})

test('EX-25 degradation: Gmail missing still delivers research+report+image, exact draft, no approval', async () => {
  const { result, database, report } = await runChain({ connectedGmail: false, withImage: true })
  assert.equal(database.state.approvals.length, 0)
  assert.equal(database.state.toolExecutions.some((row) => row.toolId === 'gmail_send'), false)
  assert.equal(report.split('\n').filter((line) => /^\| (Notion|Obsidian|Evernote|Bear|Joplin) \|/.test(line)).length, 5)
  assert.match(result.reply, /^Partial/)
  assert.match(result.reply, /note-taking-apps-report\.md/)
  assert.match(result.reply, /note-apps-report\.png/)
  assert.match(result.reply, /Gmail is not connected/)
  assert.match(result.reply, /To: owner@example\.com/)
  assert.doesNotMatch(result.reply, /email (?:was |has been )?sent|sent the email/i)
})

test('EX-25 degradation: image tool missing still reports + exact email approval with report attached', async () => {
  const { result, database } = await runChain({ connectedGmail: true, withImage: false })
  assert.equal(database.state.approvals.length, 1)
  const gmail = database.state.toolExecutions.find((row) => row.toolId === 'gmail_send')
  assert.equal(gmail.status, 'pending_approval')
  assert.equal(gmail.input.to, 'owner@example.com')
  assert.equal(gmail.input.subject, 'Note-taking apps comparison')
  assert.deepEqual(gmail.input.attachments, [{
    name: 'note-taking-apps-report.md', mime_type: 'text/markdown',
    workspace_path: 'note-taking-apps-report.md',
  }])
  assert.match(result.reply, /^Partial/)
  assert.match(result.reply, /no image generation tool is connected/)
  assert.match(result.reply, /4\. Email — approval created, NOT sent/)
})
