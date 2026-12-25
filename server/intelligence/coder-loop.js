// Explore -> patch -> check -> review -> repair loop for heavy coding.
//
// Patterns emulated from open-source coding agents, in Biz's own engine:
// - Batched steps: the model may return several independent read-only
//   actions (explore/search/read) in one step; they run in parallel so
//   one round trip gathers all the context it can.
// - Turn-ending rule: a status line or plan with no tool action is not
//   progress. It is handed back with an instruction to call the next
//   tool; repeated prose-only steps end honestly as partial.
// - Reviewer gate: before "done", an optional independent reviewer
//   (critical feedback only, no tools) checks the prepared patch
//   against the original instruction. Issues become a repair round.
// - Done is refused while checks fail, and refused with no checks at
//   all unless the model states why none exist. Never fake success.
const READ_ONLY = new Set(['explore', 'search', 'read'])
const PROSE_ONLY = new Set(['message', 'status', 'plan', 'summary', 'text'])

export async function runCoderLoop({
  instruction,
  modelAction,
  tools,
  reviewer = null,
  maxSteps = 16,
  maxRepairRounds = 3,
} = {}) {
  if (typeof modelAction !== 'function') throw new Error('Coder loop needs a model action function.')
  const history = []
  let repairRounds = 0
  let lastChecks = null
  let prepared = null
  let proseStreak = 0
  let reviewedPatchSha = null
  let review = null

  const noteChecks = () => {
    if (lastChecks && lastChecks.ran > 0 && !lastChecks.passed) {
      repairRounds += 1
      return repairRounds > maxRepairRounds
    }
    return false
  }

  for (let step = 1; step <= maxSteps; step += 1) {
    const reply = await modelAction({ instruction, history, step })
    const actions = Array.isArray(reply?.actions) ? reply.actions
      : reply && typeof reply.action === 'string' ? [reply]
      : []
    if (!actions.length || actions.some((a) => !a || typeof a.action !== 'string')) {
      // Errors are observations the model can repair, not loop crashes.
      proseStreak += 1
      history.push({
        action: { action: 'invalid' },
        observation: { error: 'Invalid action shape. Return {actions:[{action:"explore"|"search"|"read"|"patch"|"check"|"done", ...}]}.' },
      })
      if (proseStreak >= 2) {
        return { status: 'partial', reason: 'Model kept returning invalid actions.', prepared, checks: lastChecks, review, history, steps: step }
      }
      continue
    }

    // Turn-ending rule: prose/status/plan alone does no work.
    if (actions.every((a) => PROSE_ONLY.has(a.action))) {
      proseStreak += 1
      history.push({
        action: actions[0],
        observation: {
          error: 'A status line or plan is not progress. Call the next tool action (explore, search, read, patch, check) or finish with done only when the work is verified.',
        },
      })
      if (proseStreak >= 2) {
        return { status: 'partial', reason: 'Model kept ending turns with prose instead of tool actions.', prepared, checks: lastChecks, review, history, steps: step }
      }
      continue
    }
    proseStreak = 0

    // Batched read-only context gathering runs in parallel.
    const reads = actions.filter((a) => READ_ONLY.has(a.action))
    if (reads.length) {
      const observations = await Promise.all(reads.map(async (action) => {
        try {
          return { action, observation: await tools[action.action](action) }
        } catch (error) {
          return { action, observation: { error: String(error?.message || error) } }
        }
      }))
      for (const entry of observations) {
        history.push({ action: entry.action, observation: truncate(entry.observation) })
      }
    }

    for (const action of actions.filter((a) => !READ_ONLY.has(a.action))) {
      if (action.action === 'patch' && reads.length) {
        // Never patch blind: reads in this batch must be seen first.
        history.push({ action, observation: { error: 'Patch deferred: read the observations from this batch first, then patch in the next step.' } })
      } else if (action.action === 'patch') {
        try {
          prepared = await tools.preparePatch(action)
        } catch (error) {
          repairRounds += 1
          history.push({ action, observation: { error: `Patch failed: ${String(error?.message || error).slice(0, 800)}` } })
          if (repairRounds > maxRepairRounds) {
            return { status: 'partial', reason: 'Patch kept failing after repair budget.', prepared, checks: lastChecks, review, history, steps: step }
          }
          continue
        }
        lastChecks = prepared.checks || null
        history.push({
          action,
          observation: truncate({
            session_id: prepared.session_id,
            patch_sha256: prepared.patch_sha256,
            files: prepared.files,
            checks: lastChecks,
          }),
        })
        if (noteChecks()) {
          return { status: 'partial', reason: 'Checks still failing after repair budget.', prepared, checks: lastChecks, review, history, steps: step }
        }
      } else if (action.action === 'check') {
        try {
          lastChecks = await tools.runChecks(action)
        } catch (error) {
          repairRounds += 1
          history.push({ action, observation: { error: `Checks failed to run: ${String(error?.message || error).slice(0, 800)}` } })
          if (repairRounds > maxRepairRounds) {
            return { status: 'partial', reason: 'Checks kept failing to run after repair budget.', prepared, checks: lastChecks, review, history, steps: step }
          }
          continue
        }
        history.push({ action, observation: truncate(lastChecks) })
        if (noteChecks()) {
          return { status: 'partial', reason: 'Checks still failing after repair budget.', prepared, checks: lastChecks, review, history, steps: step }
        }
      } else if (action.action === 'done') {
        if (lastChecks && lastChecks.ran > 0 && !lastChecks.passed) {
          history.push({ action, observation: { error: 'Cannot finish: checks are failing. Repair first.' } })
          continue
        }
        if ((!lastChecks || !lastChecks.ran) && !action.noChecksReason) {
          history.push({
            action,
            observation: { error: 'Cannot finish unverified: run checks, or state noChecksReason if the project truly has none.' },
          })
          continue
        }
        // Reviewer gate, once per prepared patch.
        if (typeof reviewer === 'function' && prepared && reviewedPatchSha !== prepared.patch_sha256) {
          reviewedPatchSha = prepared.patch_sha256
          try {
            review = await reviewer({ instruction, prepared, checks: lastChecks, history })
          } catch (error) {
            review = { approved: null, issues: [], unavailable: String(error?.message || error) }
          }
          if (review && review.approved === null) {
            // Reviewer gate fails closed: unreviewed is partial, never done.
            return { status: 'partial', reason: `Independent review unavailable (${review.unavailable || 'no verdict'}); patch is prepared and checks are recorded, but it is unreviewed.`, prepared, checks: lastChecks, review, history, steps: step }
          }
          if (review && review.approved === false) {
            if (!Array.isArray(review.issues) || !review.issues.length) {
              review = { ...review, issues: ['Reviewer did not approve the patch.'] }
            }
            repairRounds += 1
            history.push({
              action,
              observation: {
                error: 'Independent review found issues. Repair them, then finish.',
                review_issues: review.issues.slice(0, 10),
              },
            })
            if (repairRounds > maxRepairRounds) {
              return { status: 'partial', reason: 'Review issues remained after repair budget.', prepared, checks: lastChecks, review, history, steps: step }
            }
            continue
          }
        }
        return {
          status: 'done',
          prepared,
          checks: lastChecks,
          review,
          history,
          steps: step,
          summary: action.summary || null,
        }
      } else if (PROSE_ONLY.has(action.action)) {
        history.push({ action, observation: { noted: true } })
      } else {
        history.push({ action, observation: { error: `Unknown action "${action.action}". Use explore, search, read, patch, check, or done.` } })
      }
    }
  }
  return { status: 'partial', reason: 'Step budget exhausted.', prepared, checks: lastChecks, review, history, steps: maxSteps }
}

function truncate(v) {
  const s = JSON.stringify(v)
  return s && s.length > 6000 ? { truncated: s.slice(0, 6000) } : v
}
