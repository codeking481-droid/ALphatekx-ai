import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemory, deleteAllMemories, deleteMemory, listMemories, updateMemory } from './service.js'
import { saveAutomaticMemories } from './auto-save.js'
import { retrieveContext } from '../intelligence/context.js'
import { getProjectDetails } from '../projects/service.js'

// Faithful in-memory stand-in for Postgres: row filtering is derived from
// the SQL text itself, so if a query ever loses its user_id condition this
// fake returns other users' rows exactly like the real database would.
function createFakeDatabase() {
  const memories = []
  const projects = [
    { id: 'project-a', user_id: 'user-a', name: 'A Project', description: '' },
    { id: 'project-b', user_id: 'user-b', name: 'B Project', description: '' },
  ]
  let sequence = 0
  return {
    memories,
    async query(sql, values = []) {
      const text = sql.replace(/\s+/g, ' ')
      if (text.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
      if (text.includes('SELECT 1 FROM projects')) {
        const rows = projects.filter((project) =>
          project.id === values[0] && (!text.includes('user_id') || project.user_id === values[1]))
        return { rowCount: rows.length, rows }
      }
      if (text.includes('FROM projects WHERE id = $1')) {
        const rows = projects.filter((project) =>
          project.id === values[0] && (!text.includes('user_id') || project.user_id === values[1]))
        return { rowCount: rows.length, rows }
      }
      if (text.includes('INSERT INTO memory_records')) {
        const columns = text.match(/INSERT INTO memory_records \(([^)]+)\)/)[1]
          .split(',').map((column) => column.trim())
        const tokens = text.match(/VALUES \((.+?)\)(?: RETURNING|$)/)[1]
          .split(',').map((token) => token.trim())
        const row = { id: `memory-${++sequence}`, created_at: new Date(), updated_at: new Date() }
        columns.forEach((column, index) => {
          const token = tokens[index]
          const placeholder = token.match(/^\$(\d+)$/)
          row[column] = placeholder ? values[Number(placeholder[1]) - 1]
            : token.startsWith("'") ? token.slice(1, -1) : null
        })
        memories.push(row)
        return { rowCount: 1, rows: [row] }
      }
      if (text.includes('UPDATE memory_records')) {
        const row = memories.find((memory) =>
          memory.id === values[0] && (!text.includes('user_id') || memory.user_id === values[1]))
        if (!row) return { rowCount: 0, rows: [] }
        row.kind = values[2]
        row.content = values[3]
        row.project_id = values[4]
        return { rowCount: 1, rows: [row] }
      }
      if (text.includes('DELETE FROM memory_records')) {
        const before = memories.length
        const keep = memories.filter((memory) => {
          if (text.includes('WHERE id = $1')) {
            return !(memory.id === values[0] && (!text.includes('user_id') || memory.user_id === values[1]))
          }
          return !(text.includes('user_id') && memory.user_id === values[0])
        })
        memories.length = 0
        memories.push(...keep)
        return { rowCount: before - keep.length, rows: [] }
      }
      if (text.includes('FROM memory_records')) {
        let rows = [...memories]
        if (text.includes('WHERE id = $1')) {
          rows = rows.filter((memory) =>
            memory.id === values[0] && (!text.includes('user_id') || memory.user_id === values[1]))
        } else if (text.includes('user_id = $1')) {
          rows = rows.filter((memory) => memory.user_id === values[0])
          if (text.includes('project_id IS NOT DISTINCT FROM $2')) {
            rows = rows.filter((memory) =>
              (memory.project_id ?? null) === values[1] &&
              memory.kind === values[2] &&
              memory.content.toLowerCase() === String(values[3]).toLowerCase())
          } else if (text.includes('(project_id IS NULL OR project_id = $2)')) {
            rows = rows.filter((memory) => memory.project_id == null || memory.project_id === values[1])
          } else if (text.includes('project_id = $2')) {
            rows = rows.filter((memory) => memory.project_id === values[1])
          }
        }
        return { rowCount: rows.length, rows }
      }
      if (text.includes('FROM tasks') || text.includes('FROM attachments')) {
        return { rowCount: 0, rows: [] }
      }
      if (text.includes('FROM "user"') || text.includes('FROM user_settings')) {
        return { rowCount: 0, rows: [] }
      }
      throw new Error(`Unexpected query: ${text}`)
    },
  }
}

async function seedUserA(database) {
  const created = await createMemory({
    userId: 'user-a',
    kind: 'preference',
    content: 'Prefers concise answers',
    source: 'settings',
    database,
  })
  await saveAutomaticMemories({
    userId: 'user-a',
    message: 'My business is Alpha Widgets.',
    projectId: 'project-a',
    database,
  })
  return created
}

test('user B cannot list or search user A memories', async () => {
  const database = createFakeDatabase()
  await seedUserA(database)

  assert.equal((await listMemories('user-a', database)).length, 2)
  assert.deepEqual(await listMemories('user-b', database), [])

  const contextB = await retrieveContext({ userId: 'user-b', message: 'Alpha Widgets concise', database })
  assert.deepEqual(contextB.memories, [])
  const contextA = await retrieveContext({
    userId: 'user-a', projectId: 'project-a', message: 'Alpha Widgets concise', database,
  })
  // Only the approved preference enters context: the auto-saved
  // project memory is still pending, and pending memories are never
  // ranked into context (matches the SQL status='approved' filter).
  assert.equal(contextA.memories.length, 1)
  assert.equal(contextA.memories[0].content, 'Prefers concise answers')
  await assert.rejects(
    retrieveContext({ userId: 'user-b', projectId: 'project-a', message: 'Alpha Widgets', database }),
    /Project not found/,
  )
})

test('cross-user memory ID access is denied for update and delete', async () => {
  const database = createFakeDatabase()
  const created = await seedUserA(database)

  assert.equal(await updateMemory({
    userId: 'user-b', memoryId: created.id, content: 'Hijacked preference', database,
  }), null)
  assert.equal(await deleteMemory('user-b', created.id, database), false)
  assert.equal(await deleteAllMemories('user-b', database), 0)

  const remaining = await listMemories('user-a', database)
  assert.equal(remaining.length, 2)
  assert.ok(remaining.some(({ content }) => content === 'Prefers concise answers'))
})

test('guest (no user) sees and saves no memory', async () => {
  const database = createFakeDatabase()
  await seedUserA(database)

  for (const guestId of [null, undefined, '']) {
    await assert.rejects(listMemories(guestId, database), (error) => error.status === 401)
    await assert.rejects(
      createMemory({ userId: guestId, kind: 'fact', content: 'Guest fact', source: 'chat', database }),
      (error) => error.status === 401,
    )
    await assert.rejects(
      saveAutomaticMemories({ userId: guestId, message: 'I like concise answers.', database }),
      (error) => error.status === 401,
    )
  }
  const guestContext = await retrieveContext({ userId: null, message: 'Alpha Widgets', database })
  assert.deepEqual(guestContext.memories, [])
  assert.equal(database.memories.length, 2)
})

test('memory cannot be attached to another user project', async () => {
  const database = createFakeDatabase()

  await assert.rejects(
    createMemory({
      userId: 'user-a', kind: 'project', content: 'Project: Alpha Widgets',
      source: 'settings', projectId: 'project-b', database,
    }),
    /Project not found/,
  )

  // Auto-save with a foreign project id keeps the memory global for its
  // owner instead of attaching it to user B's project.
  const saved = await saveAutomaticMemories({
    userId: 'user-a', message: 'My business is Alpha Widgets.', projectId: 'project-b', database,
  })
  assert.equal(saved.length, 1)
  assert.equal(database.memories[0].project_id, null)

  const detailsB = await getProjectDetails({ userId: 'user-b', projectId: 'project-b', database })
  assert.deepEqual(detailsB.memories, [])
  assert.equal(await getProjectDetails({ userId: 'user-b', projectId: 'project-a', database }), null)
})
