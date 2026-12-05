const toolJobRequestPattern = /\b(?:create|make|generate|build|send|post|publish|delete|deploy|open|browse|visit|check|search|find|read|summari[sz]e|analy[sz]e|upload|download|update|edit|run|schedule|book|buy|order|transcribe|translate|convert)\b/i

export function hasChatSubmissionContent(body = {}) {
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  const attachments = Array.isArray(body.attachments) ? body.attachments : []
  return Boolean(message || attachments.some((file) => file && typeof file.name === 'string' && typeof file.url === 'string'))
}

export function isToolJobRequest(message) {
  return typeof message === 'string' && toolJobRequestPattern.test(message)
}

export function createChatSubmissionRateLimiter({ chatRateLimit, toolJobRateLimit }) {
  if (typeof chatRateLimit !== 'function' || typeof toolJobRateLimit !== 'function') {
    throw new TypeError('Chat and tool job rate limiters are required.')
  }
  return function chatSubmissionRateLimit(req, res, next) {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
    if (!hasChatSubmissionContent(req.body)) return next()
    return (isToolJobRequest(message) ? toolJobRateLimit : chatRateLimit)(req, res, next)
  }
}
