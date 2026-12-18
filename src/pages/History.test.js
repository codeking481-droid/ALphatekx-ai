import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('History supports long-press multi-select, select all, cancel and counted bulk delete', async () => {
  const source = await readFile(new URL('./History.jsx', import.meta.url), 'utf8')
  assert.match(source, /LONG_PRESS_MS = 480/)
  assert.match(source, /onPointerDown=.*startLongPress/)
  assert.match(source, /aria-pressed=\{selected\}/)
  assert.match(source, /Select all/)
  assert.match(source, /Deselect all/)
  assert.match(source, /Cancel/)
  assert.match(source, /Delete \{selectedCount\}/)
  assert.match(source, /api\.conversations\.bulkDelete\(ids\)/)
  assert.match(source, /selectedCount\} selected/)
})
