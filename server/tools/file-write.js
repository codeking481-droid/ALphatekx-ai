import { createHash } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'
import { registerTool } from './registry.js'
import { createWorkspaceTemporaryPath, getWorkspaceApprovalScope, isValidWorkspacePath, MAX_WORKSPACE_FILE_BYTES, prepareWorkspaceWriteTarget } from './workspace.js'

export function registerFileWriteTool({ workspaceDir = config.workspaceDir } = {}) {
  return registerTool({
    id: 'file_write',
    description: 'Create a UTF-8 file in the current user workspace; new files are written directly and replacing an existing file requires approval.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1024 },
        content: { type: 'string', maxLength: MAX_WORKSPACE_FILE_BYTES },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    permissions: ['tool:approved'],
    requiresApproval: true,
    requiresApprovalForInput: async ({ input, userId }) => {
      const target = await prepareWorkspaceWriteTarget({
        workspaceDir,
        userId,
        relativePath: input.path,
      })
      if (!target.exists) return false
      // Rewriting identical content is a no-op (idempotent rerun of a
      // creation request), not a change needing approval.
      try {
        const existing = await readFile(target.path, 'utf8')
        return existing !== input.content
      } catch {
        return true
      }
    },
    retrySafe: false,
    approvalScope: getWorkspaceApprovalScope(workspaceDir),
    describeAction: (input) => `Write ${input.path} (${Buffer.byteLength(input.content, 'utf8')} bytes) in this workspace.`,
    auditDetails: (input) => ({
      path: input.path,
      bytes: Buffer.byteLength(input.content, 'utf8'),
      sha256: createHash('sha256').update(input.content).digest('hex'),
    }),
    validate: (input) => typeof input?.path === 'string' &&
      input.path.trim().length > 0 &&
      input.path.length <= 1024 &&
      isValidWorkspacePath(input.path) &&
      typeof input.content === 'string' &&
      Buffer.byteLength(input.content, 'utf8') <= MAX_WORKSPACE_FILE_BYTES,
    execute: async ({ input, userId }) => {
      const target = await prepareWorkspaceWriteTarget({
        workspaceDir,
        userId,
        relativePath: input.path,
      })
      const unchanged = target.exists &&
        await readFile(target.path, 'utf8').catch(() => null) === input.content
      if (unchanged) {
        // Idempotent rerun: verified in place, nothing rewritten.
      } else if (target.exists) {
        const temporaryPath = createWorkspaceTemporaryPath(path.dirname(target.path))
        try {
          await writeFile(temporaryPath, input.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
          await rename(temporaryPath, target.path)
        } catch (error) {
          await rm(temporaryPath, { force: true })
          throw error
        }
      } else {
        await writeFile(target.path, input.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      }
      const bytes = Buffer.byteLength(input.content, 'utf8')
      const sha256 = createHash('sha256').update(input.content).digest('hex')
      const persistedHash = createHash('sha256').update(await readFile(target.path)).digest('hex')
      if (persistedHash !== sha256) throw new Error('Workspace file verification failed after writing.')
      const url = `/api/workspace/files?path=${encodeURIComponent(target.relativePath)}`
      const previewable = ['.html', '.htm', '.md', '.markdown', '.txt', '.json', '.csv']
        .includes(path.extname(target.relativePath).toLowerCase())
      return {
        path: target.relativePath,
        bytes,
        sha256,
        action: unchanged ? 'unchanged' : target.exists ? 'updated' : 'created',
        url,
        ...(previewable ? { previewUrl: `/api/workspace/files/preview?path=${encodeURIComponent(target.relativePath)}` } : {}),
      }
    },
    verifyResult: (result) => Boolean(result &&
      typeof result.path === 'string' &&
      Number.isInteger(result.bytes) &&
      /^[a-f0-9]{64}$/.test(result.sha256) &&
      ['created', 'updated', 'unchanged'].includes(result.action) &&
      typeof result.url === 'string' &&
      (path.extname(result.path).toLowerCase() !== '.html' || typeof result.previewUrl === 'string')),
  })
}
