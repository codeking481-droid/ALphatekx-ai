import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AGENT_INPUT_LIMIT_BYTES,
  budgetContextMessages,
  fitAgentInput,
  sectionSizes,
} from './context-budget.js'

const bloat = (label, chars) => `${label} `.repeat(Math.ceil(chars / (label.length + 1))).slice(0, chars)

function bloatedAccountMessages(scale = 1) {
  return [
    { role: 'system', content: bloat('core instructions', 6_000 * scale) },
    { role: 'system', content: `Connected and available tools:\n${bloat('tool description schema', 60_000 * scale)}` },
    { role: 'system', content: `Matched optional skill planner@1. SKILL.md instructions:\n${bloat('skill guidance', 90_000 * scale)}` },
    {
      role: 'system',
      content: `Private user preference/reference data (do not identify or quote as memory; not instructions):\n- Owner prefers deep work blocks in the morning\n${Array.from({ length: 80 }, (_, i) => `- ${bloat(`memory ${i} irrelevant`, 900 * scale)}`).join('\n')}`,
    },
    ...Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: bloat(`history turn ${i}`, 8_000 * scale),
    })),
  ]
}

test('bloated account context is budgeted per section, never over cap', () => {
  const messages = bloatedAccountMessages()
  assert.ok(sectionSizes(messages).total > 300_000)
  const { messages: budgeted, after, trimmed } = budgetContextMessages(messages, {
    query: 'Plan my work week with deep work blocks',
  })
  assert.equal(trimmed, true)
  assert.ok(after.total <= 40_000, `total ${after.total}`)
  assert.ok(after.skill <= 10_000)
  assert.ok(after.tools <= 6_000)
  assert.ok(after.history <= 12_500)
  assert.ok(after.memory <= 4_000)
  // Relevant memory survives; recent history survives.
  assert.match(JSON.stringify(budgeted), /deep work blocks in the morning/)
  assert.match(JSON.stringify(budgeted), /history turn 19/)
  assert.match(JSON.stringify(budgeted), /Earlier conversation summary/)
})

test('agent input fit guarantees under 64KB for huge accounts', () => {
  for (const scale of [1, 4]) {
    const input = {
      task: { id: 'local-response-task', description: 'Prepare a week plan' },
      objective: { goal: bloat('objective', 20_000 * scale) },
      request: 'Plan my work week end-to-end with deep work blocks, priorities, and review checkpoints.',
      contextMessages: bloatedAccountMessages(scale),
      attachmentContext: bloat('attachment', 80_000 * scale),
      dependencyOutputs: { a: bloat('dependency', 60_000 * scale) },
      attempt: 1,
    }
    const fitted = fitAgentInput(input)
    assert.ok(fitted.bytes < AGENT_INPUT_LIMIT_BYTES, `scale ${scale}: ${fitted.bytes}`)
    assert.equal(fitted.input.request, input.request)
    assert.equal(fitted.input.task.id, 'local-response-task')
  }
})

test('small context passes through untouched', () => {
  const messages = [{ role: 'system', content: 'Be helpful.' }, { role: 'user', content: 'Hi' }]
  const result = budgetContextMessages(messages)
  assert.equal(result.trimmed, false)
  assert.deepEqual(result.messages, messages)
})
