import { createHash, randomUUID } from 'node:crypto'
import { audit } from '../observability/audit.js'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { createComputerAuthorization } from './authorization.js'

const SCREENSHOT_MAX_BYTES = 50 * 1024
const COMMAND_TIMEOUT_MS = 9_000
const ACTIVE_AGENT_MS = 20_000

export async function hasActiveComputerAgent({ userId, database = pool }) {
  const { rowCount } = await database.query(
    `SELECT 1 FROM computer_agent_sessions
     WHERE user_id = $1 AND last_seen_at > now() - ($2 * interval '1 millisecond')
     LIMIT 1`,
    [userId, ACTIVE_AGENT_MS],
  )
  return rowCount > 0
}

export async function createApprovedComputerCommand({
  userId,
  approvalId,
  toolExecutionId,
  toolId,
  input,
  screenshotBefore,
  database = pool,
}) {
  const screenshot = validatePngScreenshot(screenshotBefore)
  const screenshotHash = hash(screenshot)
  const { rows } = await database.query(
    `INSERT INTO computer_agent_commands
       (user_id, tool_execution_id, approval_id, tool_id, input, screenshot_before, screenshot_before_sha256)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (tool_execution_id) DO NOTHING
     RETURNING id`,
    [userId, toolExecutionId, approvalId, toolId, JSON.stringify(input), screenshot, screenshotHash],
  )
  if (rows[0]) {
    await audit({
      userId,
      event: 'computer.action.approved',
      resourceType: 'computer_agent_command',
      resourceId: rows[0].id,
      details: {
        approval_id: approvalId,
        tool_execution_id: toolExecutionId,
        tool_id: toolId,
        input: safeActionDetails(toolId, input),
        screenshot_before_sha256: screenshotHash,
      },
    }, database)
    return rows[0].id
  }
  const existing = await database.query(
    `SELECT id, screenshot_before_sha256
     FROM computer_agent_commands WHERE tool_execution_id = $1 AND user_id = $2`,
    [toolExecutionId, userId],
  )
  if (!existing.rows[0] || existing.rows[0].screenshot_before_sha256 !== screenshotHash) {
    throw Object.assign(new Error('This approved computer action already has a different screenshot or command.'), { status: 409 })
  }
  return existing.rows[0].id
}

export async function claimNextComputerCommand({
  userId,
  agentId,
  agentNonce,
  database = pool,
  secret = config.authSecret,
}) {
  if (typeof agentNonce !== 'string' || !/^[a-zA-Z0-9_-]{32,100}$/.test(agentNonce)) {
    throw Object.assign(new Error('The local computer agent session is invalid.'), { status: 400 })
  }
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `WITH session_seen AS (
         INSERT INTO computer_agent_sessions (user_id, agent_id, last_seen_at)
         VALUES ($1, $2, now())
         ON CONFLICT (user_id, agent_id) DO UPDATE SET last_seen_at = now()
         RETURNING user_id, agent_id
       )
       UPDATE computer_agent_pairings p SET last_seen_at = now()
       FROM session_seen s
       WHERE p.user_id = s.user_id AND p.agent_id = s.agent_id AND p.status = 'paired'`,
      [userId, agentId],
    )
    await client.query(
      `UPDATE computer_agent_commands
       SET status = 'failed',
           error = '{"message":"The local agent did not return a result before the command expired.","uncertain":true}'::jsonb,
           completed_at = now()
       WHERE user_id = $1 AND status IN ('pending', 'claimed') AND expires_at <= now()`,
      [userId],
    )
    await client.query(
      `UPDATE jobs j
       SET status = 'queued',
           progress = '{"stage":"queued","message":"The local computer agent timed out; Biz is recording the failure."}'::jsonb,
           lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
           completed_at = NULL, updated_at = now()
       WHERE j.user_id = $1 AND j.status = 'waiting_approval'
         AND EXISTS (
           SELECT 1 FROM computer_agent_commands c
           WHERE c.approval_id = j.approval_id AND c.user_id = j.user_id
             AND c.status = 'failed' AND c.error->>'uncertain' = 'true'
         )`,
      [userId],
    )
    const { rows } = await client.query(
      `WITH candidate AS (
         SELECT c.id
         FROM computer_agent_commands c
         WHERE c.user_id = $1 AND c.status = 'pending' AND c.expires_at > now()
           AND (
             c.approval_id IS NULL OR EXISTS (
               SELECT 1 FROM approval_requests a
               JOIN jobs j ON j.approval_id = a.id AND j.user_id = a.user_id
               WHERE a.id = c.approval_id AND a.user_id = c.user_id AND a.status = 'approved'
                 AND j.status = 'waiting_approval' AND j.cancel_requested_at IS NULL
             )
           )
         ORDER BY c.created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE computer_agent_commands c
       SET status = 'claimed', agent_id = $2, claimed_at = now()
       FROM candidate
       WHERE c.id = candidate.id
       RETURNING c.id, c.tool_id, c.input, c.screenshot_before,
                 c.approval_id, c.expires_at`,
      [userId, agentId],
    )
    await client.query('COMMIT')
    const command = rows[0]
    if (!command) return null
    const input = typeof command.input === 'string' ? parseJson(command.input) : command.input
    return {
      id: command.id,
      action: command.tool_id,
      input,
      approval_id: command.approval_id,
      screenshot_before: command.screenshot_before
        ? Buffer.from(command.screenshot_before).toString('base64')
        : null,
      authorization: createComputerAuthorization({
        userId,
        agentId,
        agentNonce,
        commandId: command.id,
        toolId: command.tool_id,
        input,
        approvalId: command.approval_id,
        expiresAt: command.expires_at,
      }, secret),
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function recordComputerCommandResult({
  userId,
  agentId,
  commandId,
  status,
  result = null,
  error = null,
  database = pool,
}) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const selected = await client.query(
      `SELECT id, tool_execution_id, approval_id, tool_id, screenshot_before_sha256, status
       FROM computer_agent_commands
       WHERE id = $1 AND user_id = $2 AND agent_id = $3
       FOR UPDATE`,
      [commandId, userId, agentId],
    )
    const command = selected.rows[0]
    if (!command || command.status !== 'claimed') {
      throw Object.assign(new Error('Computer command is not claimed by this local agent.'), { status: 409 })
    }
    let response = null
    let screenshotAfter = null
    let screenshotHash = null
    if (status === 'completed') {
      screenshotAfter = validatePngScreenshot(result?.screenshot)
      response = validateComputerResult(result)
      screenshotHash = hash(screenshotAfter)
      delete response.screenshot
    } else {
      const message = typeof error === 'string' && error.trim()
        ? error.trim().slice(0, 500)
        : 'The local computer action failed.'
      error = { message, uncertain: true }
    }
    const updated = await client.query(
      `UPDATE computer_agent_commands
       SET status = $2, result = $3::jsonb, error = $4::jsonb,
           screenshot_after = $5, screenshot_after_sha256 = $6, completed_at = now()
       WHERE id = $1 AND status = 'claimed'
       RETURNING approval_id, tool_execution_id, tool_id`,
      [
        commandId,
        status === 'completed' ? 'completed' : 'failed',
        response ? JSON.stringify(response) : null,
        error ? JSON.stringify(error) : null,
        screenshotAfter,
        screenshotHash,
      ],
    )
    if (!updated.rowCount) throw Object.assign(new Error('Computer command result was already recorded.'), { status: 409 })

    let job = null
    if (command.approval_id) {
      const resumed = await client.query(
        `UPDATE jobs
         SET status = 'queued', progress = $3::jsonb, lease_owner = NULL,
             lease_expires_at = NULL, heartbeat_at = NULL, completed_at = NULL, updated_at = now()
         WHERE user_id = $1 AND approval_id = $2 AND status = 'waiting_approval'
         RETURNING id`,
        [
          userId,
          command.approval_id,
          JSON.stringify(status === 'completed'
            ? { stage: 'queued', message: 'Local computer action completed; Biz is recording the result.' }
            : { stage: 'queued', message: 'Local computer action failed; Biz is recording the error.' }),
        ],
      )
      job = resumed.rows[0] || null
      await audit({
        userId,
        event: status === 'completed' ? 'computer.action.completed' : 'computer.action.failed',
        resourceType: 'computer_agent_command',
        resourceId: commandId,
        details: {
          approval_id: command.approval_id,
          tool_execution_id: command.tool_execution_id,
          tool_id: command.tool_id,
          screenshot_before_sha256: command.screenshot_before_sha256,
          screenshot_after_sha256: screenshotHash,
          error: status === 'completed' ? null : error,
          job_resumed: Boolean(job),
        },
      }, client)
    }
    await client.query('COMMIT')
    return { status, job_id: job?.id || null }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getOwnedComputerCommand({ userId, commandId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, tool_id, status, result, error, screenshot_before_sha256,
            screenshot_after_sha256, screenshot_after, created_at, completed_at
     FROM computer_agent_commands
     WHERE id = $1 AND user_id = $2`,
    [commandId, userId],
  )
  const command = rows[0]
  if (!command) return null
  const result = typeof command.result === 'string' ? parseJson(command.result) : command.result
  return {
    id: command.id,
    tool_id: command.tool_id,
    status: command.status,
    result: result || null,
    error: command.error || null,
    screenshot_before_sha256: command.screenshot_before_sha256,
    screenshot_after_sha256: command.screenshot_after_sha256,
    screenshot_after: command.screenshot_after
      ? {
          mimeType: screenshotMimeType(command.screenshot_after),
          data: Buffer.from(command.screenshot_after).toString('base64'),
        }
      : null,
    created_at: command.created_at,
    completed_at: command.completed_at,
  }
}

export async function expireComputerCommands({ database = pool } = {}) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const expired = await client.query(
      `WITH candidates AS (
         SELECT id, user_id, approval_id, tool_id
         FROM computer_agent_commands
         WHERE status IN ('pending', 'claimed') AND expires_at <= now()
         FOR UPDATE SKIP LOCKED
       )
       UPDATE computer_agent_commands c
       SET status = 'failed',
           error = '{"message":"The local computer agent did not return a result before the command expired.","uncertain":true}'::jsonb,
           completed_at = now()
       FROM candidates
       WHERE c.id = candidates.id
       RETURNING c.id, c.user_id, c.approval_id, c.tool_id,
                 c.screenshot_before_sha256`,
    )
    for (const command of expired.rows) {
      if (command.approval_id) {
        await client.query(
          `UPDATE jobs SET status = 'queued',
               progress = '{"stage":"queued","message":"The local computer agent timed out; Biz is recording the failure."}'::jsonb,
               lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
               completed_at = NULL, updated_at = now()
           WHERE user_id = $1 AND approval_id = $2 AND status = 'waiting_approval'`,
          [command.user_id, command.approval_id],
        )
      }
      await audit({
        userId: command.user_id,
        event: 'computer.action.expired',
        resourceType: 'computer_agent_command',
        resourceId: command.id,
        details: {
          approval_id: command.approval_id,
          tool_id: command.tool_id,
          screenshot_before_sha256: command.screenshot_before_sha256,
          outcome_uncertain: true,
        },
      }, client)
    }
    await client.query('COMMIT')
    return expired.rowCount
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function executeComputerTool({
  userId,
  toolId,
  input,
  executionId,
  database = pool,
  waitMs = COMMAND_TIMEOUT_MS,
}) {
  const existing = await database.query(
    `SELECT id, status, result, error, screenshot_after
     FROM computer_agent_commands
     WHERE user_id = $1 AND tool_execution_id = $2`,
    [userId, executionId],
  )
  let command = existing.rows[0]
  if (!command) {
    if (!await hasActiveComputerAgent({ userId, database })) {
      throw new Error('Computer Use needs local Biz agent running on your Windows PC - not available on server. Start npm run agent:computer and connect it in Settings.')
    }
    const inserted = await database.query(
      `INSERT INTO computer_agent_commands (user_id, tool_execution_id, tool_id, input, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, now() + interval '15 seconds')
       RETURNING id, status, result, error, screenshot_after`,
      [userId, executionId, toolId, JSON.stringify(input)],
    )
    command = inserted.rows[0]
  }
  const deadline = Date.now() + waitMs
  while (command.status === 'pending' || command.status === 'claimed') {
    if (Date.now() >= deadline) {
      await database.query(
        `UPDATE computer_agent_commands
         SET status = 'failed',
             error = $3::jsonb,
             completed_at = now()
         WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'claimed')`,
        [
          command.id,
          userId,
          JSON.stringify({
            message: 'The local computer agent did not respond in time. Check that it is running and connected in Settings.',
            uncertain: command.status === 'claimed',
          }),
        ],
      )
      throw Object.assign(
        new Error('The local computer agent did not respond in time. Next step: check that it is running and connected in Settings.'),
        { uncertain: command.status === 'claimed' },
      )
    }
    await delay(150)
    const refreshed = await database.query(
      `SELECT id, status, result, error, screenshot_after
       FROM computer_agent_commands WHERE id = $1 AND user_id = $2`,
      [command.id, userId],
    )
    command = refreshed.rows[0]
    if (!command) throw new Error('The local computer command was not found.')
  }
  if (command.status !== 'completed') {
    const detail = typeof command.error === 'string' ? parseJson(command.error) : command.error
    throw new Error(detail?.message || 'The local computer action failed.')
  }
  const result = typeof command.result === 'string' ? parseJson(command.result) : command.result
  return {
    ...result,
    screenshot: {
      mimeType: screenshotMimeType(command.screenshot_after),
      data: Buffer.from(command.screenshot_after).toString('base64'),
    },
  }
}

function validateComputerResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.success !== true ||
    !value.screen_size || !Number.isInteger(value.screen_size.width) ||
    !Number.isInteger(value.screen_size.height) || value.screen_size.width < 1 ||
    value.screen_size.height < 1 || value.screen_size.width > 10000 ||
    value.screen_size.height > 10000) {
    throw Object.assign(new Error('The local agent returned an invalid computer result.'), { status: 400 })
  }
  validatePngScreenshot(value.screenshot)
  const { screenshot, ...safeResult } = value
  return safeResult
}

export function validatePngScreenshot(value) {
  const base64 = typeof value === 'string'
    ? value
    : ['image/jpeg', 'image/png'].includes(value?.mimeType) ? value.data : ''
  if (typeof base64 !== 'string' || !base64 || base64.length > Math.ceil(SCREENSHOT_MAX_BYTES * 4 / 3) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    throw Object.assign(new Error('A valid JPEG or PNG screenshot under 50 KB is required before or after a computer action.'), { status: 400 })
  }
  const buffer = Buffer.from(base64, 'base64')
  const isPng = buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  const declaredMimeType = typeof value === 'string' ? null : value?.mimeType
  if (buffer.length > SCREENSHOT_MAX_BYTES || (!isPng && !isJpeg) ||
    (declaredMimeType === 'image/png' && !isPng) ||
    (declaredMimeType === 'image/jpeg' && !isJpeg)) {
    throw Object.assign(new Error('The screenshot must be a valid JPEG or PNG no larger than 50 KB.'), { status: 400 })
  }
  return buffer
}

function screenshotMimeType(value) {
  const buffer = Buffer.from(value)
  return buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg' : 'image/png'
}

function safeActionDetails(toolId, input) {
  if (toolId === 'computer_type') return { text_length: input.text?.length || 0, press_enter: input.press_enter === true }
  return input
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function parseJson(value) {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function newComputerAgentId() {
  return randomUUID()
}

export const COMPUTER_SCREENSHOT_MAX_BYTES = SCREENSHOT_MAX_BYTES
