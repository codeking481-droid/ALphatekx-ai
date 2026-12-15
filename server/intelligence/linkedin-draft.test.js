import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createLinkedInDraft,
  hasInternalLinkedInDraftLeak,
  isCompleteLinkedInDraft,
} from './linkedin-draft.js'

test('short topic answers are expanded into a complete topic-specific LinkedIn draft', () => {
  const draft = createLinkedInDraft('anime')
  assert.equal(isCompleteLinkedInDraft('anime', 'anime'), false)
  assert.equal(isCompleteLinkedInDraft(draft, 'anime'), true)
  assert.match(draft, /Anime is a storytelling medium/)
  assert.match(draft, /What is one anime story/)
  assert.match(draft, /#Anime #Storytelling #Creativity/)
  assert.ok(draft.split(/\s+/).length > 80)
  assert.notEqual(createLinkedInDraft('anime', 1), draft)
})

test('a week of generated posts contains seven complete, distinct topic-based drafts', () => {
  const drafts = Array.from({ length: 7 }, (_value, index) => createLinkedInDraft('Python', index))
  assert.equal(new Set(drafts).size, 7)
  assert.ok(drafts.every((draft) => isCompleteLinkedInDraft(draft, 'Python')))
  assert.ok(drafts.every((draft) => /Python/i.test(draft)))
})

test('coding drafts explain coding with concrete details in the body', () => {
  const draft = createLinkedInDraft('coding')
  const body = draft.trim().split(/\n\s*\n/).slice(1).join(' ').replace(/#[\p{L}\p{N}_]+/gu, ' ')

  assert.equal(isCompleteLinkedInDraft(draft, 'coding'), true)
  assert.ok((body.match(/\bcoding\b/gi) || []).length >= 3)
  assert.match(body, /\bcode\b/i)
  assert.match(body, /\bbuilding\b/i)
  assert.match(body, /\bdebugging\b/i)
  assert.doesNotMatch(body, /\bthis(?:\s+broad)?\s+subject\b/i)
})

test('Jesus drafts stay on topic and internal planner text is rejected', () => {
  const draft = createLinkedInDraft('Jesus')
  assert.equal(isCompleteLinkedInDraft(draft, 'Jesus'), true)
  assert.ok((draft.match(/\bJesus\b/gi) || []).length >= 2)
  assert.match(draft, /#Jesus #Faith #Hope/)

  for (const leaked of [
    'Current user request: create a post. ObjectiveSpec: {"goal":"Submit the LinkedIn post"}',
    'Validated ObjectiveSpec. #current',
    'The planner selected a tool for this request.',
  ]) {
    assert.equal(hasInternalLinkedInDraftLeak(leaked), true)
    assert.equal(isCompleteLinkedInDraft(leaked, 'Jesus'), false)
  }
  assert.equal(hasInternalLinkedInDraftLeak('Connected tools can help teams spend more time on important work.'), false)
})

test('quality gate rejects question echoes, topic echoes, placeholders, and short nonsense', async () => {
  const { assessLinkedInDraftQuality, hasLinkedInDraftEcho } = await import('./linkedin-draft.js')
  for (const bad of [
    '1. What text should I post?: About python',
    'What topic should the LinkedIn post be about?',
    'About python',
    'python',
    'Draft about Python.',
    'Draft 3 about Python.',
    'User clarification: About python',
  ]) {
    assert.equal(assessLinkedInDraftQuality(bad, { topic: 'python' }).ok, false, bad)
    assert.equal(assessLinkedInDraftQuality(bad, { exact: true }).ok, false, bad)
  }
  assert.equal(hasLinkedInDraftEcho('Hello world'), false)
  assert.equal(assessLinkedInDraftQuality('Hello world', { exact: true }).ok, true)
  assert.equal(assessLinkedInDraftQuality(createLinkedInDraft('Python'), { topic: 'Python' }).ok, true)
  assert.equal(assessLinkedInDraftQuality('Python is great.', { topic: 'Python' }).ok, false)
})
