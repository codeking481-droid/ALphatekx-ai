import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const pageSource = await readFile(new URL('./Settings.jsx', import.meta.url), 'utf8')

test('Settings has no duplicate section links', () => {
  for (const route of ['/connections', '/memory', '/advertise', '/about', '/privacy', '/terms', '/exam-pack', '/skills']) {
    const links = pageSource.split(`"${route}"`).length - 1
    assert.equal(links, 1, `${route} linked ${links} times`)
  }
  assert.doesNotMatch(pageSource, /title="Your MCP servers"/)
  assert.doesNotMatch(pageSource, /Manage MCP servers/)
  assert.match(pageSource, /<Section title="More"/)
})

test('Settings renders the shared appearance error once', () => {
  assert.equal(pageSource.split('{settingsError &&').length - 1, 1)
})

test('AI provider lane labels are unique', () => {
  const order = pageSource.match(/const AI_PROVIDER_ORDER = \[([\s\S]*?)\];/)[1]
  const labels = [...order.matchAll(/label: "([^"]+)"/g)].map((match) => match[1])
  assert.equal(new Set(labels).size, labels.length)
})

test('Settings has no Pidgin mode or language-style option', () => {
  assert.doesNotMatch(pageSource, /pidgin/i)
  assert.doesNotMatch(pageSource, /language[_ ]style/i)
  assert.doesNotMatch(pageSource, /title="Language style"/)
})
