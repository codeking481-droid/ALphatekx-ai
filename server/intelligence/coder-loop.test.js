import assert from 'node:assert/strict'
import test from 'node:test'
import { runCoderLoop } from './coder-loop.js'

function scripted(replies) {
  let index = 0
  return async () => replies[Math.min(index++, replies.length - 1)]
}

const tools = {
  explore: async () => ({ entries: [] }),
  search: async () => ({ results: [] }),
  read: async () => ({ content: 'x' }),
  preparePatch: async () => ({
    session_id: 's1',
    patch_sha256: 'a'.repeat(64),
    files: ['src/index.js'],
    checks: { ran: 1, passed: true },
  }),
  runChecks: async () => ({ ran: 1, passed: true }),
}

test('batched read-only actions run in one step, then patch and done', async () => {
  const result = await runCoderLoop({
    instruction: 'fix it',
    tools,
    modelAction: scripted([
      { actions: [{ action: 'explore' }, { action: 'search', query: 'x' }, { action: 'read', path: 'src/index.js' }] },
      { action: 'patch', ops: [] },
      { action: 'done', summary: 'fixed' },
    ]),
  })
  assert.equal(result.status, 'done')
  assert.equal(result.steps, 3)
  assert.equal(result.history.length, 4)
})

test('prose-only turns are handed back, then end honestly as partial', async () => {
  const result = await runCoderLoop({
    instruction: 'fix it',
    tools,
    modelAction: scripted([{ action: 'status', text: 'Working on it…' }]),
  })
  assert.equal(result.status, 'partial')
  assert.match(result.reason, /prose/)
})

test('done is refused unverified and while checks fail', async () => {
  const failing = {
    ...tools,
    preparePatch: async () => ({
      session_id: 's1', patch_sha256: 'b'.repeat(64), files: [],
      checks: { ran: 1, passed: false },
    }),
  }
  const result = await runCoderLoop({
    instruction: 'fix it',
    tools: failing,
    maxRepairRounds: 0,
    modelAction: scripted([{ action: 'patch', ops: [] }, { action: 'done' }]),
  })
  assert.equal(result.status, 'partial')
  assert.match(result.reason, /Checks still failing/)

  const unverified = await runCoderLoop({
    instruction: 'fix it',
    tools,
    modelAction: scripted([
      { action: 'done' },
      { action: 'done', noChecksReason: 'Project has no test, lint or typecheck script.' },
    ]),
  })
  assert.equal(unverified.status, 'done')
  assert.match(unverified.history[0].observation.error, /unverified/)
})

test('reviewer gate sends issues back for repair, once per patch', async () => {
  let reviews = 0
  const result = await runCoderLoop({
    instruction: 'add multiply with a test',
    tools,
    reviewer: async () => {
      reviews += 1
      return reviews === 1
        ? { approved: false, issues: ['No test was added for multiply.'] }
        : { approved: true, issues: [] }
    },
    modelAction: scripted([
      { action: 'patch', ops: [] },
      { action: 'done' },
      {
        action: 'patch', ops: [],
      },
      { action: 'done', summary: 'with test' },
    ]),
  })
  // Second patch has the same sha in this fixture, so the gate does not
  // re-review identical content; the repair round was still recorded.
  assert.equal(result.status, 'done')
  assert.equal(reviews, 1)
  assert.ok(result.history.some((h) => h.observation.review_issues?.length))
})

test('reviewer failure fails closed as unreviewed partial, never done', async () => {
  const result = await runCoderLoop({
    instruction: 'fix it',
    tools,
    reviewer: async () => { throw new Error('reviewer down') },
    modelAction: scripted([
      { action: 'patch', ops: [] },
      { action: 'done', summary: 'fixed' },
    ]),
  })
  assert.equal(result.status, 'partial')
  assert.match(result.reason, /unreviewed/)
})

test('patch errors and unknown actions are observations, not crashes', async () => {
  let patchCalls = 0
  const flaky = {
    ...tools,
    preparePatch: async () => {
      patchCalls += 1
      if (patchCalls === 1) throw new Error('context mismatch in src/index.js')
      return tools.preparePatch()
    },
  }
  const result = await runCoderLoop({
    instruction: 'fix it',
    tools: flaky,
    modelAction: scripted([
      { action: 'teleport' },
      { action: 'patch', ops: [] },
      { action: 'patch', ops: [] },
      { action: 'done', summary: 'fixed' },
    ]),
  })
  assert.equal(result.status, 'done')
  assert.ok(result.history.some((h) => /Unknown action/.test(h.observation.error || '')))
  assert.ok(result.history.some((h) => /context mismatch/.test(h.observation.error || '')))
})
