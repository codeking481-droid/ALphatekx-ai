import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const pageSource = await readFile(new URL('./Connections.jsx', import.meta.url), 'utf8')

test('Connections presents MCP servers, API keys, and apps in the requested order', () => {
  const sections = [
    pageSource.indexOf('>MCP Servers</h2>'),
    pageSource.indexOf('>API Keys</h2>'),
    pageSource.indexOf('>Connected Apps</h2>'),
  ]
  assert.ok(sections.every((position) => position >= 0))
  assert.deepEqual(sections, [...sections].sort((left, right) => left - right))
  assert.match(pageSource, /Show advanced Gmail options/)
  assert.doesNotMatch(pageSource, /<h2[^>]*>Gmail direct fallback<\/h2>/)
})
