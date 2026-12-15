import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateClarification } from './clarification.js'
import { buildObjectiveMessages, createDirectResponseObjective, OBJECTIVE_SPEC_SCHEMA, parseObjectiveSpec, understandObjective } from './objective.js'

function objective(overrides = {}) {
  return {
    goal: 'Prepare the requested answer.',
    deliverables: ['A concise answer'],
    resources: [],
    scopeConstraints: [],
    timeConstraints: [],
    instructions: [],
    successCriteria: ['Address the user request'],
    missingInformation: [],
    ambiguities: [],
    assumptions: [],
    riskClassification: 'low',
    planningRequired: false,
    requiresExternalAction: false,
    ...overrides,
  }
}

test('objective prompt supports general tasks and prefers connected tools without asking users to choose', () => {
  const prompt = buildObjectiveMessages({
    message: 'Create a short animated intro.',
    availableTools: [{
      id: 'motion_graphics_create',
      name: 'Create motion graphic',
      connector: 'builtin',
      description: 'Create a safe standalone animation.',
      whenToUse: 'Use for requests to create animated visual content.',
      needsApproval: false,
    }],
  })[0].content

  assert.match(prompt, /Use only connected and available tools from the supplied list/)
  assert.match(prompt, /match tools by the user's intended outcome/)
  assert.match(prompt, /summarize tools in short groups with counts/)
  assert.match(prompt, /approval is a step to request and complete/)
  assert.match(prompt, /writing, code examples, explanations, translations, summaries, tables, and plans/)
  assert.match(prompt, /Connected and available tools/)
  assert.match(prompt, /motion_graphics_create/)
  assert.doesNotMatch(prompt, /gmail_send/)
  assert.match(prompt, /treat unspecified style, length, and other reversible presentation choices as safe defaults/)
})

test('objective understanding requests JSON schema output when the provider supports it', async () => {
  let request
  const provider = {
    id: 'structured',
    model: 'test-model',
    capabilities: { structuredOutput: true },
    async generate(value) {
      request = value
      return { text: JSON.stringify(objective()), model: 'test-model' }
    },
  }
  const registry = {
    list: () => [],
    get: (id) => id === provider.id ? provider : null,
  }
  const database = { async query() { return { rowCount: 1 } } }

  const result = await understandObjective(registry, provider, {
    message: 'Explain the objective.',
    userId: 'user-1',
    database,
  })

  test('schedule ambiguity asks its single required question without invoking a model', async () => {
    let calls = 0
    const provider = {
      id: 'schedule',
      model: 'test-model',
      capabilities: { structuredOutput: false },
      async generate() {
        calls += 1
        return { text: '' }
      },
    }
    const result = await understandObjective({ list: () => [], get: () => provider }, provider, {
      message: 'Post about Biz for one week',
      scheduleIntent: {
        mode: 'recurring',
        clarificationQuestion: 'How many posts per week, and what time each day?',
      },
      userId: 'user-1',
      database: { async query() { return { rowCount: 1 } } },
    })

    assert.equal(calls, 0)
    assert.equal(result.objective.clarificationRequired, true)
    assert.deepEqual(result.objective.clarificationQuestions, ['How many posts per week, and what time each day?'])
    assert.equal(result.objective.requiresExternalAction, false)
  })

  assert.deepEqual(request.jsonSchema, OBJECTIVE_SPEC_SCHEMA)
  assert.equal(result.objective.goal, 'Prepare the requested answer.')
  assert.equal(result.objective.clarificationRequired, false)
})

test('objective validation rejects missing fields, unknown fields, and malformed JSON', () => {
  assert.throws(() => parseObjectiveSpec('not JSON'), /invalid ObjectiveSpec JSON/)
  assert.throws(() => parseObjectiveSpec(JSON.stringify({ goal: 'Missing required fields' })), /missing or unsupported fields/)
  assert.throws(() => parseObjectiveSpec(JSON.stringify(objective({ inventedFact: 'not allowed' }))), /missing or unsupported fields/)
})

test('objective understanding retries malformed model JSON before parsing', async () => {
  let calls = 0
  const provider = {
    id: 'repairing',
    model: 'test-model',
    capabilities: { structuredOutput: false },
    async generate(request) {
      calls += 1
      if (calls === 1) return { text: 'I can help with many things!' }
      assert.match(request.messages.at(-1).content, /Return a fresh ObjectiveSpec/)
      return { text: JSON.stringify(objective({ goal: 'Explain available capabilities.' })) }
    },
  }
  const registry = {
    list: () => [],
    get: (id) => id === provider.id ? provider : null,
  }
  const result = await understandObjective(registry, provider, {
    message: 'What can you do?',
    userId: 'user-1',
    database: { async query() { return { rowCount: 1 } } },
  })

  assert.equal(calls, 2)
  assert.equal(result.objective.goal, 'Explain available capabilities.')
  assert.equal(result.objectiveFallback, false)
})

test('repeated malformed ObjectiveSpec output falls back to safe conversational handling', async () => {
  let calls = 0
  const provider = {
    id: 'malformed',
    model: 'test-model',
    capabilities: { structuredOutput: false },
    async generate() {
      calls += 1
      return { text: 'not JSON' }
    },
  }
  const registry = {
    list: () => [],
    get: (id) => id === provider.id ? provider : null,
  }
  const result = await understandObjective(registry, provider, {
    message: 'What can you do?',
    userId: 'user-1',
    database: { async query() { return { rowCount: 1 } } },
  })

  assert.equal(calls, 2)
  assert.equal(result.objectiveFallback, true)
  assert.equal(result.objective.planningRequired, false)
  assert.equal(result.objective.requiresExternalAction, false)
  assert.equal(result.objective.clarificationRequired, false)
})

test('repeated malformed output never plans an external action from an unparsed request', async () => {
  const provider = {
    id: 'malformed-action',
    model: 'test-model',
    capabilities: { structuredOutput: false },
    async generate() { return { text: 'not JSON' } },
  }
  const registry = {
    list: () => [],
    get: (id) => id === provider.id ? provider : null,
  }
  const result = await understandObjective(registry, provider, {
    message: 'Post to LinkedIn: Biz is live.',
    userId: 'user-1',
    database: { async query() { return { rowCount: 1 } } },
  })

  assert.equal(result.objectiveFallback, true)
  assert.equal(result.objective.planningRequired, false)
  assert.equal(result.objective.requiresExternalAction, false)
  assert.equal(result.objective.clarificationRequired, true)
  assert.match(result.objective.clarificationQuestions[0], /reliably understand/)
})

test('external actions always require planning even when the model omits it', () => {
  const parsed = parseObjectiveSpec(JSON.stringify(objective({
    requiresExternalAction: true,
    planningRequired: false,
  })))

  assert.equal(parsed.planningRequired, true)
})

test('drafting-critical missing information and conflicting requirements require clarification', () => {
  const missing = objective({
    missingInformation: [{
      item: 'Source document',
      reason: 'The request asks for a summary but no document was supplied.',
      requiredFor: 'drafting',
      clarificationQuestion: 'Please attach or paste the document.',
      safeAssumption: '',
    }],
  })
  const conflict = objective({
    ambiguities: [{
      kind: 'conflict',
      description: 'The requested word limits are incompatible.',
      clarificationQuestion: 'Which word limit should I follow?',
      blocksDrafting: false,
      blocksExecution: false,
    }],
  })

  assert.equal(parseObjectiveSpec(JSON.stringify(missing)).clarificationRequired, true)
  assert.equal(parseObjectiveSpec(JSON.stringify(conflict)).clarificationRequired, true)
})

test('execution-only details permit a labeled draft but require clarification before action', () => {
  const spec = objective({
    missingInformation: [{
      item: 'Recipient',
      reason: 'The message recipient was not identified.',
      requiredFor: 'execution',
      clarificationQuestion: 'Who should receive the message?',
      safeAssumption: 'Use a placeholder recipient in the draft.',
    }],
    riskClassification: 'high',
  })

  test('clarifications are capped at four and never ask for chat approval', () => {
    const missingInformation = [
      ...Array.from({ length: 6 }, (_value, index) => ({
        item: `detail ${index}`,
        reason: 'A required detail is missing.',
        requiredFor: 'drafting',
        clarificationQuestion: `What is detail ${index}?`,
        safeAssumption: '',
      })),
      {
        item: 'approval',
        reason: 'Approval happens in Approvals.',
        requiredFor: 'drafting',
        clarificationQuestion: 'Has the user approved this?',
        safeAssumption: '',
      },
    ]
    const decision = evaluateClarification({
      missingInformation,
      ambiguities: [],
      assumptions: [],
      riskClassification: 'low',
    })
    assert.equal(decision.clarificationQuestions.length, 4)
    assert.equal(decision.clarificationQuestions.some((question) => /approved/i.test(question)), false)
  })
  const decision = evaluateClarification(spec)
  const validated = parseObjectiveSpec(JSON.stringify(spec))

  assert.equal(decision.clarificationRequired, false)
  assert.equal(validated.confirmationRequiredBeforeExecution, true)
  assert.ok(validated.executionQuestions.some((question) => question.includes('Who should receive')))
  assert.ok(validated.executionQuestions.some((question) => question.includes('high-impact')))
})

test('unsafe assumptions require a question instead of silently entering a draft', () => {
  const spec = objective({
    assumptions: [{
      statement: 'Assume the launch date is next month.',
      safeForDrafting: false,
      clarificationQuestion: 'What launch date should I use?',
    }],
  })

  assert.equal(parseObjectiveSpec(JSON.stringify(spec)).clarificationRequired, true)
})

test('direct response objective is a complete local ObjectiveSpec with no planning or external action', () => {
  const objective = createDirectResponseObjective('Plan my work week.')
  assert.equal(objective.goal, 'Plan my work week.')
  assert.equal(objective.planningRequired, false)
  assert.equal(objective.requiresExternalAction, false)
  assert.equal(objective.clarificationRequired, false)
  assert.deepEqual(objective.clarificationQuestions, [])
  assert.deepEqual(objective.executionQuestions, [])
  assert.equal(objective.riskClassification, 'low')
  for (const key of ['deliverables', 'resources', 'scopeConstraints', 'timeConstraints', 'instructions', 'successCriteria', 'missingInformation', 'ambiguities', 'assumptions']) {
    assert.ok(Array.isArray(objective[key]), key)
  }
})

test('direct response objective truncates long goals and carries clarification questions', () => {
  const long = createDirectResponseObjective('x'.repeat(5000))
  assert.ok(long.goal.length <= 1000)
  const clarify = createDirectResponseObjective('Draft a post.', { clarificationQuestion: 'What topic?' })
  assert.equal(clarify.clarificationRequired, true)
  assert.deepEqual(clarify.clarificationQuestions, ['What topic?'])
  assert.equal(clarify.planningRequired, false)
})
