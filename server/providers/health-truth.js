// Provider health truth.
//
// "Configured" (a key exists) is not "available", and neither proves
// quota remains. The API and worker are separate processes, so an
// in-memory circuit in one cannot speak for the other. The shared
// truth is ai_usage_events: every model invocation in either process
// records success/failure + error class there. Health therefore
// reports observed state per lane and keeps quota remaining
// explicitly unknown unless a provider itself reports it (none of
// the current lanes do).

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function timeMs(value) {
  if (!value) return null
  const ms = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}
function iso(value) {
  const ms = timeMs(value)
  return ms === null ? null : new Date(ms).toISOString()
}

export function providerQuotaTruth(provider, observed = null, circuit = null, now = Date.now()) {
  const configured = provider?.configured === true
  const lane = provider?.lane || {}
  const lastSuccessMs = timeMs(observed?.lastSuccessAt)
  const lastFailureMs = timeMs(observed?.lastFailureAt)
  const lastErrorClass = observed?.lastErrorClass || null
  const circuitOpen = circuit?.circuitOpen === true
  const keysCooling = Number(provider?.coolingDownKeysCount || 0)
  const keysHealthy = Number(provider?.healthyKeysCount || 0)

  let state
  let quotaState
  if (!configured) {
    state = 'not_configured'
    quotaState = 'not_configured'
  } else if (circuitOpen || (keysCooling > 0 && keysHealthy === 0)) {
    state = 'cooling_down'
    quotaState = lastErrorClass === 'quota_exhausted' ? 'quota_exhausted_observed' : 'rate_limited_observed'
  } else if (lastFailureMs !== null && (lastSuccessMs === null || lastFailureMs > lastSuccessMs)) {
    const age = now - lastFailureMs
    if (lastErrorClass === 'quota_exhausted' && age < DAY) {
      state = 'quota_exhausted'
      quotaState = 'quota_exhausted_observed'
    } else if (lastErrorClass === 'rate_limited' && age < 5 * MINUTE) {
      state = 'cooling_down'
      quotaState = 'rate_limited_observed'
    } else if (lastErrorClass === 'access_denied' && age < DAY) {
      state = 'access_denied'
      quotaState = 'unknown'
    } else if (age < 15 * MINUTE) {
      state = 'degraded'
      quotaState = 'unknown'
    } else {
      // Latest observed outcome was a failure, even if an older
      // success exists: never claim observed_working.
      state = 'configured_unverified'
      quotaState = 'unknown'
    }
  } else if (lastSuccessMs !== null && now - lastSuccessMs < DAY) {
    state = 'observed_working'
    quotaState = 'unknown'
  } else {
    state = 'configured_unverified'
    quotaState = 'unknown'
  }

  const available = configured && !circuitOpen &&
    !['quota_exhausted', 'access_denied', 'cooling_down'].includes(state)
  return {
    state,
    quotaState,
    // Remaining quota is never invented: internal daily budgets are
    // planning estimates and the same key may be spent elsewhere.
    quotaRemaining: 'unknown',
    configuredDailyRequestBudget: Number.isFinite(lane.dailyRequestBudget) ? lane.dailyRequestBudget : null,
    budgetSource: Number.isFinite(lane.dailyRequestBudget) ? 'internal_estimate_not_provider_confirmed' : null,
    available,
    availableMeaning: state === 'observed_working'
      ? 'last observed invocation succeeded; quota remaining unknown'
      : 'configured and not observed blocked; quota remaining unknown',
    lastSuccessAt: iso(observed?.lastSuccessAt),
    lastFailureAt: iso(observed?.lastFailureAt),
    lastErrorClass,
    successesLastHour: Number(observed?.successesLastHour || 0),
    failuresLastHour: Number(observed?.failuresLastHour || 0),
    observedRequestsToday: Number(observed?.requestsToday || 0),
    cooldownRemainingMs: circuitOpen ? Number(circuit?.cooldownRemainingMs || 0) : 0,
  }
}

export async function loadProviderObservedHealth(database) {
  if (!database?.query) return new Map()
  try {
    const { rows } = await database.query(`
      SELECT provider_id,
        MAX(created_at) FILTER (WHERE success) AS last_success_at,
        MAX(created_at) FILTER (WHERE NOT success) AS last_failure_at,
        (ARRAY_AGG(error_class ORDER BY created_at DESC) FILTER (WHERE NOT success))[1] AS last_error_class,
        COUNT(*) FILTER (WHERE success AND created_at >= now() - interval '1 hour')::int AS successes_last_hour,
        COUNT(*) FILTER (WHERE NOT success AND created_at >= now() - interval '1 hour')::int AS failures_last_hour,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS requests_today
      FROM ai_usage_events
      WHERE provider_id IS NOT NULL AND created_at >= now() - interval '2 days'
      GROUP BY provider_id`)
    return new Map(rows.map((row) => [row.provider_id, {
      lastSuccessAt: row.last_success_at,
      lastFailureAt: row.last_failure_at,
      lastErrorClass: row.last_error_class,
      successesLastHour: row.successes_last_hour,
      failuresLastHour: row.failures_last_hour,
      requestsToday: row.requests_today,
    }]))
  } catch {
    // Health must not die because the usage read failed; observed
    // state then honestly reads configured_unverified.
    return new Map()
  }
}

export function enrichProvidersWithHealthTruth(providers, observedById, circuits = [], now = Date.now()) {
  const circuitById = new Map((circuits || []).map((item) => [item.provider, item]))
  return (providers || []).map((provider) => {
    const truth = providerQuotaTruth(
      provider,
      observedById?.get?.(provider.id) || null,
      circuitById.get(provider.id) || null,
      now,
    )
    return { ...provider, available: truth.available, health: truth }
  })
}
