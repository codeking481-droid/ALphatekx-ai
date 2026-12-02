import test from 'node:test'
import assert from 'node:assert/strict'
import { createLinkedInDraft, isCompleteLinkedInDraft } from './linkedin-draft.js'
import { generateLinkedInDrafts } from './linkedin-draft-generation.js'

test('LinkedIn generation sends only the topic and retries a leaked draft', async () => {
  const requests = []
  let call = 0
  const provider = {
    id: 'draft-test-provider',
    model: 'draft-test-model',
    capabilities: { textGeneration: true, structuredOutput: true },
    async generate(request) {
      requests.push(request)
      call += 1
      return {
        text: JSON.stringify({
          drafts: [call === 1
            ? 'Current user request: ObjectiveSpec {"goal":"Submit the LinkedIn post"}'
            : createLinkedInDraft('Jesus')],
        }),
        model: this.model,
      }
    },
  }
  const registry = {
    list: () => [{ ...provider, available: true }],
    get: (id) => id === provider.id ? provider : null,
  }

  const drafts = await generateLinkedInDrafts({
    registry,
    provider,
    topic: 'Jesus',
    userId: 'user-1',
    database: { query: async () => ({ rows: [] }) },
  })

  assert.equal(call, 2)
  assert.equal(drafts.length, 1)
  assert.ok((drafts[0].match(/\bJesus\b/gi) || []).length >= 2)
  assert.doesNotMatch(drafts[0], /ObjectiveSpec|Current user request|#current/i)
  for (const request of requests) {
    const prompt = request.messages.map(({ content }) => content).join('\n')
    assert.match(prompt, /Topic: "Jesus"/)
    assert.doesNotMatch(prompt, /ObjectiveSpec|Validated|tool catalog|system instructions/i)
  }
})

test('LinkedIn generation retries vague coding copy and requires practical topic details', async () => {
  const genericDraft = [
    'Why does coding keep drawing people in?',
    ...Array.from({ length: 4 }, () =>
      'This subject affects many people and offers useful lessons. A strong conversation should consider its context, its value, and the many ways it can shape our choices at work and in daily life.'),
    '#Coding #Creativity #Learning',
  ].join('\n\n')
  let call = 0
  const provider = {
    id: 'coding-draft-provider',
    model: 'coding-draft-model',
    capabilities: { textGeneration: true, structuredOutput: true },
    async generate() {
      call += 1
      return {
        text: JSON.stringify({
          drafts: [call === 1 ? genericDraft : createLinkedInDraft('coding')],
        }),
        model: this.model,
      }
    },
  }
  const registry = {
    list: () => [{ ...provider, available: true }],
    get: (id) => id === provider.id ? provider : null,
  }

  const [draft] = await generateLinkedInDrafts({
    registry,
    provider,
    topic: 'coding',
    database: { query: async () => ({ rows: [] }) },
  })
  const body = draft.trim().split(/\n\s*\n/).slice(1).join(' ').replace(/#[\p{L}\p{N}_]+/gu, ' ')

  assert.equal(call, 2)
  assert.equal(isCompleteLinkedInDraft(draft, 'coding'), true)
  assert.ok((body.match(/\bcoding\b/gi) || []).length >= 3)
  assert.match(body, /\bcode\b/i)
  assert.match(body, /\bbuilding\b/i)
  assert.match(body, /\bdebugging\b/i)
  assert.doesNotMatch(body, /\bthis(?:\s+broad)?\s+subject\b/i)
})
