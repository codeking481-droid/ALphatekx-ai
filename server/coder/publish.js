import { getIntegrationCredentials } from '../integrations/service.js'
import { collectProjectFiles, getWorkspaceProjectPath } from './projects.js'
import { findContainerRuntime, runContainerCommand } from './container-runner.js'

const GITHUB_API = 'https://api.github.com'
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
const WRANGLER_VERSION = '4.35.0'

export async function pushProjectToGithub({
  userId,
  projectName,
  repository = null,
  database,
  workspaceDir,
  fetchImpl = fetch,
  onProgress = async () => {},
} = {}) {
  const credentials = await getIntegrationCredentials({ userId, providerId: 'github', database })
  if (!credentials?.token) throw new Error('GitHub not connected. Add a token in Settings > Coder connections first.')
  const files = await collectProjectFiles({ userId, projectName, workspaceDir })
  let repo = normalizeRepository(repository)
  let created = false
  await onProgress({ stage: 'coder_github', message: 'Preparing the GitHub repository.' })
  if (!repo) {
    const data = await githubRequest({
      token: credentials.token,
      method: 'POST',
      path: '/user/repos',
      body: { name: files.name, private: true, auto_init: true, description: `Created by Biz for ${files.name}` },
      fetchImpl,
    })
    repo = { owner: data.owner.login, name: data.name, defaultBranch: data.default_branch }
    created = true
  } else {
    const data = await githubRequest({
      token: credentials.token,
      method: 'GET',
      path: `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
      fetchImpl,
    })
    repo.defaultBranch = data.default_branch
  }
  const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
  await onProgress({
    stage: 'coder_github',
    message: `Uploading source files to ${repo.owner}/${repo.name}.`,
    steps: [`${created ? 'Created private repository' : 'Verified repository'} ${repo.owner}/${repo.name}`],
  })
  const branch = repo.defaultBranch || 'main'
  const ref = await githubRequest({
    token: credentials.token,
    method: 'GET',
    path: `${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`,
    fetchImpl,
  })
  const baseCommit = await githubRequest({
    token: credentials.token,
    method: 'GET',
    path: `${repoPath}/git/commits/${encodeURIComponent(ref.object.sha)}`,
    fetchImpl,
  })
  const blobs = []
  for (const file of files.files) {
    const blob = await githubRequest({
      token: credentials.token,
      method: 'POST',
      path: `${repoPath}/git/blobs`,
      body: { content: file.content.toString('base64'), encoding: 'base64' },
      fetchImpl,
    })
    blobs.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha })
  }
  const tree = await githubRequest({
    token: credentials.token,
    method: 'POST',
    path: `${repoPath}/git/trees`,
    body: { base_tree: baseCommit.tree.sha, tree: blobs },
    fetchImpl,
  })
  await onProgress({
    stage: 'coder_github',
    message: `Created a commit with ${blobs.length} project files.`,
    steps: [`Uploaded ${blobs.length} source files`, `Committing to ${branch}`],
  })
  const commit = await githubRequest({
    token: credentials.token,
    method: 'POST',
    path: `${repoPath}/git/commits`,
    body: {
      message: `Build ${files.name} with Biz`,
      tree: tree.sha,
      parents: [baseCommit.sha],
    },
    fetchImpl,
  })
  await githubRequest({
    token: credentials.token,
    method: 'PATCH',
    path: `${repoPath}/git/refs/heads/${encodeURIComponent(branch)}`,
    body: { sha: commit.sha, force: false },
    fetchImpl,
  })
  const result = {
    status: 'pushed',
    repository: `${repo.owner}/${repo.name}`,
    branch,
    commit: commit.sha,
    url: `https://github.com/${repo.owner}/${repo.name}/commit/${commit.sha}`,
    created_repository: created,
    file_count: files.files.length,
  }
  await onProgress({
    stage: 'coder_github',
    message: `Pushed commit ${commit.sha.slice(0, 7)} to GitHub.`,
    steps: [`Committed ${blobs.length} files`, `Pushed ${branch}`, result.url],
  })
  return result
}

export async function deployProjectToCloudflare({
  userId,
  projectName,
  database,
  workspaceDir,
  fetchImpl = fetch,
  findRuntime = findContainerRuntime,
  runCommand = runContainerCommand,
  onProgress = async () => {},
} = {}) {
  const credentials = await getIntegrationCredentials({ userId, providerId: 'cloudflare', database })
  if (!credentials?.token || !credentials?.account_id) {
    throw new Error('Cloudflare not connected. Add an Account ID and Pages:Edit token in Settings > Coder connections first.')
  }
  const project = await getWorkspaceProjectPath({ userId, projectName, workspaceDir })
  const dist = await collectProjectFiles({ userId, projectName, workspaceDir, includeDist: true })
  const projectSlug = normalizePagesProjectName(projectName)
  await onProgress({ stage: 'coder_cloudflare', message: `Preparing Cloudflare Pages project "${projectSlug}".` })
  const runtime = await findRuntime()
  if (!runtime) {
    throw new Error('Cloudflare deploy requires Docker or Podman on the Oracle host to isolate Wrangler. Install and start the container runtime, then retry.')
  }
  await ensurePagesProject({
    accountId: credentials.account_id,
    projectName: projectSlug,
    token: credentials.token,
    fetchImpl,
  })
  const distPath = `${project.path}/dist`
  const mount = `type=bind,source=${distPath},target=/site,readonly`
  const deployment = await runCommand(runtime, [
    'run', '--rm', '--pull=missing', '--network=bridge', '--memory=768m', '--cpus=1',
    '--pids-limit=128', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--mount', mount, '--workdir', '/tmp',
    '--env', 'CLOUDFLARE_API_TOKEN', '--env', `CLOUDFLARE_ACCOUNT_ID=${credentials.account_id}`,
    'node:22-alpine', 'npx', '--yes', `wrangler@${WRANGLER_VERSION}`,
    'pages', 'deploy', '/site', '--project-name', projectSlug, '--branch', 'main',
  ], {
    timeoutMs: 180_000,
    environment: { CLOUDFLARE_API_TOKEN: credentials.token },
  })
  const url = /https:\/\/(?:[a-z0-9-]+\.)+pages\.dev\b/i.exec(deployment.output)?.[0]
  if (!url || !dist.files.length) throw new Error('Wrangler finished without returning a verifiable Cloudflare Pages deployment URL.')
  const result = {
    status: 'deployed',
    url,
    project: projectSlug,
    file_count: dist.files.length,
    bytes: dist.totalBytes,
  }
  await onProgress({
    stage: 'coder_cloudflare',
    message: `Cloudflare Pages confirmed deployment at ${url}.`,
    steps: [`Verified ${dist.files.length} static files`, `Deployed ${projectSlug}`, url],
  })
  return result
}

async function ensurePagesProject({ accountId, projectName, token, fetchImpl }) {
  const projectPath = `/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}`
  const existing = await cloudflareRequest({ token, path: projectPath, fetchImpl, allowNotFound: true })
  if (existing) return existing
  return cloudflareRequest({
    token,
    method: 'POST',
    path: `/accounts/${encodeURIComponent(accountId)}/pages/projects`,
    body: { name: projectName, production_branch: 'main' },
    fetchImpl,
  })
}

async function githubRequest({ token, method = 'GET', path, body, fetchImpl }) {
  const response = await fetchImpl(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof data.message === 'string' ? data.message.slice(0, 250) : `HTTP ${response.status}`
    throw new Error(`GitHub ${method} failed: ${message}. Check token repository Contents read/write and repository creation permissions.`)
  }
  return data
}

async function cloudflareRequest({ token, method = 'GET', path, body, fetchImpl, allowNotFound = false }) {
  const response = await fetchImpl(`${CLOUDFLARE_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  })
  const data = await response.json().catch(() => ({}))
  if (allowNotFound && response.status === 404) return null
  if (!response.ok || data.success !== true) {
    const message = Array.isArray(data.errors) ? data.errors.map((item) => item.message).filter(Boolean).join('; ').slice(0, 250) : `HTTP ${response.status}`
    throw new Error(`Cloudflare API ${method} failed: ${message}. Check Account Read and Pages:Edit permissions.`)
  }
  return data.result
}

function normalizeRepository(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || value.length > 200) throw new Error('Repository must use the owner/name format.')
  const match = /^([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\/([a-z0-9._-]{1,100})$/i.exec(value.trim())
  if (!match) throw new Error('Repository must use the owner/name format.')
  return { owner: match[1], name: match[2] }
}

function normalizePagesProjectName(value) {
  const name = String(value || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 58)
  if (!name) throw new Error('Cloudflare Pages needs a project name containing letters, numbers, or hyphens.')
  return name
}
