import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'

const NODE_IMAGE = 'node:22-alpine'
const MAX_BUILD_LOG_CHARS = 16_000
const BUILD_TIMEOUT_MS = 4 * 60_000
const INSTALL_TIMEOUT_MS = 4 * 60_000
const MAX_DIST_FILES = 200
const MAX_DIST_BYTES = 50 * 1024 * 1024

export async function buildProjectInContainer({
  projectPath,
  hasLockfile = false,
  signal,
  onProgress = async () => {},
  findRuntime = findContainerRuntime,
  runCommand = runContainerCommand,
} = {}) {
  const project = path.resolve(projectPath || '')
  if (!projectPath || project === path.parse(project).root) {
    throw new Error('A project folder inside the user workspace is required.')
  }
  const runtime = await findRuntime()
  if (!runtime) {
    throw new Error('Coder build requires Docker or Podman on the Oracle host. Install and start the container runtime, then retry.')
  }
  const mount = `type=bind,source=${project},target=/workspace`
  const volumeName = `biz-coder-node-modules-${randomUUID()}`
  await runCommand(runtime, ['volume', 'create', '--label', 'biz-coder=temporary-build-cache', volumeName], {
    signal,
    timeoutMs: 15_000,
  })
  const installCommand = hasLockfile ? 'ci' : 'install'
  const dependenciesMount = `type=volume,source=${volumeName},target=/workspace/node_modules`
  let actionError = null
  try {
    await onProgress({ stage: 'coder_build', message: `Installing dependencies in an isolated container with npm ${installCommand}.` })
    const install = await runCommand(runtime, [
      'run', '--rm', '--pull=missing', '--network=bridge', '--memory=1g', '--cpus=1',
      '--pids-limit=256', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--mount', mount, '--mount', dependenciesMount,
      '--workdir', '/workspace', '--env', 'CI=true',
      NODE_IMAGE, 'npm', installCommand, '--ignore-scripts', '--no-audit', '--no-fund',
    ], { signal, timeoutMs: INSTALL_TIMEOUT_MS })
    await onProgress({
      stage: 'coder_build',
      message: 'Dependencies installed. Running the project build with network access disabled.',
      build_log: install.output,
    })
    const build = await runCommand(runtime, [
      'run', '--rm', '--pull=missing', '--network=none', '--memory=1g', '--cpus=1',
      '--pids-limit=256', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--read-only', '--tmpfs', '/tmp:rw,nosuid,size=100m',
      '--mount', mount, '--mount', dependenciesMount,
      '--workdir', '/workspace', '--env', 'CI=true',
      NODE_IMAGE, 'npm', 'run', 'build',
    ], { signal, timeoutMs: BUILD_TIMEOUT_MS })
    const output = await inspectBuildOutput(path.join(project, 'dist'))
    await onProgress({
      stage: 'coder_build',
      message: `Build passed. ${output.fileCount} output files were verified.`,
      build_log: build.output,
    })
    return {
      status: 'passed',
      file_count: output.fileCount,
      total_bytes: output.totalBytes,
      log: build.output,
      output_directory: 'dist',
    }
  } catch (error) {
    actionError = error
    throw error
  } finally {
    try {
      await runCommand(runtime, ['volume', 'rm', volumeName], { timeoutMs: 15_000 })
    } catch (cleanupError) {
      if (actionError) {
        throw new AggregateError([actionError, cleanupError], 'The isolated build failed and its temporary dependency volume could not be removed.')
      }
      throw new Error(`The isolated build passed, but its temporary dependency volume could not be removed: ${cleanupError.message}`, {
        cause: cleanupError,
      })
    }
  }
}

export async function findContainerRuntime(runCommand = runContainerCommand) {
  for (const command of ['docker', 'podman']) {
    try {
      await runCommand(command, ['info', '--format', '{{.Host.Os}}'], { timeoutMs: 5_000 })
      return command
    } catch (error) {
      if (!['ENOENT', 'CONTAINER_RUNTIME_UNAVAILABLE', 'CONTAINER_COMMAND_FAILED', 'CONTAINER_COMMAND_TIMEOUT'].includes(error.code)) {
        throw error
      }
    }
  }
  return null
}

export async function runContainerCommand(command, args, {
  signal,
  timeoutMs = 30_000,
  environment = {},
} = {}) {
  if (!['docker', 'podman'].includes(command) || !Array.isArray(args) ||
    args.some((argument) => typeof argument !== 'string' || argument.includes('\0'))) {
    throw new TypeError('Container commands must use the allowlisted runtime and argument list.')
  }
  if (signal?.aborted) throw signal.reason || new Error('Container operation was cancelled.')
  const result = await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: getRuntimeEnvironment(environment),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let settled = false
    const append = (chunk) => {
      output = `${output}${chunk.toString('utf8')}`.slice(-MAX_BUILD_LOG_CHARS)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timeout = setTimeout(() => {
      child.kill()
      const safeOutput = redactOutputSecrets(output, environment)
      fail(Object.assign(new Error(`Container command exceeded ${Math.ceil(timeoutMs / 1000)} seconds.`), {
        code: 'CONTAINER_COMMAND_TIMEOUT',
        output: safeOutput,
      }))
    }, timeoutMs)
    const abort = () => {
      child.kill()
      const error = signal.reason instanceof Error ? signal.reason : new Error('Container operation was cancelled.')
      error.output = redactOutputSecrets(output, environment)
      fail(error)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      reject(error)
    }
    signal?.addEventListener('abort', abort, { once: true })
    child.once('error', (error) => {
      error.code = error.code === 'ENOENT' ? 'CONTAINER_RUNTIME_UNAVAILABLE' : error.code
      error.output = redactOutputSecrets(output, environment)
      fail(error)
    })
    child.once('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      if (code !== 0) {
        const safeOutput = redactOutputSecrets(output, environment)
        reject(Object.assign(new Error(safeOutput.trim() || `Container command failed with exit code ${code}.`), {
          code: 'CONTAINER_COMMAND_FAILED',
          exitCode: code,
          output: safeOutput,
        }))
        return
      }
      resolve({ output: redactOutputSecrets(output, environment) })
    })
  })
  return result
}

export async function inspectBuildOutput(distPath) {
  let fileCount = 0
  let totalBytes = 0
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name)
      const details = await lstat(fullPath)
      if (details.isSymbolicLink()) throw new Error('The build output contains a symbolic link and cannot be published.')
      if (details.isDirectory()) {
        await visit(fullPath)
      } else if (details.isFile()) {
        fileCount += 1
        totalBytes += details.size
        if (fileCount > MAX_DIST_FILES || totalBytes > MAX_DIST_BYTES) {
          throw new Error('The build output exceeds the publication limit of 200 files or 50 MB.')
        }
      }
    }
  }
  try {
    await visit(distPath)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('The build command passed but did not create a dist/ directory.')
    throw error
  }
  if (!fileCount) throw new Error('The build produced an empty dist/ directory.')
  try {
    const entry = await lstat(path.join(distPath, 'index.html'))
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new Error('The build output must contain a regular dist/index.html entry point.')
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('The build output is missing dist/index.html; it cannot be previewed or deployed as a website.')
    throw error
  }
  return { fileCount, totalBytes }
}

function getRuntimeEnvironment(extra = {}) {
  const environment = {}
  for (const key of ['PATH', 'SystemRoot', 'HOME', 'USERPROFILE', 'DOCKER_HOST', 'DOCKER_CONTEXT']) {
    if (process.env[key]) environment[key] = process.env[key]
  }
  for (const [key, value] of Object.entries(extra)) {
    if (!['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'].includes(key) ||
      typeof value !== 'string' || value.length > 500) {
      throw new Error('The container runtime received an unsupported environment variable.')
    }
    environment[key] = value
  }
  return environment
}

function redactOutputSecrets(output, environment) {
  let safeOutput = output
  for (const [name, value] of Object.entries(environment)) {
    if (/(?:token|secret|password|api[_-]?key)/i.test(name) && typeof value === 'string' && value) {
      safeOutput = safeOutput.split(value).join('[redacted]')
    }
  }
  return safeOutput
}
