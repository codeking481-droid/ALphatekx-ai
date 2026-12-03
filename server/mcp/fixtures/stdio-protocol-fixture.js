import { createInterface } from 'node:readline'

const tools = [{
  name: 'echo',
  description: 'Echo a supplied value.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
}]

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    process.stderr.write('Fixture received invalid JSON.\n')
    return
  }
  if (message.method === 'notifications/initialized') return
  let result
  if (message.method === 'initialize') {
    result = {
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'stdio-protocol-fixture', version: '1' },
    }
  } else if (message.method === 'tools/list') {
    result = { tools }
  } else if (message.method === 'tools/call' && message.params?.name === 'echo' &&
    message.params.arguments?.hang === true) {
    return
  } else if (message.method === 'tools/call' && message.params?.name === 'echo') {
    result = { content: [{ type: 'text', text: `echo:${message.params.arguments?.text || ''}` }] }
  } else {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Method not found.' },
    })}\n`)
    return
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`)
})
