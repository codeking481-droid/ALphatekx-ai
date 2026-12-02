import test from 'node:test'
import assert from 'node:assert/strict'
import { createLinkedInDraft, isCompleteLinkedInDraft } from './linkedin-draft.js'

test('short topic answers are expanded into a complete topic-specific LinkedIn draft', () => {
  const draft = createLinkedInDraft('anime')
  assert.equal(isCompleteLinkedInDraft('anime', 'anime'), false)
  assert.equal(isCompleteLinkedInDraft(draft, 'anime'), true)
  assert.match(draft, /Anime is a storytelling medium/)
  assert.match(draft, /What is one anime story/)
  assert.match(draft, /#anime #Creativity #Learning/)
  assert.ok(draft.split(/\s+/).length > 80)
  assert.notEqual(createLinkedInDraft('anime', 1), draft)
})

test('a week of generated posts contains seven complete, distinct topic-based drafts', () => {
  const drafts = Array.from({ length: 7 }, (_value, index) => createLinkedInDraft('Python', index))
  assert.equal(new Set(drafts).size, 7)
  assert.ok(drafts.every((draft) => isCompleteLinkedInDraft(draft, 'Python')))
  assert.ok(drafts.every((draft) => /Python/i.test(draft)))
})
