import test from 'node:test'
import assert from 'node:assert/strict'
import { detectMediaIntent, matchMediaToolsByIntent, matchToolsByIntent } from './tool-matcher.js'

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

test('music creation auto-picks Music MCP generate audio over duplicate Image MCP and excludes speech isolation', () => {
  const candidates = [
    {
      id: 'image-generate-audio', name: 'Generate Audio', mcpToolName: 'image_mcp__generateaudio_18a1abc7',
      mcpServerName: 'Image MCP', connector: 'mcp', description: 'Generate audio file.',
    },
    {
      id: 'image-isolate-speech', name: 'Isolate Speech', mcpToolName: 'image_mcp__isolatespeech_9c1501e7',
      mcpServerName: 'Image MCP', connector: 'mcp', description: 'Separate speech from audio.',
    },
    {
      id: 'music-generate-audio', name: 'Generate Audio', mcpToolName: 'music_mcp__generateaudio_37a8f101',
      mcpServerName: 'Music MCP', connector: 'mcp', description: 'Generate music audio from a prompt.',
    },
  ]
  const result = matchMediaToolsByIntent('music', candidates)
  assert.equal(result.ambiguous, false)
  assert.deepEqual(result.matches.map(({ id }) => id), ['music-generate-audio'])
  assert.ok(result.scores.every(({ tool }) => tool.id !== 'image-isolate-speech'))
})

test('learned success never matches an unrelated tool; verbs distinguish send vs read', () => {
  const unrelated = [{ id: 'x', name: 'Weather Lookup', connector: 'mcp', description: 'Forecasts.', learnedSuccesses: 4 }]
  assert.equal(matchToolsByIntent('capital of France', unrelated).matches.length, 0)
  const mail = [
    { id: 'read-email', name: 'Read Email', connector: 'mcp', description: 'Read an email message.' },
    { id: 'send-email', name: 'Send Email', connector: 'mcp', description: 'Send an email message.' },
  ]
  assert.equal(matchToolsByIntent('send an email to Ada', mail).matches[0].id, 'send-email')
  assert.equal(matchToolsByIntent('read my email', mail).matches[0].id, 'read-email')
})

test('media generation action beats a list tool on a music-named server', () => {
  const candidates = [
    { id: 'list-music', name: 'List Music', mcpToolName: 'list_music', mcpServerName: 'Music MCP', connector: 'mcp', description: 'List music tracks.' },
    { id: 'gen-song', name: 'Generate Song', mcpToolName: 'generate_song', mcpServerName: 'Audio Tools', connector: 'mcp', description: 'Generate a song.' },
  ]
  assert.equal(matchMediaToolsByIntent('music', candidates).matches[0].id, 'gen-song')
})
