import { createHash } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'
import { registerTool } from './registry.js'
import { createWorkspaceTemporaryPath, getWorkspaceApprovalScope, isValidWorkspacePath, MAX_WORKSPACE_FILE_BYTES, prepareWorkspaceWriteTarget } from './workspace.js'

// Text via `content`, binary (PDF/XLSX/PPTX/DOCX…) via
// `contentBase64` — exactly one of the two, never both/neither.
export function fileWriteBuffer(input) {
  if (typeof input?.content === 'string' && input.contentBase64 === undefined) {
    return Buffer.from(input.content, 'utf8')
  }
  if (typeof input?.contentBase64 === 'string' && input.content === undefined &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(input.contentBase64) && input.contentBase64.length % 4 === 0) {
    return Buffer.from(input.contentBase64, 'base64')
  }
  return null
}

export function registerFileWriteTool({ workspaceDir = config.workspaceDir } = {}) {
  return registerTool({
    id: 'file_write',
    description: 'Create a file in the current user workspace (UTF-8 text via content, binary via contentBase64); new files are written directly and replacing an existing file requires approval.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1024 },
        content: { type: 'string', maxLength: MAX_WORKSPACE_FILE_BYTES },
        contentBase64: { type: 'string', maxLength: Math.ceil(MAX_WORKSPACE_FILE_BYTES / 3) * 4 },
      },
      required: ['path'],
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
        const existing = await readFile(target.path)
        const buffer = fileWriteBuffer(input)
        return !buffer || !existing.equals(buffer)
      } catch {
        return true
      }
    },
    retrySafe: false,
    approvalScope: getWorkspaceApprovalScope(workspaceDir),
    describeAction: (input) => `Write ${input.path} (${fileWriteBuffer(input)?.length ?? 0} bytes) in this workspace.`,
    auditDetails: (input) => {
      const buffer = fileWriteBuffer(input) || Buffer.alloc(0)
      return {
        path: input.path,
        bytes: buffer.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
      }
    },
    validate: (input) => typeof input?.path === 'string' &&
      input.path.trim().length > 0 &&
      input.path.length <= 1024 &&
      isValidWorkspacePath(input.path) &&
      fileWriteBuffer(input) !== null &&
      fileWriteBuffer(input).length <= MAX_WORKSPACE_FILE_BYTES,
    execute: async ({ input, userId }) => {
      const buffer = fileWriteBuffer(input)
      if (!buffer) throw new Error('file_write needs exactly one of content / contentBase64.')
      const target = await prepareWorkspaceWriteTarget({
        workspaceDir,
        userId,
        relativePath: input.path,
      })
      const unchanged = target.exists &&
        (await readFile(target.path).catch(() => null))?.equals(buffer)
      if (unchanged) {
        // Idempotent rerun: verified in place, nothing rewritten.
      } else if (target.exists) {
        const temporaryPath = createWorkspaceTemporaryPath(path.dirname(target.path))
        try {
          await writeFile(temporaryPath, buffer, { flag: 'wx', mode: 0o600 })
          await rename(temporaryPath, target.path)
        } catch (error) {
          await rm(temporaryPath, { force: true })
          throw error
        }
      } else {
        await writeFile(target.path, buffer, { flag: 'wx', mode: 0o600 })
      }
      const bytes = buffer.length
      const sha256 = createHash('sha256').update(buffer).digest('hex')
      const persistedHash = createHash('sha256').update(await readFile(target.path)).digest('hex')
      if (persistedHash !== sha256) throw new Error('Workspace file verification failed after writing.')
      const url = `/api/workspace/files?path=${encodeURIComponent(target.relativePath)}`
      const previewable = ['.html', '.htm', '.md', '.markdown', '.txt', '.json', '.csv', '.pdf', '.xlsx', '.pptx', '.docx']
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
