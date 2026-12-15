import test from 'node:test'
import assert from 'node:assert/strict'
import { api, describeApiError, describeNetworkError } from './client.js'

const GENERIC = 'The request could not be completed.'

async function withFetch(fetchImpl, run) {
  const previous = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    return await run()
  } finally {
    globalThis.fetch = previous
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('524 with no server message maps to busy-lanes reason + tried + retry, never generic', async () => {
  await withFetch(async () => jsonResponse(524, {}), async () => {
    await assert.rejects(api.chat({ message: 'hi' }), (error) => {
      assert.notEqual(error.message, GENERIC)
      assert.match(error.message, /server lanes are busy/)
      assert.match(error.message, /524/)
      assert.match(error.message, /I tried/)
      assert.match(error.message, /Retry/)
      assert.equal(error.status, 524)
      assert.equal(error.code, 'http_524')
      assert.equal(error.retryable, true)
      return true
    })
  })
})

test('502/503/504 map to busy-lanes retryable errors', () => {
  for (const status of [502, 503, 504]) {
    const described = describeApiError({ status })
    assert.notEqual(described.message, GENERIC)
    assert.match(described.message, /busy or restarting/)
    assert.match(described.message, new RegExp(String(status)))
    assert.equal(described.code, `http_${status}`)
    assert.equal(described.retryable, true)
  }
})

test('a real server error message is preserved verbatim with code/retryable attached', async () => {
  await withFetch(
    async () => jsonResponse(503, { error: 'No configured AI provider is available for guest chat.', code: 'no_provider' }),
    async () => {
      await assert.rejects(api.guest.chat({ message: 'hi', timezone: 'Africa/Lagos' }), (error) => {
        assert.equal(error.message, 'No configured AI provider is available for guest chat.')
        assert.equal(error.code, 'no_provider')
        assert.equal(error.status, 503)
        assert.equal(error.retryable, true)
        return true
      })
    },
  )
})

test('the generic server message is replaced by the status mapping', () => {
  const described = describeApiError({ status: 500, serverMessage: GENERIC })
  assert.notEqual(described.message, GENERIC)
  assert.match(described.message, /internal error/)
  assert.equal(described.retryable, true)
})

test('401/403/404/400 are plain and not retryable', () => {
  for (const status of [401, 403, 404, 400, 422]) {
    const described = describeApiError({ status })
    assert.notEqual(described.message, GENERIC)
    assert.match(described.message, new RegExp(String(status)))
    assert.equal(described.retryable, false)
  }
})

test('429 keeps retry metadata from the server body', async () => {
  await withFetch(
    async () => jsonResponse(429, { error: 'Chat limit reached for this minute.', retryAfterSeconds: 42 }),
    async () => {
      await assert.rejects(api.chat({ message: 'hi' }), (error) => {
        assert.equal(error.message, 'Chat limit reached for this minute.')
        assert.equal(error.retryAfterSeconds, 42)
        assert.equal(error.retryable, true)
        return true
      })
    },
  )
})

test('fetch TypeError becomes a connection error with a next step', async () => {
  await withFetch(async () => { throw new TypeError('fetch failed') }, async () => {
    await assert.rejects(api.chat({ message: 'hi' }), (error) => {
      assert.notEqual(error.message, GENERIC)
      assert.match(error.message, /could not reach Biz/)
      assert.match(error.message, /Check your internet/)
      assert.match(error.message, /Retry/)
      assert.equal(error.code, 'network_unreachable')
      assert.equal(error.retryable, true)
      assert.equal(error.status, null)
      return true
    })
  })
})

test('timeout is distinct from a dropped connection', () => {
  const described = describeNetworkError(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
  assert.equal(described.code, 'timeout')
  assert.match(described.message, /timed out/)
  assert.equal(described.retryable, true)
})

test('caller AbortError passes through untouched for job polling', async () => {
  const abort = Object.assign(new Error('Polling was cancelled.'), { name: 'AbortError' })
  await withFetch(async () => { throw abort }, async () => {
    await assert.rejects(api.jobs.get('job-1'), (error) => error === abort)
  })
})
