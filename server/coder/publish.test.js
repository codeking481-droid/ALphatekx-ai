import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

process.env.BETTER_AUTH_SECRET ||= 'coder-publish-tests-only-secret'
const { encryptCredential } = await import('../integrations/credential-vault.js')
const { getWorkspaceProjectPath } = await import('./projects.js')
const { deployProjectToCloudflare, pushProjectToGithub } = await import('./publish.js')
const USER_ID = 'coder-publish-test'

function credentialDatabase(credentials) {
  return {
    async query(_sql, [, providerId]) {
      const value = credentials[providerId]
      if (!value) return { rows: [] }
      const encrypted = encryptCredential(JSON.stringify(value))
      return {
        rows: [{
          encrypted_credentials: encrypted.value,
          credential_key_version: encrypted.version,
        }],
      }
    },
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('GitHub publisher creates a private repository and verifies its commit result', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-github-'))
  try {
    const { createWorkspaceProject } = await import('./projects.js')
    await createWorkspaceProject({
      userId: USER_ID,
      projectName: 'skin-snap',
      workspaceDir,
      files: [{ path: 'index.html', content: '<h1>SkinSnap</h1>' }],
    })
    const calls = []
    const fetchImpl = async (url, options = {}) => {
      const parsed = new URL(url)
      calls.push({ method: options.method || 'GET', path: parsed.pathname, body: options.body && JSON.parse(options.body) })
      if (options.method === 'POST' && parsed.pathname === '/user/repos') {
        return jsonResponse({ name: 'skin-snap', owner: { login: 'test-owner' }, default_branch: 'main' })
      }
      if (parsed.pathname.endsWith('/git/ref/heads/main')) {
        return jsonResponse({ object: { sha: 'a'.repeat(40) } })
      }
      if (parsed.pathname.endsWith(`/git/commits/${'a'.repeat(40)}`)) {
        return jsonResponse({ sha: 'a'.repeat(40), tree: { sha: 'b'.repeat(40) } })
      }
      if (parsed.pathname.endsWith('/git/blobs')) return jsonResponse({ sha: 'c'.repeat(40) })
      if (parsed.pathname.endsWith('/git/trees')) return jsonResponse({ sha: 'd'.repeat(40) })
      if (parsed.pathname.endsWith('/git/commits')) return jsonResponse({ sha: 'e'.repeat(40) })
      if (options.method === 'PATCH') return jsonResponse({ object: { sha: 'e'.repeat(40) } })
      return jsonResponse({ message: 'Unexpected GitHub request.' }, 500)
    }

    const progress = []
    const result = await pushProjectToGithub({
      userId: USER_ID,
      projectName: 'skin-snap',
      workspaceDir,
      database: credentialDatabase({ github: { token: 'github-test-token-1234567890' } }),
      fetchImpl,
      onProgress: async (item) => progress.push(item),
    })
    assert.equal(result.status, 'pushed')
    assert.equal(result.repository, 'test-owner/skin-snap')
    assert.equal(result.commit, 'e'.repeat(40))
    assert.equal(result.created_repository, true)
    assert.equal(calls.find((call) => call.path === '/user/repos').body.private, true)
    assert.ok(progress.some((item) => /Pushed commit/.test(item.message)))
  } finally {
    await rm(workspaceDir, { recursive: true, force: true })
  }
})

test('Cloudflare publisher deploys only verified dist output in a credential-scoped container', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-cloudflare-'))
  try {
    const { createWorkspaceProject } = await import('./projects.js')
    await createWorkspaceProject({
      userId: USER_ID,
      projectName: 'skin-snap',
      workspaceDir,
      files: [{ path: 'index.html', content: '<h1>SkinSnap</h1>' }],
    })
    const project = await getWorkspaceProjectPath({ userId: USER_ID, projectName: 'skin-snap', workspaceDir })
    await mkdir(path.join(project.path, 'dist'))
    await writeFile(path.join(project.path, 'dist', 'index.html'), '<h1>Built site</h1>')
    const apiCalls = []
    const fetchImpl = async (url, options = {}) => {
      apiCalls.push({ method: options.method || 'GET', url })
      if ((options.method || 'GET') === 'GET') return jsonResponse({ success: false }, 404)
      return jsonResponse({ success: true, result: { name: 'skin-snap' } })
    }
    const progress = []
    const result = await deployProjectToCloudflare({
      userId: USER_ID,
      projectName: 'skin-snap',
      workspaceDir,
      database: credentialDatabase({
        cloudflare: { token: 'cloudflare-test-token-1234567890', account_id: 'a'.repeat(32) },
      }),
      fetchImpl,
      findRuntime: async () => 'docker',
      runCommand: async (_runtime, args, options) => {
        assert.ok(args.some((argument) => argument.includes('target=/site,readonly')))
        assert.ok(args.includes('--network=bridge'))
        assert.equal(options.environment.CLOUDFLARE_API_TOKEN, 'cloudflare-test-token-1234567890')
        assert.ok(!args.some((argument) => argument.includes('cloudflare-test-token')))
        return { output: 'Deployment complete: https://abc.skin-snap.pages.dev' }
      },
      onProgress: async (item) => progress.push(item),
    })

    assert.equal(result.status, 'deployed')
    assert.equal(result.url, 'https://abc.skin-snap.pages.dev')
    assert.equal(apiCalls[1].method, 'POST')
    assert.ok(progress.some((item) => /confirmed deployment/.test(item.message)))
  } finally {
    await rm(workspaceDir, { recursive: true, force: true })
  }
})

test('GitHub publishing reports a missing connection instead of a fake result', async () => {
  await assert.rejects(() => pushProjectToGithub({
    userId: USER_ID,
    projectName: 'skin-snap',
    database: credentialDatabase({}),
  }), /GitHub not connected/)
})
