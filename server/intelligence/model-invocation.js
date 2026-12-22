import { pool } from '../db/pool.js'
import { log } from '../observability/logger.js'

export async function invokeModel(provider, messages, {
  userId = null,
  requestId = null,
  database = pool,
  capability = 'text_generation',
  onPartial = null,
  // Hedged-lane loser: aborted because a sibling lane won, not
  // because this provider failed. Recording it as a failure would
  // poison provider health truth with a fake degradation.
  usageAbortSuppressed = false,
  ...options
} = {}) {
  const startedAt = Date.now()
  let result
  try {
    if (onPartial && typeof provider.stream === 'function' && !options.tools?.length && !options.jsonSchema) {
      let text = ''
      let lastSentAt = 0
      let lastSentLength = 0
      for await (const chunk of provider.stream({ messages, ...options })) {
        text += chunk
        const now = Date.now()
        if (now - lastSentAt >= 250 || text.length - lastSentLength >= 160) {
          lastSentAt = now; lastSentLength = text.length
          try { await onPartial(text) } catch {}
        }
      }
      if (text) { try { await onPartial(text) } catch {} }
      result = { text, toolCalls: [], usage: null, model: provider.model || null }
    } else {
      result = await provider.generate({ messages, ...options })
    }
  } catch (error) {
    if (!(usageAbortSuppressed && options.signal?.aborted)) {
      await recordUsageSafely({
        userId, requestId, providerId: provider.id, modelId: provider.model, capability,
        usage: null, latencyMs: Date.now() - startedAt, success: false,
        errorClass: error.code || error.name || 'Error', database,
      })
    }
    throw error
  }
  await recordUsageSafely({
    userId, requestId, providerId: provider.id, modelId: result?.model || provider.model, capability,
    usage: result?.usage, latencyMs: Date.now() - startedAt, success: true, database,
  })
  return result
}

async function recordUsageSafely(usageEvent) {
  // local-fallback is not a row in the providers table, so recording it
  // violates the ai_usage_events FK on every local reply. It also has no
  // model or token usage worth metering.
  if (usageEvent.providerId === 'local-fallback') return
  try {
    await recordUsage(usageEvent)
  } catch (error) {
    log('error', 'ai.usage.recording_failed', {
      requestId: usageEvent.requestId,
      providerId: usageEvent.providerId,
      error: { name: error.name || 'Error', message: error.message || 'Usage event could not be stored.' },
    })
  }
}

async function recordUsage({
  userId, requestId, providerId, modelId, capability, usage, latencyMs, success, errorClass = null, database,
}) {
  const inputTokens = usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.promptTokenCount ?? null
  const outputTokens = usage?.completion_tokens ?? usage?.output_tokens ?? usage?.candidatesTokenCount ?? null
  await database.query(
    `INSERT INTO ai_usage_events
       (user_id, request_id, provider_id, model_id, capability, input_tokens, output_tokens, latency_ms, success, error_class)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [userId, requestId, providerId, modelId || null, capability, inputTokens, outputTokens, latencyMs, success, errorClass],
  )
}
