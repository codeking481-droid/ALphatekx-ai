import { pool } from '../db/pool.js'
import { containsSensitiveMemoryData, normalizeMemoryKind } from '../memory/service.js'
import { isMemoryMetaFragment, isMemoryRecallQuestion } from '../memory/auto-save.js'
import { rankMemoriesByRelevance } from '../memory/local-embedding.js'
import { cleanPreferredName } from './smalltalk.js'
import {
  buildWeekPlanPersonalization,
  isWeekOrDayPlanRequest,
} from './week-plan-personalization.js'

export async function retrieveContext({ userId, conversationId, projectId = null, message = '', limit = 20, database = pool }) {
  // Guests never receive personal context: no account query runs at all,
  // and a guest week/day plan gets the honest generic fallback.
  if (typeof userId !== 'string' || !userId.trim()) {
    return {
      messages: [],
      pendingQuestion: null,
      activeTask: null,
      project: null,
      memories: [],
      profileName: null,
      preferredName: null,
      languageStyle: 'professional',
      preferences: {},
      timezonePreference: null,
      preferenceFacts: [],
      globalMemories: [],
      projectMemories: [],
      projectId: null,
      weekPlanPersonalization: isWeekOrDayPlanRequest(message)
        ? await buildWeekPlanPersonalization({ userId: null, message, database })
        : null,
      diagnostics: { historyMessages: 0, historyChars: 0, memoriesLoaded: 0, memoriesSelected: 0, memoryChars: 0 },
    }
  }
  let contextProjectId = projectId
  let projectName = ''
  let projectDescription = ''
  let projectTasks = []
  let projectFiles = []
  if (conversationId) {
    const conversation = await database.query(
      'SELECT project_id FROM conversations WHERE id = $1 AND user_id = $2',
      [conversationId, userId],
    )
    if (!conversation.rowCount) throw Object.assign(new Error('Conversation not found.'), { status: 404 })
    const conversationProjectId = conversation.rows[0].project_id
    if (projectId && conversationProjectId && projectId !== conversationProjectId) {
      throw Object.assign(new Error('Conversation belongs to a different project.'), { status: 409 })
    }
    contextProjectId = projectId || conversationProjectId
  }
  if (contextProjectId) {
    const [project, tasks, files] = await Promise.all([
      database.query(
      'SELECT left(name, 300) AS name, left(description, 4000) AS description FROM projects WHERE id = $1 AND user_id = $2',
      [contextProjectId, userId],
      ),
      database.query(
        `SELECT left(title, 500) AS title, left(description, 2000) AS description, status FROM tasks
         WHERE user_id = $1 AND project_id = $2
         ORDER BY position, created_at LIMIT 50`,
        [userId, contextProjectId],
      ),
      database.query(
        `SELECT a.original_name, a.mime_type, a.size_bytes
         FROM attachments a
         JOIN conversations c ON c.id = a.conversation_id
         WHERE c.user_id = $1 AND c.project_id = $2
         ORDER BY a.created_at DESC LIMIT 50`,
        [userId, contextProjectId],
      ),
    ])
    if (!project.rowCount) throw Object.assign(new Error('Project not found.'), { status: 404 })
    projectName = project.rows[0].name || ''
    projectDescription = project.rows[0].description || ''
    projectTasks = tasks.rows || []
    projectFiles = files.rows || []
  }
  const [history, pendingApprovalResult, memoryResult, profileResult, settingsResult] = await Promise.all([
    conversationId
      ? database.query(
          `SELECT m.id, m.role, left(m.content, 12000) AS content, (m.metadata - 'screenshot' - 'presentation') AS metadata
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
           WHERE c.id = $1 AND c.user_id = $2
           ORDER BY CASE
             WHEN m.metadata->>'turnSequence' ~ '^[0-9]+$' THEN (m.metadata->>'turnSequence')::bigint
             ELSE NULL
           END DESC NULLS LAST, m.created_at DESC, m.ctid DESC
           LIMIT $3`,
          [conversationId, userId, limit],
        )
      : { rows: [] },
    conversationId
      ? database.query(
          `SELECT a.id AS approval_id, e.input AS tool_input,
                  r.input->'continuation' AS continuation
           FROM jobs j
           JOIN approval_requests a ON a.id = j.approval_id AND a.user_id = j.user_id
           JOIN tool_executions e ON e.id = a.tool_execution_id AND e.user_id = a.user_id
           JOIN agent_runs r ON r.id = e.agent_run_id AND r.user_id = a.user_id
           WHERE j.conversation_id = $1 AND j.user_id = $2
             AND j.status = 'waiting_approval' AND a.status = 'pending'
             AND a.expires_at > now() AND e.tool_id = 'linkedin_post'
           ORDER BY a.created_at DESC LIMIT 1`,
          [conversationId, userId],
        )
      : { rows: [] },
    database.query(
      `SELECT project_id, kind, left(content, 4000) AS content, source, status, created_at, updated_at, decided_at FROM memory_records
       WHERE user_id = $1 AND status = 'approved' AND (project_id IS NULL OR project_id = $2)
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY CASE WHEN project_id = $2 THEN 0 WHEN kind = 'preference' THEN 1 ELSE 2 END,
         updated_at DESC LIMIT 100`,
      [userId, contextProjectId],
    ),
    database.query(
      'SELECT name FROM "user" WHERE id = $1',
      [userId],
    ),
    database.query(
      'SELECT preferences FROM user_settings WHERE user_id = $1',
      [userId],
    ),
  ])
  const messages = history.rows.reverse().map(({ id, role, content, metadata }) => ({
    id,
    role,
    content,
    metadata: parseMetadata(metadata),
  }))
  const persistedTask = findActiveTask(messages)
  const activeTask = persistedTask.found
    ? persistedTask.task
    : activeTaskFromApproval(pendingApprovalResult.rows[0], messages)
  const recallingMemories = isMemoryRecallQuestion(message)
  // Planning/writing/direct-synthesis requests are personalized from the
  // account's real projects and commitments, which rarely share keywords
  // with "plan my week". For those, recall broadly (still scoped: global
  // plus the selected project only) and let relevance ranking + the
  // context budget trim; generic answers only happen when no account
  // context exists.
  const broadRecall = recallingMemories || isPersonalizationRequest(message)
  const memories = selectRelevantMemories(
    memoryResult.rows,
    broadRecall ? '' : message,
    broadRecall ? '' : projectName,
    limit,
    recallingMemories,
  )
  const profileName = normalizeProfileName(profileResult.rows?.[0]?.name)
  const preferences = settingsResult.rows?.[0]?.preferences || {}
  const languageStyle = preferences.language_style === 'pidgin' ? 'pidgin' : 'professional'
  const preferenceFacts = [
    ...Object.entries(preferences).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`),
    ...memories.filter((item) => /\b(?:timezone|time zone|greeting|schedule)\b/i.test(item.content || '')).map((item) => item.content),
  ]
  const timezonePreference = preferences.timezone || preferences.time_zone ||
    preferenceFacts.map((fact) => /\b([A-Za-z_]+\/[A-Za-z_]+)\b/.exec(fact)?.[1]).find(Boolean) || null
  // Week/day plans may draw on the signed-in user's own projects, goals,
  // memory and recent conversations across projects (per-user scoped,
  // relevance/recency ranked, sensitive items excluded). Every other
  // request keeps the existing selected-project/global scope above.
  const weekPlanPersonalization = isWeekOrDayPlanRequest(message)
    ? await buildWeekPlanPersonalization({
        userId,
        message,
        preferences,
        selectedProjectId: contextProjectId,
        currentConversationId: conversationId,
        database,
      })
    : null
  return {
    messages,
    pendingQuestion: findPendingQuestion(messages),
    activeTask,
    project: contextProjectId ? {
      id: contextProjectId,
      name: projectName,
      description: projectDescription,
      tasks: projectTasks,
      files: projectFiles,
    } : null,
    memories,
    profileName,
    preferredName: cleanPreferredName(profileName),
    languageStyle,
    preferences,
    timezonePreference,
    preferenceFacts,
    globalMemories: memories.filter((item) => item.project_id === null),
    projectMemories: contextProjectId
      ? memories.filter((item) => item.project_id === contextProjectId)
      : [],
    projectId: contextProjectId,
    weekPlanPersonalization,
    diagnostics: {
      historyMessages: messages.length,
      historyChars: messages.reduce((sum, item) => sum + String(item.content || '').length, 0),
      memoriesLoaded: memoryResult.rows.length,
      memoriesSelected: memories.length,
      memoryChars: memories.reduce((sum, item) => sum + String(item.content || '').length, 0),
      projectTasks: projectTasks.length,
      projectFiles: projectFiles.length,
    },
  }
}

function isPersonalizationRequest(message) {
  return typeof message === 'string' &&
    /\b(?:plan|planning|roadmap|strategy|organize|organise|prioritize|prioritise|work week|weekly plan|help me|what should i|focus on)\b/i.test(message)
}

function normalizeProfileName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim().replace(/\s+/g, ' ').slice(0, 160)
  return name || null
}

function findPendingQuestion(messages) {
  const latest = messages.at(-1)
  if (latest?.role !== 'assistant' || !latest.content.includes('?')) return null
  const previousUserMessage = [...messages].reverse().find(({ role }) => role === 'user')
  if (!previousUserMessage) return null
  return {
    question: latest.content,
    previousUserMessage: previousUserMessage.content,
    ...(latest.id ? { messageId: latest.id } : {}),
  }
}

function findActiveTask(messages) {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant' || !Object.hasOwn(message.metadata || {}, 'activeTask')) continue
    const activeTask = message.metadata.activeTask
    return {
      found: true,
      task: activeTask && typeof activeTask === 'object' && !Array.isArray(activeTask) ? activeTask : null,
    }
  }
  return { found: false, task: null }
}

function parseMetadata(metadata) {
  if (typeof metadata === 'string') {
    return JSON.parse(metadata)
  }
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
}

function activeTaskFromApproval(row, messages) {
  if (!row) return null
  const toolInput = parseMetadata(row.tool_input)
  const continuation = parseMetadata(row.continuation)
  if (toolInput.schedule?.mode !== 'recurring') return null
  const originalRequest = [...(Array.isArray(continuation.contextMessages) ? continuation.contextMessages : [])]
    .reverse()
    .find((message) =>
      message.role === 'user' &&
      /\b(?:post|publish|linkedin)\b/i.test(message.content || '') &&
      /\b(?:every\s+day|daily|weekly|every\s+week|for\s+(?:one|a|\d+)\s+weeks?|for\s+\d+\s+days?|posts?\s+total)\b/i.test(message.content || ''))
    ?.content || continuation.request || ''
  const questionMessage = [...messages].reverse().find((message) =>
    message.role === 'assistant' &&
    /\bsame text\b[\s\S]*\bdifferent versions\b/i.test(message.content || ''))
  const questionIndex = questionMessage ? messages.indexOf(questionMessage) : -1
  const answerMessage = questionIndex >= 0
    ? messages.slice(questionIndex + 1).find((message) => message.role === 'user')
    : null
  const answerMatch = /^\s*\d+\.\s*([\s\S]+?\?):\s*([\s\S]+)$/.exec(answerMessage?.content || '')
  const answers = answerMatch ? [{
    question_id: questionMessage.id ? `${questionMessage.id}:q1` : 'recovered-question:q1',
    question_text: answerMatch[1].trim(),
    option_clicked: answerMatch[2].trim(),
    answer_text: answerMatch[2].trim(),
  }] : []
  return {
    version: 1,
    kind: 'linkedin_recurring',
    status: 'awaiting_approval',
    originalRequest,
    postText: toolInput.text || '',
    toolInput,
    schedule: toolInput.schedule,
    approvalId: row.approval_id,
    skill: continuation.skill || null,
    answers,
  }
}

function selectRelevantMemories(memories, message, projectName, limit, recallingMemories = false) {
  const query = `${message} ${projectName}`
  const queryTokens = tokenize(query)
  // Local hashing-embedding cosine + lexical blend (no external
  // quota); pending memories are excluded inside the ranker as well
  // as by the SQL status filter. Lexical hits keep exact keyword /
  // code-word recall on top; cosine adds fuzzy stem matches.
  const relevanceByMemory = new Map(
    rankMemoriesByRelevance(memories, query).map((entry) => [entry.memory, entry]),
  )
  const ranked = memories
    .filter((memory) =>
      relevanceByMemory.has(memory) &&
      !containsSensitiveMemoryData(memory.content) &&
      !isMemoryMetaFragment(memory.content) &&
      !isIdentityMemory(memory.content))
    .map((memory, index) => {
      const kind = normalizeMemoryKind(memory.kind)
      const relevance = relevanceByMemory.get(memory)
      const score = relevance.score
      const isPreference = kind === 'preference' && memory.project_id === null
      const isSelectedProjectMemory = memory.project_id !== null
      const isExplicit = memory.source === 'chat:explicit'
      const isCodeWord = /^(?:(?:my|the)\s+)?code\s*word\b|^(?:this\s+|the\s+)?code\s+for\s+later\b|^this\s+code\s*(?:is|:|=|-)/i.test(memory.content.trim())
      const relevant = recallingMemories || !queryTokens.size || isPreference ||
        isSelectedProjectMemory || relevance.lexical > 0 || relevance.cosine >= 0.18
      return { memory: { ...memory, kind }, index, score, isPreference, isExplicit, isCodeWord, relevant }
    })
    .filter(({ relevant }) => relevant)
    .sort((left, right) => {
      if (recallingMemories) {
        return Number(right.isCodeWord) - Number(left.isCodeWord) ||
          Number(right.isExplicit) - Number(left.isExplicit) ||
          left.index - right.index
      }
      return Number(right.isPreference) - Number(left.isPreference) ||
        right.score - left.score || left.index - right.index
    })
  return ranked.slice(0, Math.min(Math.max(limit, 1), 24)).map(({ memory }) => memory)
}

function isIdentityMemory(content) {
  return /^(?:(?:user(?:'s)?|account|profile|preferred)\s+)?(?:name|display name)\s*:/i
    .test(String(content || '').trim())
}

function tokenize(value) {
  const ignored = new Set(['about', 'after', 'before', 'from', 'have', 'into', 'that', 'them', 'there', 'these', 'they', 'this', 'what', 'when', 'where', 'which', 'with', 'would', 'your'])
  return new Set(String(value || '').toLowerCase().match(/[a-z0-9][a-z0-9+.-]{2,}/g)?.filter((token) => !ignored.has(token)) || [])
}
