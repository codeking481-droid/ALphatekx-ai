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

function draftProvider(generate) {
  const provider = {
    id: 'slow-draft-provider', model: 'm',
    capabilities: { textGeneration: true, structuredOutput: true },
    generate,
  }
  return {
    provider,
    registry: { list: () => [{ ...provider, available: true }], get: (id) => id === provider.id ? provider : null },
  }
}

test('slow provider: 7 drafts generate with real progress, no sync timeout class', async () => {
  let call = 0
  const { provider, registry } = draftProvider(async () => {
    call += 1
    const n = call
    await new Promise((resolve) => setTimeout(resolve, 120)) // slow lane
    return { text: JSON.stringify({ drafts: [createLinkedInDraft(`Python lesson ${n}`)] }), model: 'm' }
  })
  const progress = []
  const started = Date.now()
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'Python', count: 7, userId: 'user-1',
    database: { query: async () => ({ rows: [] }) },
    onProgress: async (update) => progress.push(update),
  })
  assert.equal(drafts.length, 7)
  assert.equal(new Set(drafts).size, 7)
  // Serialized batches protect free-lane rate limits; still bounded.
  assert.ok(Date.now() - started < 2_000, `took ${Date.now() - started}ms`)
  assert.ok(progress.some((item) => item.stage === 'drafting' && item.draftsTotal === 7))
  assert.ok(progress.some((item) => item.draftsCompleted >= 1))
})

test('generation budget fails honestly instead of hanging past a gateway', async () => {
  const { provider, registry } = draftProvider(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    return { text: JSON.stringify({ drafts: ['Too short. #Python #Code'] }), model: 'm' }
  })
  await assert.rejects(
    generateLinkedInDrafts({
      registry, provider, topic: 'Python', count: 1, userId: 'user-1',
      database: { query: async () => ({ rows: [] }) },
      budgetMs: 1,
    }),
    /time budget|no approval was created/,
  )
})

test('short draft retry tells the model the rejected word count', async () => {
  const prompts = []
  let call = 0
  const { provider, registry } = draftProvider(async (request) => {
    prompts.push(request.messages.map(({ content }) => content).join('\n'))
    call += 1
    return {
      text: JSON.stringify({ drafts: [call === 1 ? 'Python is great. #Python #Code' : createLinkedInDraft('Python')] }),
      model: 'm',
    }
  })
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'Python', count: 1, userId: 'user-1',
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(drafts.length, 1)
  assert.match(prompts[1], /rejected \(short_nonsense, incomplete_draft; \d+ words\)/)
  assert.match(prompts[1], /130-150 words/)
})

test('partial valid drafts are preserved instead of discarded (5/7 class)', async () => {
  let call = 0
  const { provider, registry } = draftProvider(async () => {
    call += 1
    if (call <= 2) {
      return { text: JSON.stringify({ drafts: [createLinkedInDraft('Python', call)] }), model: 'm' }
    }
    return { text: JSON.stringify({ drafts: ['Too short. #Python #Code'] }), model: 'm' }
  })
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'Python', count: 7, userId: null,
    database: { query: async () => ({ rows: [] }) },
    budgetMs: 6_000, allowPartial: true,
  })
  assert.equal(drafts.length, 2)
  assert.equal(drafts.partial, true)
  assert.equal(drafts.requestedCount, 7)
})

test('draft calls are batched and serialized for free-lane rate limits', async () => {
  const counts = []
  let active = 0
  let maxActive = 0
  const { provider, registry } = draftProvider(async (request) => {
    active += 1; maxActive = Math.max(maxActive, active)
    const count = Number(/Number of distinct drafts: (\d+)/.exec(request.messages[1].content)?.[1]) || 1
    counts.push(count)
    await new Promise((resolve) => setTimeout(resolve, 20))
    active -= 1
    return { text: JSON.stringify({ drafts: Array.from({ length: count }, (_, i) => createLinkedInDraft('Python', counts.length * 10 + i)) }), model: 'm' }
  })
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'Python', count: 7, userId: null,
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(drafts.length, 7)
  assert.deepEqual(counts, [4, 3])
  assert.equal(maxActive, 1)
})

test('plain-text draft replies parse as one draft (Gemma speed path)', async () => {
  let call = 0
  const { provider, registry } = draftProvider(async () => {
    call += 1
    return { text: createLinkedInDraft('Python', call), model: 'm' }
  })
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'Python', count: 3, userId: null,
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(drafts.length, 3)
  assert.equal(call, 3)
})

test('exact owner prompt topic: mastering coding faster draft passes semantic gate', async () => {
  const draft = [
    'Want to learn code faster? Stop collecting tutorials and start shipping small projects every single day.',
    'Mastering programming is not about watching more videos. It is about writing code, breaking it, fixing it, and understanding why it failed. Each small project teaches your brain patterns that passive learning never will.',
    'Pick one concept, build something tiny with it, then explain it in your own words. Repeat that loop daily and your developer skills compound faster than any weekend marathon ever could.',
    'Consistency beats intensity. Thirty focused minutes of real practice will move you further than five hours of copying code you do not understand. What small project will you build this week to grow faster?',
    '#Coding #Programming #Developer #Learning',
  ].join('\n\n')
  const { provider, registry } = draftProvider(async () => ({ text: draft, model: 'm' }))
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'how to master coding faster', count: 1, userId: 'user-1',
    database: { query: async () => ({ rows: [] }) },
  })
  assert.equal(drafts.length, 1)
  assert.match(drafts[0], /learn code faster/i)
})

test('single draft near-miss is delivered, never false provider failure', async () => {
  const nearMiss = [
    'Mastering coding faster starts with one honest decision: practise deliberately every day instead of waiting for motivation.',
    'Choose a small problem, solve it without copying a tutorial, then review your solution and write down what you learned. That reflection turns coding practice into real progress you can measure week after week.',
    'Share what you build, ask for feedback, and improve one detail at a time. Public progress creates accountability and shows employers how you think, not just what you claim to know.',
    'You do not need ten hours a day. You need a clear plan, daily repetition, and the patience to keep going when progress feels slow. What will you practise today?',
    '#Coding #CareerGrowth #Learning',
  ].join('\n\n')
  const { provider, registry } = draftProvider(async () => ({ text: nearMiss, model: 'm' }))
  const drafts = await generateLinkedInDrafts({
    registry, provider, topic: 'how to master coding faster', count: 1, userId: 'user-1',
    database: { query: async () => ({ rows: [] }) }, budgetMs: 20_000,
  })
  assert.equal(drafts.length, 1)
})
