import test from 'node:test'
import assert from 'node:assert/strict'
import { mergePlannedTaskDiagnostics, plannedTaskFields, plannedTaskFromRuns } from './planned-task.js'
import { buildRoutineDiagnostics } from './service.js'
import { automationCard } from '../portfolio/manager.js'

const steps = [
  { toolId: 'biz_chat_task', description: 'Research news' },
  { toolId: 'biz_chat_task', description: 'Summarize stories' },
]

test('planned-task fields derive plan/last_run/last_result without migration', () => {
  assert.deepEqual(plannedTaskFields({ steps }), {
    plan: { todo: ['Research news', 'Summarize stories'], in_progress: [], done: [] },
    last_run: null,
    last_result: null,
  })
  const done = plannedTaskFields({
    steps, status: 'success',
    proof: [{ description: 'Research news', result: { reply: 'done' } }],
    startedAt: '2026-12-20T09:00:00Z', completedAt: '2026-12-20T09:01:00Z',
  })
  assert.deepEqual(done.plan, { todo: ['Summarize stories'], in_progress: [], done: ['Research news'] })
  assert.equal(done.last_run, '2026-12-20T09:00:00.000Z')
  assert.equal(done.last_result.status, 'done')
  assert.equal(done.last_result.completed_at, '2026-12-20T09:01:00.000Z')

  const partial = plannedTaskFromRuns({
    steps,
    runs: [
      { status: 'failed', started_at: '2026-12-19T09:00:00Z', error: 'old' },
      {
        status: 'running', started_at: '2026-12-20T09:00:00Z',
        what_was_done: [{ description: 'Research news', result: { reply: 'ok' } }],
      },
    ],
  })
  assert.deepEqual(partial.plan, { todo: [], in_progress: ['Summarize stories'], done: ['Research news'] })
  assert.equal(partial.last_result.status, 'running')
})

test('run diagnostics and portfolio card carry the planned-task shape', () => {
  const diagnostics = buildRoutineDiagnostics({
    automation: { steps }, status: 'success', trigger: 'manual',
    scheduledFor: '2026-12-20T09:00:00Z', startedAt: '2026-12-20T09:00:00Z',
    completedAt: '2026-12-20T09:02:00Z',
    proof: steps.map((step) => ({ description: step.description, result: { reply: 'ok' } })),
  })
  assert.deepEqual(diagnostics.plan, { todo: [], in_progress: [], done: ['Research news', 'Summarize stories'] })
  assert.equal(diagnostics.last_run, '2026-12-20T09:00:00.000Z')
  assert.equal(diagnostics.last_result.status, 'done')
  assert.equal(diagnostics.approval_policy, 'unattended-deny')

  const card = automationCard(
    { id: 'a1', name: 'News', status: 'active', steps, schedule: { kind: 'daily', hour: 9, minute: 0 }, timezone: 'UTC', runs_done: 1 },
    [{
      id: 'r1', status: 'success', started_at: '2026-12-20T09:00:00Z',
      completed_at: '2026-12-20T09:02:00Z',
      what_was_done: [{ description: 'Research news', result: { reply: 'ok' } }],
    }],
  )
  assert.deepEqual(card.plan.done, ['Research news'])
  assert.equal(card.last_run, '2026-12-20T09:00:00.000Z')
  assert.equal(card.last_result.status, 'done')
  assert.equal(card.lastResult.status, 'done')
})

test('planned-task truth: skipped/queued never done, merge recomputes stale running', () => {
  const skipped = plannedTaskFields({
    steps, status: 'skipped',
    proof: [{ description: 'stale', result: { skipped: true } }],
  })
  assert.deepEqual(skipped.plan, { todo: ['Research news', 'Summarize stories'], in_progress: [], done: [] })
  const queued = plannedTaskFields({
    steps, status: 'running',
    proof: [{ description: 'Research news', result: { queued: true, jobId: 'j1' } }],
  })
  assert.deepEqual(queued.plan, { todo: ['Summarize stories'], in_progress: ['Research news'], done: [] })
  const merged = mergePlannedTaskDiagnostics({
    diagnostics: {
      status: 'running', started_at: '2026-12-20T09:00:00Z',
      proof: [{ description: 'Research news', result: { queued: true, jobId: 'j1' } }],
      plan: queued.plan, last_result: { status: 'running' },
    },
    steps, status: 'success', summary: 'Biz completed the scheduled request.',
    completedAt: '2026-12-20T09:05:00Z',
  })
  // Queued proof does not count; finalized step proof appended once.
  assert.equal(merged.last_result.status, 'done')
  assert.deepEqual(merged.plan.done, ['Research news'])
  assert.deepEqual(merged.plan.in_progress, [])
  assert.equal(merged.verified_steps, 1)
  const failed = mergePlannedTaskDiagnostics({
    diagnostics: { proof: [{ description: 'Research news', result: { reply: 'ok' } }] },
    steps, status: 'failed', error: 'boom', completedAt: '2026-12-20T09:05:00Z',
  })
  assert.deepEqual(failed.plan.done, ['Research news'])
  assert.equal(failed.last_result.status, 'failed')
})
