import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalMcpToolName, deduplicateMcpTools, friendlyMcpToolName } from './tool-name.js'

test('Tool Book display names remove MCP prefixes and hash suffixes', () => {
  assert.equal(friendlyMcpToolName('image_mcp__generateaudio_18a1abc7'), 'Generate Audio')
  assert.equal(friendlyMcpToolName('image_mcp__isolatespeech_9c1501e7'), 'Isolate Speech')
  assert.equal(canonicalMcpToolName('image__generateaudio_18a1abc7'), 'generateaudio')
})

test('same-server duplicate MCP tools are deduplicated by their canonical tool name', () => {
  const tools = [
    { name: 'image_mcp__generateaudio_18a1abc7' },
    { name: 'image__generateaudio_18a1abc7' },
    { name: 'image_mcp__isolatespeech_9c1501e7' },
  ]
  assert.deepEqual(deduplicateMcpTools(tools), [tools[0], tools[2]])
})
