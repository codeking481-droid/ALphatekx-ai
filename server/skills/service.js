import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pool } from '../db/pool.js'
import { audit } from '../observability/audit.js'
import { config } from '../config.js'
import {
  getAvailableSkills,
  existingSafeDirectory,
  getUserSkillsDirectory,
  parseSkillMarkdown,
} from './loader.js'

export async function listSkills({ userId, database = pool, skillsDir = config.skillsDir }) {
  const skills = await getAvailableSkills({ userId, database, skillsDir })
  return skills.map(({ markdown, body, sourcePath, ...skill }) => ({
    ...skill,
    markdownPreview: markdown.slice(0, 8000),
    markdownPreviewTruncated: markdown.length > 8000,
  }))
}

export async function installSkill({
  userId,
  markdown,
  database = pool,
  skillsDir = config.skillsDir,
  approvedDangerous = false,
  source = 'upload',
  supportingFiles = [],
}) {
  const skill = parseSkillMarkdown(markdown)
  const safeSupportingFiles = normalizeSupportingFiles(supportingFiles)
  if (skill.name === 'create-skill') throw httpError(409, 'The built-in create-skill skill cannot be replaced.')
  const available = await getAvailableSkills({ userId, database, skillsDir })
  const existing = available.find((item) => item.name === skill.name)

  if (existing?.bundled) {
    if (contentHash(existing.markdown) !== contentHash(markdown)) {
      throw httpError(409, 'A bundled skill already uses this name; it cannot be overwritten.')
    }
    return setSkillEnabled({
      userId,
      name: skill.name,
      enabled: true,
      database,
      skillsDir,
      approvedDangerous,
      markdown,
      source,
    })
  }
  if (existing) throw httpError(409, `Skill "${skill.name}" is already installed.`)
  if (skill.dangerous && !approvedDangerous) {
    const approval = await createSkillApproval({ userId, skill, action: 'install', database, source, supportingFiles: safeSupportingFiles })
    return { status: 'pending_approval', approval }
  }

  const target = await writePersonalSkill({ userId, name: skill.name, markdown, supportingFiles: safeSupportingFiles, skillsDir })
  try {
    await database.query(
      `INSERT INTO user_skills (user_id, name, enabled, source)
       VALUES ($1, $2, TRUE, $3)
       ON CONFLICT (user_id, name) DO UPDATE SET enabled = TRUE, source = EXCLUDED.source, updated_at = now()`,
      [userId, skill.name, persistedSource(source)],
    )
    await recordSkillVersion({ userId, skill, markdown, supportingFiles: safeSupportingFiles, source, database })
    await audit({
      userId,
      event: 'skill.installed',
      resourceType: 'skill',
      resourceId: skill.name,
      details: { name: skill.name, version: skill.version, source, tools: skill.tools },
    }, database)
  } catch (error) {
    await rm(path.dirname(target), { recursive: true, force: true })
    throw error
  }
  return { status: 'installed', skill: publicSkill(skill, { enabled: true, source: displaySource(source) }) }
}

export async function setSkillEnabled({
  userId,
  name,
  enabled,
  database = pool,
  skillsDir = config.skillsDir,
  approvedDangerous = false,
  markdown = null,
  source = 'settings',
}) {
  if (typeof enabled !== 'boolean') throw httpError(400, 'enabled must be a boolean.')
  const skills = await getAvailableSkills({ userId, database, skillsDir })
  const skill = skills.find((item) => item.name === name)
  if (!skill) throw httpError(404, 'Skill not found.')
  if (skill.builtin) throw httpError(403, 'The built-in create-skill skill cannot be disabled.')

  if (enabled && skill.dangerous && !approvedDangerous) {
    const approval = await createSkillApproval({
      userId,
      skill: { ...skill, markdown: markdown || skill.markdown },
      action: 'enable',
      database,
      source,
    })
    return { status: 'pending_approval', approval }
  }
  await database.query(
    `INSERT INTO user_skills (user_id, name, enabled)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
    [userId, name, enabled],
  )
  await audit({
    userId,
    event: enabled ? 'skill.enabled' : 'skill.disabled',
    resourceType: 'skill',
    resourceId: name,
    details: { name, version: skill.version, source },
  }, database)
  return { status: enabled ? 'enabled' : 'disabled', skill: publicSkill(skill, { enabled }) }
}

export async function removeSkill({ userId, name, database = pool, skillsDir = config.skillsDir }) {
  if (!isSkillName(name) || name === 'create-skill') throw httpError(400, 'Skill name is invalid.')
  const userDirectory = getUserSkillsDirectory(userId, skillsDir)
  if (!await existingSafeDirectory(skillsDir)) throw httpError(404, 'Skills folder not found.')
  const usersDirectory = path.join(skillsDir, 'users')
  if (!await existingSafeDirectory(usersDirectory) || !await existingSafeDirectory(userDirectory)) {
    throw httpError(404, 'Personal skill not found. Bundled skills can be disabled but not deleted.')
  }
  const skillDirectory = path.join(userDirectory, name)
  const directoryStat = await lstat(skillDirectory).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!directoryStat || !directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw httpError(404, 'Personal skill not found. Bundled skills can be disabled but not deleted.')
  }
  const skillFile = path.join(skillDirectory, 'SKILL.md')
  const fileStat = await lstat(skillFile).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!fileStat?.isFile() || fileStat.isSymbolicLink()) throw httpError(404, 'Personal skill file not found.')
  const skill = parseSkillMarkdown(await readFile(skillFile, 'utf8'))
  if (skill.name !== name) throw httpError(409, 'Skill folder and frontmatter names do not match.')

  await rm(skillDirectory, { recursive: true })
  await database.query('DELETE FROM user_skills WHERE user_id = $1 AND name = $2', [userId, name])
  await database.query("UPDATE skill_versions SET status = 'removed' WHERE user_id = $1 AND name = $2", [userId, name])
  await audit({
    userId,
    event: 'skill.removed',
    resourceType: 'skill',
    resourceId: name,
    details: { name, version: skill.version },
  }, database)
  return true
}

export async function listSkillApprovals({ userId, database = pool }) {
  const { rows } = await database.query(
    `SELECT id, name, action, markdown, source, status, expires_at, created_at
     FROM skill_install_requests
     WHERE user_id = $1
     ORDER BY CASE WHEN status = 'pending' AND expires_at > now() THEN 0
                   WHEN status = 'pending' THEN 1 ELSE 2 END, created_at DESC
     LIMIT 100`,
    [userId],
  )
  return rows.map((row) => {
    const expired = row.status === 'pending' && new Date(row.expires_at) <= new Date()
    return {
      ...row,
      stored_status: row.status,
      status: expired ? 'expired' : row.status,
      can_decide: row.status === 'pending' && !expired,
      can_delete: true,
      tools: parseSkillMarkdown(row.markdown).tools,
    }
  })
}

export async function decideSkillApproval({ userId, approvalId, decision, database = pool, skillsDir = config.skillsDir }) {
  if (!['approved', 'denied'].includes(decision)) throw httpError(400, 'Decision must be approved or denied.')
  const client = await database.connect()
  let transactionCommitted = false
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT id, name, action, markdown, source, status, expires_at, supporting_files
       FROM skill_install_requests
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [approvalId, userId],
    )
    const request = rows[0]
    if (!request) throw httpError(404, 'Skill approval not found. It may already have been deleted.')
    if (['approved', 'denied'].includes(request.status)) {
      if (request.status !== decision) {
        throw Object.assign(new Error(`This skill approval was already ${request.status}; that decision cannot be changed.`), {
          status: 409, code: 'approval_already_decided', approvalStatus: request.status,
        })
      }
      await client.query('COMMIT'); transactionCommitted = true
      return { status: decision, skill: null, alreadyDecided: true }
    }
    if (request.status !== 'pending' || new Date(request.expires_at) <= new Date()) {
      await client.query(
        "UPDATE skill_install_requests SET status = 'expired', decided_at = COALESCE(decided_at, now()) WHERE id = $1 AND user_id = $2 AND status = 'pending'",
        [approvalId, userId],
      )
      await client.query('COMMIT'); transactionCommitted = true
      throw Object.assign(new Error('This skill approval expired before you decided. Nothing was installed. Delete it and upload the skill again if you still want it.'), {
        status: 410, code: 'approval_expired', approvalStatus: 'expired',
      })
    }
    let skill = null
    if (decision === 'approved') {
      if (request.action === 'update' || request.action === 'rollback') {
        const updated = await updateSkill({
          userId,
          markdown: request.markdown,
          database: client,
          skillsDir,
          approved: true,
          source: request.action === 'rollback' ? 'rollback' : request.source,
          supportingFiles: decodeSupportingFiles(request.supporting_files),
        })
        skill = updated.skill
      } else if (request.action === 'install') {
        const installed = await installSkill({
          userId,
          markdown: request.markdown,
          database: client,
          skillsDir,
          approvedDangerous: true,
          source: request.source,
          supportingFiles: decodeSupportingFiles(request.supporting_files),
        })
        if (installed.status !== 'installed' && installed.status !== 'enabled') {
          throw new Error('Approved skill could not be installed.')
        }
        skill = installed.skill
      } else {
        const skills = await getAvailableSkills({ userId, database: client, skillsDir })
        const requestedSkill = skills.find((item) => item.name === request.name)
        if (!requestedSkill) throw httpError(404, 'Skill no longer exists.')
        await client.query(
          `INSERT INTO user_skills (user_id, name, enabled) VALUES ($1, $2, TRUE)
           ON CONFLICT (user_id, name) DO UPDATE SET enabled = TRUE, updated_at = now()`,
          [userId, request.name],
        )
        skill = publicSkill(requestedSkill, { enabled: true })
      }
    }
    await client.query(
      `UPDATE skill_install_requests SET status = $3, decided_at = now()
       WHERE id = $1 AND user_id = $2`,
      [approvalId, userId, decision],
    )
    await audit({
      userId,
      event: `skill.approval.${decision}`,
      resourceType: 'skill_approval',
      resourceId: approvalId,
      details: { name: request.name, action: request.action },
    }, client)
    await client.query('COMMIT'); transactionCommitted = true
    return { status: decision, skill }
  } catch (error) {
    if (!transactionCommitted) await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}


export async function deleteSkillApproval({ userId, approvalId, database = pool }) {
  const client = await database.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT id, name, action, status, expires_at
       FROM skill_install_requests
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [approvalId, userId],
    )
    const request = rows[0]
    if (!request) {
      await client.query('COMMIT')
      return { deleted: true, already_deleted: true }
    }
    await client.query(
      'DELETE FROM skill_install_requests WHERE id = $1 AND user_id = $2',
      [approvalId, userId],
    )
    await audit({
      userId,
      event: 'skill.approval.deleted',
      resourceType: 'skill_approval',
      resourceId: approvalId,
      details: { name: request.name, action: request.action, status: request.status },
    }, client)
    await client.query('COMMIT')
    return { deleted: true, dismissed: request.status === 'pending' }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function writeSkillFromAgent({ userId, markdown, database = pool, skillsDir = config.skillsDir }) {
  const parsed = parseSkillMarkdown(markdown)
  const existing = (await getAvailableSkills({ userId, database, skillsDir }))
    .find((item) => item.name === parsed.name && !item.bundled)
  if (existing) {
    const proposed = await updateSkill({ userId, markdown, database, skillsDir, source: 'biz' })
    return { name: parsed.name, status: 'pending_approval', approval: proposed.approval }
  }
  const result = await installSkill({
    userId,
    markdown,
    database,
    skillsDir,
    source: 'create-skill',
  })
  if (result.status === 'pending_approval') {
    return {
      name: result.approval.name,
      status: 'pending_approval',
      approval: result.approval,
    }
  }
  if (result.status !== 'installed') throw new Error('The skill could not be installed after approval.')
  const skills = await getAvailableSkills({ userId, database, skillsDir })
  const loaded = skills.find((item) => item.name === result.skill.name)
  if (!loaded || !loaded.enabled) throw new Error('The installed skill did not pass the runtime loader check.')
  return { name: loaded.name, version: loaded.version, status: 'installed', tools: loaded.tools }
}


export async function listSkillVersions({ userId, name, database = pool }) {
  if (!isSkillName(name)) throw httpError(400, 'Skill name is invalid.')
  const { rows } = await database.query(
    `SELECT id, name, version, sha256, source, status, created_at
     FROM skill_versions WHERE user_id = $1 AND name = $2
     ORDER BY created_at DESC LIMIT 100`,
    [userId, name],
  )
  return rows
}

export async function updateSkill({
  userId, markdown, database = pool, skillsDir = config.skillsDir,
  approved = false, source = 'biz', supportingFiles = [],
}) {
  const skill = parseSkillMarkdown(markdown)
  const safeSupportingFiles = normalizeSupportingFiles(supportingFiles)
  const available = await getAvailableSkills({ userId, database, skillsDir })
  const existing = available.find((item) => item.name === skill.name)
  if (!existing || existing.bundled) throw httpError(404, 'Personal skill not found.')
  if (contentHash(existing.markdown) === contentHash(markdown)) {
    return { status: 'unchanged', skill: publicSkill(existing, { enabled: existing.enabled, source: existing.source }) }
  }
  if (!approved) {
    const approval = await createSkillApproval({
      userId, skill: { ...skill, markdown }, action: 'update', database, source,
      supportingFiles: safeSupportingFiles,
    })
    return { status: 'pending_approval', approval }
  }
  await replacePersonalSkill({ userId, name: skill.name, markdown, supportingFiles: safeSupportingFiles, skillsDir })
  await database.query(
    `INSERT INTO user_skills (user_id, name, enabled, source) VALUES ($1, $2, TRUE, $3)
     ON CONFLICT (user_id, name) DO UPDATE SET enabled = TRUE, source = EXCLUDED.source, updated_at = now()`,
    [userId, skill.name, persistedSource(source)],
  )
  await recordSkillVersion({ userId, skill, markdown, supportingFiles: safeSupportingFiles, source, database })
  await audit({
    userId, event: source === 'rollback' ? 'skill.rolled_back' : 'skill.updated',
    resourceType: 'skill', resourceId: skill.name,
    details: { name: skill.name, version: skill.version, sha256: contentHash(markdown), source },
  }, database)
  return { status: source === 'rollback' ? 'rolled_back' : 'updated', skill: publicSkill(skill, { enabled: true, source: displaySource(source) }) }
}

export async function rollbackSkill({
  userId, name, versionId = null, sha256 = null, database = pool,
  skillsDir = config.skillsDir, approved = false,
}) {
  if (!isSkillName(name)) throw httpError(400, 'Skill name is invalid.')
  const { rows } = await database.query(
    `SELECT id, name, version, sha256, markdown, supporting_files
     FROM skill_versions
     WHERE user_id = $1 AND name = $2 AND ($3::uuid IS NULL OR id = $3)
       AND ($4::text IS NULL OR sha256 = $4)
     ORDER BY created_at DESC LIMIT 1`,
    [userId, name, versionId, sha256],
  )
  const target = rows[0]
  if (!target) throw httpError(404, 'Skill version not found.')
  if (!approved) {
    const skill = parseSkillMarkdown(target.markdown)
    const approval = await createSkillApproval({
      userId, skill: { ...skill, markdown: target.markdown }, action: 'rollback',
      database, source: 'biz', supportingFiles: decodeSupportingFiles(target.supporting_files),
    })
    return { status: 'pending_approval', approval, version: target.version, sha256: target.sha256 }
  }
  return updateSkill({
    userId, markdown: target.markdown, database, skillsDir, approved: true,
    source: 'rollback', supportingFiles: decodeSupportingFiles(target.supporting_files),
  })
}

async function recordSkillVersion({ userId, skill, markdown, supportingFiles, source, database }) {
  await database.query(
    "UPDATE skill_versions SET status = 'superseded' WHERE user_id = $1 AND name = $2 AND status = 'active'",
    [userId, skill.name],
  )
  await database.query(
    `INSERT INTO skill_versions (user_id, name, version, sha256, markdown, supporting_files, source, status)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'active')
     ON CONFLICT (user_id, name, sha256) DO UPDATE
       SET version = EXCLUDED.version, markdown = EXCLUDED.markdown,
           supporting_files = EXCLUDED.supporting_files, source = EXCLUDED.source,
           status = 'active', created_at = now()`,
    [userId, skill.name, skill.version, contentHash(markdown), markdown,
      JSON.stringify(encodeSupportingFiles(supportingFiles)),
      source === 'rollback' ? 'rollback' : persistedSource(source)],
  )
}

async function replacePersonalSkill({ userId, name, markdown, supportingFiles, skillsDir }) {
  const userDirectory = getUserSkillsDirectory(userId, skillsDir)
  if (!await existingSafeDirectory(userDirectory)) throw httpError(404, 'Personal skill not found.')
  const current = path.join(userDirectory, name)
  const stat = await lstat(current).catch(() => null)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw httpError(404, 'Personal skill not found.')
  const staging = path.join(userDirectory, `.${name}-staging-${randomUUID()}`)
  const backup = path.join(userDirectory, `.${name}-backup-${randomUUID()}`)
  await mkdir(staging)
  try {
    await writeFile(path.join(staging, 'SKILL.md'), markdown, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    for (const file of supportingFiles) {
      const target = path.join(staging, ...file.path.split('/'))
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, file.content, { flag: 'wx', mode: 0o600 })
    }
    await rename(current, backup)
    try {
      await rename(staging, current)
    } catch (error) {
      await rename(backup, current).catch(() => {})
      throw error
    }
    await rm(backup, { recursive: true, force: true })
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

export async function initializeSkills(options = {}) {
  const { initializeSkillLoader } = await import('./loader.js')
  return initializeSkillLoader(options)
}

async function createSkillApproval({ userId, skill, action, database, source, supportingFiles = [] }) {
  const { rows } = await database.query(
    `INSERT INTO skill_install_requests (user_id, name, action, markdown, source, supporting_files, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'pending', now() + interval '30 minutes')
     RETURNING id, name, action, expires_at, created_at`,
    [userId, skill.name, action, skill.markdown, persistedSource(source), JSON.stringify(encodeSupportingFiles(supportingFiles))],
  )
  const approval = rows[0]
  await audit({
    userId,
    event: 'skill.approval.requested',
    resourceType: 'skill_approval',
    resourceId: approval.id,
    details: { name: skill.name, version: skill.version, action, tools: skill.tools, source },
  }, database)
  return approval
}

async function writePersonalSkill({ userId, name, markdown, supportingFiles, skillsDir }) {
  const userDirectory = getUserSkillsDirectory(userId, skillsDir)
  await mkdir(skillsDir, { recursive: true })
  if (!await existingSafeDirectory(skillsDir)) throw new Error('The skills root must be a real directory.')
  const usersDirectory = path.join(skillsDir, 'users')
  await mkdir(usersDirectory, { recursive: true })
  if (!await existingSafeDirectory(usersDirectory)) throw new Error('The skills users folder must be a real directory.')
  await mkdir(userDirectory, { recursive: true })
  if (!await existingSafeDirectory(userDirectory)) throw new Error('The personal skills folder must be a real directory.')
  const skillDirectory = path.join(userDirectory, name)
  try {
    await mkdir(skillDirectory)
  } catch (error) {
    if (error.code === 'EEXIST') throw httpError(409, `Skill "${name}" is already installed.`)
    throw error
  }
  const temporary = path.join(skillDirectory, `.SKILL-${randomUUID()}.tmp`)
  const target = path.join(skillDirectory, 'SKILL.md')
  try {
    await writeFile(temporary, markdown, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await link(temporary, target)
    await unlink(temporary)
    for (const file of supportingFiles) {
      const filePath = path.join(skillDirectory, ...file.path.split('/'))
      const parent = path.dirname(filePath)
      await mkdir(parent, { recursive: true })
      await writeFile(filePath, file.content, { flag: 'wx', mode: 0o600 })
    }
    return target
  } catch (error) {
    await rm(temporary, { force: true })
    await rm(skillDirectory, { recursive: true, force: true })
    throw error
  }
}

function publicSkill(skill, overrides) {
  return {
    name: skill.name,
    description: skill.description,
    version: skill.version,
    permissions: [...skill.permissions],
    tools: [...skill.tools],
    creates: [...(skill.creates || ['text'])],
    dangerous: skill.dangerous,
    ...overrides,
  }
}

function contentHash(value) {
  return createHash('sha256').update(value.replace(/\r\n/g, '\n')).digest('hex')
}

function persistedSource(source) {
  return source === 'create-skill' || source === 'biz' ? 'biz' : 'upload'
}

function displaySource(source) {
  return persistedSource(source) === 'biz' ? 'Biz' : 'Uploaded'
}

function isSkillName(value) {
  return typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status })
}

function normalizeSupportingFiles(files) {
  if (!Array.isArray(files) || files.length > 8) throw httpError(400, 'A skill may contain at most 8 supporting files.')
  let totalBytes = 0
  return files.map((file) => {
    const parts = typeof file?.path === 'string' ? file.path.split('/') : []
    if (parts.length < 2 || !['scripts', 'references', 'assets'].includes(parts[0]) ||
      parts.some((part) => !part || part === '.' || part === '..' || !/^[a-z0-9._ -]{1,128}$/i.test(part)) ||
      file.path.length > 512 || file.path.includes('\\') || !Buffer.isBuffer(file.content)) {
      throw httpError(400, 'Skill supporting files must be safe files inside scripts/, references/, or assets/.')
    }
    if (file.content.length > 2 * 1024 * 1024 || totalBytes + file.content.length > 4 * 1024 * 1024) {
      throw httpError(413, 'Skill supporting files are limited to 4 MiB total and 2 MiB per file.')
    }
    totalBytes += file.content.length
    return { path: file.path, content: file.content }
  })
}

function encodeSupportingFiles(files) {
  return files.map(({ path: filePath, content }) => ({ path: filePath, content: content.toString('base64') }))
}

function decodeSupportingFiles(files) {
  if (!Array.isArray(files)) return []
  return files.map(({ path: filePath, content }) => ({
    path: filePath,
    content: Buffer.from(content, 'base64'),
  }))
}
