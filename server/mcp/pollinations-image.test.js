import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchPollinationsImage } from './pollinations-image.js'

const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=',
  'base64',
)

test('Pollinations media links are fetched and returned as validated image bytes', async () => {
  const requests = []
  const image = await fetchPollinationsImage({
    content: [{ type: 'text', text: 'Image: https://media.pollinations.ai/generated/cat.png' }],
  }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    requestImpl: async ({ url, addresses }) => {
      requests.push({ url: url.toString(), addresses })
      return {
        statusCode: 200,
        headers: { 'content-type': 'image/png' },
        body: imageBytes,
      }
    },
  })

  assert.equal(image.mimeType, 'image/png')
  assert.equal(Buffer.from(image.data, 'base64').toString('hex'), imageBytes.toString('hex'))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://media.pollinations.ai/generated/cat.png')
})

test('Pollinations redirects stay on the media host and are revalidated', async () => {
  const requests = []
  await assert.rejects(fetchPollinationsImage({
    content: [{ type: 'text', text: 'https://media.pollinations.ai/generated/cat.png' }],
  }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    requestImpl: async ({ url }) => {
      requests.push(url.hostname)
      return {
        statusCode: 302,
        headers: { location: 'https://example.com/image.png' },
        body: Buffer.alloc(0),
      }
    },
  }), /trusted HTTPS media host/)
  assert.deepEqual(requests, ['media.pollinations.ai'])
})

test('other external URLs in MCP output are not fetched as images', async () => {
  let requested = false
  const image = await fetchPollinationsImage({
    content: [{ type: 'text', text: 'https://example.com/cat.png' }],
  }, {
    requestImpl: async () => { requested = true },
  })
  assert.equal(image, null)
  assert.equal(requested, false)
})

test('Pollinations HTML error page served as image/png is rejected, not reported as an image', async () => {
  await assert.rejects(fetchPollinationsImage({
    content: [{ type: 'text', text: 'https://media.pollinations.ai/generated/cat.png' }],
  }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    requestImpl: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('<!doctype html><html><body>502 Bad Gateway</body></html>'),
    }),
  }), /not a real image.*HTML document.*No image was generated/)
})
