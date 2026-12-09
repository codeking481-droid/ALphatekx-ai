import test from 'node:test'
import assert from 'node:assert/strict'
import { parseModelJson } from './json-extract.js'

test('parseModelJson parses raw JSON, fenced JSON, and prose-wrapped JSON', () => {
  assert.deepEqual(parseModelJson('{"ok":true}'), { ok: true })
  assert.deepEqual(parseModelJson('```json\n{"tasks":[{"id":"t1"}]}\n```'), { tasks: [{ id: 't1' }] })
  assert.deepEqual(
    parseModelJson('Here is your plan:\n{"output":"hello {world}"}\nDone.'),
    { output: 'hello {world}' },
  )
})

test('parseModelJson rejects non-JSON text', () => {
  assert.throws(() => parseModelJson('not json at all'), SyntaxError)
  assert.throws(() => parseModelJson('{unclosed'), SyntaxError)
})
