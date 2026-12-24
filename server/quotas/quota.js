import { pool } from '../db/pool.js'
import { isSupremeAdminUser } from '../auth/account.js'

// Per-user / per-provider quota accounting with SOFT caps.
//
// Accounting source of truth is the existing ai_usage_events table
// (written by server/intelligence/model-invocation.js for every model
// call, success or failure). This module only reads it and decides.
//
// Soft-cap contract: exceeding a cap NEVER dead-ends the user. The
// decision is either `allow` (start now) or `queue` (accept the job,
// start it after retryAfterMs via jobs.not_before, tell the user
// honestly why and when). There is deliberately no `reject` decision:
// a capped user still gets their work done, just later, and partial
// progress already made is never thrown away.

export const DEFAULT_QUOTA_CONFIG = Object.freeze({
  windowMs: 60 * 60_000,
  userSoftLimit: 120,
  providerSoftLimit: 600,
  minQueueDelayMs: 30_000,
  maxQueueDelayMs: 15 * 60_000,
})

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

export function parseQuotaConfig(env = process.env) {
  return {
    windowMs: positiveInt(env.BIZ_QUOTA_WINDOW_MINUTES, 60) * 60_000,
    userSoftLimit: positiveInt(env.BIZ_QUOTA_USER_SOFT_PER_WINDOW, DEFAULT_QUOTA_CONFIG.userSoftLimit),
    providerSoftLimit: positiveInt(env.BIZ_QUOTA_PROVIDER_SOFT_PER_WINDOW, DEFAULT_QUOTA_CONFIG.providerSoftLimit),
    minQueueDelayMs: DEFAULT_QUOTA_CONFIG.minQueueDelayMs,
    maxQueueDelayMs: DEFAULT_QUOTA_CONFIG.maxQueueDelayMs,
  }
}

// Pure decision. `oldestInWindowAt` (ms epoch) is when the oldest
// counted event leaves the window, i.e. when capacity frees up.
export function evaluateQuota({
  userRequests = 0,
  providerRequests = 0,
  config = DEFAULT_QUOTA_CONFIG,
  now = Date.now(),
  oldestInWindowAt = null,
  bypass = false,
} = {}) {
  // Owner/admin work (including Hard Exam runs on the owner account)
  // is never queued behind the soft usage cap. Usage is still
  // counted and reported honestly; only the queueing is bypassed.
  if (bypass) {
    return {
      decision: 'allow',
      cappedBy: [],
      retryAfterMs: 0,
      startAt: null,
      bypass: true,
      usage: {
        userRequests,
        providerRequests,
        userSoftLimit: config.userSoftLimit,
        providerSoftLimit: config.providerSoftLimit,
        windowMs: config.windowMs,
      },
      message: null,
    }
  }
  const cappedBy = []
  if (userRequests >= config.userSoftLimit) cappedBy.push('user')
  if (providerRequests >= config.providerSoftLimit) cappedBy.push('provider')
  const usage = {
    userRequests,
    providerRequests,
    userSoftLimit: config.userSoftLimit,
    providerSoftLimit: config.providerSoftLimit,
    windowMs: config.windowMs,
  }
  if (!cappedBy.length) {
    return { decision: 'allow', cappedBy, retryAfterMs: 0, startAt: null, usage, message: null }
  }
  const resetAt = oldestInWindowAt ? oldestInWindowAt + config.windowMs : now + config.minQueueDelayMs
  const retryAfterMs = Math.min(
    config.maxQueueDelayMs,
    Math.max(config.minQueueDelayMs, resetAt - now),
  )
  const who = cappedBy.includes('user') && cappedBy.includes('provider')
    ? 'your usage and the shared provider lane are'
    : cappedBy.includes('user')
      ? 'your usage is'
      : 'the shared provider lane is'
  return {
    decision: 'queue',
    cappedBy,
    retryAfterMs,
    startAt: new Date(now + retryAfterMs).toISOString(),
    usage,
    message: `Biz accepted your task and queued it: ${who} at the soft limit for this window ` +
      `(${userRequests}/${config.userSoftLimit} of your requests). It will start in about ` +
      `${Math.max(1, Math.round(retryAfterMs / 60_000))} minute(s) — nothing was rejected or lost.`,
  }
}

// Reads the window counts. Provider lane = the named provider when one
// is known, otherwise the whole provider pool (chat submit happens
// before the fallback chain picks a lane, so pool-wide is the honest
// number there). Fail-open with `degraded: true`: a broken accounting
// read must not dead-end chat; the caller surfaces the flag.
export async function getQuotaDecision({
  userId,
  user = null,
  bypass = null,
  providerId = null,
  database = pool,
  env = process.env,
  now = Date.now(),
} = {}) {
  const ownerBypass = bypass ?? (user ? isSupremeAdminUser(user, env) : false)
  const config = parseQuotaConfig(env)
  const since = new Date(now - config.windowMs)
  try {
    const { rows } = await database.query(
      `SELECT
         COUNT(*) FILTER (WHERE user_id = $1)::int AS user_requests,
         COUNT(*) FILTER (WHERE $2::text IS NULL OR provider_id = $2)::int AS provider_requests,
         MIN(created_at) AS oldest_in_window,
         COALESCE(SUM(input_tokens) FILTER (WHERE user_id = $1), 0)::bigint AS user_input_tokens,
         COALESCE(SUM(output_tokens) FILTER (WHERE user_id = $1), 0)::bigint AS user_output_tokens
       FROM ai_usage_events
       WHERE created_at >= $3`,
      [userId, providerId, since],
    )
    const row = rows[0] || {}
    const decision = evaluateQuota({
      userRequests: Number(row.user_requests || 0),
      providerRequests: Number(row.provider_requests || 0),
      config,
      now,
      oldestInWindowAt: row.oldest_in_window ? new Date(row.oldest_in_window).getTime() : null,
      bypass: ownerBypass,
    })
    return {
      ...decision,
      degraded: false,
      userTokens: {
        input: Number(row.user_input_tokens || 0),
        output: Number(row.user_output_tokens || 0),
      },
    }
  } catch (error) {
    return {
      ...evaluateQuota({ config, now }),
      degraded: true,
      degradedReason: error?.code || error?.name || 'quota_read_failed',
      userTokens: { input: 0, output: 0 },
    }
  }
}

// Per-provider breakdown for the signed-in user's quota view.
export async function getProviderUsageSummary({
  userId,
  database = pool,
  env = process.env,
  now = Date.now(),
} = {}) {
  const config = parseQuotaConfig(env)
  const since = new Date(now - config.windowMs)
  const { rows } = await database.query(
    `SELECT provider_id,
            COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE user_id = $1)::int AS user_requests,
            COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
            COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
            COUNT(*) FILTER (WHERE success = false)::int AS failures
       FROM ai_usage_events
      WHERE created_at >= $2
      GROUP BY provider_id
      ORDER BY requests DESC`,
    [userId, since],
  )
  return {
    windowMs: config.windowMs,
    userSoftLimit: config.userSoftLimit,
    providerSoftLimit: config.providerSoftLimit,
    providers: rows.map((row) => ({
      providerId: row.provider_id,
      requests: Number(row.requests || 0),
      userRequests: Number(row.user_requests || 0),
      inputTokens: Number(row.input_tokens || 0),
      outputTokens: Number(row.output_tokens || 0),
      failures: Number(row.failures || 0),
    })),
  }
}
