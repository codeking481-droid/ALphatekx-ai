import { lstat, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config.js'
import { normalizeWorkspacePath, prepareWorkspaceWriteTarget, resolveWorkspaceTarget } from '../tools/workspace.js'

const MAX_PROJECT_FILES = 50
const MAX_PROJECT_BYTES = 2 * 1024 * 1024
const MAX_PUBLISH_FILES = 200
const MAX_PUBLISH_BYTES = 10 * 1024 * 1024
const MAX_DIST_BYTES = 50 * 1024 * 1024
const ignoredSegments = new Set(['.git', 'node_modules', 'dist', 'coverage', '.next', '.vite'])
const ignoredFile = /^\.env(?:$|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$|\.keystore$/i

export async function createWorkspaceProject({
  userId,
  projectName,
  files,
  workspaceDir = config.workspaceDir,
} = {}) {
  const name = normalizeProjectName(projectName)
  const normalizedFiles = normalizeProjectFiles(files)
  const created = []
  try {
    for (const file of normalizedFiles) {
      const target = await prepareWorkspaceWriteTarget({
        workspaceDir,
        userId,
        relativePath: `${name}/${file.path}`,
      })
      if (target.exists) throw new Error(`The project file "${file.path}" already exists; no files were overwritten.`)
      await writeFile(target.path, file.content, { encoding: 'utf8', flag: 'wx' })
      created.push(target.path)
    }
  } catch (error) {
    const cleanupErrors = []
    for (const filePath of created.reverse()) {
      try {
        await unlink(filePath)
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError)
      }
    }
    if (cleanupErrors.length) {
      throw new AggregateError([error, ...cleanupErrors], 'Project creation failed and some newly created files could not be rolled back.')
    }
    throw error
  }
  return {
    project_name: name,
    project_path: name,
    file_count: normalizedFiles.length,
    files: normalizedFiles.map(({ path: filePath }) => filePath),
  }
}

export async function getWorkspaceProjectPath({ userId, projectName, workspaceDir = config.workspaceDir } = {}) {
  const name = normalizeProjectName(projectName)
  const project = await resolveWorkspaceTarget({
    workspaceDir,
    userId,
    relativePath: name,
    allowRoot: true,
  })
  if (!project.stat.isDirectory()) throw new Error(`Project "${name}" is not a workspace folder.`)
  return { name, path: project.path, root: project.root }
}

export async function getWorkspaceProjectManifest(options) {
  const project = await getWorkspaceProjectPath(options)
  let manifest
  try {
    manifest = JSON.parse(await readFile(path.join(project.path, 'package.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Project "${project.name}" has no package.json.`)
    if (error instanceof SyntaxError) throw new Error(`Project "${project.name}" has an invalid package.json.`)
    throw error
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
    typeof manifest.scripts?.build !== 'string' || !manifest.scripts.build.trim()) {
    throw new Error(`Project "${project.name}" must define a package.json build script.`)
  }
  let hasLockfile = false
  try {
    const lockDetails = await lstat(path.join(project.path, 'package-lock.json'))
    if (lockDetails.isSymbolicLink() || !lockDetails.isFile()) {
      throw new Error('The project package-lock.json must be a regular file.')
    }
    hasLockfile = true
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return { ...project, manifest, hasLockfile }
}

export async function collectProjectFiles({ userId, projectName, workspaceDir = config.workspaceDir, includeDist = false } = {}) {
  const project = await getWorkspaceProjectPath({ userId, projectName, workspaceDir })
  const files = []
  let totalBytes = 0
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (ignoredSegments.has(entry.name) || ignoredFile.test(entry.name)) continue
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      const segments = normalizeWorkspacePath(relativePath)
      const fullPath = path.join(directory, entry.name)
      const details = await lstat(fullPath)
      if (details.isSymbolicLink()) throw new Error(`Project path "${relativePath}" is a symbolic link and cannot be published.`)
      if (details.isDirectory()) {
        if (segments.length > 8) throw new Error('Project paths may not be nested more than eight folders.')
        await visit(fullPath, relativePath)
        continue
      }
      if (!details.isFile()) continue
      if (!includeDist && details.size > 256 * 1024) {
        throw new Error(`Project file "${relativePath}" exceeds the 256 KB publishing limit.`)
      }
      totalBytes += details.size
      files.push({ path: relativePath, content: await readFile(fullPath), size: details.size })
      const maxFiles = includeDist ? MAX_PUBLISH_FILES : MAX_PUBLISH_FILES
      const maxBytes = includeDist ? MAX_DIST_BYTES : MAX_PUBLISH_BYTES
      if (files.length > maxFiles || totalBytes > maxBytes) {
        throw new Error(`Project publishing is limited to ${maxFiles} files and ${Math.floor(maxBytes / (1024 * 1024))} MB.`)
      }
    }
  }
  const directory = includeDist ? path.join(project.path, 'dist') : project.path
  if (includeDist) {
    try {
      const entry = await lstat(path.join(directory, 'index.html'))
      if (entry.isSymbolicLink() || !entry.isFile()) {
        throw new Error('The project dist/ folder must contain a regular index.html before deployment.')
      }
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('The project dist/ folder is missing index.html; build a website before deploying.')
      throw error
    }
  }
  await visit(directory)
  if (!files.length) throw new Error(includeDist ? 'The project dist/ folder is empty.' : 'The project has no publishable source files.')
  return { ...project, files, totalBytes }
}

export function normalizeProjectName(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/i.test(value)) {
    throw new Error('Project names must contain 1–41 letters, numbers, or hyphens and start with a letter or number.')
  }
  return value.toLowerCase()
}

function normalizeProjectFiles(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_PROJECT_FILES) {
    throw new Error(`Project files must contain 1–${MAX_PROJECT_FILES} files.`)
  }
  const paths = new Set()
  let totalBytes = 0
  return files.map((file) => {
    if (!file || typeof file !== 'object' || Array.isArray(file) ||
      typeof file.path !== 'string' || typeof file.content !== 'string') {
      throw new Error('Each project file needs a relative path and text content.')
    }
    const relativePath = normalizeWorkspacePath(file.path).join('/')
    const lowerPath = relativePath.toLowerCase()
    if (paths.has(lowerPath)) throw new Error(`Project file path "${relativePath}" is duplicated.`)
    paths.add(lowerPath)
    if (relativePath.split('/').some((segment) => ignoredSegments.has(segment) || ignoredFile.test(segment))) {
      throw new Error(`Project file path "${relativePath}" is reserved or sensitive.`)
    }
    if (Buffer.byteLength(file.content, 'utf8') > 256 * 1024) {
      throw new Error(`Project file "${relativePath}" exceeds the 256 KB per-file limit.`)
    }
    if (/\b-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/-]{20,}/.test(file.content)) {
      throw new Error(`Project file "${relativePath}" appears to contain a credential and was blocked.`)
    }
    totalBytes += Buffer.byteLength(file.content, 'utf8')
    if (totalBytes > MAX_PROJECT_BYTES) throw new Error('Project source is limited to 2 MB in total.')
    return { path: relativePath, content: file.content }
  })
}
