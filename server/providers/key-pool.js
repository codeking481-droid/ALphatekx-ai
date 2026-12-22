import { log } from '../observability/logger.js'
import { ProviderError } from './errors.js'

export const PROVIDER_KEY_COOLDOWN_MS = 60 * 1000

const COOLDOWN_STATUSES = new Set([400, 401, 402, 403, 429, 500])
// A 401/402 key is dead (revoked / no credit), not strained: park it
// far longer so one bad key in the pool cannot keep poisoning calls
// (groq-key-8 401 with cooldown 0 killed a draft batch, 2026-12-15).
const DEAD_KEY_COOLDOWN_MS = 15 * 60 * 1000

export function parseProviderApiKeys(env, listName, singleName) {
  const listed = typeof env[listName] === 'string'
    ? env[listName].split(',').map((key) => key.trim()).filter(Boolean)
    : []
  const keys = [...new Set(listed)]
  if (keys.length) return keys
  const single = typeof env[singleName] === 'string' ? env[singleName].trim() : ''
  return single ? [single] : []
}

export function createProviderKeyPool({
  id,
  name,
  keys = [],
  createProvider,
  cooldownMs = PROVIDER_KEY_COOLDOWN_MS,
  now = Date.now,
  logger = log,
}) {
  const normalizedKeys = [...new Set(keys
    .filter((key) => typeof key === 'string')
    .map((key) => key.trim())
    .filter(Boolean))]
  const initialProvider = createProvider(normalizedKeys[0] || '')
  const entries = normalizedKeys.map((key, index) => ({
    key,
    label: `${id}-key-${index + 1}`,
    provider: index === 0 ? initialProvider : createProvider(key),
    cooldownUntil: 0,
    lastError: null,
  }))
  let nextIndex = 0
  let lastError = null

  const pool = {
    id,
    name,
    model: initialProvider.model,
    models: initialProvider.models,
    lane: initialProvider.lane || null,
    capabilities: initialProvider.capabilities,
    capabilityOverrides: initialProvider.capabilityOverrides || null,
    async generateVision(request) {
      return invoke('generateVision', [request], request?.signal)
    },
    get isAvailable() {
      return entries.some((entry) => entry.cooldownUntil <= now())
    },
    get isConfigured() {
      return entries.length > 0
    },
    get keysCount() {
      return entries.length
    },
    get healthyKeysCount() {
      return entries.filter((entry) => entry.cooldownUntil <= now()).length
    },
    get coolingDownKeysCount() {
      return entries.filter((entry) => entry.cooldownUntil > now()).length
    },
    get lastError() {
      return lastError ? { ...lastError } : null
    },
    async generate(request) {
      return invoke('generate', [request], request?.signal)
    },
    async *stream(request) {
      yield* streamWithPool(request)
    },
    async discoverModels() {
      if (!entries.length) return []
      return invoke('discoverModels', [])
    },
  }

  function recordError(entry, error) {
    const status = getStatus(error)
    const code = getErrorCode(error)
    const effectiveCooldownMs = [401, 402, 403].includes(status) ? DEAD_KEY_COOLDOWN_MS : cooldownMs
    if (COOLDOWN_STATUSES.has(status)) entry.cooldownUntil = now() + effectiveCooldownMs
    const state = {
      key: entry.label,
      code,
      upstreamStatus: status,
      occurredAt: new Date(now()).toISOString(),
    }
    entry.lastError = state
    lastError = state
    logger('warn', 'ai.provider.key_failed', {
      provider: id,
      key: entry.label,
      code,
      upstreamStatus: status,
      cooldownMs: COOLDOWN_STATUSES.has(status) ? effectiveCooldownMs : 0,
    })
    return status
  }

  function clearRecoveredError(entry) {
    entry.lastError = null
    if (lastError?.key === entry.label) lastError = null
  }

  function getNextEntry(attempted) {
    for (let offset = 0; offset < entries.length; offset += 1) {
      const index = (nextIndex + offset) % entries.length
      const entry = entries[index]
      if (!attempted.has(index) && entry.cooldownUntil <= now()) {
        return { entry, index }
      }
    }
    return null
  }

  function createUnavailableError(failures = []) {
    if (!entries.length) {
      return new ProviderError(`${name} is not configured.`, {
        provider: id,
        status: 503,
        retryable: false,
        code: 'not_configured',
      })
    }

    const statusSet = new Set(failures.map(({ status }) => status))
    const allRateLimited = entries.every((entry) =>
      entry.cooldownUntil > now() && entry.lastError?.upstreamStatus === 429)
    const commonStatus = statusSet.size === 1
      ? [...statusSet][0]
      : allRateLimited ? 429 : null
    const firstFailure = failures.find((failure) => failure.detail || failure.code !== 'provider_error')
    const error = new ProviderError(
      firstFailure?.detail ||
        (allRateLimited
          ? `All ${name} API keys are currently rate limited.`
          : `${name} API keys are temporarily unavailable.`),
      {
        provider: id,
        status: commonStatus === 429 || commonStatus === 500 ? 503 : 502,
        upstreamStatus: commonStatus || undefined,
        retryable: false,
        code: allRateLimited ? 'rate_limited' : (firstFailure?.code || 'key_pool_unavailable'),
      },
    )
    error.detail = firstFailure?.detail || null
    return error
  }

  async function invoke(method, args, signal = null) {
    if (!entries.length) throw createUnavailableError()
    const attempted = new Set()
    const failures = []
    while (attempted.size < entries.length) {
      const candidate = getNextEntry(attempted)
      if (!candidate) break
      attempted.add(candidate.index)
      nextIndex = (candidate.index + 1) % entries.length
      try {
        const result = await candidate.entry.provider[method](...args)
        clearRecoveredError(candidate.entry)
        return result
      } catch (error) {
        if (signal?.aborted) throw signal.reason || error
        const status = recordError(candidate.entry, error)
        if (!COOLDOWN_STATUSES.has(status)) throw sanitizeProviderError(error, id, name, status)
        failures.push({ status, code: getErrorCode(error), detail: safeDetail(error) })
        const nextCandidate = getNextEntry(attempted)
        if (nextCandidate) logger('info', 'ai.provider.key_rotation', {
          provider: id,
          failedKey: candidate.entry.label,
          upstreamStatus: status,
          nextKey: nextCandidate.entry.label,
        })
      }
    }
    throw createUnavailableError(failures)
  }

  async function* streamWithPool(request) {
    if (!entries.length) throw createUnavailableError()
    const attempted = new Set()
    const failures = []
    while (attempted.size < entries.length) {
      const candidate = getNextEntry(attempted)
      if (!candidate) break
      attempted.add(candidate.index)
      nextIndex = (candidate.index + 1) % entries.length
      const iterator = candidate.entry.provider.stream(request)[Symbol.asyncIterator]()
      let yielded = false
      try {
        while (true) {
          const item = await iterator.next()
          if (item.done) {
            clearRecoveredError(candidate.entry)
            return
          }
          yielded = true
          yield item.value
        }
      } catch (error) {
        if (request?.signal?.aborted) throw request.signal.reason || error
        const status = recordError(candidate.entry, error)
        if (yielded || !COOLDOWN_STATUSES.has(status)) {
          throw sanitizeProviderError(error, id, name, status)
        }
        failures.push({ status, code: getErrorCode(error), detail: safeDetail(error) })
      } finally {
        if (typeof iterator.return === 'function') await iterator.return()
      }
    }
    throw createUnavailableError(failures)
  }

  return pool
}

function getStatus(error) {
  const status = error?.upstreamStatus ?? error?.status
  return Number.isInteger(status) ? status : null
}

function getErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : 'provider_error'
  return /^[a-z0-9_-]{1,60}$/i.test(code) ? code : 'provider_error'
}

function sanitizeProviderError(error, provider, name, status) {
  const code = getErrorCode(error)
  return new ProviderError(
    status ? `${name} returned HTTP ${status}.` : `${name} request failed (${code}).`,
    {
      provider,
      status: Number.isInteger(error?.status) ? error.status : 502,
      upstreamStatus: status || undefined,
      retryable: error?.retryable === true,
      code,
    },
  )
}

function safeDetail(error) {
  const detail = typeof error?.detail === 'string' ? error.detail : ''
  if (!detail) return null
  return detail
    .replace(/AIza[0-9A-Za-z_-]+/gi, '[REDACTED]')
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/gi, '[REDACTED]')
    .replace(/gsk_[A-Za-z0-9_-]+/gi, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 500)
}
