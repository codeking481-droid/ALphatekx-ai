import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { detectArtifactType, verifyArtifactBytes, verifyStoredArtifact } from './artifact-verification.js'

const FILE_ID = 'f0731c87-aef6-4a8b-b37a-d69c32b08131'
const HTML_ERROR_PAGE = Buffer.from('<!doctype html><html><head><title>502 Bad Gateway</title></head><body>error</body></html>')

function makeMp3() {
  const bytes = Buffer.alloc(256)
  bytes.write('ID3', 0, 'ascii')
  return bytes
}
function makeMp4() {
  const bytes = Buffer.alloc(24)
  bytes.write('ftyp', 4, 'ascii')
  bytes.write('mp42', 8, 'ascii')
  return bytes
}
function makePng() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=',
    'base64',
  )
}
function storeReturning(bytes, { mimeType = 'audio/mpeg', sizeBytes = bytes?.length } = {}) {
  return async () => (bytes === null ? null : {
    mime_type: mimeType,
    size_bytes: sizeBytes,
    stream: Readable.from([bytes]),
  })
}

test('valid MP3, MP4 and PNG bytes pass artifact verification', () => {
  assert.equal(verifyArtifactBytes(makeMp3(), 'audio/mpeg').ok, true)
  assert.equal(verifyArtifactBytes(makeMp3(), 'audio').detected, 'mp3')
  assert.equal(verifyArtifactBytes(makeMp4(), 'video').detected, 'mp4')
  assert.equal(verifyArtifactBytes(makePng(), 'image/png').detected, 'png')
  assert.equal(detectArtifactType(HTML_ERROR_PAGE), 'html')
})

test('missing and empty artifacts fail with a real reason, never success', async () => {
  assert.equal(verifyArtifactBytes(Buffer.alloc(0), 'audio').ok, false)
  assert.match(verifyArtifactBytes(null, 'video').reason, /missing or empty/)
  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(null), expectedMimeType: 'audio/mpeg', label: 'music file',
  }), /missing from file storage.*NOT created/)
  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(Buffer.alloc(0)), expectedMimeType: 'audio/mpeg', label: 'music file',
  }), /missing or empty/)
})

test('a stored record whose file vanished from disk fails verification', async () => {
  const getSavedFile = async () => ({
    mime_type: 'video/mp4',
    size_bytes: 24,
    stream: Readable.from((async function* () {
      throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    })()),
  })
  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {}, getSavedFile,
    expectedMimeType: 'video/mp4', label: 'video file',
  }), /missing on disk.*NOT created/)
})

test('wrong-type bytes (HTML error page saved as .mp3/.png) fail verification', async () => {
  const asMp3 = verifyArtifactBytes(HTML_ERROR_PAGE, 'audio/mpeg')
  assert.equal(asMp3.ok, false)
  assert.equal(asMp3.detected, 'html')
  assert.match(asMp3.reason, /actually a HTML document, not a MP3/)
  assert.equal(verifyArtifactBytes(HTML_ERROR_PAGE, 'image/png').ok, false)
  assert.equal(verifyArtifactBytes(makeMp4(), 'audio').ok, false)
  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(HTML_ERROR_PAGE), expectedMimeType: 'audio/mpeg', label: 'music file',
  }), /failed verification.*NOT done/)
})

test('stored artifact passes only when reopened bytes match type, size and content', async () => {
  const bytes = makeMp3()
  const verified = await verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(bytes), expectedMimeType: 'audio/mpeg',
    expectedBytes: bytes, label: 'music file',
  })
  assert.equal(verified.size, bytes.length)
  assert.equal(verified.detected, 'mp3')
  assert.match(verified.sha256, /^[a-f0-9]{64}$/)

  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(bytes, { sizeBytes: bytes.length + 1 }),
    expectedMimeType: 'audio/mpeg', label: 'music file',
  }), /size record/)
  const tampered = Buffer.from(bytes)
  tampered[200] = 0xff
  await assert.rejects(verifyStoredArtifact({
    userId: 'user-1', fileId: FILE_ID, database: {},
    getSavedFile: storeReturning(tampered), expectedMimeType: 'audio/mpeg',
    expectedBytes: bytes, label: 'music file',
  }), /byte-for-byte/)
})
