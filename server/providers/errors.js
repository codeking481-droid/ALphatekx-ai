export class ProviderError extends Error {
  constructor(message, {
    provider,
    status = 502,
    upstreamStatus,
    retryAfter,
    retryable = false,
    code = 'provider_error',
    cause,
  } = {}) {
    super(message, { cause })
    this.name = 'ProviderError'
    this.provider = provider
    this.status = status
    this.upstreamStatus = upstreamStatus
    this.retryAfter = retryAfter
    this.retryable = retryable
    this.code = code
  }
}

export function classifyUpstreamStatus(status) {
  if (status === 429) return { code: 'rate_limited', category: 'quota', retryable: true, retryWithShorterContext: false }
  if (status === 413) return { code: 'payload_too_large', category: 'request_size', retryable: true, retryWithShorterContext: true }
  if (status === 403 || status === 401) return { code: 'access_denied', category: 'auth', retryable: false, retryWithShorterContext: false }
  if (status === 402) return { code: 'quota_exhausted', category: 'quota', retryable: false, retryWithShorterContext: false }
  if (status >= 500) return { code: 'upstream_unavailable', category: 'upstream', retryable: true, retryWithShorterContext: false }
  return { code: 'upstream_rejected', category: 'request', retryable: false, retryWithShorterContext: false }
}

export function providerError(provider, response, detail = '') {
  const classification = classifyUpstreamStatus(response.status)
  const error = new ProviderError(
    `${provider} returned HTTP ${response.status}${detail ? `: ${detail}` : response.status === 429 ? ' (rate limited).' : '.'}`,
    {
      provider,
      status: classification.retryable ? 503 : 502,
      upstreamStatus: response.status,
      retryAfter: response.headers.get('retry-after'),
      retryable: classification.retryable,
      code: classification.code,
    },
  )
  error.category = classification.category
  error.retryWithShorterContext = classification.retryWithShorterContext
  return error
}

export async function fetchProvider(provider, input, options) {
  try {
    return await fetch(input, options)
  } catch (cause) {
    if (options.signal?.aborted && options.signal.reason?.name === 'AbortError') {
      throw options.signal.reason
    }
    const timedOut = cause?.name === 'TimeoutError' || cause?.name === 'AbortError'
    throw new ProviderError(
      timedOut ? 'The AI provider request timed out.' : 'The AI provider could not be reached.',
      {
        provider,
        status: 503,
        retryable: true,
        code: timedOut ? 'timeout' : 'network_error',
        cause,
      },
    )
  }
}

export function providerRequestSignal(signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeoutSignal
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal])
  const combined = new AbortController()
  const forward = (source) => {
    if (source.aborted) combined.abort(source.reason)
    else source.addEventListener('abort', () => combined.abort(source.reason), { once: true })
  }
  forward(signal)
  forward(timeoutSignal)
  return combined.signal
}
