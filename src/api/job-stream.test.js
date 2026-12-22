import test from 'node:test'
import assert from 'node:assert/strict'
import { createSseParser, watchJobStream } from './job-stream.js'

function sseResponse(events) {
  const text = events.map((event) =>
    `id: ${event.eventId}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  const encoder = new TextEncoder()
  // Split mid-line to prove incremental parsing.
  const chunks = [text.slice(0, 17), text.slice(17, 60), text.slice(60)]
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => {
        let index = 0
        return {
          read: async () => index < chunks.length
            ? { done: false, value: encoder.encode(chunks[index++]) }
            : { done: true },
        }
      },
    },
  }
}

test('SSE parser handles split chunks, comments and multi-line data', () => {
  const events = []
  const parser = createSseParser((event) => events.push(event))
  parser.push(': ping\n\nid: abc\nevent: progress\ndata: {"type":"progress",\ndata: "status":"running"}\n')
  parser.push('\n')
  assert.equal(events.length, 1)
  assert.equal(events[0].id, 'abc')
  assert.equal(events[0].data.status, 'running')
})

test('watchJobStream streams progress then returns the terminal job', async () => {
  const updates = []
  const job = await watchJobStream({
    jobId: 'job-1',
    onUpdate: (update) => updates.push(update),
    fetchImpl: async () => sseResponse([
      { eventId: 'e1', type: 'snapshot', jobId: 'job-1', status: 'running', progress: { stage: 'planning' } },
      { eventId: 'e2', type: 'done', jobId: 'job-1', status: 'completed', progress: { stage: 'done' }, result: { reply: 'hi' } },
    ]),
    sleep: async () => {},
  })
  assert.equal(job.status, 'completed')
  assert.equal(job.result.reply, 'hi')
  assert.equal(updates.length, 2)
})

test('dropped stream reconnects with Last-Event-ID and resumes', async () => {
  const seenHeaders = []
  let call = 0
  const job = await watchJobStream({
    jobId: 'job-1',
    fetchImpl: async (_url, options) => {
      seenHeaders.push(options.headers['Last-Event-ID'] || null)
      call += 1
      if (call === 1) {
        return sseResponse([
          { eventId: 'e1', type: 'snapshot', jobId: 'job-1', status: 'running', progress: { stage: 'writing' } },
        ])
      }
      return sseResponse([
        { eventId: 'e2', type: 'done', jobId: 'job-1', status: 'completed', progress: null, result: { reply: 'resumed' } },
      ])
    },
    sleep: async () => {},
  })
  assert.deepEqual(seenHeaders, [null, 'e1'])
  assert.equal(job.result.reply, 'resumed')
})

test('repeated stream failure falls back to polling instead of dead-ending', async () => {
  let polls = 0
  const job = await watchJobStream({
    jobId: 'job-1',
    maxReconnects: 1,
    fetchImpl: async () => { throw new Error('network down') },
    fallbackPoll: async () => { polls += 1; return { id: 'job-1', status: 'completed', result: { reply: 'polled' } } },
    sleep: async () => {},
  })
  assert.equal(polls, 1)
  assert.equal(job.result.reply, 'polled')
})

test('non-retryable HTTP status surfaces immediately', async () => {
  await assert.rejects(
    watchJobStream({
      jobId: 'job-1',
      fetchImpl: async () => ({ ok: false, status: 404, body: null }),
      sleep: async () => {},
    }),
    /HTTP 404/,
  )
})

test('replayed identical event ids are applied once; parser buffer is bounded', async () => {
  const updates = []
  const job = await watchJobStream({
    jobId: 'job-1',
    onUpdate: (update) => updates.push(update),
    fetchImpl: async () => sseResponse([
      { eventId: 'e1', type: 'snapshot', jobId: 'job-1', status: 'running', progress: { stage: 'writing' } },
      { eventId: 'e1', type: 'progress', jobId: 'job-1', status: 'running', progress: { stage: 'writing' } },
      { eventId: 'e2', type: 'done', jobId: 'job-1', status: 'completed', progress: { stage: 'done' }, result: { reply: 'hi' } },
    ]),
    sleep: async () => {},
  })
  assert.equal(job.status, 'completed')
  assert.equal(updates.length, 2)

  const parser = createSseParser(() => {}, { maxBufferChars: 16 })
  assert.throws(() => parser.push('data: ' + 'x'.repeat(64)), /size limit/)
})
