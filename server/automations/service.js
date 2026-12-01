import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'
import { getTool, registerTool } from '../tools/registry.js'
import { submitChatJob } from '../jobs/service.js'

export function parseAutomationRequest(message, timezone = null, now = new Date()) {
  if (typeof message !== 'string') return null
  const text = message.trim()
  const series = parseLinkedInSeries(text, timezone, now)
  if (series) return series
  const timeMatch = /\b(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text)
  if (!timeMatch) return null
  let hour = Number(timeMatch[1]) % 12
  if (timeMatch[3].toLowerCase() === 'pm') hour += 12
  const minute = Number(timeMatch[2] || 0)
  const monday = /\bevery monday\b/i.test(text)
  const daily = /\bevery day\b/i.test(text) ||
    /\bdaily\b/i.test(text)
  if (!daily && !monday) return null

  const zone = validTimezone(timezone)
  const isTimeOnly = /\btell (?:me )?(?:the )?time\b/i.test(text) || /\btime_now\b/i.test(text)
  let steps = isTimeOnly
    ? [{ toolId: 'time_now', input: { timezone: zone }, description: 'Tell me the current time.' }]
    : [{
        toolId: 'biz_chat_task',
        input: { prompt: extractAutomationPrompt(text, timeMatch) },
        description: 'Run the scheduled request through Biz tools and approval flow.',
      }]
  if (!isTimeOnly && !steps[0].input.prompt) return null
  if (monday && /\belse\b/i.test(text)) {
    const skinMatch = /\bpost\s+(.+?)\s+else\b/i.exec(text)
    const bizMatch = /\belse\s+(?:post\s+)?(.+)$/i.exec(text)
    steps = [
      {
        toolId: 'biz_chat_task',
        input: { prompt: `Post ${(skinMatch?.[1] || 'SkinSnap').replace(/if it is monday/i, '').trim()} on LinkedIn.` },
        description: 'Prepare the Monday LinkedIn post and request approval.',
      },
      {
        toolId: 'biz_chat_task',
        input: { prompt: `Post ${(bizMatch?.[1] || 'Biz').trim()} on LinkedIn.` },
        description: 'Prepare the alternate LinkedIn post and request approval.',
      },
    ]
  }

  return {
    name: text.slice(0, 120).replace(/[.!?]+$/, ''),
    triggerType: 'schedule',
    schedule: monday
      ? { kind: 'weekly', weekday: 1, hour, minute }
      : { kind: 'daily', hour, minute },
    timezone: zone,
    steps,
    conditions: parseAutomationConditions(text),
  }
}

export function parseAutomationConditions(text) {
  const monday = /\bif (?:it(?:'s| is)) monday\b/i.test(text)
  if (!monday) return []
  const elseIndex = /\belse\b/i.exec(text)
  return [{
    kind: 'weekday',
    weekday: 1,
    then: 'steps[0]',
    else: elseIndex ? 'steps[1]' : null,
  }]
}

export function createAutomationFromRequest({ userId, projectId = null, message, timezone = 'UTC', now = new Date(), database = pool }) {
  const parsed = parseAutomationRequest(message, timezone, now)
  if (!parsed) throw Object.assign(new Error('I could not understand the automation schedule. Use “Every day 10am, tell me time”.'), { status: 400 })
  return createAutomation({
    userId,
    projectId,
    name: parsed.name,
    triggerType: parsed.triggerType,
    schedule: parsed.schedule,
    timezone: parsed.timezone,
    steps: parsed.steps,
    conditions: parsed.conditions,
    status: 'active',
    database,
  })
}

export async function createAutomation({
  userId,
  projectId = null,
  name,
  triggerType = 'schedule',
  schedule = null,
  timezone = 'UTC',
  steps = [],
  conditions = [],
  status = 'paused',
  database = pool,
}) {
  validateAutomation({ name, triggerType, schedule, timezone, steps, conditions })
  if (projectId) {
    const owned = await database.query('SELECT 1 FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
    if (!owned.rowCount) throw Object.assign(new Error('Project not found.'), { status: 404 })
  }
  const nextRunAt = triggerType === 'schedule'
    ? nextScheduledRun(schedule, timezone, new Date())
    : null
  const { rows } = await database.query(
    `INSERT INTO automations
      (user_id, project_id, name, trigger_type, schedule, timezone, steps, conditions, status, next_run_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8::jsonb, $9, $10)
     RETURNING id, user_id, project_id, name, trigger_type, schedule, timezone, steps, conditions, status, next_run_at, created_at, updated_at`,
    [userId, projectId, name.trim(), triggerType, JSON.stringify(schedule), timezone,
      JSON.stringify(steps), JSON.stringify(conditions), status, nextRunAt],
  )
  return rows[0]
}

export async function listAutomations({ userId, database = pool } = {}) {
  const { rows } = await database.query(
    `SELECT a.*,
       (SELECT count(*)::integer FROM automation_runs r WHERE r.automation_id = a.id) AS runs_done
     FROM automations a
     WHERE a.user_id = $1 AND a.status <> 'deleted'
     ORDER BY a.updated_at DESC`,
    [userId],
  )
  return rows
}

export async function getAutomation({ userId, automationId, database = pool }) {
  const { rows } = await database.query(
    'SELECT * FROM automations WHERE id = $1 AND user_id = $2',
    [automationId, userId],
  )
  return rows[0] || null
}

export async function updateAutomation({ userId, automationId, patch, database = pool }) {
  const current = await getAutomation({ userId, automationId, database })
  if (!current) throw Object.assign(new Error('Automation not found.'), { status: 404 })
  const name = patch.name !== undefined ? patch.name : current.name
  const timezone = patch.timezone !== undefined ? patch.timezone : current.timezone
  const schedule = patch.schedule !== undefined ? patch.schedule : current.schedule
  const steps = patch.steps !== undefined ? patch.steps : current.steps
  const conditions = patch.conditions !== undefined ? patch.conditions : current.conditions
  const status = patch.status !== undefined ? patch.status : current.status
  if (!['active', 'paused'].includes(status)) throw Object.assign(new Error('Automation status is invalid.'), { status: 400 })
  validateAutomation({ name, triggerType: current.trigger_type, schedule, timezone, steps, conditions })
  const nextRunAt = status === 'active' && current.trigger_type === 'schedule'
    ? nextScheduledRun(schedule, timezone, new Date())
    : null
  const { rows } = await database.query(
    `UPDATE automations
     SET name=$3, schedule=$4::jsonb, timezone=$5, steps=$6::jsonb, conditions=$7::jsonb,
         status=$8, next_run_at=$9, updated_at=now()
     WHERE id=$1 AND user_id=$2
     RETURNING *`,
    [automationId, userId, name.trim(), JSON.stringify(schedule), timezone,
      JSON.stringify(steps), JSON.stringify(conditions), status, nextRunAt],
  )
  return rows[0]
}

export async function deleteAutomation({ userId, automationId, database = pool }) {
  const { rowCount } = await database.query(
    `UPDATE automations SET status='deleted', next_run_at=NULL, updated_at=now()
     WHERE id=$1 AND user_id=$2 AND status <> 'deleted'`,
    [automationId, userId],
  )
  return rowCount > 0
}

export async function listAutomationRuns({ userId, automationId, database = pool }) {
  const owned = await getAutomation({ userId, automationId, database })
  if (!owned) throw Object.assign(new Error('Automation not found.'), { status: 404 })
  const { rows } = await database.query(
    `SELECT * FROM automation_runs
     WHERE automation_id=$1 AND user_id=$2
     ORDER BY created_at DESC LIMIT 100`,
    [automationId, userId],
  )
  return rows
}

export async function processDueAutomations({
  database = pool,
  now = new Date(),
  runStep = executeAutomationStep,
} = {}) {
  const due = await database.query(
    `SELECT a.*,
       (SELECT count(*)::integer FROM automation_runs r WHERE r.automation_id = a.id) AS runs_done
     FROM automations a
     WHERE a.status='active' AND a.trigger_type='schedule' AND a.next_run_at <= $1
     ORDER BY a.next_run_at LIMIT 50`,
    [now],
  )
  const results = []
  for (const automation of due.rows) {
    if (automation.status !== 'active') continue
    const runNumber = (Number(automation.runs_done) || 0) + 1
    const maxRuns = Number(automation.schedule?.maxRuns) || null
    let nextRunAt = maxRuns && runNumber >= maxRuns
      ? null
      : nextScheduledRun(automation.schedule, automation.timezone, now)
    if (nextRunAt && automation.schedule?.endAt && Date.parse(nextRunAt) > Date.parse(automation.schedule.endAt)) {
      nextRunAt = null
    }
    const claimed = await database.query(
      `UPDATE automations SET next_run_at=$3,
         status=CASE WHEN $3 IS NULL AND schedule ? 'maxRuns' THEN 'completed' ELSE status END,
         updated_at=now()
       WHERE id=$1 AND user_id=$2 AND status='active' AND next_run_at=$4
       RETURNING id`,
      [automation.id, automation.user_id, nextRunAt, automation.next_run_at],
    )
    if (!claimed.rowCount) continue
    const run = await database.query(
      `INSERT INTO automation_runs
        (automation_id, user_id, status, scheduled_for, what_was_done)
       VALUES ($1,$2,'running',$3,'[]'::jsonb)
       RETURNING id`,
      [automation.id, automation.user_id, automation.next_run_at],
    )
    try {
      const whatWasDone = await runAutomationSteps({ automation, now, runStep, runId: run.rows[0].id, runNumber, database })
      const awaitingChatJobs = whatWasDone.some((item) => item.result?.queued === true)
      await database.query(
        `UPDATE automation_runs SET status=$4, what_was_done=$3::jsonb,
         completed_at=CASE WHEN $4='success' THEN now() ELSE NULL END
         WHERE id=$1 AND user_id=$2 AND status='running'`,
        [run.rows[0].id, automation.user_id, JSON.stringify(whatWasDone), awaitingChatJobs ? 'running' : 'success'],
      )
      results.push({ id: automation.id, status: awaitingChatJobs ? 'running' : 'success' })
    } catch (error) {
      await database.query(
        `UPDATE automation_runs SET status='failed', error=$3, completed_at=now()
         WHERE id=$1 AND user_id=$2`,
        [run.rows[0].id, automation.user_id, error.message || 'Automation step failed'],
      )
      results.push({ id: automation.id, status: 'failed', error: error.message })
      log('error', 'automation.run.failed', { automationId: automation.id, userId: automation.user_id, message: error.message })
    }
  }
  return results
}

async function runAutomationSteps({ automation, now, runStep, runId, runNumber, database }) {
  const conditions = Array.isArray(automation.conditions) ? automation.conditions : []
  let steps = Array.isArray(automation.steps) ? automation.steps : []
  const done = []
  for (const condition of conditions) {
    if (condition.kind === 'weekday') {
      const zoneNow = zonedParts(now, automation.timezone)
      const actualWeekday = new Date(Date.UTC(zoneNow.year, zoneNow.month - 1, zoneNow.day)).getUTCDay()
      const branch = actualWeekday === condition.weekday ? condition.then : condition.else
      const branchMatch = /^steps\[(\d+)\]$/.exec(branch || '')
      if (branchMatch) {
        const index = Number(branchMatch[1])
        steps = steps[index] ? [steps[index]] : []
      }
    }
  }
  for (const step of steps) {
    const result = await runStep({ automation, step, now, runId, runNumber, database })
    done.push({ toolId: step.toolId, description: step.description, result })
  }
  return done
}

export async function executeAutomationStep({ automation, step, runId, runNumber, database }) {
  if (step.toolId === 'biz_chat_task') {
    const prompt = typeof step.input?.prompt === 'string' ? step.input.prompt.trim() : ''
    if (!prompt || prompt.length > 2000) throw new Error('The scheduled Biz task prompt is missing or too long.')
    const conversationId = typeof step.input.conversation_id === 'string'
      ? step.input.conversation_id
      : null
    const job = await submitChatJob({
      userId: automation.user_id,
      conversationId,
      projectId: automation.project_id || null,
      timezone: automation.timezone,
      requestId: `automation-${runId}`,
      automationRunId: runId,
      database,
      message: [
        `Scheduled automation "${automation.name}" is running its approved step.`,
        `User's scheduled request: ${prompt}`,
        'Use the connected read-only or approval-gated tools that are relevant. Any external side effect must create a normal approval and wait for the user to click Approve; never bypass approval.',
      ].join('\n'),
    })
    return { queued: true, jobId: job.id }
  }
  if (step.toolId === 'linkedin_series_draft') {
    const topic = typeof step.input?.topic === 'string' ? step.input.topic.trim() : ''
    const totalRuns = Number(step.input?.totalRuns)
    if (!topic || topic.length > 200 || !Number.isInteger(totalRuns) || totalRuns < 2 || totalRuns > 30) {
      throw new Error('The LinkedIn content series settings are invalid.')
    }
    const conversationId = typeof step.input.conversation_id === 'string'
      ? step.input.conversation_id
      : null
    const dailyAngles = [
      'a beginner-friendly first step and why it matters',
      'variables and data types, using a clear everyday analogy',
      'conditionals and loops, with a practical example',
      'functions and reusable code, with a small before-and-after',
      'lists and dictionaries, explaining when each is useful',
      'debugging and testing, including one common mistake',
      'a small project that combines the week’s lessons',
    ]
    const job = await submitChatJob({
      userId: automation.user_id,
      conversationId,
      projectId: automation.project_id || null,
      timezone: automation.timezone,
      requestId: `automation-${runId}`,
      automationRunId: runId,
      database,
      message: [
        `Automation: ${automation.name}`,
        `Day ${runNumber}/${totalRuns}.`,
        `Write a brand-new, publish-ready LinkedIn post about ${topic}; today's distinct angle is ${dailyAngles[(runNumber - 1) % dailyAngles.length]}.`,
        'Use a strong first-line hook, a specific useful lesson or story in the body, relevant hashtags, and a clear call to action. Do not echo the user’s request or these instructions.',
        'Do not repeat or quote these instructions. Do not copy previous series posts. Create only today’s post and leave it pending user approval before publishing.',
      ].join(' '),
    })
    return { queued: true, draftJobId: job.id, day: runNumber, totalRuns }
  }
  const tool = getTool(step.toolId)
  if (!tool) throw new Error(`Tool ${step.toolId} is not registered.`)
  if (tool.requiresApproval || tool.readOnly !== true) {
    throw new Error(`${step.toolId} is not a read-only automation step. Route it through Biz so it can request approval before acting.`)
  }
  if (!tool.validate(step.input || {})) throw new Error(`Automation step ${step.toolId} has invalid input.`)
  return tool.execute({ input: step.input || {}, userId: automation.user_id, database })
}

export function nextScheduledRun(schedule, timezone, now = new Date()) {
  if (!schedule || typeof schedule !== 'object') return null
  if (schedule.startAt) {
    const startAt = new Date(schedule.startAt)
    if (!Number.isFinite(startAt.getTime())) throw new Error('The automation start date is invalid.')
    if (startAt > now) return startAt.toISOString()
  }
  return nextLocalOccurrence(schedule, validTimezone(timezone), now).toISOString()
}

function nextLocalOccurrence(schedule, timezone, now) {
  const zone = validTimezone(timezone)
  const current = zonedParts(now, zone)
  const targetWeekday = schedule.kind === 'weekly' ? Number(schedule.weekday) : null
  const hour = Number(schedule.hour)
  const minute = Number(schedule.minute || 0)
  let day = new Date(Date.UTC(current.year, current.month - 1, current.day))
  for (let offset = 0; offset <= 14; offset += 1) {
    const candidateDay = new Date(day.getTime() + offset * 86400000)
    if (targetWeekday !== null && candidateDay.getUTCDay() !== targetWeekday) continue
    if (targetWeekday === null && offset < 0) continue
    const local = localTimeToUtc(candidateDay.getUTCFullYear(), candidateDay.getUTCMonth() + 1,
      candidateDay.getUTCDate(), hour, minute, zone)
    if (local > now) return local
  }
  throw new Error('Could not compute automation schedule.')
}

function zonedParts(date, timezone) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const value = Object.fromEntries(parts.filter((item) => item.type !== 'literal').map((item) => [item.type, item.value]))
  return { year: Number(value.year), month: Number(value.month), day: Number(value.day),
    hour: Number(value.hour), minute: Number(value.minute), second: Number(value.second) }
}

function localTimeToUtc(year, month, day, hour, minute, timezone) {
  let guess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0))
  for (let index = 0; index < 3; index += 1) {
    const parts = zonedParts(guess, timezone)
    const desired = Date.UTC(year, month - 1, day, hour, minute, 0)
    const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
    const delta = desired - actual
    if (!delta) break
    guess = new Date(guess.getTime() + delta)
  }
  return guess
}

function validTimezone(timezone) {
  if (typeof timezone !== 'string' || !timezone.trim() || timezone.length > 100) return null
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
    return timezone
  } catch {
    return null
  }
}

function extractAutomationPrompt(text, timeMatch) {
  const afterTime = text.slice(timeMatch.index + timeMatch[0].length)
    .replace(/^[\s,.:;-]+/, '')
    .trim()
  if (afterTime) return afterTime.slice(0, 2000)
  return text
    .replace(/^\s*(?:every day|daily|every monday|every week|weekly)\b/i, '')
    .replace(/\b(?:at\s*)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i, '')
    .replace(/^[\s,.:;-]+/, '')
    .trim()
    .slice(0, 2000)
}

function validateAutomation({ name, triggerType, schedule, timezone, steps, conditions }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 120) throw Object.assign(new Error('Automation name is invalid.'), { status: 400 })
  if (!['schedule', 'event'].includes(triggerType)) throw Object.assign(new Error('Automation trigger is invalid.'), { status: 400 })
  validTimezone(timezone)
  if (triggerType === 'schedule' &&
    (!schedule || !['daily', 'weekly'].includes(schedule.kind) ||
      !Number.isInteger(Number(schedule.hour)) || Number(schedule.hour) < 0 || Number(schedule.hour) > 23 ||
      !Number.isInteger(Number(schedule.minute || 0)) || Number(schedule.minute || 0) < 0 || Number(schedule.minute || 0) > 59)) {
    throw Object.assign(new Error('Automation schedule is invalid.'), { status: 400 })
  }
  if (schedule?.maxRuns !== undefined &&
    (!Number.isInteger(schedule.maxRuns) || schedule.maxRuns < 2 || schedule.maxRuns > 30)) {
    throw Object.assign(new Error('Automation run limit must be between 2 and 30.'), { status: 400 })
  }
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 20) throw Object.assign(new Error('Automation steps are invalid.'), { status: 400 })
  if (!Array.isArray(conditions) || conditions.length > 10) throw Object.assign(new Error('Automation conditions are invalid.'), { status: 400 })
}

export function registerAutomationTool() {
  return registerTool({
    id: 'automation_create',
    name: 'Create automation',
    connector: 'builtin',
    description: 'Create a scheduled or conditional automation only after the exact schedule and steps are approved.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        project_id: { type: 'string' },
        conversation_id: { type: 'string' },
        schedule: { type: 'object' },
        timezone: { type: 'string', minLength: 1, maxLength: 100 },
        steps: { type: 'array', minItems: 1, maxItems: 20 },
        conditions: { type: 'array', maxItems: 10 },
      },
      required: ['name', 'schedule', 'timezone', 'steps'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    retrySafe: false,
    timeoutMs: 30_000,
    validate: (input) => typeof input?.name === 'string' &&
      typeof input?.timezone === 'string' &&
      typeof input?.schedule === 'object' &&
      Array.isArray(input?.steps) &&
      input.steps.length > 0,
    describeAction: (input) => `Create automation:\n\n${input.name}\nSchedule: ${JSON.stringify(input.schedule)}\nTimezone: ${input.timezone}\nSteps:\n${input.steps.map((step, index) => `${index + 1}. ${step.description || step.toolId}`).join('\n')}${input.conditions?.length ? `\nConditions:\n${JSON.stringify(input.conditions, null, 2)}` : ''}`,
    execute: async ({ userId, input }) => {
      const automation = await createAutomation({
        userId,
        projectId: typeof input.project_id === 'string' ? input.project_id : null,
        name: input.name,
        triggerType: 'schedule',
        schedule: input.schedule,
        timezone: input.timezone,
        steps: typeof input.conversation_id === 'string'
          ? input.steps.map((step) => ({
              ...step,
              input: { ...(step.input || {}), conversation_id: input.conversation_id },
            }))
          : input.steps,
        conditions: input.conditions || [],
        status: 'active',
      })
      return { created: true, automationId: automation.id, status: automation.status, nextRunAt: automation.next_run_at }
    },
    verifyResult: (result) => result?.created === true &&
      typeof result.automationId === 'string' &&
      result.status === 'active',
  })
}

function parseLinkedInSeries(text, timezone, now) {
  if (!/\b(?:post|publish|draft|create|write)\b[\s\S]{0,100}\blinkedin\b/i.test(text) ||
    !/\bfor\s+(?:one|a|1|7)\s+week\b|\bfor\s+7\s+days?\b/i.test(text)) return null
  const zone = validTimezone(timezone)
  if (!zone) return null
  const topicMatch = /\babout\s+(.+?)(?:[,!.;]|$)/i.exec(text)
  const topic = topicMatch?.[1]
    ?.replace(/\s+for\s+(?:one|a|1|7)\s+week(?:\s+for\s+me)?\s*$/i, '')
    .replace(/\s+for\s+me\s*$/i, '')
    .trim()
    .slice(0, 200)
  if (!topic) return null
  const current = zonedParts(now, zone)
  const tomorrow = new Date(Date.UTC(current.year, current.month - 1, current.day + 1))
  const startAt = localTimeToUtc(
    tomorrow.getUTCFullYear(),
    tomorrow.getUTCMonth() + 1,
    tomorrow.getUTCDate(),
    10,
    0,
    zone,
  ).toISOString()
  const label = topic.length > 70 ? `${topic.slice(0, 67)}…` : topic
  return {
    name: `LinkedIn ${label} 1 Week`,
    triggerType: 'schedule',
    schedule: { kind: 'daily', hour: 10, minute: 0, startAt, maxRuns: 7 },
    timezone: zone,
    steps: [{
      toolId: 'linkedin_series_draft',
      input: { topic, totalRuns: 7 },
      description: `Generate and request approval for one original LinkedIn post about ${topic}.`,
    }],
    conditions: [],
    series: { topic, totalRuns: 7 },
  }
}
