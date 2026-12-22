// Resumable job-progress streaming client with polling fallback.
//
// Primary path: fetch() the SSE endpoint (cookies included), parse
// events incrementally, remember the last event id, and reconnect
// with Last-Event-ID if the connection drops — the server suppresses
// the already-seen snapshot, so no progress is replayed or lost.
// Fallback path: if streaming cannot be established or keeps failing
// (old proxy, no ReadableStream, repeated drops), the caller's
// bounded polling function takes over. The job itself is durable
// server-side either way; this module only decides how we watch it.

export const TERMINAL_JOB_STATES = new Set(['completed', 'failed', 'cancelled', 'waiting_approval', 'blocked'])

// Incremental SSE parser: feed text chunks, get complete events.
// Handles split lines/chunks, comments (': ping'), multi-line data.
// A runaway/misbehaving stream cannot grow the buffer without bound:
// past maxBufferChars the parser throws and the watcher falls back
// to bounded polling instead of eating phone memory.
export function createSseParser(onEvent, { maxBufferChars = 1_000_000 } = {}) {
  let buffer = ''
  let dataLines = []
  let eventType = null
  let eventId = null
  function dispatch() {
    if (dataLines.length) {
      const raw = dataLines.join('\n')
      let data = null
      try { data = JSON.parse(raw) } catch { data = { raw } }
      onEvent({ id: eventId, type: eventType || data?.type || 'message', data })
    }
    dataLines = []
    eventType = null
    eventId = null
  }
  return {
    push(chunk) {
      buffer += chunk
      if (buffer.length > maxBufferChars) {
        buffer = ''
        throw Object.assign(new Error('Job stream event exceeded the size limit.'), { code: 'stream_too_large' })
      }
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        if (line === '') { dispatch(); continue }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon >= 0 ? line.slice(0, colon) : line
        const value = colon >= 0 ? line.slice(colon + 1).replace(/^ /, '') : ''
        if (field === 'data') dataLines.push(value)
        else if (field === 'event') eventType = value
        else if (field === 'id') eventId = value
      }
    },
    flush() {
      if (buffer.trim()) this.push('\n')
      dispatch()
    },
  }
}

export function jobFromStreamEvent(event) {
  const data = event?.data || {}
  return {
    id: data.jobId,
    status: data.status,
    progress: data.progress ?? null,
    result: data.result ?? null,
    error: data.error ?? null,
    completed_at: data.completedAt ?? null,
  }
}

/**
 * Watch a job until terminal. Returns the terminal job object.
 * @param {{ jobId?: string, signal?: AbortSignal, onUpdate?: Function,
 *   fetchImpl?: Function, streamUrl?: (id: string) => string,
 *   fallbackPoll?: Function, maxReconnects?: number,
 *   sleep?: Function }} options
 */
export async function watchJobStream({
  jobId,
  signal = null,
  onUpdate = () => {},
  fetchImpl = (/** @type {any[]} */ ...args) => fetch(.../** @type {[any, any?]} */ (args)),
  streamUrl = (id) => `/api/jobs/${encodeURIComponent(id)}/stream`,
  fallbackPoll = null,
  maxReconnects = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastEventId = null
  let failures = 0
  for (;;) {
    if (signal?.aborted) throw signal.reason || new DOMException('Watching was cancelled.', 'AbortError')
    try {
      const headers = { Accept: 'text/event-stream' }
      if (lastEventId) headers['Last-Event-ID'] = lastEventId
      const response = await fetchImpl(streamUrl(jobId), { credentials: 'include', headers, signal })
      if (!response?.ok || !response.body?.getReader) {
        const error = new Error(`Job stream unavailable (HTTP ${response?.status ?? 'no response'}).`)
        ;(/** @type {any} */ (error)).status = response?.status ?? null
        throw error
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let terminalJob = null
      const parser = createSseParser((event) => {
        const eventId = event.data?.eventId || event.id || null
        // Reconnect replay of the exact state already applied: the
        // server suppresses it, but a proxy retry can still deliver
        // it — never re-apply identical progress to the UI.
        if (eventId && eventId === lastEventId && event.type !== 'done') return
        if (eventId) lastEventId = eventId
        const job = jobFromStreamEvent(event)
        onUpdate(job)
        if (event.type === 'done' || TERMINAL_JOB_STATES.has(job.status)) terminalJob = job
      })
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        parser.push(decoder.decode(value, { stream: true }))
        if (terminalJob) break
      }
      parser.flush()
      if (terminalJob) return terminalJob
      // Clean close without a terminal event: treat as a drop and
      // resume from lastEventId rather than inventing completion.
      throw Object.assign(new Error('Job stream closed before the job finished.'), { code: 'stream_closed_early' })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      if (error?.status && error.status < 500 && error.status !== 429) throw error
      failures += 1
      if (failures > maxReconnects) {
        if (fallbackPoll) return fallbackPoll()
        throw error
      }
      onUpdate({ progress: { message: 'Connection dropped; resuming job updates…' } })
      await sleep(Math.min(5000, 500 * 2 ** (failures - 1)))
    }
  }
}
