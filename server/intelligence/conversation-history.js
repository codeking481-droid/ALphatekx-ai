export function parseRecentMessagesRequest(message) {
  const text = String(message || '')
  const counted = /\b(?:most\s+recent|recent|last)\s+(\d+)\s+(?:chat\s+)?messages?\b/i.exec(text)
  if (counted) return Math.min(Math.max(Number(counted[1]), 1), 20)
  if (/\b(?:show|list|display|read)\b.*\b(?:recent|latest)\s+(?:chat\s+)?messages?\b/i.test(text)) return 10
  return null
}

export function formatRecentMessages(messages, currentMessage, count) {
  const visible = [
    ...(Array.isArray(messages) ? messages : []),
    { role: 'user', content: currentMessage },
  ].filter((message) =>
    ['user', 'assistant'].includes(message.role) && typeof message.content === 'string')
  const recent = visible.slice(-count)
  if (!recent.length) return 'There are no earlier chat messages in this conversation.'
  return `Here are the ${recent.length} most recent chat messages:\n\n${recent.map(({ role, content }) =>
    `${role === 'user' ? 'You' : 'Biz'}: ${content.trim()}`).join('\n\n')}`
}
