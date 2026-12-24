import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const pageSource = await readFile(new URL('./Connections.jsx', import.meta.url), 'utf8')

test('Connections puts apps first, then developer MCP, with no bring-your-own-key section', () => {
  const sections = [
    pageSource.indexOf('>Connected apps</h2>'),
    pageSource.indexOf('>Developer · MCP servers</h2>'),
  ]
  assert.ok(sections.every((position) => position >= 0))
  assert.deepEqual(sections, [...sections].sort((left, right) => left - right))
  assert.doesNotMatch(pageSource, />API keys<\/h2>|Paste your Requesty|api\.settings\.saveKey|api\.settings\.saveTavily/)
  assert.match(pageSource, /Show advanced Gmail options/)
  assert.doesNotMatch(pageSource, /<h2[^>]*>Gmail direct fallback<\/h2>/)
})

test('MCP add-server form is collapsed but app Connect opens it before scrolling', () => {
  assert.match(pageSource, /open=\{mcpComposerOpen\}/)
  assert.match(pageSource, />Add an MCP server<\/summary>/)
  const openAt = pageSource.indexOf('setMcpComposerOpen(true)')
  const scrollAt = pageSource.indexOf('getElementById("mcp-connect-form")')
  assert.ok(openAt >= 0 && scrollAt > openAt)
  // Server list and status stay visible outside the collapsed composer,
  // so Google/Gmail feedback rendered there is never hidden.
  assert.ok(pageSource.indexOf('id="mcp-servers-list"') < pageSource.indexOf('>Add an MCP server</summary>'))
  assert.ok(pageSource.indexOf('{mcpError || mcpNotice}') < pageSource.indexOf('>Add an MCP server</summary>'))
})
