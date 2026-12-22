// Autonomous manager dispatch, run by the worker due-loop every minute.
//
// Safety contract:
// - Automations/workflows are claimed by exact next_run_at equality, so
//   overlapping ticks/workers cannot run the same slot twice; scheduled
//   runs also carry idempotency keys / a unique scheduled slot.
// - A slot missed by more than the catch-up grace is recorded skipped
//   and the next run is recomputed — stale work never fires late.
// - Consequential steps still pause in Approvals; this tick never
//   approves, sends, posts or buys anything itself.
import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import { processDueAutomations } from '../automations/service.js'
import { reconcileExpiredApprovals } from '../jobs/expired-approvals.js'
import {
  processDueWorkflows, processQueuedWorkflowRuns, recoverWorkflowRuns,
} from '../workflows/service.js'
import { processReadyAssignments } from '../agents/assignment-runner.js'

export async function runManagerTick({
  database = pool,
  now = new Date(),
  runAutomationStep = undefined,
  wrapUser = null,
  registry = null,
  dispatch = null,
} = {}) {
  const run = dispatch || (async () => {
    const expiredApprovals = await reconcileExpiredApprovals({ database, now })
    const automations = await processDueAutomations({
      database, now,
      ...(runAutomationStep ? { runStep: runAutomationStep } : {}),
    })
    const queuedWorkflows = await processQueuedWorkflowRuns({ database, wrapUser })
    const dueWorkflows = await processDueWorkflows({ database, now, wrapUser })
    const recoveredWorkflows = await recoverWorkflowRuns({ database, now, wrapUser })
    const assignments = registry
      ? await processReadyAssignments({ database, registry, wrapUser })
      : []
    return { expiredApprovals: [expiredApprovals], automations, queuedWorkflows, dueWorkflows, recoveredWorkflows, assignments }
  })
  const result = await run()
  const counts = Object.fromEntries(Object.entries(result)
    .map(([key, rows]) => [key, Array.isArray(rows) ? rows.length : 0]))
  if (Object.values(counts).some(Boolean)) {
    log('info', 'manager.tick.processed', { at: now.toISOString(), ...counts })
  }
  return { at: now.toISOString(), ...result, counts }
}
