import test from 'node:test'
import assert from 'node:assert/strict'
import { detectMediaIntent, matchToolsByIntent } from './tool-matcher.js'

const tools = [
  { id: 'music-generate', name: 'Generate Track', mcpServerName: 'Music MCP', connector: 'mcp', description: 'Create original MP3 songs and soundtracks.' },
  { id: 'video-generate', name: 'Generate Video', mcpServerName: 'Video MCP', connector: 'mcp', description: 'Generate MP4 clips from a prompt.' },
  { id: 'slack-send', name: 'Send Slack Message', mcpServerName: 'Slack', connector: 'mcp', description: 'Send a message to a Slack channel.' },
]

test('plain requests select matching MCP tools from names, descriptions, and server names', () => {
  assert.equal(matchToolsByIntent('create a music for me', tools).matches[0].id, 'music-generate')
  assert.equal(matchToolsByIntent('create a video for me', tools).matches[0].id, 'video-generate')
  assert.equal(matchToolsByIntent('send this to Slack', tools).matches[0].id, 'slack-send')
})

test('ambiguous equal-scoring MCP matches are exposed as a choice', () => {
  const similar = [...tools, { ...tools[0], id: 'music-generate-2', name: 'Create MP3 Music' }]
  const result = matchToolsByIntent('create music', similar)
  assert.equal(result.ambiguous, true)
  assert.deepEqual(result.matches.map((tool) => tool.id), ['music-generate', 'music-generate-2'])
})

test('video intent never routes to a built-in animation and combined media asks for two MCPs', () => {
  assert.deepEqual(detectMediaIntent('create a video for me'), { types: ['video'] })
  assert.deepEqual(detectMediaIntent('make music and video for me'), { types: ['music', 'video'] })
  assert.deepEqual(detectMediaIntent('make a music video'), { types: ['video'] })
  assert.equal(detectMediaIntent('create a motion graphic'), null)
})
