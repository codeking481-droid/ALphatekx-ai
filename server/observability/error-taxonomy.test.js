import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyError, honestFailureMessage } from './error-taxonomy.js'

test('provider strain statuses classify consistently', () => {
  assert.equal(classifyError({ upstreamStatus: 429 }).category, 'quota')
  assert.equal(classifyError({ upstreamStatus: 413 }).code, 'payload_too_large')
  assert.equal(classifyError({ upstreamStatus: 403 }).category, 'auth')
  assert.equal(classifyError({ upstreamStatus: 503 }).retryable, true)
})

test('honest failure carries reason, tried, and next step', () => {
  const message = honestFailureMessage(
    Object.assign(new Error('Groq returned HTTP 429'), { upstreamStatus: 429 }),
    { tried: ['Groq', 'Gemini', 'Ollama (Qwen)'] },
  )
  assert.match(message, /Not completed/)
  assert.match(message, /Tried: Groq, Gemini/)
  assert.match(message, /Next step:/)
})
