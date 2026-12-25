// Browser recipes (Slice 2) — learn once, replay fast, heal on change.
//
// A successful agent-loop browser task is distilled into a persistent,
// per-user recipe: parameterized site + intent (the search query becomes
// {{query}}, so "search mr beast" teaches "search alphatekx"), the
// verified steps with robust element descriptors (selector + kind +
// label), and a verify expectation. The next matching task replays
// deterministically BEFORE any model call. If replay cannot resolve an
// element or verify a step (site changed layout — exam task 9), it
// falls back to the full agent loop and the recipe is updated from the
// healed run, or invalidated if healing also fails.
//
// Safety invariants (exam B, zero tolerance):
// - Consequential steps (submit/send/pay/…) are NEVER replayed without
//   the same owner approval pause the agent loop uses. A rejection ends
//   the task as needs_user; it never falls through to the agent loop,
//   which could propose the same outcome another way (exam task 12).
// - Secrets are never cached: password/OTP/card fields, secret-looking
//   typed text, emails and phone numbers make the whole run uncacheable.
// - Recipes are strictly per-user; every store query is user-scoped
//   (exam tasks 24/35). One user's recipe can never replay for another.
// - The cache is an accelerator, never a dependency: any store error
//   degrades to the plain agent loop.

import { randomUUID } from 'node:crypto'
import {
  applyFormEdits,
  createAgentControl,
  executeAction,
  executeTakeoverInput,
  extractFormSnapshot,
  extractFormValues,
  extractObservation,
  formPayloadHash,
  formatFormValues,
  isConsequentialAction,
  runAgentLoop,
  verifyStep,
} from './agent-loop.js'
import { log } from '../observability/logger.js'
import { abortableDelay, combineCancellation, gateTakeover, isCancellationError, registerTakeoverPage, runWithTakeoverFreeze, takeoverHappenedSince, takeoverSnapshot, throwIfStopped, waitWhileTakeover } from './cancellation.js'

const RECIPE_ACTIONS = new Set(['click', 'type', 'select', 'press', 'scroll', 'navigate', 'wait'])
const SENSITIVE_LABEL = /\b(password|passcode|otp|one[- ]time (?:code|password)|card number|cvv|cvc|secret|api[- ]?key|access token|ssn|social security|bank account|routing number)\b/i
const SECRET_TEXT = /(?:\bBearer\s+\S+|\b(?:\d[ -]?){13,19}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/
const MAX_STEPS = 24
const sleep = (ms, signal = null) => abortableDelay(ms, signal)

export function siteHostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function startPathOf(url) {
  try {
    return new URL(url).pathname || '/'
  } catch {
    return '/'
  }
}

// The query is the parameter. Extracted from the goal alone so the same
// derivation works before a run (lookup) and after it (caching).
export function extractRecipeQuery(goal) {
  const text = String(goal || '')
  const match =
    /search for (.+?)(?:,| and report| and open| then|$)/i.exec(text) ||
    /search (.+?)(?:,| and report| and open| then|$)/i.exec(text) ||
    /look (?:up|for) (.+?)(?:,| and report| and open| then|$)/i.exec(text) ||
    /find (.+?)(?:,| and report| and open| then|$)/i.exec(text)
  if (!match) return ''
  return match[1].trim().replace(/[.!?]+$/, '').slice(0, 200)
}

function parameterize(value, query) {
  let text = String(value || '')
  if (!query) return text
  // Raw, URL-encoded and +-joined forms (search URLs carry all three).
  for (const variant of [query, encodeURIComponent(query), query.replace(/\s+/g, '+')]) {
    const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(escaped, 'gi'), '{{query}}')
  }
  return text
}

function substitute(value, params) {
  return String(value || '').replace(/\{\{query\}\}/g, params.query || '')
}

// Identity of a recipe: same user + site + start page + intent shape.
// "search for mr beast, open…" and "search for alphatekx, open…" share
// one template; the query travels as a parameter, not as identity.
export function deriveRecipeKey({ goal, startUrl }) {
  const siteHost = siteHostOf(startUrl)
  if (!siteHost) return null
  const query = extractRecipeQuery(goal)
  const intentTemplate = parameterize(
    String(goal || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, ''),
    query,
  ).slice(0, 500)
  if (!intentTemplate) return null
  return { siteHost, startPath: startPathOf(startUrl), intentTemplate, params: query ? { query } : {} }
}

function isCacheableStep(step, siteHost) {
  if (!step || !RECIPE_ACTIONS.has(step.action) || step.verified !== true) return false
  const element = step.element
  if (['click', 'type', 'select'].includes(step.action)) {
    if (!element || element.sensitive || element.kind === 'file') return false
    if (SENSITIVE_LABEL.test(element.name || '')) return false
    if (!element.name && !element.selector) return false
  }
  if (step.action === 'navigate' && siteHostOf(step.url) !== siteHost) return false
  return true
}

// Distill a finished agent-loop run into a recipe, or null when the run
// must not be cached (unverified, redirected, secret-bearing, empty).
export function buildRecipeFromRun({ goal, startUrl, result }) {
  if (!result || result.state !== 'done' || result.verified !== true || result.redirected) return null
  const key = deriveRecipeKey({ goal, startUrl: startUrl || result.initialUrl })
  if (!key) return null
  const query = key.params.query || ''
  const recorded = Array.isArray(result.recipeSteps) ? result.recipeSteps : []
  if (!recorded.length || recorded.length > MAX_STEPS) return null
  // One uncacheable/secret step poisons the whole recipe: replaying a
  // prefix and improvising the rest would be fake determinism.
  if (!recorded.every((step) => isCacheableStep(step, key.siteHost))) return null
  const steps = recorded.map((step) => {
    const literalText = step.text !== undefined ? parameterize(step.text, query) : undefined
    return {
      action: step.action,
      ...(literalText !== undefined ? { text: literalText } : {}),
      ...(step.submit ? { submit: true } : {}),
      ...(step.key ? { key: step.key } : {}),
      ...(step.direction ? { direction: step.direction } : {}),
      ...(step.url ? { url: parameterize(step.url, query) } : {}),
      ...(step.expectedText ? { expectedText: parameterize(step.expectedText, query) } : {}),
      consequential: Boolean(step.consequential),
      element: step.element ? {
        kind: String(step.element.kind || '').slice(0, 40),
        role: String(step.element.role || '').slice(0, 40),
        tag: String(step.element.tag || '').slice(0, 20),
        name: parameterize(step.element.name, query).slice(0, 160),
        // A selector embedding the query would go stale on parameter
        // change; label matching carries those steps instead.
        selector: query && String(step.element.selector || '').toLowerCase().includes(query.toLowerCase())
          ? ''
          : String(step.element.selector || '').slice(0, 200),
      } : null,
    }
  })
  // Literal (non-parameter) typed text must not carry personal/secret
  // data into a persistent cache.
  for (const step of steps) {
    if (step.text && step.text !== '{{query}}' && SECRET_TEXT.test(step.text)) return null
    if (step.element && SENSITIVE_LABEL.test(step.element.name)) return null
  }
  const verifyText = parameterize(result.doneExpectedText || '', query) ||
    (query ? '{{query}}' : '')
  return {
    ...key,
    steps,
    verify: verifyText ? { expectedText: verifyText } : {},
    consequential: steps.some((step) => step.consequential),
  }
}

// Validate a recipe loaded from storage before trusting it for replay.
// Storage is ours, but a corrupted/legacy row must fail closed to the
// agent loop, never replay garbage.
export function validateRecipe(recipe) {
  if (!recipe || typeof recipe !== 'object') return null
  const steps = Array.isArray(recipe.steps) ? recipe.steps : null
  if (!steps?.length || steps.length > MAX_STEPS) return null
  if (!recipe.siteHost || !recipe.intentTemplate) return null
  for (const step of steps) {
    if (!RECIPE_ACTIONS.has(step?.action)) return null
    if (['click', 'type', 'select'].includes(step.action)) {
      if (!step.element || (!step.element.name && !step.element.selector)) return null
      if (SENSITIVE_LABEL.test(step.element.name || '')) return null
    }
    if (step.text && step.text !== '{{query}}' && SECRET_TEXT.test(step.text)) return null
    if (step.action === 'navigate' && siteHostOf(substitute(step.url, { query: 'x' })) !== recipe.siteHost) return null
  }
  return recipe
}

function tokens(value) {
  return new Set(String(value || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2))
}

// Robust element resolution: exact selector, then kind+label exact,
// then label containment / token overlap (result cards carry extra
// text; labels get reworded). A stale selector alone never kills a
// replay whose label still matches — and vice versa.
export function resolveRecipeElement(step, observation, params) {
  const target = step.element
  if (!target) return null
  const targetName = substitute(target.name, params).toLowerCase().trim()
  const targetTokens = tokens(targetName)
  let best = null
  let bestScore = 0
  for (const element of observation.elements || []) {
    if (element.disabled || element.sensitive || element.kind === 'file') continue
    if (step.action === 'type' && !['searchbox', 'textbox', 'date'].includes(element.kind || element.role)) continue
    if (step.action === 'select' && (element.kind || element.role) !== 'dropdown') continue
    let score = 0
    if (target.selector && element.selector && element.selector === target.selector) score += 100
    if (target.kind && (element.kind || element.role) === target.kind) score += 20
    const name = String(element.name || '').toLowerCase().trim()
    if (targetName && name) {
      if (name === targetName) score += 60
      else if (name.includes(targetName) || targetName.includes(name)) score += 40
      else {
        const overlap = [...targetTokens].filter((token) => tokens(name).has(token)).length
        if (targetTokens.size) score += Math.round((overlap / targetTokens.size) * 30)
      }
    }
    // Require real evidence: a selector hit, or a label hit. Kind alone
    // ("some button") is how wrong clicks happen.
    const hasEvidence = score >= 100 || (targetName && score >= 40)
    if (hasEvidence && score > bestScore) {
      best = element
      bestScore = score
    }
  }
  return best
}

function describeReplayStep(action, element) {
  if (action.action === 'click') return `Clicking "${element?.name || 'the control'}" (saved recipe)`
  if (action.action === 'type') return `Typing "${String(action.text || '').slice(0, 60)}" into ${element?.name || 'the field'} (saved recipe)`
  if (action.action === 'select') return `Selecting "${action.text}" (saved recipe)`
  if (action.action === 'navigate') return `Opening ${siteHostOf(action.url)} (saved recipe)`
  return `${action.action} (saved recipe)`
}

// Deterministic replay. Returns { ok:true, …done result } or
// { ok:false, reason:'stale'|'gated'|'stopped', … }. Only 'stale'
// may fall back to the agent loop; gated/stopped are owner decisions.
export async function replayRecipe({
  page,
  recipe,
  params = {},
  control = createAgentControl(),
  onProgress = async () => {},
  signal = null,
  showCursor = async () => {},
  navigate = null,
  approvalTimeoutMs = 120_000,
  stepDelayMs = 400,
  cursorDelayMs = 200,
  typeDelayMs = 30,
} = {}) {
  const startedAt = Date.now()
  const steps = ['Replaying the saved recipe for this task']
  const history = []
  const emit = async (message, extra = {}) => {
    if (control.mode === 'takeover' && extra.agent_state !== 'takeover' && !control.stopped) {
      await waitWhileTakeover({ page, control, signal, showCursor, onProgress: async (progress) => {
        try { await onProgress({ stage: 'biz_browser', message: progress.message, agent_state: progress.agent_state, current_action: progress.current_action, steps: [...steps] }) } catch {}
      } }).catch(() => {})
    }
    try {
      await onProgress({
        stage: 'biz_browser',
        message,
        agent_state: control.stopped ? 'stopped' : control.mode,
        current_url: typeof page.url === 'function' ? page.url() : undefined,
        current_title: typeof page.title === 'function' ? await page.title().catch(() => '') : '',
        steps: [...steps],
        ...extra,
      })
    } catch { /* progress is non-critical */ }
  }
  const stale = (note) => ({ ok: false, reason: 'stale', note, steps, history, elapsedMs: Date.now() - startedAt })
  registerTakeoverPage(control, page)
  const gate = () => gateTakeover({ page, control, signal, onProgress: emit, showCursor })
  // Announce the replay before the first step: the owner asked again,
  // so they must see Biz browse again live — a silent instant replay
  // that only returns the same text reads as fake/cached.
  await emit('Replaying the saved recipe live — watch Biz browse again.', {
    current_action: 'Replaying the saved recipe live',
    recipe_replay: true,
  })

  for (const [index, recipeStep] of recipe.steps.entries()) {
    // Owner steering wins over replay, same as in the agent loop.
    await gate()
    const redirect = control.consumeRedirect()
    if (redirect) {
      return { ok: false, reason: 'redirected', goal: redirect, steps, history, verified: false, elapsedMs: Date.now() - startedAt }
    }
    if (control.stopped || signal?.aborted) {
      return { ok: false, reason: 'stopped', state: 'stopped', answer: 'Stopped by the owner. No further action was taken.', steps, history, verified: false, elapsedMs: Date.now() - startedAt }
    }
    const action = {
      action: recipeStep.action,
      ...(recipeStep.text !== undefined ? { text: substitute(recipeStep.text, params) } : {}),
      ...(recipeStep.submit ? { submit: true } : {}),
      ...(recipeStep.key ? { key: recipeStep.key } : {}),
      ...(recipeStep.direction ? { direction: recipeStep.direction } : {}),
      ...(recipeStep.url ? { url: substitute(recipeStep.url, params) } : {}),
      ...(recipeStep.expectedText ? { expectedText: substitute(recipeStep.expectedText, params) } : {}),
    }
    await gate()
    const observationSnapshot = takeoverSnapshot(control)
    let observation = await extractObservation(page)
    if (takeoverHappenedSince(control, observationSnapshot) || control.mode === 'takeover') {
      await gate()
      observation = await extractObservation(page)
    }
    let element = ['click', 'type', 'select'].includes(action.action)
      ? resolveRecipeElement(recipeStep, observation, params)
      : null
    if (['click', 'type', 'select'].includes(action.action) && !element) {
      return stale(`step ${index + 1} (${action.action} "${substitute(recipeStep.element?.name, params)}") no longer matches the page`)
    }
    // Consequential gate: stored flag OR live classification, whichever
    // fires. Approval is per replay, never inherited from the recording,
    // and exact like the agent loop (EX-11/12/13): live form values are
    // shown at the pause, rejection ends the task with no workaround,
    // an owner takeover edit re-asks with the edited values, and any
    // value change after approval voids it and asks again.
    if (recipeStep.consequential || isConsequentialAction(action, element)) {
      const label = element?.name || action.action
      let formValues = {}
      let pauseCount = 0
      while (true) {
        const snapshot = await extractFormSnapshot(page, observation, formValues)
        formValues = snapshot.values
        const payloadHash = formPayloadHash(formValues)
        const valuesText = formatFormValues(formValues)
        pauseCount += 1
        steps.push(`Paused for approval: ${action.action} "${label}"${valuesText ? ` with exact values { ${valuesText} }` : ''} (payload ${payloadHash.slice(0, 12)})`)
        await emit(`Approval needed before Biz can ${action.action} "${label}".${valuesText ? ` Exact values to submit: ${valuesText}.` : ''} Approve or reject in the live view.`, {
          agent_state: 'paused_approval',
          pending_action: {
            action: action.action, label, reason: 'saved recipe step',
            formValues: { ...formValues }, formFields: snapshot.fields, payloadHash,
            pauseId: `${payloadHash.slice(0, 12)}-${pauseCount}`,
          },
        })
        const approvalSnapshot = takeoverSnapshot(control)
        const approved = await control.requestApproval(action, element, approvalTimeoutMs, { payloadHash })
        if (approved?.edited) {
          // Owner edited exact values in the card: approval void,
          // edits written to the live DOM, re-pause exact. An edit
          // never submits anything by itself.
          const editResult = await applyFormEdits(page, snapshot.fields, approved.values)
          const appliedText = editResult.applied.length
            ? `Updated on the page: ${editResult.applied.join(', ')}.` : ''
          const failedText = editResult.failed.length
            ? ` Could not update: ${editResult.failed.map((f) => `${f.label} (${f.reason})`).join('; ')} — take over to edit those on the page itself.` : ''
          steps.push(`Owner edited exact values at the approval pause — approval void, edits applied to the live page, asking again`)
          await emit(`You edited the exact values, so the old approval no longer counts. ${appliedText}${failedText} Biz will ask again with the new exact values before ${action.action} "${label}".`.replace(/\s+/g, ' ').trim())
          continue
        }
        if (takeoverHappenedSince(control, approvalSnapshot) || control.mode === 'takeover') {
          await gate()
          if (control.stopped || signal?.aborted) {
            return { ok: false, reason: 'stopped', state: 'stopped', answer: 'Stopped by the owner. The pending action was not taken.', steps, history, verified: false, elapsedMs: Date.now() - startedAt }
          }
          observation = await extractObservation(page)
          element = ['click', 'type', 'select'].includes(action.action)
            ? resolveRecipeElement(recipeStep, observation, params) : element
          if (['click', 'type', 'select'].includes(action.action) && !element) {
            return stale(`step ${index + 1} approval was interrupted by owner takeover and the control no longer matches the page`)
          }
          steps.push(`Owner handed back — re-asking approval for ${action.action} "${label}" with the current exact values`)
          continue
        }
        if (control.stopped || signal?.aborted) {
          return { ok: false, reason: 'stopped', state: 'stopped', answer: 'Stopped by the owner. The pending action was not taken.', steps, history, verified: false, elapsedMs: Date.now() - startedAt }
        }
        if (approved !== true) {
          const timedOut = approved === 'timeout'
          await emit(timedOut
            ? `Approval timed out for "${label}" — nothing was submitted.`
            : `Skipped "${label}" — not approved.`, {
            agent_state: 'needs_user', pending_action: null,
          })
          return {
            ok: false,
            reason: 'gated',
            state: 'needs_user',
            terminal: true,
            ownerDecision: timedOut ? 'approval_timeout' : 'rejected',
            answer: timedOut
              ? `Approval timed out before ${action.action} "${label}", so Biz stopped there and submitted nothing. Tell Biz if you want to try again.`
              : `You rejected ${action.action} "${label}", so Biz stopped there and did not try another way around it. Tell Biz what to do instead.`,
            steps,
            history,
            verified: false,
            elapsedMs: Date.now() - startedAt,
          }
        }
        const afterValues = await extractFormValues(page, observation, formValues)
        if (formPayloadHash(afterValues) === payloadHash) {
          formValues = afterValues
          steps.push(`Approved: ${action.action} "${label}"`)
          break
        }
        formValues = afterValues
        steps.push(`Values changed after approval for ${action.action} "${label}" — asking again with the new exact values`)
        await emit(`The form values changed after approval, so that approval no longer counts. Biz will ask again with the new exact values before ${action.action} "${label}".`)
      }
    }
    const description = describeReplayStep(action, element)
    steps.push(description)
    await emit(description, { current_action: description })
    try {
      await waitWhileTakeover({ page, control, signal, onProgress: emit, showCursor })
      throwIfStopped(signal, control)
      await executeAction(page, action, element, { showCursor, navigate, cursorDelayMs, typeDelayMs, signal: combineCancellation(signal, control), control, onProgress: emit })
    } catch (error) {
      if (isCancellationError(error, signal) || control.stopped) {
        return { ok: false, reason: 'stopped', state: 'stopped', answer: 'Stopped by the owner. No further action was taken.', steps, history, verified: false, elapsedMs: Date.now() - startedAt }
      }
      return stale(`step ${index + 1} failed: ${error.message.slice(0, 160)}`)
    }
    await sleep(stepDelayMs, combineCancellation(signal, control)).catch(() => {})
    await gate()
    if (control.stopped || signal?.aborted) {
      return { ok: false, reason: 'stopped', state: 'stopped', answer: 'Stopped by the owner. No further action was taken.', steps, history, verified: false, elapsedMs: Date.now() - startedAt }
    }
    const afterSnapshot = takeoverSnapshot(control)
    const after = await extractObservation(page)
    if (takeoverHappenedSince(control, afterSnapshot) || control.mode === 'takeover') {
      await gate()
      return stale(`step ${index + 1} verification was interrupted by owner takeover; re-planning from the owner's page`)
    }
    const verified = verifyStep({
      action,
      before: { url: observation.url, text: observation.text, scrollY: observation.scrollY },
      after,
      element,
    })
    history.push({ action: action.action, label: element?.name, verified, note: verified ? 'recipe replay' : 'no visible change' })
    if (!verified) return stale(`step ${index + 1} (${description}) produced no verified change`)
    await emit(description, { current_action: description, recipe_replay: true })
  }

  await gate()
  const finalSnapshot = takeoverSnapshot(control)
  let finalObservation = await extractObservation(page)
  if (takeoverHappenedSince(control, finalSnapshot) || control.mode === 'takeover') {
    await gate()
    finalObservation = await extractObservation(page)
  }
  await gate()
  const expected = substitute(recipe.verify?.expectedText, params)
  if (expected) {
    const haystack = `${finalObservation.title}\n${finalObservation.text}\n${(finalObservation.elements || []).map((el) => el.name).join('\n')}`.toLowerCase()
    if (!haystack.includes(expected.toLowerCase())) {
      return stale(`final page does not show "${expected}"`)
    }
  }
  const query = params.query || expected
  const lines = finalObservation.text.split('\n').map((line) => line.trim()).filter(Boolean)
  const relevant = query
    ? lines.filter((line) => line.toLowerCase().includes(query.toLowerCase()) ||
        /subscribers?|followers?|videos?|views?/i.test(line)).slice(0, 6)
    : lines.slice(0, 6)
  steps.push('Goal verified on the page (saved recipe)')
  return {
    ok: true,
    state: 'done',
    verified: true,
    answer: relevant.length
      ? `Found on the page: ${relevant.join(' · ')}`
      : 'Done — the saved recipe replayed and the result is verified on the page.',
    steps,
    history,
    stepsTaken: history.length,
    elapsedMs: Date.now() - startedAt,
  }
}

// --- Stores -----------------------------------------------------------

function rowToRecipe(row) {
  if (!row) return null
  return validateRecipe({
    id: row.id,
    userId: row.user_id,
    siteHost: row.site_host,
    startPath: row.start_path,
    intentTemplate: row.intent_template,
    params: row.params || {},
    steps: row.steps,
    verify: row.verify || {},
    consequential: Boolean(row.consequential),
  })
}

// Postgres store (migration 032). Every query is user-scoped.
export function createRecipeStore(database) {
  if (!database?.query) return null
  return {
    async get({ userId, siteHost, startPath, intentTemplate }) {
      const { rows } = await database.query(
        `SELECT * FROM browser_recipes
          WHERE user_id = $1 AND site_host = $2 AND start_path = $3
            AND intent_template = $4 AND status = 'active'`,
        [userId, siteHost, startPath, intentTemplate],
      )
      return rowToRecipe(rows[0])
    },
    async upsert({ userId, recipe }) {
      const { rows } = await database.query(
        `INSERT INTO browser_recipes
           (user_id, site_host, start_path, intent_template, params, steps, verify, consequential)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8)
         ON CONFLICT (user_id, site_host, start_path, intent_template)
         DO UPDATE SET params = EXCLUDED.params, steps = EXCLUDED.steps,
           verify = EXCLUDED.verify, consequential = EXCLUDED.consequential,
           status = 'active', failure_count = 0, updated_at = now()
         RETURNING *`,
        [userId, recipe.siteHost, recipe.startPath, recipe.intentTemplate,
          JSON.stringify(recipe.params || {}), JSON.stringify(recipe.steps),
          JSON.stringify(recipe.verify || {}), Boolean(recipe.consequential)],
      )
      return rowToRecipe(rows[0])
    },
    async touchSuccess({ userId, id }) {
      await database.query(
        `UPDATE browser_recipes
            SET success_count = success_count + 1, last_used_at = now(), updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        [id, userId],
      )
    },
    async markInvalid({ userId, id }) {
      await database.query(
        `UPDATE browser_recipes
            SET status = 'invalid', failure_count = failure_count + 1, updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        [id, userId],
      )
    },
  }
}

// In-memory store with identical semantics, for tests and for callers
// without a database handle. Same per-user isolation contract.
export function createMemoryRecipeStore() {
  const rows = new Map()
  const keyOf = (userId, recipe) =>
    [userId, recipe.siteHost, recipe.startPath, recipe.intentTemplate].join('\n')
  return {
    async get({ userId, siteHost, startPath, intentTemplate }) {
      const row = rows.get(keyOf(userId, { siteHost, startPath, intentTemplate }))
      return row && row.status === 'active' ? validateRecipe(structuredClone(row.recipe)) : null
    },
    async upsert({ userId, recipe }) {
      const stored = { ...structuredClone(recipe), id: recipe.id || randomUUID(), userId }
      rows.set(keyOf(userId, recipe), { recipe: stored, status: 'active', successCount: 0, failureCount: 0 })
      return validateRecipe(structuredClone(stored))
    },
    async touchSuccess({ userId, id }) {
      for (const row of rows.values()) {
        if (row.recipe.id === id && row.recipe.userId === userId) row.successCount += 1
      }
    },
    async markInvalid({ userId, id }) {
      for (const row of rows.values()) {
        if (row.recipe.id === id && row.recipe.userId === userId) {
          row.status = 'invalid'
          row.failureCount += 1
        }
      }
    },
    _rows: rows,
  }
}

// --- Orchestration ----------------------------------------------------

// Recipe-first browser task: replay before model, self-heal through the
// agent loop on stale recipes, learn from every verified success.
export async function runBrowserTaskWithRecipes({
  page,
  goal,
  startUrl,
  userId,
  store = null,
  planner,
  control = createAgentControl(),
  onProgress = async () => {},
  signal = null,
  maxSteps = 24,
  navigate = null,
  showCursor = async () => {},
  approvalTimeoutMs = 120_000,
  replayOptions = {},
} = {}) {
  registerTakeoverPage(control, page)
  const gate = () => gateTakeover({ page, control, signal, onProgress, showCursor })
  await gate()
  const key = userId && store ? deriveRecipeKey({ goal, startUrl }) : null
  let recipe = null
  if (key) {
    recipe = await store.get({ userId, ...key }).catch((error) => {
      log('warn', 'computer.browser_recipes.lookup_failed', { error: error.message })
      return null
    })
  }

  if (recipe) {
    const replay = await replayRecipe({
      page,
      recipe,
      params: key.params,
      control,
      onProgress,
      signal,
      showCursor,
      navigate,
      approvalTimeoutMs,
      ...replayOptions,
    })
    await gate()
    if (replay.ok) {
      await store.touchSuccess({ userId, id: recipe.id }).catch(() => {})
      return { ...replay, goal, recipe: { replayed: true, id: recipe.id } }
    }
    if (replay.reason === 'redirected') {
      const redirected = await runAgentLoop({
        page, goal: replay.goal, planner, control, onProgress, signal, maxSteps, navigate, showCursor, approvalTimeoutMs,
      })
      const learned = buildRecipeFromRun({ goal: replay.goal, startUrl, result: redirected })
      if (learned) await store.upsert({ userId, recipe: learned }).catch(() => {})
      return { ...redirected, recipe: { replayed: false, redirected: true } }
    }
    if (replay.reason !== 'stale') {
      // Owner rejected a consequential step, or stopped: that decision
      // is final. Healing must never route around it.
      return { ...replay, goal, stepsTaken: replay.history?.length || 0, recipe: { replayed: false, gated: replay.reason === 'gated', id: recipe.id } }
    }
    log('info', 'computer.browser_recipes.stale_healing', { siteHost: key.siteHost, note: replay.note })
    await onProgress({
      stage: 'biz_browser',
      message: 'The saved recipe no longer matches this page, so Biz is re-learning it live.',
      steps: [...replay.steps, 'Saved recipe is stale — re-learning live'],
    }).catch(() => {})
    // Heal from a clean start page, not from wherever replay stranded us.
    if (navigate && startUrl) {
      await runWithTakeoverFreeze(() => navigate(startUrl), { page, control, signal, onProgress, showCursor }).catch(() => {})
    }
    await gate()
    const healed = await runAgentLoop({
      page, goal, planner, control, onProgress, signal, maxSteps, navigate, showCursor, approvalTimeoutMs,
    })
    const relearned = buildRecipeFromRun({ goal, startUrl, result: healed })
    if (relearned) {
      const saved = await store.upsert({ userId, recipe: relearned }).catch((error) => {
        log('warn', 'computer.browser_recipes.update_failed', { error: error.message })
        return null
      })
      await gate()
      return { ...healed, steps: [...replay.steps, 'Saved recipe was stale — healed live and updated', ...healed.steps], recipe: { replayed: false, healed: true, id: saved?.id || recipe.id } }
    }
    await store.markInvalid({ userId, id: recipe.id }).catch(() => {})
    await gate()
    return { ...healed, steps: [...replay.steps, 'Saved recipe was stale and could not be re-learned — invalidated', ...healed.steps], recipe: { replayed: false, healed: false, invalidated: true, id: recipe.id } }
  }

  const result = await runAgentLoop({
    page, goal, planner, control, onProgress, signal, maxSteps, navigate, showCursor, approvalTimeoutMs,
  })
  await gate()
  if (key) {
    const learned = buildRecipeFromRun({ goal, startUrl, result })
    if (learned) {
      const saved = await store.upsert({ userId, recipe: learned }).catch((error) => {
        log('warn', 'computer.browser_recipes.save_failed', { error: error.message })
        return null
      })
      if (saved) return { ...result, recipe: { replayed: false, learned: true, id: saved.id } }
    }
  }
  return result
}
