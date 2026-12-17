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

test('server generic spelling is replaced, never shown verbatim', async () => {
  const { describeApiError: describe } = await import('./client.js')
  for (const generic of ['The server could not complete the request.', 'The guest task could not be completed.']) {
    const described = describe({ status: 500, serverMessage: generic })
    assert.notEqual(described.message, generic)
    assert.match(described.message, /I tried/)
    assert.match(described.message, /Retry/)
    assert.equal(described.retryable, true)
  }
})

test('fetch is bounded: a hung request times out as retryable', async () => {
  await withFetch((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason))
  }), async () => {
    await assert.rejects(api.request('/api/health', { timeoutMs: 20 }), (error) => {
      assert.equal(error.code, 'timeout')
      assert.equal(error.retryable, true)
      assert.match(error.message, /Retry/)
      return true
    })
  })
})

test('boundedPoll stops after consecutive failures with plain retry error', async () => {
  const { boundedPoll } = await import('./client.js')
  let calls = 0
  await assert.rejects(boundedPoll({
    fetchOnce: async () => { calls += 1; throw Object.assign(new Error('down'), { status: 503 }) },
    isTerminal: () => false, intervalMs: 1, maxConsecutiveFailures: 3,
    sleep: async () => {},
  }), (error) => {
    assert.equal(error.code, 'poll_unreachable')
    assert.equal(error.retryable, true)
    assert.match(error.message, /kept on the server/)
    return true
  })
  assert.equal(calls, 3)
})

test('boundedPoll wall-clock cap returns kept-task retry, not infinite loop', async () => {
  const { boundedPoll } = await import('./client.js')
  let clock = 0
  await assert.rejects(boundedPoll({
    fetchOnce: async () => ({ status: 'running' }),
    isTerminal: (job) => job.status === 'completed',
    intervalMs: 10, maxMs: 25, now: () => clock,
    sleep: async () => { clock += 10 },
  }), (error) => error.code === 'poll_deadline' && error.retryable === true)
})

test('Retry predicate covers every failure wording, not only unavailable', async () => {
  const { isRetryableReply } = await import('./client.js')
  for (const text of [
    'AI service unavailable: Groq HTTP 429. Please retry in 1 minute.',
    'Biz took too long and timed out. Tap Retry.',
    'The connection dropped. Try again in a moment.',
    'Only 3 of 7 drafts could be generated; no approval was created. Please retry.',
    'Server lanes are busy or restarting (error 503).',
  ]) assert.equal(isRetryableReply(text), true, text)
  assert.equal(isRetryableReply('Here is your week plan for Monday to Friday.'), false)
})

test('idempotent chat submit auto-retries a 500 then succeeds, no banner', async () => {
  let calls = 0
  const retries = []
  await withFetch(async () => {
    calls += 1
    return calls < 3
      ? jsonResponse(500, { error: 'Biz hit a server problem (error 500).' })
      : jsonResponse(202, { job_id: 'job-1', status: 'queued' })
  }, async () => {
    const data = await api.chat(
      { message: 'open youtube search mr beast', client_message_id: 'msg-12345678' },
      { retryDelays: [1, 1, 1], onRetry: (info) => retries.push(info) },
    )
    assert.equal(data.job_id, 'job-1')
  })
  assert.equal(calls, 3)
  assert.equal(retries.length, 2)
})

test('auto-retry exhausts then surfaces the plain error; non-retryable never retries', async () => {
  let calls = 0
  await withFetch(async () => { calls += 1; return jsonResponse(500, {}) }, async () => {
    await assert.rejects(
      api.chat({ message: 'hi', client_message_id: 'msg-12345678' }, { retryDelays: [1, 1] }),
      (error) => error.status === 500 && error.retryable === true,
    )
  })
  assert.equal(calls, 3)
  calls = 0
  await withFetch(async () => { calls += 1; return jsonResponse(401, {}) }, async () => {
    await assert.rejects(
      api.chat({ message: 'hi', client_message_id: 'msg-12345678' }, { retryDelays: [1, 1] }),
      (error) => error.status === 401,
    )
  })
  assert.equal(calls, 1)
})
