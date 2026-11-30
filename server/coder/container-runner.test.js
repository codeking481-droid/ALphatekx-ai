import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildProjectInContainer, findContainerRuntime } from './container-runner.js'

test('isolated project builds disable install scripts and network during build, then clean volumes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-build-'))
  const commands = []
  const progress = []
  try {
    const result = await buildProjectInContainer({
      projectPath: root,
      hasLockfile: true,
      findRuntime: async () => 'docker',
      onProgress: async (update) => progress.push(update),
      runCommand: async (_runtime, args) => {
        commands.push(args)
        if (args.includes('--network=none')) {
          await mkdir(path.join(root, 'dist'))
          await writeFile(path.join(root, 'dist', 'index.html'), '<h1>Built</h1>')
          return { output: 'build succeeded' }
        }
        return { output: 'command succeeded' }
      },
    })

    assert.equal(result.status, 'passed')
    assert.equal(result.file_count, 1)
    const install = commands.find((args) => args.includes('ci'))
    const build = commands.find((args) => args.includes('--network=none'))
    assert.ok(install.includes('--ignore-scripts'))
    assert.ok(install.includes('--network=bridge'))
    assert.ok(build.includes('--read-only'))
    assert.ok(build.includes('--network=none'))
    assert.equal(commands.at(-1)[1], 'rm')
    assert.ok(progress.some((update) => /network access disabled/.test(update.message)))
    assert.match(await readFile(path.join(root, 'dist', 'index.html'), 'utf8'), /Built/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('isolated project build reports a missing Docker or Podman runtime clearly', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-no-runtime-'))
  try {
    await assert.rejects(() => buildProjectInContainer({
      projectPath: root,
      findRuntime: async () => null,
      runCommand: async () => assert.fail('No container command should run without a runtime.'),
    }), /requires Docker or Podman on the Oracle host/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('isolated project build rejects output without a website entry point', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-no-entry-'))
  try {
    await mkdir(path.join(root, 'dist'))
    await writeFile(path.join(root, 'dist', 'asset.js'), 'window.app = true')
    await assert.rejects(() => buildProjectInContainer({
      projectPath: root,
      findRuntime: async () => 'docker',
      runCommand: async (_runtime, args) => {
        if (args.includes('--network=none')) return { output: 'build succeeded' }
        return { output: 'install succeeded' }
      },
    }), /missing dist\/index\.html/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('container runtime detection tries Podman after an unavailable Docker daemon', async () => {
  const commands = []
  const runtime = await findContainerRuntime(async (command) => {
    commands.push(command)
    if (command === 'docker') {
      throw Object.assign(new Error('Docker daemon is unavailable.'), { code: 'CONTAINER_COMMAND_FAILED' })
    }
    return { output: 'linux' }
  })

  assert.equal(runtime, 'podman')
  assert.deepEqual(commands, ['docker', 'podman'])
})
