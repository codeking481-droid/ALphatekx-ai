import test from 'node:test'
import assert from 'node:assert/strict'
import { explicitMemoryRequest, extractDurableMemories, memoryRecallReply, saveAutomaticMemories } from './auto-save.js'

test('durable preference, project, and business facts are extracted from a chat message', () => {
  assert.deepEqual(
    extractDurableMemories('I like simple English. My business is SkinSnap, I sell in UK.'),
    [
      { kind: 'preference', content: 'Likes simple English', explicit: false },
      { kind: 'project', content: 'Business: SkinSnap', explicit: false },
      { kind: 'fact', content: 'Sells in UK', explicit: false },
    ],
  )
})

test('explicit remember requests persist recognized durable facts across conversations', () => {
  assert.deepEqual(
    extractDurableMemories('Please remember that I prefer concise answers.'),
    [{ kind: 'preference', content: 'Prefers concise answers', explicit: true }],
  )
  assert.deepEqual(extractDurableMemories('Remember that my API key is abc123.'), [])
})

test('passwords, credentials, and sensitive personal data are never extracted', () => {
  assert.deepEqual(extractDurableMemories('My password is hunter2. My API key is abc123.'), [])
  assert.deepEqual(extractDurableMemories('My email is alex@example.com.'), [])
})

test('lessons about what worked or failed are stored as lessons', () => {
  assert.deepEqual(extractDurableMemories('What worked was using short demos. I learned that follow-up matters.'), [
    { kind: 'lesson-learned', content: 'Worked: using short demos', explicit: false },
    { kind: 'lesson-learned', content: 'Learned: follow-up matters', explicit: false },
  ])
})

test('automatic memory saves are idempotent and keep preferences global', async () => {
  const records = []
  const auditEvents = []
  const database = {
    async query(sql, values = []) {
      if (sql.includes('SELECT 1 FROM projects')) {
        const owned = values[0] === 'project-1' && values[1] === 'user-1'
        return { rowCount: owned ? 1 : 0, rows: owned ? [{}] : [] }
      }
      if (sql.includes('FROM memory_records') && sql.includes('lower(content)')) {
        const found = records.some((item) =>
          item.userId === values[0] && item.projectId === values[1] &&
          item.kind === values[2] && item.content.toLowerCase() === values[3].toLowerCase())
        const row = records.find((item) => item.userId === values[0] && item.projectId === values[1] && item.kind === values[2] && item.content.toLowerCase() === values[3].toLowerCase()); return { rowCount: found ? 1 : 0, rows: found ? [{ id: row.id, kind: row.kind, content: row.content, source: row.source, project_id: row.projectId, status: row.status }] : [] }
      }
      if (sql.includes('UPDATE memory_records')) {
        const row = records.find((item) => item.id === values[0])
        row.status = 'approved'; row.source = 'chat:explicit'; row.projectId = null
        return { rowCount: 1, rows: [{ id: row.id, kind: row.kind, content: row.content, source: row.source, project_id: null, status: row.status }] }
      }
      if (sql.includes('INSERT INTO memory_records')) {
        const row = {
          id: `memory-${records.length + 1}`,
          userId: values[0],
          kind: values[1],
          content: values[2],
          source: values[3],
          projectId: values[4],
          status: values[5],
          provenance: JSON.parse(values[6]),
        }
        records.push(row)
        return { rowCount: 1, rows: [row] }
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        auditEvents.push(values)
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const input = {
    userId: 'user-1',
    projectId: 'project-1',
    message: 'I like simple English. My business is SkinSnap, I sell in UK.',
    database,
  }
  const first = await saveAutomaticMemories(input)
  const second = await saveAutomaticMemories(input)

  assert.equal(first.length, 3)
  assert.equal(first.every(({ status }) => status === 'pending'), true)
  assert.equal(second.length, 0)
  assert.equal(records.find(({ kind }) => kind === 'preference').projectId, null)
  assert.equal(records.filter(({ projectId }) => projectId === 'project-1').length, 2)
  assert.equal(auditEvents.length, 1)
})


test('explicit arbitrary code word is approved with provenance; inferred memory stays pending', () => {
  assert.deepEqual(extractDurableMemories('Remember my code word is mango-731.'), [
    { kind: 'fact', content: 'Code word: mango-731', explicit: true },
  ])
  assert.deepEqual(extractDurableMemories('Remember that the blue folder belongs to the Lagos project.'), [
    { kind: 'fact', content: 'The blue folder belongs to the Lagos project', explicit: true },
  ])
})

test('cross-chat recall: explicit code word answers in a fresh chat', () => {
  assert.deepEqual(explicitMemoryRequest('Remember my code word is mango-731'),
    [{ kind: 'fact', content: 'Code word: mango-731', explicit: true }])
  const saved = [{ content: 'Code word: mango-731', source: 'chat:explicit' }]
  assert.equal(memoryRecallReply('What is my code word?', saved), 'Your code word is mango-731.')
  assert.match(memoryRecallReply('What did I ask you to remember?', saved), /mango-731/)
  assert.match(memoryRecallReply('What is my code word?', []), /haven't asked/)
  assert.equal(memoryRecallReply('Teach me Hooke law', saved), null)
})

test('memory save phrasings all normalize to the same approved code word', () => {
  const phrasings = [
    'Remember my code word is mango-731',
    'Please remember: my code word is mango-731.',
    'Biz, can you remember my codeword = mango-731?',
    'I want you to remember mango-731 as my code word',
    "Don't forget my code word is mango-731",
    'My code word is mango-731, remember it',
    'Save this: mango-731 is my code word',
  ]
  for (const phrasing of phrasings) {
    assert.deepEqual(explicitMemoryRequest(phrasing),
      [{ kind: 'fact', content: 'Code word: mango-731', explicit: true }], phrasing)
  }
})

test('memory recall phrasings deterministically answer approved code word in fresh chat', () => {
  const saved = [{ content: 'Code word: mango-731', source: 'chat:explicit', status: 'approved' }]
  const phrasings = [
    'What is my code word?',
    "What's my codeword?",
    'Tell me my code word',
    'Do you remember the code word I gave you?',
    'What code word did I ask you to remember?',
    'Remind me of my code word',
    'Wetin be my code word?',
    'What did I ask you to remember?',
    'What have you saved for me?',
    'Show me everything you remember',
    'Did I ask you to remember anything?',
  ]
  for (const phrasing of phrasings) {
    assert.match(memoryRecallReply(phrasing, saved), /mango-731/, phrasing)
  }
  assert.equal(memoryRecallReply("Do you remember Hooke's law?", saved), null)
  assert.equal(memoryRecallReply('My code word is another-123', saved), null)
})

test('legacy code-word formats recall, pending never leaks, newest approved wins', () => {
  assert.equal(
    memoryRecallReply('What is my code word?', [{ content: 'This code for later: mango-731', source: 'chat', status: 'approved' }]),
    'Your code word is mango-731.',
  )
  assert.match(
    memoryRecallReply('What is my code word?', [{ content: 'Code word: pending-1', source: 'chat:auto', status: 'pending' }]),
    /haven't asked/,
  )
  assert.equal(
    memoryRecallReply('What is my code word?', [
      { content: 'Code word: old-1', source: 'chat:explicit', status: 'approved', updated_at: '2026-12-19T00:00:00Z' },
      { content: 'My code word is new-2', source: 'chat:explicit', status: 'approved', updated_at: '2026-12-20T00:00:00Z' },
    ]),
    'Your code word is new-2.',
  )
})

test('legacy mango prompt saves only canonical code word, never instruction tail', () => {
  const prompts = [
    'Please remember this code for later: mango-731. Save it to your memory and confirm once saved.',
    'Please remember this code for later: mango-731. Save it to your memory and confirm once you have remembered it.',
    'Remember this code for later: mango-731 and confirm once saved',
    'Remember mango-731 as the code for later. Add it to your memory. Tell me once saved.',
  ]
  for (const prompt of prompts) {
    assert.deepEqual(explicitMemoryRequest(prompt),
      [{ kind: 'fact', content: 'Code word: mango-731', explicit: true }], prompt)
  }
  assert.equal(explicitMemoryRequest('Save it to your memory and confirm once saved.'), null)
  assert.deepEqual(extractDurableMemories('Confirm once you have remembered it.'), [])
})

test('legacy mango rows and malformed fragments recall cleanly across phrasings', () => {
  const legacy = [
    { content: 'It to your memory and confirm once you have remembered it', source: 'chat:explicit', status: 'approved', updated_at: '2026-12-20T11:21:43Z' },
    { content: 'It to your memory and confirm once saved', source: 'chat:explicit', status: 'approved', updated_at: '2026-12-20T11:08:34Z' },
    { content: 'This code for later: mango-731', source: 'chat:explicit', status: 'approved', updated_at: '2026-12-20T11:08:34Z' },
  ]
  const phrasings = [
    'What is my code word?',
    'Wetin be my code word?',
    'What is that exact code?',
    'Please check your saved Memory. In an earlier chat I asked you to remember a code for later, and you confirmed you saved it to memory. What is that exact code?',
    'What code for later did I ask you to remember?',
    'Check your saved memory and tell me the code',
  ]
  for (const phrasing of phrasings) {
    assert.equal(memoryRecallReply(phrasing, legacy), 'Your code word is mango-731.', phrasing)
  }
  const broad = memoryRecallReply('What did I ask you to remember?', legacy)
  assert.equal(broad, "Here's what you asked me to remember:\n- Code word: mango-731")
  assert.doesNotMatch(broad, /confirm once/)
  assert.equal(memoryRecallReply('What is the exact code for this function?', legacy), null)
})

test('specific approved memory recall generalizes beyond code word', () => {
  const saved = [{ content: 'Favourite colour: blue', source: 'chat:explicit', status: 'approved' }]
  assert.equal(memoryRecallReply('What is my favourite colour?', saved), 'Your favourite colour is blue.')
  assert.equal(memoryRecallReply('Tell me my favourite colour', saved), 'Your favourite colour is blue.')
  assert.equal(memoryRecallReply('What is my favourite food?', saved), null)
})

test('explicit save promotes pending inferred copy to approved global memory', async () => {
  const records = [{
    id: 'memory-pending', userId: 'user-1', projectId: 'project-1', kind: 'fact',
    content: 'Code word: mango-731', source: 'chat:auto', status: 'pending',
  }]
  const database = {
    async query(sql, values = []) {
      if (sql.includes('SELECT 1 FROM projects')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM memory_records') && sql.includes('lower(content)')) {
        const row = records[0]
        return { rowCount: 1, rows: [{ id: row.id, kind: row.kind, content: row.content, source: row.source, project_id: row.projectId, status: row.status }] }
      }
      if (sql.includes('UPDATE memory_records')) {
        const row = records[0]
        row.status = 'approved'; row.source = 'chat:explicit'; row.projectId = null
        return { rowCount: 1, rows: [{ id: row.id, kind: row.kind, content: row.content, source: row.source, project_id: null, status: row.status }] }
      }
      if (sql.includes('INSERT INTO audit_logs')) return { rowCount: 1, rows: [] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
  const saved = await saveAutomaticMemories({
    userId: 'user-1', projectId: 'project-1',
    message: 'Remember my code word is mango-731', database,
  })
  assert.equal(saved.length, 1)
  assert.equal(records[0].status, 'approved')
  assert.equal(records[0].projectId, null)
  assert.equal(records[0].source, 'chat:explicit')
})

test('exact-only recall returns the stored value alone, across phrasings', () => {
  const saved = [
    { content: 'Code word: mango-731', source: 'chat:explicit', status: 'approved' },
    { content: 'Favourite colour: blue', source: 'chat:explicit', status: 'approved' },
  ]
  for (const phrasing of [
    'What is my code word? Reply with the exact code only.',
    'Reply with the exact code only',
    'Exact code only',
    'Just the code word please',
    'Give me only my code word',
    'Answer only with my code word',
    'Tell me my code word, nothing else',
    'My code word only, no extra words',
  ]) assert.equal(memoryRecallReply(phrasing, saved), 'mango-731', phrasing)
  assert.equal(memoryRecallReply('What is my favourite colour? Exact answer only.', saved), 'blue')
  assert.equal(memoryRecallReply('Tell me only my favourite colour', saved), 'blue')
  // Without the exact-only instruction the normal sentence stays.
  assert.equal(memoryRecallReply('What is my code word?', saved), 'Your code word is mango-731.')
  // Programming-code requests never hijack the memory lane.
  assert.equal(memoryRecallReply('What is the exact code for this function? Reply exact only.', saved), null)
  // Broad exact-only recall is the stored contents alone, no heading/bullets.
  assert.equal(
    memoryRecallReply('What did I ask you to remember? Exact only.', [saved[0]]),
    'Code word: mango-731',
  )
})
