import dns from 'node:dns/promises'
import https from 'node:https'
import path from 'node:path'
import { createPinnedLookup, validateMcpUrl } from './client.js'

const MAX_MEDIA_BYTES = 20 * 1024 * 1024
const MAX_REDIRECTS = 3
const MEDIA_TYPES = new Map([
  ['audio/mpeg', { extension: 'mp3', kind: 'audio' }],
  ['audio/mp3', { extension: 'mp3', kind: 'audio' }],
  ['audio/wav', { extension: 'wav', kind: 'audio' }],
  ['audio/wave', { extension: 'wav', kind: 'audio' }],
  ['audio/x-wav', { extension: 'wav', kind: 'audio' }],
  ['video/mp4', { extension: 'mp4', kind: 'video' }],
])

export async function persistMcpMediaArtifact(response, {
  mediaKind,
  userId,
  database,
  saveUpload,
  getSavedFile,
  signal,
  lookup = dns.lookup,
} = {}) {
  const media = findEmbeddedMedia(response, mediaKind)
  if (!media) return null
  const file = media.data
    ? { bytes: decodeBase64(media.data), mimeType: normalizeMime(media.mimeType) }
    : media.url
      ? await downloadMedia(media.url, { signal, lookup })
      : null
  if (!file?.bytes?.length || file.bytes.length > MAX_MEDIA_BYTES) {
    throw new Error(`MCP ${mediaKind} result was empty or exceeded the 20 MB file limit.`)
  }
  const details = MEDIA_TYPES.get(file.mimeType)
  if (!details || details.kind !== mediaKind || !hasValidSignature(file.bytes, file.mimeType)) {
    throw new Error(`MCP ${mediaKind} output did not contain a valid ${mediaKind === 'video' ? 'MP4' : 'MP3 or WAV'} file.`)
  }
  if (typeof saveUpload !== 'function' || !userId || !database) {
    throw new Error(`The verified ${mediaKind} file cannot be saved without an authenticated file store.`)
  }
  const prompt = ['prompt', 'description', 'text', 'title', 'name']
    .map((key) => media.input?.[key]).find((value) => typeof value === 'string' && value.trim()) || `generated-${mediaKind}`
  const filename = `${slug(prompt)}.${details.extension}`
  const artifact = await saveUpload({
    userId,
    database,
    file: {
      buffer: file.bytes,
      originalname: filename,
      mimetype: file.mimeType,
      size: file.bytes.length,
    },
  })
  if (!artifact?.id || artifact.url !== `/api/files/${artifact.id}`) {
    throw new Error('File storage did not return a verifiable media file ID and URL.')
  }
  const reopened = await getSavedFile({ userId, fileId: artifact.id, database })
  if (!reopened?.stream || reopened.mime_type !== file.mimeType || Number(reopened.size_bytes) !== file.bytes.length) {
    throw new Error('The generated media file could not be reopened with its original type and size.')
  }
  const chunks = []
  for await (const chunk of reopened.stream) chunks.push(Buffer.from(chunk))
  const verifiedBytes = Buffer.concat(chunks)
  if (!hasValidSignature(verifiedBytes, file.mimeType) || !verifiedBytes.equals(file.bytes)) {
    throw new Error('The stored media file failed byte-for-byte verification.')
  }
  return {
    kind: mediaKind,
    mimeType: file.mimeType,
    id: artifact.id,
    name: artifact.name || filename,
    url: artifact.url,
    size: verifiedBytes.length,
  }
}

function findEmbeddedMedia(result, mediaKind) {
  const entries = []
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 6) return
    if (Array.isArray(value)) return value.forEach((item) => visit(item, depth + 1))
    entries.push(value)
    for (const child of Object.values(value)) if (child && typeof child === 'object') visit(child, depth + 1)
  }
  visit(result)
  const dataEntry = entries.find((entry) => {
    const mime = normalizeMime(entry.mimeType || entry.mime_type || entry.blob?.mimeType)
    return typeof (entry.data || entry.blob?.data) === 'string' && MEDIA_TYPES.get(mime)?.kind === mediaKind
  })
  if (dataEntry) return {
    mimeType: dataEntry.mimeType || dataEntry.mime_type || dataEntry.blob?.mimeType,
    data: dataEntry.data || dataEntry.blob?.data,
    input: dataEntry,
  }
  for (const entry of entries) {
    const candidate = entry.url || entry.href || entry.downloadUrl || entry.download_url || entry.uri
    if (typeof candidate !== 'string' || !/^https:\/\//i.test(candidate)) continue
    try {
      const ext = path.extname(new URL(candidate).pathname).toLowerCase()
      if (mediaKind === 'video' && ext === '.mp4' ||
        mediaKind === 'audio' && ['.mp3', '.wav'].includes(ext)) return { url: candidate, input: entry }
    } catch {
      continue
    }
  }
  const text = entries.filter((entry) => typeof entry.text === 'string').map((entry) => entry.text).join('\n')
  for (const match of text.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    const url = match[0].replace(/[),.;!?]+$/, '')
    const ext = path.extname(new URL(url).pathname).toLowerCase()
    if (mediaKind === 'video' && ext === '.mp4' ||
      mediaKind === 'audio' && ['.mp3', '.wav'].includes(ext)) return { url, input: {} }
  }
  return null
}

function decodeBase64(value) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('MCP media returned invalid base64 file data.')
  }
  const bytes = Buffer.from(value, 'base64')
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) throw new Error('MCP media file is empty or exceeds 20 MB.')
  return bytes
}

function normalizeMime(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase()
}

function hasValidSignature(bytes, mimeType) {
  if (!Buffer.isBuffer(bytes)) return false
  if (mimeType === 'video/mp4') return bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp'
  if (['audio/wav', 'audio/wave', 'audio/x-wav'].includes(mimeType)) {
    return bytes.length > 44 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  }
  if (['audio/mpeg', 'audio/mp3'].includes(mimeType)) {
    return bytes.length > 128 && (bytes.toString('ascii', 0, 3) === 'ID3' ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))
  }
  return false
}

async function downloadMedia(value, { signal, lookup }) {
  let url = value
  for (let count = 0; count <= MAX_REDIRECTS; count += 1) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
      throw new Error('MCP media URL must be credential-free public HTTPS.')
    }
    const validated = await validateMcpUrl(`${parsed.origin}${parsed.pathname}`, { lookup })
    const response = await getPinned({ url: parsed, addresses: validated.addresses, signal })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (count === MAX_REDIRECTS || !response.location) throw new Error('MCP media URL returned too many redirects.')
      url = new URL(response.location, parsed).toString()
      continue
    }
    if (response.status !== 200) throw new Error(`MCP media download returned HTTP ${response.status}.`)
    return { bytes: response.bytes, mimeType: normalizeMime(response.mimeType) }
  }
  throw new Error('MCP media download exceeded its redirect limit.')
}

function getPinned({ url, addresses, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      lookup: createPinnedLookup(addresses),
      signal,
      headers: { accept: 'audio/mpeg, audio/wav, video/mp4' },
    }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location
        response.resume()
        response.once('end', () => resolve({ status: response.statusCode, location }))
        return
      }
      const mimeType = normalizeMime(response.headers['content-type'])
      const details = MEDIA_TYPES.get(mimeType)
      if (response.statusCode !== 200 || !details) {
        response.resume()
        response.once('end', () => resolve({ status: response.statusCode || 0, mimeType, bytes: Buffer.alloc(0) }))
        return
      }
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_MEDIA_BYTES) request.destroy(new Error('MCP media download exceeded 20 MB.'))
        else chunks.push(chunk)
      })
      response.once('end', () => resolve({ status: response.statusCode, mimeType, bytes: Buffer.concat(chunks, size) }))
      response.once('error', reject)
    })
    request.once('error', reject)
    request.setTimeout(20_000, () => request.destroy(new Error('MCP media download timed out.')))
  })
}

function slug(value) {
  return String(value || 'generated-media').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'generated-media'
}
