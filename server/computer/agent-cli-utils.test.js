import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cannotReachBizApiMessage,
  DEFAULT_BIZ_API_URL,
  HEADLESS_AGENT_ERROR,
  isSupportedDesktop,
  parseAgentCliArgs,
  resolveBizApiUrl,
} from './agent-cli-utils.js'

test('computer agent CLI detects API URL from flags and supported environment variables', () => {
  assert.deepEqual(parseAgentCliArgs(['--code', '012345', '--api-url', 'https://biz.example']), {
    code: '012345',
    apiUrl: 'https://biz.example',
  })
  assert.equal(resolveBizApiUrl({ env: { BIZ_API_URL: 'https://api.example/api/' } }), 'https://api.example')
  assert.equal(resolveBizApiUrl({ env: { VITE_API_URL: 'http://localhost:3001' } }), 'http://localhost:3001')
  assert.equal(resolveBizApiUrl({ env: {} }), DEFAULT_BIZ_API_URL)
  assert.throws(() => parseAgentCliArgs(['--code', '123']), /six digits/)
})

test('computer agent CLI explains unreachable APIs and refuses headless Linux hosts', () => {
  assert.match(cannotReachBizApiMessage('https://api.example', new Error('fetch failed')),
    /^Cannot reach Biz API at https:\/\/api\.example\. Check internet \/ API URL\./)
  assert.equal(isSupportedDesktop('linux', {}), false)
  assert.equal(isSupportedDesktop('darwin', { SSH_CONNECTION: 'host' }), false)
  assert.equal(isSupportedDesktop('darwin', {}), true)
  assert.equal(isSupportedDesktop('win32', {}), true)
  assert.match(HEADLESS_AGENT_ERROR, /Do NOT run on Oracle server - run on your laptop/)
})
