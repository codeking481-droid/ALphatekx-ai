import dns from 'node:dns/promises'
import https from 'node:https'
import { createPinnedLookup, validateMcpUrl } from './client.js'
import { verifyArtifactBytes } from '../files/artifact-verification.js'

const MEDIA_HOST = 'media.pollinations.ai'
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_REDIRECTS = 3
const DOWNLOAD_TIMEOUT_MS = 10_000

export async function fetchPollinationsImage(result, {
  requestImpl = requestPinned,
  lookup = dns.lookup,
  signal = null,
} = {}) {
  let url = findPollinationsMediaUrl(result)
  if (!url) return null

  const timeoutSignal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const validated = await validateMcpUrl(`${url.origin}${url.pathname}`, { lookup })
    const response = await requestImpl({
      url,
      addresses: validated.addresses,
      signal: requestSignal,
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers?.location
      if (typeof location !== 'string' || redirectCount === MAX_REDIRECTS) {
        throw new Error('Pollinations media URL returned an invalid or excessive redirect.')
      }
      url = parseMediaUrl(new URL(location, url).toString())
      continue
    }
    if (response.statusCode !== 200) {
      throw new Error(`Pollinations media download returned HTTP ${response.statusCode}.`)
    }
    const mimeType = String(response.headers?.['content-type'] || '')
      .split(';', 1)[0]
      .trim()
      .toLowerCase()
    if (!['image/png', 'image/jpeg'].includes(mimeType)) {
      throw new Error(`Pollinations media download returned unsupported content type "${mimeType || 'unknown'}".`)
    }
    const bytes = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || [])
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      throw new Error('Pollinations media download was empty or exceeded the 8 MB image limit.')
    }
    const check = verifyArtifactBytes(bytes, mimeType)
    if (!check.ok) {
      throw new Error(`Pollinations media download was not a real image: ${check.reason}. No image was generated.`)
    }
    return { mimeType, data: bytes.toString('base64') }
  }
  throw new Error('Pollinations media download exceeded the redirect limit.')
}

function findPollinationsMediaUrl(result) {
  const text = Array.isArray(result?.content)
    ? result.content.filter((item) => typeof item?.text === 'string').map((item) => item.text).join('\n')
    : ''
  for (const match of text.matchAll(/https:\/\/media\.pollinations\.ai\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;!?]+$/, '')
    try {
      return parseMediaUrl(candidate)
    } catch {
      continue
    }
  }
  return null
}

function parseMediaUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('Pollinations returned an invalid media URL.')
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== MEDIA_HOST ||
    url.username || url.password || (url.port && url.port !== '443') || url.hash) {
    throw new Error('Pollinations media URLs must use the trusted HTTPS media host.')
  }
  return url
}

function requestPinned({ url, addresses, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      lookup: createPinnedLookup(addresses),
      signal,
      headers: { Accept: 'image/png, image/jpeg' },
    }, (response) => {
      const statusCode = response.statusCode || 0
      const headers = response.headers || {}
      if ([301, 302, 303, 307, 308].includes(statusCode) || statusCode !== 200) {
        response.resume()
        response.once('end', () => resolve({ statusCode, headers, body: Buffer.alloc(0) }))
        return
      }
      const chunks = []
      let byteCount = 0
      response.on('data', (chunk) => {
        byteCount += chunk.length
        if (byteCount > MAX_IMAGE_BYTES) {
          request.destroy(new Error('Pollinations media download exceeded the 8 MB image limit.'))
          return
        }
        chunks.push(chunk)
      })
      response.once('end', () => resolve({
        statusCode,
        headers,
        body: Buffer.concat(chunks, byteCount),
      }))
      response.once('error', reject)
    })
    request.once('error', reject)
    request.setTimeout(DOWNLOAD_TIMEOUT_MS, () => {
      request.destroy(new Error('Pollinations media download timed out.'))
    })
  })
}
