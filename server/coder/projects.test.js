import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { collectProjectFiles, createWorkspaceProject, getWorkspaceProjectManifest } from './projects.js'

test('workspace project creation validates paths, preserves existing files, and checks build manifests', async () => {
  const workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'biz-coder-project-'))
  const userId = 'coder-project-test'
  try {
    const files = [
      { path: 'package.json', content: '{"scripts":{"build":"vite build"}}' },
      { path: 'index.html', content: '<main>Skincare</main>' },
    ]
    const created = await createWorkspaceProject({ userId, projectName: 'skin-snap', files, workspaceDir })
    assert.equal(created.file_count, 2)
    await assert.rejects(() => createWorkspaceProject({
      userId,
      projectName: 'skin-snap',
      files: [{ path: 'index.html', content: 'must not overwrite' }],
      workspaceDir,
    }), /already exists/)
    await assert.rejects(() => createWorkspaceProject({
      userId,
      projectName: 'skin-snap',
      files: [{ path: '../outside.txt', content: 'blocked' }],
      workspaceDir,
    }), /traversal|unsupported/)

    const manifest = await getWorkspaceProjectManifest({ userId, projectName: 'skin-snap', workspaceDir })
    assert.equal(manifest.manifest.scripts.build, 'vite build')
    const source = await collectProjectFiles({ userId, projectName: 'skin-snap', workspaceDir })
    assert.deepEqual(source.files.map((file) => file.path).sort(), ['index.html', 'package.json'])
  } finally {
    await rm(workspaceDir, { recursive: true, force: true })
  }
})
