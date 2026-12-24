import test from 'node:test'
import assert from 'node:assert/strict'
import {
  invokeFallbackChain,
  formatFallbackTrace,
  freeQuotaFailureMessage,
  localFallbackProvider,
  PROVIDER_CONTEXT_CAPS,
} from './fallback-chain.js'
import { ProviderError } from './errors.js'
import { parsePlanGraph } from '../intelligence/plan-graph.js'
import { getTool } from '../tools/registry.js'
import { registerLinkedInTools } from '../linkedin/tools.js'
import { createProviderKeyPool } from './key-pool.js'

function mockProvider(id, name, generate) {
  return {
    id,
    name,
    model: `${id}-model`,
    isAvailable: true,
    capabilities: { textGeneration: true, structuredOutput: true, toolCalling: false },
    generate,
  }
}

function mockRegistry(providers) {
  return {
    list: () => providers.map((provider) => ({
      id: provider.id,
      available: true,
      capabilities: provider.capabilities,
    })),
    get: (id) => providers.find((provider) => provider.id === id) || null,
  }
}

test('Groq 500 falls back to Cloudflare Qwen on heavy work and records provider use', async () => {
  const groq = mockProvider('groq', 'Groq', () => {
    throw new ProviderError('Upstream unavailable', { provider: 'groq', retryable: true, upstreamStatus: 500, status: 503 })
  })
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => ({ text: 'Workers AI answer' }))
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { routeClass: 'heavy', database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.provider.id, 'workers_ai')
  assert.equal(result.result.text, 'Workers AI answer')
  assert.equal(result.fallbackUsed, true)
  assert.match(formatFallbackTrace(result.fallbackTrace), /Groq failed 500/)
  assert.match(formatFallbackTrace(result.fallbackTrace), /Cloudflare Workers AI fallback succeeded/)
})

test('Cloudflare Qwen extra credit is skipped on everyday work', async () => {
  const calls = []
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI (Qwen heavy)', () => {
    calls.push('workers_ai')
    return { text: 'Qwen answer' }
  })
  const groq = mockProvider('groq', 'Groq', () => {
    calls.push('groq')
    throw new ProviderError('Groq unavailable', { provider: 'groq', retryable: false, upstreamStatus: 401, status: 502 })
  })
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), workersAi, [
    { role: 'user', content: 'Write a normal post.' },
  ], { routeClass: 'main', database: { query: async () => ({ rowCount: 1 }) } })
  assert.deepEqual(calls, ['groq'])
  assert.equal(result.provider.id, 'local-fallback')
  assert.equal(result.fallbackTrace.some((item) => item.provider === 'workers_ai' && item.reason === 'heavy_only'), true)
})

test('failed AI Worker 1 advances to AI Worker 2 before local fallback', async () => {
  const calls = []
  const worker1 = mockProvider('worker1', 'AI Worker 1', () => {
    calls.push('worker1')
    throw new ProviderError('Worker unavailable', { provider: 'worker1', status: 503, upstreamStatus: 500, retryable: true })
  })
  const worker2 = mockProvider('worker2', 'AI Worker 2', () => {
    calls.push('worker2')
    return { text: 'Worker two answer' }
  })
  const result = await invokeFallbackChain(mockRegistry([worker1, worker2]), worker1, [
    { role: 'user', content: 'Explain this simple example in detail.' },
  ])
  assert.deepEqual(calls, ['worker1', 'worker2'])
  assert.equal(result.provider.id, 'worker2')
  assert.equal(result.result.text, 'Worker two answer')
})

test('all ten Groq keys fail independently before Gemini is tried', async () => {
  const attemptedKeys = []
  const groq = createProviderKeyPool({
    id: 'groq',
    name: 'Groq',
    keys: Array.from({ length: 10 }, (_, index) => `groq-${index + 1}`),
    logger: () => {},
    createProvider: (key) => ({
      id: 'groq',
      model: 'test-model',
      capabilities: { textGeneration: true, structuredOutput: true, toolCalling: false },
      async generate() {
        attemptedKeys.push(key)
        throw new ProviderError('Bad key request', { provider: 'groq', status: 502, upstreamStatus: 400, retryable: false })
      },
    }),
  })
  const gemini = mockProvider('gemini', 'Google Gemini', () => ({ text: 'Gemini answered after all Groq keys.' }))
  const result = await invokeFallbackChain(mockRegistry([groq, gemini]), groq, [
    { role: 'user', content: 'Explain a simple example.' },
  ])
  assert.deepEqual(attemptedKeys, Array.from({ length: 10 }, (_, index) => `groq-${index + 1}`))
  assert.equal(result.provider.id, 'gemini')
  assert.equal(result.result.text, 'Gemini answered after all Groq keys.')
})

test('a same-provider retry is reported as recovery, not as a fallback', async () => {
  let calls = 0
  const groq = mockProvider('groq', 'Groq', () => {
    calls += 1
    if (calls === 1) {
      throw new ProviderError('Rate limited', {
        provider: 'groq',
        retryable: true,
        upstreamStatus: 429,
        retryAfter: '0',
        status: 503,
      })
    }
    return { text: 'Recovered answer' }
  })
  const result = await invokeFallbackChain(mockRegistry([groq]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.fallbackUsed, false)
  assert.equal(formatFallbackTrace(result.fallbackTrace), 'Groq rate-limited (429); Groq recovered after retry.')
})

test('a short Retry-After is respected before retrying Groq', async () => {
  let calls = 0
  let secondCallAt
  const firstCallAt = Date.now()
  const groq = mockProvider('groq', 'Groq', () => {
    calls += 1
    if (calls === 1) {
      throw new ProviderError('Rate limited', {
        provider: 'groq',
        retryable: true,
        upstreamStatus: 429,
        retryAfter: '0.03',
        status: 503,
      })
    }
    secondCallAt = Date.now()
    return { text: 'Recovered answer' }
  })
  const result = await invokeFallbackChain(mockRegistry([groq]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.result.text, 'Recovered answer')
  assert.ok(secondCallAt - firstCallAt >= 20)
})

test('a Groq 429 without Retry-After advances instead of retrying immediately', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', () => {
    calls.push('groq')
    throw new ProviderError('Rate limited', {
      provider: 'groq',
      retryable: true,
      upstreamStatus: 429,
      status: 503,
    })
  })
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => {
    calls.push('workers_ai')
    return { text: 'Workers AI answer' }
  })
  const result = await invokeFallbackChain(mockRegistry([groq, workersAi]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { routeClass: 'heavy', database: { query: async () => ({ rowCount: 1 }) } })

  assert.deepEqual(calls, ['groq', 'workers_ai'])
  assert.equal(result.provider.id, 'workers_ai')
})

test('unconfigured providers are identified when the chain advances past them', async () => {
  const groq = mockProvider('groq', 'Groq', () => {
    throw new ProviderError('Unauthorized', {
      provider: 'groq',
      retryable: false,
      upstreamStatus: 401,
      status: 502,
    })
  })
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => {
    throw new Error('Unavailable providers must not be called.')
  })
  workersAi.isAvailable = false
  const openrouter = mockProvider('openrouter', 'OpenRouter', () => {
    throw new ProviderError('Unavailable', {
      provider: 'openrouter',
      retryable: false,
      upstreamStatus: 401,
      status: 502,
    })
  })
  const worker1 = mockProvider('worker1', 'AI Worker 1', () => ({ text: 'Worker answer' }))
  const result = await invokeFallbackChain(mockRegistry([groq, workersAi, openrouter, worker1]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.provider.id, 'worker1')
  assert.equal(result.fallbackUsed, true)
  assert.doesNotMatch(formatFallbackTrace(result.fallbackTrace), /Cloudflare Workers AI/)
  assert.match(formatFallbackTrace(result.fallbackTrace), /AI Worker 1 fallback succeeded/)
})

test('provider quota failures skip retries and advance in the configured free-tier order', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', () => {
    calls.push('groq')
    throw new ProviderError('Groq unavailable', {
      provider: 'groq',
      retryable: false,
      upstreamStatus: 401,
      status: 502,
    })
  })
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => {
    calls.push('workers_ai')
    throw new ProviderError('Workers AI unavailable', {
      provider: 'workers_ai',
      retryable: false,
      upstreamStatus: 401,
      status: 502,
    })
  })
  const openrouter = mockProvider('openrouter', 'OpenRouter', () => {
    calls.push('openrouter')
    throw new ProviderError('Insufficient credits', {
      provider: 'openrouter',
      retryable: false,
      upstreamStatus: 402,
      status: 502,
    })
  })
  const gemini = mockProvider('gemini', 'Google Gemini', () => {
    calls.push('gemini')
    throw new ProviderError('Quota exceeded', {
      provider: 'gemini',
      retryable: true,
      upstreamStatus: 429,
      status: 503,
    })
  })
  const result = await invokeFallbackChain(mockRegistry([openrouter, gemini, workersAi, groq]), groq, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { routeClass: 'heavy', database: { query: async () => ({ rowCount: 1 }) } })

  assert.deepEqual(calls, ['groq', 'openrouter', 'gemini', 'workers_ai'])
  assert.equal(result.provider.id, 'local-fallback')
  assert.match(formatFallbackTrace(result.fallbackTrace), /OpenRouter free quota used/)
  assert.match(formatFallbackTrace(result.fallbackTrace), /Google Gemini free quota used/)
  assert.match(formatFallbackTrace(result.fallbackTrace), /local fallback/)
  assert.doesNotMatch(formatFallbackTrace(result.fallbackTrace), /insufficient credits|add \$5/i)
  assert.equal(freeQuotaFailureMessage('openrouter', 402), 'Free quota used, tried next fallback.')
  assert.equal(freeQuotaFailureMessage('gemini', 429), 'Free quota used, tried next fallback.')
  assert.equal(freeQuotaFailureMessage('groq', 402), null)
})

test('configured AI Worker 1 is tried after Gemini and before the local response', async () => {
  const calls = []
  const failed = (id, name, status) => mockProvider(id, name, () => {
    calls.push(id)
    throw new ProviderError(`${name} unavailable`, {
      provider: id,
      retryable: false,
      upstreamStatus: status,
      status: 502,
    })
  })
  const groq = failed('groq', 'Groq', 429)
  const workersAi = failed('workers_ai', 'Cloudflare Workers AI', 401)
  const openrouter = failed('openrouter', 'OpenRouter', 429)
  const gemini = failed('gemini', 'Google Gemini', 403)
  const worker1 = mockProvider('worker1', 'AI Worker 1', () => {
    calls.push('worker1')
    return { text: 'Worker 1 generated answer' }
  })

  const result = await invokeFallbackChain(
    mockRegistry([worker1, gemini, openrouter, workersAi, groq]),
    groq,
    [{ role: 'user', content: 'Create a new motion graphic.' }],
    { database: { query: async () => ({ rowCount: 1 }) } },
  )

  assert.deepEqual(calls, ['groq', 'gemini', 'openrouter', 'worker1'])
  assert.equal(result.provider.id, 'worker1')
  assert.equal(result.result.text, 'Worker 1 generated answer')
  assert.match(formatFallbackTrace(result.fallbackTrace), /AI Worker 1 fallback succeeded/)
})

test('all configured providers rate-limited returns an actionable, helpful message', async () => {
  const calls = []
  const rateLimited = (id, name) => mockProvider(id, name, () => {
    calls.push(id)
    throw new ProviderError(`${name} is rate limited`, {
      provider: id,
      status: 503,
      upstreamStatus: 429,
      retryable: false,
      code: 'rate_limited',
    })
  })
  const registry = mockRegistry([
    rateLimited('openrouter', 'OpenRouter'),
    rateLimited('gemini', 'Google Gemini'),
    rateLimited('groq', 'Groq'),
  ])
  const result = await invokeFallbackChain(registry, registry.get('groq'), [
    { role: 'user', content: 'Generate an image of a cat.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.deepEqual(calls, ['groq', 'gemini', 'openrouter'])
  assert.match(result.result.text, /Image generation is unavailable/i)
  assert.match(result.result.text, /HTTP 429/)
  assert.match(result.result.text, /Try again in 1 min/i)
  assert.match(result.result.text, /draft a detailed image prompt/i)
  assert.doesNotMatch(result.result.text, /can't answer|can't help|try again shortly/i)
})

test('fallback trace distinguishes provider failures from the successful fallback', () => {
  const message = formatFallbackTrace([
    { name: 'Groq', provider: 'groq', status: 'failed', upstreamStatus: 429 },
    { name: 'Cloudflare Workers AI', provider: 'workers_ai', status: 'skipped' },
    { name: 'OpenRouter', provider: 'openrouter', status: 'failed', upstreamStatus: 429 },
    { name: 'Google Gemini', provider: 'gemini', status: 'failed', upstreamStatus: 403 },
    { name: 'AI Worker 1', provider: 'worker1', status: 'used' },
  ])

  assert.equal(
    message,
    'Groq rate-limited (429), Cloudflare Workers AI not configured, OpenRouter free quota used, Google Gemini access denied (403); AI Worker 1 fallback succeeded.',
  )
})

test('ordinary text retries do not force a JSON response', async () => {
  const requests = []
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', ({ messages }) => {
    requests.push(messages)
    if (requests.length === 1) {
      throw new ProviderError('Temporary failure', {
        provider: 'workers_ai',
        retryable: true,
        upstreamStatus: 503,
        status: 503,
      })
    }
    return { text: 'Recovered answer' }
  })
  const groq = mockProvider('groq', 'Groq', () => {
    throw new ProviderError('Groq unavailable', {
      provider: 'groq',
      retryable: false,
      upstreamStatus: 401,
      status: 502,
    })
  })
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), workersAi, [
    { role: 'user', content: 'Explain the next step.' },
  ], { routeClass: 'heavy', database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.result.text, 'Recovered answer')
  assert.match(requests[1][0].content, /answer the user request directly/)
  assert.doesNotMatch(requests[1][0].content, /ONLY valid JSON/)
})

test('Workers AI and Groq down returns no fabricated motion graphic', async () => {
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => {
    throw new ProviderError('Unavailable', { provider: 'workers_ai', retryable: true, upstreamStatus: 500, status: 503 })
  })
  const groq = mockProvider('groq', 'Groq', () => {
    throw new ProviderError('Unavailable', { provider: 'groq', retryable: true, upstreamStatus: 429, status: 503 })
  })
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), workersAi, [
    { role: 'user', content: 'Make a motion graphics intro for Biz' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.provider.id, 'local-fallback')
  assert.match(result.result.text, /Motion generation is unavailable/)
  assert.doesNotMatch(result.result.text, /Preview the animation|Download the HTML/)
  assert.equal(result.fallbackUsed, true)
})

test('no provider keys configured still returns a local response instead of crashing', async () => {
  const registry = mockRegistry([])
  const result = await invokeFallbackChain(registry, null, [
    { role: 'user', content: 'Help me draft a reply' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.provider.id, 'local-fallback')
  assert.match(result.result.text, /AI service unavailable/i)
  assert.match(result.result.text, /No action was completed/i)
  assert.match(result.result.text, /retry in 1 minute/i)
  assert.doesNotMatch(result.result.text, /Providers dey busy now|local mode|short outline/i)
  assert.doesNotMatch(result.result.text, /can't answer|can't help|try again shortly/i)
  assert.doesNotMatch(result.result.text, /Help me draft a reply/)
})

test('local fallback builds a structured ObjectiveSpec for animation requests', async () => {
  const result = await invokeFallbackChain(mockRegistry([]), null, [
    { role: 'system', content: 'Extract an ObjectiveSpec as one JSON object.' },
    { role: 'user', content: 'Make a motion graphics intro for Biz' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  const objective = JSON.parse(result.result.text)
  assert.equal(objective.planningRequired, true)
  assert.equal(objective.requiresExternalAction, false)
})

test('local fallback does not fabricate a motion graphics tool plan', async () => {
  const result = await invokeFallbackChain(mockRegistry([]), null, [
    { role: 'system', content: 'Return a valid PlanGraph. Available tool: motion_graphics_create.' },
    { role: 'user', content: 'Make a motion graphics intro for Biz' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  const graph = parsePlanGraph(result.result.text, {
    allowedToolIds: ['motion_graphics_create'],
    requiresExternalAction: false,
    message: 'Make a motion graphics intro for Biz',
  })
  assert.equal(graph.tasks[0].type, 'analysis')
  assert.equal(graph.tasks[0].requiredInputs.some((input) => input.kind === 'tool_output'), false)
  assert.equal(graph.tasks[0].toolInput, undefined)
})

test('local fallback builds a LinkedIn approval plan using the supplied draft text', async () => {
  const unregister = registerLinkedInTools()
  try {
    const message = 'Post this to LinkedIn: Our team just launched Biz.'
    const result = await invokeFallbackChain(mockRegistry([]), null, [
      { role: 'system', content: 'Return a valid PlanGraph. Available tool: linkedin_post.' },
      { role: 'user', content: message },
    ], { database: { query: async () => ({ rowCount: 1 }) } })
    const graph = parsePlanGraph(result.result.text, {
      allowedToolIds: ['linkedin_post'],
      requiresExternalAction: true,
      message,
    })

    assert.equal(graph.tasks.length, 1)
    assert.equal(graph.tasks[0].requiredInputs[0].toolId, 'linkedin_post')
    assert.equal(graph.tasks[0].toolInput.text, 'Our team just launched Biz.')
    assert.equal(getTool('linkedin_post').requiresApproval, true)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('local fallback builds a LinkedIn draft plan for a writing request', async () => {
  const unregister = registerLinkedInTools()
  try {
    const message = 'Write a LinkedIn post about renewable energy adoption'
    const result = await invokeFallbackChain(mockRegistry([]), null, [
      { role: 'system', content: 'Return a valid PlanGraph. Available tool: linkedin_post.' },
      { role: 'user', content: message },
    ], { database: { query: async () => ({ rowCount: 1 }) } })
    const graph = parsePlanGraph(result.result.text, {
      allowedToolIds: ['linkedin_post'],
      requiresExternalAction: true,
      message,
    })

    assert.match(graph.tasks[0].toolInput.text, /will not fake a LinkedIn draft about renewable energy adoption/)
    assert.equal(getTool('linkedin_post').requiresApproval, true)
  } finally {
    unregister.forEach((remove) => remove())
  }
})

test('local fallback refuses to fake a LinkedIn draft when providers are down', async () => {
  const result = await invokeFallbackChain(mockRegistry([]), null, [
    { role: 'user', content: 'Draft a LinkedIn post about renewable energy adoption' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.match(result.result.text, /will not fake a LinkedIn draft/)
  assert.match(result.result.text, /renewable energy adoption/)
})

test('simple conversation uses real provider backup, never canned local replies', async () => {
  const calls = []
  const down = (id, name) => mockProvider(id, name, () => {
    calls.push(id)
    throw new ProviderError('Unavailable', { provider: id, retryable: true, status: 503, upstreamStatus: 503 })
  })
  const groq = down('groq', 'Groq')
  const requesty = down('requesty', 'Requesty')
  const gemini = mockProvider('gemini', 'Gemini', () => {
    calls.push('gemini')
    return { text: 'Provider-generated reply.' }
  })
  for (const message of ['hi', 'are you mad?', 'Shut up', 'I am tired today']) {
    calls.length = 0
    const result = await invokeFallbackChain(
      mockRegistry([groq, requesty, gemini]), groq,
      [{ role: 'user', content: message }],
      { routeClass: 'conversation', deadlineMs: 60_000, providerHedgeMs: 0 },
    )
    assert.equal(result.provider.id, 'gemini', message)
    assert.equal(result.result.text, 'Provider-generated reply.', message)
    assert.deepEqual(calls, ['groq', 'requesty', 'gemini'], message)
  }
})

test('conversation backup reserves a slice for the Ollama floor', async () => {
  const calls = []
  const slowDown = (id, name, ms) => mockProvider(id, name, async () => {
    calls.push(id)
    await new Promise((resolve) => setTimeout(resolve, ms))
    throw new ProviderError('Unavailable', { provider: id, retryable: true, status: 503, upstreamStatus: 503 })
  })
  const providers = [
    slowDown('groq', 'Groq', 30),
    slowDown('requesty', 'Requesty', 30),
    slowDown('gemini', 'Gemini', 30),
    slowDown('worker1', 'Worker 1', 30),
    slowDown('worker2', 'Worker 2', 30),
    slowDown('openrouter_gemma', 'OpenRouter Gemma', 30),
    mockProvider('ollama', 'Ollama', () => {
      calls.push('ollama')
      return { text: 'Floor provider reply.' }
    }),
  ]
  const result = await invokeFallbackChain(
    mockRegistry(providers), providers[0],
    [{ role: 'user', content: 'Shut up' }],
    { routeClass: 'conversation', deadlineMs: 60_000, providerHedgeMs: 0 },
  )
  assert.equal(result.provider.id, 'ollama')
  assert.equal(result.result.text, 'Floor provider reply.')
  assert.equal(calls.at(-1), 'ollama')
})

test('unsupported local fallback requests explain the limitation without repeating the prompt', async () => {
  const result = await invokeFallbackChain(mockRegistry([]), null, [
    { role: 'user', content: 'Explain the latest changes in quantum networking.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.match(result.result.text, /AI service unavailable/i)
  assert.match(result.result.text, /No action was completed/i)
  assert.match(result.result.text, /retry in 1 minute/i)
  assert.doesNotMatch(result.result.text, /Providers dey busy now|local mode|short outline/i)
  assert.doesNotMatch(result.result.text, /quantum networking/)
  assert.doesNotMatch(result.result.text, /can't answer|can't help|try again shortly/i)
})

test('provider failures refuse to fabricate a motion graphic', async () => {
  const down = (id, name) => mockProvider(id, name, () => {
    throw new ProviderError('Unavailable', { provider: id, retryable: true, upstreamStatus: 503, status: 503 })
  })
  const workersAi = down('workers_ai', 'Cloudflare Workers AI')
  const groq = down('groq', 'Groq')
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), workersAi, [
    { role: 'user', content: 'Make a motion graphics intro for Biz' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(result.provider.id, 'local-fallback')
  assert.match(result.result.text, /Motion generation is unavailable/)
  assert.match(result.result.text, /Groq HTTP 503/)
  assert.match(result.result.text, /Try again in 1 min/i)
  assert.doesNotMatch(result.result.text, /Preview the animation|Download the HTML/)
  assert.match(formatFallbackTrace(result.fallbackTrace), /local fallback response/)
})

test('invalid JSON retries once with a short-only JSON prompt, then falls back', async () => {
  let groqCalls = 0
  const groq = mockProvider('groq', 'Groq', () => {
    groqCalls += 1
    return { text: 'not json', model: 'gpt-oss-120b' }
  })
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => ({
    text: '{"goal":"Reply helpfully"}',
    model: 'workers-ai-model',
  }))
  const result = await invokeFallbackChain(mockRegistry([workersAi, groq]), groq, [
    { role: 'user', content: 'Reply helpfully' },
  ], {
    routeClass: 'heavy',
    jsonSchema: { type: 'OBJECT' },
    database: { query: async () => ({ rowCount: 1 }) },
  })

  assert.equal(groqCalls, 2)
  assert.equal(result.provider.id, 'workers_ai')
  assert.equal(JSON.parse(result.result.text).goal, 'Reply helpfully')
})

test('fallback results never expose provider secrets', async () => {
  const secret = 'gsk_test-secret'
  const workersAi = mockProvider('workers_ai', 'Cloudflare Workers AI', () => {
    throw new ProviderError(`Failed with ${secret}`, { provider: 'workers_ai', retryable: true, upstreamStatus: 500, status: 503 })
  })
  const result = await invokeFallbackChain(mockRegistry([workersAi]), workersAi, [
    { role: 'user', content: 'Explain how to test a server request.' },
  ], { database: { query: async () => ({ rowCount: 1 }) } })

  assert.equal(JSON.stringify(result).includes(secret), false)
  assert.equal(formatFallbackTrace(result.fallbackTrace).includes(secret), false)
})

const totalChars = (messages) => messages.reduce(
  (sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0),
  0,
)
const longMessages = () => [
  { role: 'system', content: `System context. ${'s'.repeat(30_000)}` },
  { role: 'user', content: `Explain this in detail. ${'u'.repeat(30_000)}` },
]
const noDb = { database: { query: async () => ({ rowCount: 1 }) } }

test('each lane receives context within its own per-provider cap', async () => {
  const received = {}
  const failing = (id, name) => mockProvider(id, name, ({ messages }) => {
    received[id] = totalChars(messages)
    throw new ProviderError(`${name} unavailable`, {
      provider: id, retryable: false, upstreamStatus: 401, status: 502,
    })
  })
  const ollama = mockProvider('ollama', 'Ollama', ({ messages }) => {
    received.ollama = totalChars(messages)
    return { text: 'Ollama answer' }
  })
  const providers = [
    failing('groq', 'Groq'),
    failing('gemini', 'Google Gemini'),
    failing('openrouter', 'OpenRouter'),
    failing('worker1', 'AI Worker 1'),
    failing('worker2', 'AI Worker 2'),
    failing('workers_ai', 'Cloudflare Workers AI'),
    ollama,
  ]
  const result = await invokeFallbackChain(
    mockRegistry(providers), providers[0], longMessages(), noDb,
  )
  assert.equal(result.provider.id, 'ollama')
  assert.ok(received.groq <= PROVIDER_CONTEXT_CAPS.groq, `groq got ${received.groq}`)
  assert.ok(received.gemini <= PROVIDER_CONTEXT_CAPS.gemini, `gemini got ${received.gemini}`)
  assert.ok(received.openrouter <= PROVIDER_CONTEXT_CAPS.openrouter, `openrouter got ${received.openrouter}`)
  assert.ok(received.worker1 <= PROVIDER_CONTEXT_CAPS.worker1, `worker1 got ${received.worker1}`)
  assert.ok(received.worker2 <= PROVIDER_CONTEXT_CAPS.worker2, `worker2 got ${received.worker2}`)
  assert.ok(received.workers_ai <= 64_000, `workers_ai got ${received.workers_ai}`)
  assert.ok(received.ollama <= PROVIDER_CONTEXT_CAPS.ollama, `ollama got ${received.ollama}`)
})

test('a Groq 413 retries once at half the total budget', async () => {
  const received = []
  const groq = mockProvider('groq', 'Groq', ({ messages }) => {
    received.push(totalChars(messages))
    if (received.length === 1) {
      throw new ProviderError('Payload too large', {
        provider: 'groq', retryable: true, upstreamStatus: 413, status: 503, code: 'payload_too_large',
      })
    }
    return { text: 'Recovered after shrinking' }
  })
  const result = await invokeFallbackChain(mockRegistry([groq]), groq, longMessages(), noDb)
  assert.equal(result.result.text, 'Recovered after shrinking')
  assert.equal(received.length, 2)
  assert.ok(received[0] <= 16_000, `first attempt got ${received[0]}`)
  assert.ok(received[1] <= 8_000, `413 retry got ${received[1]}`)
})

test('invalid JSON retries at half the total budget', async () => {
  const received = []
  const groq = mockProvider('groq', 'Groq', ({ messages }) => {
    received.push(totalChars(messages))
    return received.length === 1 ? { text: 'not json' } : { text: '{"goal":"Reply"}' }
  })
  const result = await invokeFallbackChain(mockRegistry([groq]), groq, longMessages(), {
    ...noDb,
    jsonSchema: { type: 'OBJECT' },
  })
  assert.equal(JSON.parse(result.result.text).goal, 'Reply')
  assert.equal(received.length, 2)
  assert.ok(received[0] <= 16_000, `first attempt got ${received[0]}`)
  assert.ok(received[1] <= 8_000, `invalid-json retry got ${received[1]}`)
})

test('lanes are skipped once under 4000ms of the deadline remains', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', async () => {
    calls.push('groq')
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    throw new ProviderError('Groq unavailable', {
      provider: 'groq', retryable: false, upstreamStatus: 401, status: 502,
    })
  })
  const gemini = mockProvider('gemini', 'Google Gemini', () => {
    calls.push('gemini')
    return { text: 'Gemini answer' }
  })
  const result = await invokeFallbackChain(
    mockRegistry([groq, gemini]), groq,
    [{ role: 'user', content: 'Explain this example.' }],
    { ...noDb, deadlineMs: 4_200 },
  )
  assert.deepEqual(calls, ['groq'])
  assert.equal(result.provider.id, 'local-fallback')
  assert.ok(result.fallbackTrace.some(
    (item) => item.provider === 'gemini' && item.status === 'skipped' && item.reason === 'deadline',
  ))
  assert.match(formatFallbackTrace(result.fallbackTrace), /Google Gemini skipped \(deadline\)/)
})

test('Ollama needs over 8000ms left, other lanes still run below that', async () => {
  const calls = []
  const ollama = mockProvider('ollama', 'Ollama', () => {
    calls.push('ollama')
    return { text: 'Ollama answer' }
  })
  const groq = mockProvider('groq', 'Groq', () => {
    calls.push('groq')
    return { text: 'Groq answer' }
  })
  const result = await invokeFallbackChain(
    mockRegistry([ollama, groq]), ollama,
    [{ role: 'user', content: 'Explain this example.' }],
    { ...noDb, deadlineMs: 7_000 },
  )
  assert.deepEqual(calls, ['groq'])
  assert.equal(result.result.text, 'Groq answer')
  assert.ok(result.fallbackTrace.some(
    (item) => item.provider === 'ollama' && item.status === 'skipped' && item.reason === 'deadline',
  ))
})

test('Ollama runs when over 8000ms of the deadline remains', async () => {
  const groq = mockProvider('groq', 'Groq', () => {
    throw new ProviderError('Groq unavailable', {
      provider: 'groq', retryable: false, upstreamStatus: 401, status: 502,
    })
  })
  const ollama = mockProvider('ollama', 'Ollama', () => ({ text: 'Ollama answer' }))
  const result = await invokeFallbackChain(
    mockRegistry([groq, ollama]), groq,
    [{ role: 'user', content: 'Explain this example.' }],
    { ...noDb, deadlineMs: 9_000 },
  )
  assert.equal(result.provider.id, 'ollama')
  assert.equal(result.result.text, 'Ollama answer')
})

test('a hanging lane is cut off at the remaining deadline, not left hanging', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', () => {
    calls.push('groq')
    return new Promise(() => {}) // ignores its abort signal entirely
  })
  const gemini = mockProvider('gemini', 'Google Gemini', () => {
    calls.push('gemini')
    return { text: 'Gemini answer' }
  })
  const startedAt = Date.now()
  const result = await invokeFallbackChain(
    mockRegistry([groq, gemini]), groq,
    [{ role: 'user', content: 'Explain this example.' }],
    { ...noDb, deadlineMs: 4_300 },
  )
  const elapsed = Date.now() - startedAt
  assert.deepEqual(calls, ['groq'])
  assert.equal(result.provider.id, 'local-fallback')
  assert.ok(elapsed >= 4_000 && elapsed < 6_500, `elapsed ${elapsed}ms`)
  assert.ok(result.fallbackTrace.some(
    (item) => item.provider === 'groq' && item.status === 'failed' && item.code === 'provider_timeout',
  ))
})

test('localFallbackProvider.generate returns honest local text', async () => {
  assert.equal(typeof localFallbackProvider.generate, 'function')
  const greeting = await localFallbackProvider.generate({
    messages: [{ role: 'user', content: 'hi' }],
  })
  // No canned greeting: local fallback only reports provider failure.
  assert.match(greeting.text, /AI service unavailable/i)
  assert.equal(greeting.usage, null)
  const unavailable = await localFallbackProvider.generate({
    messages: [{ role: 'user', content: 'Explain the latest changes in quantum networking.' }],
  })
  assert.match(unavailable.text, /AI service unavailable/i)
  assert.match(unavailable.text, /No action was completed/i)
  assert.doesNotMatch(unavailable.text, /quantum networking/)
})

test('Requesty lane is serialized under parallel draft bursts', async () => {
  let active = 0
  let maxActive = 0
  const requesty = mockProvider('requesty', 'Requesty (Gemma 4 free)', async () => {
    active += 1; maxActive = Math.max(maxActive, active)
    await new Promise((resolve) => setTimeout(resolve, 30))
    active -= 1
    return { text: 'ok', toolCalls: [], usage: null, model: 'google/gemma-4-31b-it' }
  })
  const registry = mockRegistry([requesty])
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    invokeFallbackChain(registry, requesty, [{ role: 'user', content: 'Draft a LinkedIn post about Python' }], { deadlineMs: 10_000 })))
  assert.equal(maxActive, 1)
  assert.ok(results.every((result) => result.provider.id === 'requesty'))
})

test('free-lane 429 backs off and retries instead of circuit poisoning', async () => {
  let call = 0
  const requesty = mockProvider('requesty', 'Requesty (Gemma 4 free)', async () => {
    call += 1
    if (call === 1) throw new ProviderError('Rate limited', { provider: 'requesty', retryable: true, upstreamStatus: 429, status: 429 })
    return { text: 'recovered', toolCalls: [], usage: null, model: 'google/gemma-4-31b-it' }
  })
  const result = await invokeFallbackChain(mockRegistry([requesty]), requesty,
    [{ role: 'user', content: 'Hello Biz, plan my week' }], { deadlineMs: 15_000 })
  assert.equal(result.provider.id, 'requesty')
  assert.equal(result.result.text, 'recovered')
  assert.equal(call, 2)
})

test('fault injection: empty provider response advances to next lane, never a blank success', async () => {
  const registry = mockRegistry([
    mockProvider('requesty', 'Requesty', async () => ({ text: '   ', toolCalls: [] })),
    mockProvider('groq', 'Groq', async () => ({ text: 'real answer', toolCalls: [] })),
  ])
  const outcome = await invokeFallbackChain(registry, registry.get('requesty'),
    [{ role: 'user', content: 'Explain gravity simply please' }], { deadlineMs: 10_000 })
  assert.equal(outcome.result.text, 'real answer')
  assert.ok(outcome.fallbackTrace.some((item) => item.code === 'empty_response'))
})

test('fault injection: global provider budget caps in-flight attempts across chains', async () => {
  const { globalProviderBudgetSnapshot, GLOBAL_PROVIDER_BUDGET } = await import('./fallback-chain.js')
  let releaseAll
  const gate = new Promise((resolve) => { releaseAll = resolve })
  let started = 0
  const lanes = ['requesty', 'groq', 'openrouter', 'gemini', 'ollama', 'worker1', 'worker2']
  const chains = Array.from({ length: GLOBAL_PROVIDER_BUDGET + 3 }, (_, index) => {
    const lane = lanes[index]
    const registry = mockRegistry([
      mockProvider(lane, lane, async () => { started += 1; await gate; return { text: 'ok answer', toolCalls: [] } }),
    ])
    return invokeFallbackChain(registry, registry.get(lane),
      [{ role: 'user', content: 'Explain gravity simply please' }], { deadlineMs: 20_000 })
  })
  await new Promise((resolve) => setTimeout(resolve, 150))
  const snapshot = globalProviderBudgetSnapshot()
  assert.ok(snapshot.inFlight <= GLOBAL_PROVIDER_BUDGET, JSON.stringify(snapshot))
  assert.equal(started, GLOBAL_PROVIDER_BUDGET)
  releaseAll()
  const outcomes = await Promise.all(chains)
  assert.ok(outcomes.every((outcome) => outcome.result.text === 'ok answer'))
  assert.equal(globalProviderBudgetSnapshot().inFlight, 0)
})

test('timed-out lane waiter does not ghost-consume the lane later', async () => {
  let calls = 0
  const requesty = mockProvider('requesty', 'Requesty', async () => {
    calls += 1
    if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 140))
    return { text: `answer ${calls}` }
  })
  const registry = mockRegistry([requesty])
  const first = invokeFallbackChain(registry, requesty, [{ role: 'user', content: 'Explain gravity in detail please.' }], { deadlineMs: 10_000 })
  const second = invokeFallbackChain(registry, requesty, [{ role: 'user', content: 'Explain friction in detail please.' }], { deadlineMs: 4_060 })
  assert.equal((await first).result.text, 'answer 1')
  assert.equal((await second).provider.id, 'local-fallback')
  const third = await invokeFallbackChain(registry, requesty, [{ role: 'user', content: 'Explain pressure in detail please.' }], { deadlineMs: 10_000 })
  assert.equal(third.result.text, 'answer 2')
})

test('conversation: 503 advances lane without same-lane retry, partials stream', async () => {
  const calls = []
  const partials = []
  const groq = mockProvider('groq', 'Groq', async () => {
    calls.push('groq')
    throw new ProviderError('high demand', { provider: 'groq', retryable: true, upstreamStatus: 503, status: 503 })
  })
  const requesty = {
    ...mockProvider('requesty', 'Requesty', async () => { calls.push('requesty-generate'); return { text: 'unused' } }),
    async *stream() { calls.push('requesty'); yield 'Mute '; yield 'notifications.' },
  }
  const result = await invokeFallbackChain(mockRegistry([groq, requesty]), groq,
    [{ role: 'user', content: 'How do I mute WhatsApp notifications?' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, maxTokens: 450, onPartial: async (text) => partials.push(text) })
  assert.deepEqual(calls, ['groq', 'requesty'])
  assert.equal(result.result.text, 'Mute notifications.')
  assert.equal(partials.at(-1), 'Mute notifications.')
})

test('hedged conversation: slow first lane, second lane wins and loser is aborted', async () => {
  const calls = []
  let groqAborted = false
  const groq = mockProvider('groq', 'Groq', ({ signal }) => new Promise((resolve, reject) => {
    calls.push('groq')
    const timer = setTimeout(() => resolve({ text: 'slow groq answer' }), 400)
    signal?.addEventListener('abort', () => {
      groqAborted = true
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  }))
  const requesty = mockProvider('requesty', 'Requesty', async () => {
    calls.push('requesty')
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { text: 'fast requesty answer' }
  })
  const started = Date.now()
  const result = await invokeFallbackChain(mockRegistry([groq, requesty]), groq,
    [{ role: 'user', content: 'Explain photosynthesis simply please.' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 50 })
  const elapsed = Date.now() - started
  assert.equal(result.provider.id, 'requesty')
  assert.equal(result.result.text, 'fast requesty answer')
  assert.deepEqual(calls, ['groq', 'requesty'])
  assert.ok(elapsed < 300, `hedged answer in ${elapsed}ms, not the 400ms sequential lane`)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(groqAborted, true, 'loser lane aborted')
  assert.ok(result.fallbackTrace.some((item) => item.provider === 'groq' && item.status === 'hedged_loser'))
  assert.equal(result.fallbackTrace.at(-1).status, 'used')
})

test('hedged conversation: fast first lane never starts the second lane', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', async () => { calls.push('groq'); return { text: 'quick answer' } })
  const requesty = mockProvider('requesty', 'Requesty', async () => { calls.push('requesty'); return { text: 'unused' } })
  const result = await invokeFallbackChain(mockRegistry([groq, requesty]), groq,
    [{ role: 'user', content: 'What is the capital of France?' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 50 })
  assert.equal(result.provider.id, 'groq')
  assert.deepEqual(calls, ['groq'], 'no quota burned on a second lane')
  assert.equal(result.fallbackUsed, false)
})

test('hedged conversation: both lanes fail, sequential chain continues to next lane', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', async () => {
    calls.push('groq')
    await new Promise((resolve) => setTimeout(resolve, 80))
    throw new ProviderError('high demand', { provider: 'groq', retryable: true, upstreamStatus: 503, status: 503 })
  })
  const requesty = mockProvider('requesty', 'Requesty', async () => {
    calls.push('requesty')
    throw new ProviderError('high demand', { provider: 'requesty', retryable: true, upstreamStatus: 503, status: 503 })
  })
  const gemini = mockProvider('gemini', 'Google Gemini', async () => { calls.push('gemini'); return { text: 'gemini answer' } })
  const result = await invokeFallbackChain(mockRegistry([groq, requesty, gemini]), groq,
    [{ role: 'user', content: 'Explain gravity simply please.' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 30 })
  assert.equal(result.provider.id, 'gemini')
  assert.deepEqual(calls, ['groq', 'requesty', 'gemini'], 'failed hedged lanes are not retried')
  assert.equal(result.fallbackTrace.filter((item) => item.status === 'failed').length, 2)
})

test('hedge disabled with providerHedgeMs 0 keeps pure sequential order', async () => {
  const calls = []
  const groq = mockProvider('groq', 'Groq', async () => {
    calls.push('groq')
    await new Promise((resolve) => setTimeout(resolve, 60))
    return { text: 'groq answer' }
  })
  const requesty = mockProvider('requesty', 'Requesty', async () => { calls.push('requesty'); return { text: 'unused' } })
  const result = await invokeFallbackChain(mockRegistry([groq, requesty]), groq,
    [{ role: 'user', content: 'Explain tides simply please.' }],
    { ...noDb, routeClass: 'conversation', deadlineMs: 10_000, providerHedgeMs: 0 })
  assert.equal(result.provider.id, 'groq')
  assert.deepEqual(calls, ['groq'])
})
