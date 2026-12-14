import { createHash } from 'node:crypto'

// Central "never fake" artifact verification (Phase 4).
//
// Every media-producing path (MCP music/video, MCP/Pollinations image,
// motion graphics) must prove the artifact is real before reporting
// success: the file exists in the store, is non-empty, its bytes match
// the claimed type by magic signature (an HTML error page saved as
// .mp3/.png is NOT done), and — when the original bytes are known —
// the stored copy is byte-for-byte identical. Failures throw with the
// real reason so Biz reports "not done because …", never fake success.

const MIME_TO_TYPE = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/wave', 'wav'],
  ['audio/x-wav', 'wav'],
  ['video/mp4', 'mp4'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['text/html', 'html'],
])

const KIND_TO_TYPES = new Map([
  ['audio', ['mp3', 'wav']],
  ['video', ['mp4']],
  ['image', ['png', 'jpeg', 'gif', 'webp']],
  ['html', ['html']],
])

const TYPE_LABELS = {
  mp3: 'MP3 audio',
  wav: 'WAV audio',
  mp4: 'MP4 video',
  png: 'PNG image',
  jpeg: 'JPEG image',
  gif: 'GIF image',
  webp: 'WebP image',
  html: 'HTML document',
}

export function detectArtifactType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return null
  if (bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'mp4'
  if (bytes.length > 44 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav'
  if (bytes.length > 128 && (bytes.toString('ascii', 0, 3) === 'ID3' ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) return 'mp3'
  if (bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0) return 'png'
  if (bytes.length >= 16 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.length >= 13 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'gif'
  if (bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  const head = bytes.subarray(0, 512).toString('utf8')
  if (/^\s*(?:<!doctype\s+html|<html[\s>])/i.test(head)) return 'html'
  return null
}

// expected: a mime type ('audio/mpeg'), a kind ('audio'|'video'|'image'|'html'),
// or a concrete type ('mp3'). Returns { ok, size, detected, reason }.
export function verifyArtifactBytes(bytes, expected) {
  const expectedTypes = resolveExpectedTypes(expected)
  const size = Buffer.isBuffer(bytes) ? bytes.length : 0
  if (!size) {
    return { ok: false, size: 0, detected: null, reason: 'the file is missing or empty (0 bytes)' }
  }
  const detected = detectArtifactType(bytes)
  if (!detected) {
    return {
      ok: false, size, detected: null,
      reason: `the ${size} bytes are not a recognisable ${expectedLabel(expectedTypes)} file (corrupt or wrong-type data)`,
    }
  }
  if (expectedTypes.length && !expectedTypes.includes(detected)) {
    return {
      ok: false, size, detected,
      reason: `the bytes are actually a ${TYPE_LABELS[detected] || detected}, not a ${expectedLabel(expectedTypes)} file`,
    }
  }
  return { ok: true, size, detected, reason: null }
}

// Reopen a stored artifact and prove it on disk. Throws with the real
// reason on any mismatch; resolves { bytes, size, sha256, mimeType, detected }.
export async function verifyStoredArtifact({
  userId,
  fileId,
  database,
  getSavedFile,
  expectedMimeType = null,
  expectedBytes = null,
  label = 'file',
} = {}) {
  if (typeof getSavedFile !== 'function' || !fileId) {
    throw new Error(`The generated ${label} cannot be verified: no file store lookup is available.`)
  }
  let saved
  try {
    saved = await getSavedFile({ userId, fileId, database })
  } catch (error) {
    throw new Error(`The generated ${label} could not be reopened for verification: ${error.message || 'lookup failed.'}`, { cause: error })
  }
  if (!saved?.stream) {
    throw new Error(`The generated ${label} is missing from file storage (no stored file record was found). It was NOT created.`)
  }
  if (expectedMimeType && saved.mime_type !== expectedMimeType) {
    throw new Error(`The stored ${label} has type "${saved.mime_type || 'unknown'}", not the expected "${expectedMimeType}".`)
  }
  const chunks = []
  try {
    for await (const chunk of saved.stream) chunks.push(Buffer.from(chunk))
  } catch (error) {
    const missing = error?.code === 'ENOENT'
    throw new Error(missing
      ? `The generated ${label} record exists but the file itself is missing on disk. It was NOT created.`
      : `The generated ${label} could not be read back from disk: ${error.message || 'read failed.'}`,
    { cause: error })
  }
  const bytes = Buffer.concat(chunks)
  const check = verifyArtifactBytes(bytes, expectedMimeType)
  if (!check.ok) {
    throw new Error(`The stored ${label} failed verification: ${check.reason}. It is NOT done.`)
  }
  const recordedSize = Number(saved.size_bytes)
  if (!Number.isSafeInteger(recordedSize) || recordedSize !== bytes.length) {
    throw new Error(`The stored ${label} size record (${saved.size_bytes}) does not match the ${bytes.length} bytes on disk.`)
  }
  if (expectedBytes && !bytes.equals(expectedBytes)) {
    throw new Error(`The stored ${label} failed byte-for-byte verification against the generated file.`)
  }
  return {
    bytes,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    mimeType: saved.mime_type,
    detected: check.detected,
  }
}

function resolveExpectedTypes(expected) {
  if (!expected) return []
  const value = String(expected).split(';', 1)[0].trim().toLowerCase()
  if (MIME_TO_TYPE.has(value)) return [MIME_TO_TYPE.get(value)]
  if (KIND_TO_TYPES.has(value)) return KIND_TO_TYPES.get(value)
  if (TYPE_LABELS[value]) return [value]
  return []
}

function expectedLabel(types) {
  if (!types.length) return 'media'
  return types.map((type) => TYPE_LABELS[type] || type).join(' or ')
}
