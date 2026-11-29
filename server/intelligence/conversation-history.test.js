import test from 'node:test'
import assert from 'node:assert/strict'
import { formatRecentMessages, parseRecentMessagesRequest } from './conversation-history.js'

test('recent-message requests are bounded and rendered only from visible chat roles', () => {
  assert.equal(parseRecentMessagesRequest('Show me the most recent 10 messages'), 10)
  assert.equal(parseRecentMessagesRequest('List last 100 messages'), 20)
  assert.equal(parseRecentMessagesRequest('What did I ask Biz earlier?'), null)

  const reply = formatRecentMessages([
    { role: 'system', content: 'ObjectiveSpec: hidden system data' },
    { role: 'user', content: 'Help me plan the launch.' },
    { role: 'assistant', content: 'Let us define the audience.' },
  ], 'Most recent 10 messages', 10)
  assert.match(reply, /You: Help me plan the launch\./)
  assert.match(reply, /Biz: Let us define the audience\./)
  assert.doesNotMatch(reply, /ObjectiveSpec|hidden system data/)
})
