import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8')

// Owner attempt 4: summary said "tap a card below" but no cards —
// the non-approval job path dropped presentation, leaving a huge
// blank gap. Both paths must carry it.
test('applyJobResult keeps presentation on approval and plain paths', () => {
  const chat = read('../../pages/Chat.jsx')
  const keeps = chat.match(/job\.result\?\.presentation \? \{ presentation: job\.result\.presentation \}/g) || []
  assert.equal(keeps.length, 2)
})

test('browser results render inside one Chrome frame, labelled Partial', () => {
  const item = read('./MessageItem.jsx')
  assert.match(item, /aria-label="Biz Browser results"/)
  assert.match(item, /Partial/)
  assert.match(item, /public results road/)
  assert.match(item, /biz-browser-caret/)
  assert.match(item, /max-h-\[34dvh\]/)
  // No cards promised when there are none.
  assert.match(item, /if \(!results\.length\) return null/)
})

test('partial reply text is one line, no long blank-page explanation', () => {
  const orchestrator = fs.readFileSync(
    new URL('../../../server/intelligence/orchestrator.js', import.meta.url), 'utf8')
  assert.match(orchestrator, /real result.*in Biz Browser — tap a card to open it/)
  assert.doesNotMatch(orchestrator, /tap a card below/)
})

test('partial results suppress retained blank screenshot frame, meaningful frame respected', () => {
  const item = read('./MessageItem.jsx')
  assert.match(item, /presentation\?\.status === "partial" && message\.presentation\?\.results\?\.length && !message\.presentation\?\.screenshotMeaningful/)
})
