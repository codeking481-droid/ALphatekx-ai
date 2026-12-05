import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { persistMcpMediaArtifact } from './media-artifacts.js'

const FILE_ID = 'f0731c87-aef6-4a8b-b37a-d69c32b08131'

function makeMp4() {
  const bytes = Buffer.alloc(24)
  bytes.write('ftyp', 4, 'ascii')
  bytes.write('mp42', 8, 'ascii')
  return bytes
}

function makeMp3() {
  const bytes = Buffer.alloc(256)
  bytes.write('ID3', 0, 'ascii')
  return bytes
}

function fileStore() {
  let stored
  return {
    saveUpload: async ({ file }) => {
      stored = file.buffer
      return { id: FILE_ID, name: file.originalname, url: `/api/files/${FILE_ID}` }
    },
    getSavedFile: async () => ({
      mime_type: 'video/mp4',
      size_bytes: stored.length,
      stream: Readable.from([stored]),
    }),
  }
}

test('video MCP output is saved and verified as a real MP4 file', async () => {
  const store = fileStore()
  const bytes = makeMp4()
  const artifact = await persistMcpMediaArtifact({
    content: [{ type: 'video', mimeType: 'video/mp4', data: bytes.toString('base64') }],
  }, {
    mediaKind: 'video', userId: 'user-1', database: {}, ...store,
  })
  assert.deepEqual(artifact, {
    kind: 'video', mimeType: 'video/mp4', id: FILE_ID,
    name: 'generated-video.mp4', url: `/api/files/${FILE_ID}`, size: bytes.length,
  })
})

test('audio MCP output is saved and verifies MP3 magic bytes', async () => {
  const store = fileStore()
  const bytes = makeMp3()
  store.getSavedFile = async () => ({
    mime_type: 'audio/mpeg', size_bytes: bytes.length, stream: Readable.from([bytes]),
  })
  const artifact = await persistMcpMediaArtifact({
    content: [{ type: 'audio', mimeType: 'audio/mpeg', data: bytes.toString('base64') }],
  }, { mediaKind: 'audio', userId: 'user-1', database: {}, ...store })
  assert.equal(artifact.kind, 'audio')
  assert.equal(artifact.mimeType, 'audio/mpeg')
  assert.equal(artifact.size, bytes.length)
})

test('media MCP output with invalid bytes is rejected instead of reported as generated', async () => {
  const store = fileStore()
  await assert.rejects(persistMcpMediaArtifact({
    content: [{ type: 'video', mimeType: 'video/mp4', data: Buffer.from('pretend').toString('base64') }],
  }, { mediaKind: 'video', userId: 'user-1', database: {}, ...store }), /valid MP4 file/)
})
