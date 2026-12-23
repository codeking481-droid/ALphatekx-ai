import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('./Chat.jsx', import.meta.url), 'utf8')

test('composer clears on send and is never restored with the sent text', () => {
  assert.match(source, /setValue\(""\);\s*\n\s*return handleSend\(text, attachments\);/)
  assert.doesNotMatch(source, /if \(!ok\) setValue\(text\)/)
})

test('every send carries a client_message_id and Retry reuses it', () => {
  assert.match(source, /client_message_id: clientMessageId/)
  assert.match(source, /setFailedSend\(\{ text, attachments, clarificationAnswers, clientMessageId \}\)/)
  assert.match(source, /\{ clientMessageId: failedSend\.clientMessageId \}/)
})

test('chat result is delivered by job polling with progress updates', () => {
  assert.match(source, /pollJob\(submittedJobId/)
  assert.match(source, /setJobProgress\(progress\)/)
})

test('leaving chat restores the active job without duplicating the reply', () => {
  assert.match(source, /savePendingJob\(\{\s*jobId: submittedJobId/)
  assert.match(source, /api\.jobs\.active\(\)/)
  // Multi-job resume: placeholders + exactly-once reconciliation
  // live in the pending-jobs lib (unit-tested there).
  assert.match(source, /addResumePlaceholders\(previous, mine\)/)
  assert.match(source, /reconcileJobResultMessage\(previous, messageId/)
  assert.match(source, /clearPendingJob\(submittedJobId\)/)
  assert.doesNotMatch(source, /savePendingJob\(null\)/)
})
