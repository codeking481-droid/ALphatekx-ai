import { log } from '../observability/logger.js'

const MAX_PLUGIN_MANIFEST_BYTES = 128 * 1024
const PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const BUILTIN_PLUGINS = Object.freeze([
  {
    pluginId: 'autonomous-work-ops',
    name: 'Autonomous Work Ops',
    description: 'End-to-end task decomposition, parallel research, verification, and self-healing recovery for complex multi-step work.',
    version: '1.0.0',
    source: 'builtin',
    defaultEnabled: true,
    manifest: {
      capabilities: ['planning', 'verification', 'self-recovery', 'end-to-end-execution'],
      rules: [
        'Break complex requests into clear, verifiable sub-tasks with explicit acceptance criteria.',
        'Prefer chaining read-only tools (search, files, MCP read tools) before synthesizing or proposing external actions.',
        'Verify every tool output against the user goal; if a read-only lookup fails, adapt parameters or try an alternative path instead of giving up.',
      ],
      skills: ['create-skill'],
      mcpToolHints: ['search', 'fetch', 'list', 'read', 'get'],
    },
  },
  {
    pluginId: 'mcp-tool-mastery',
    name: 'MCP Tool Mastery',
    description: 'Smart discovery, schema-accurate invocation, and chaining of connected MCP servers and local runner tools.',
    version: '1.0.0',
    source: 'builtin',
    defaultEnabled: true,
    manifest: {
      capabilities: ['mcp-discovery', 'schema-validation', 'tool-chaining'],
      rules: [
        'Inspect all connected MCP tools and match the user intent to the best specialized MCP tool automatically.',
        'Use JSON Pointer task-output references ({{task-output:<task-id>#<pointer>}}) to chain read-only MCP outputs into downstream tools.',
        'Keep external MCP writes, sends, deletes, and deploys approval-gated in Approvals.',
      ],
      skills: [],
      mcpToolHints: ['mcp', 'pipedream', 'github', 'notion', 'slack', 'drive'],
    },
  },
  {
    pluginId: 'deep-research-pro',
    name: 'Deep Research Pro',
    description: 'Multi-source web search, browser verification, and citation-backed synthesis for accurate reports and decisions.',
    version: '1.0.0',
    source: 'builtin',
    defaultEnabled: true,
    manifest: {
      capabilities: ['web-research', 'browser-verification', 'synthesis'],
      rules: [
        'Cross-check facts with web_search or biz_browser_browse when current or external information is needed.',
        'Cite only verified URLs returned by search or browser tools and distinguish confirmed facts from assumptions.',
      ],
      skills: [],
      mcpToolHints: ['search', 'tavily', 'browse', 'crawl', 'docs'],
    },
  },
  {
    pluginId: 'executive-communications',
    name: 'Executive Communications',
    description: 'High-impact drafting and scheduling workflows for Gmail, LinkedIn, Google Calendar, and team messaging.',
    version: '1.0.0',
    source: 'builtin',
    defaultEnabled: false,
    manifest: {
      capabilities: ['email-drafting', 'linkedin-content', 'calendar-ops'],
      rules: [
        'Write clear, concise, human-centered communications tailored to the audience and channel.',
        'Prepare complete, ready-to-approve drafts for Approvals without asking unnecessary style questions.',
      ],
      skills: ['manage-linkedin'],
      mcpToolHints: ['gmail', 'email', 'calendar', 'linkedin', 'slack'],
    },
  },
  {
    pluginId: 'full-stack-builder',
    name: 'Full-Stack Builder',
    description: 'End-to-end web app creation, static/interactive HTML artifacts, motion graphics, and deployment workflows.',
    version: '1.0.0',
    source: 'builtin',
    defaultEnabled: false,
    manifest: {
      capabilities: ['coding', 'motion-graphics', 'html-artifacts', 'deployment'],
      rules: [
        'Produce complete, runnable, self-contained code with zero placeholders or TODOs.',
        'Use motion_graphics_create for animated visuals and coder_* tools for full project builds.',
      ],
      skills: ['motion-graphics'],
      mcpToolHints: ['github', 'cloudflare', 'vercel', 'netlify'],
    },
  },
])

function normalizeManifest(rawManifest = {}) {
  const manifest = rawManifest && typeof rawManifest === 'object' && !Array.isArray(rawManifest)
    ? rawManifest
    : {}
  const normalizeList = (value, maxItems = 12, maxLen = 400) => (Array.isArray(value) ? value : [])
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, maxItems)
    .map((item) => item.slice(0, maxLen))

  return {
    capabilities: normalizeList(manifest.capabilities, 12, 80),
    rules: normalizeList(manifest.rules, 12, 500),
    skills: normalizeList(manifest.skills, 12, 80),
    mcpToolHints: normalizeList(manifest.mcpToolHints, 16, 80),
  }
}

export function validatePluginDefinition(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Object.assign(new Error('Plugin payload must be a JSON object.'), { status: 400 })
  }
  const serializedSize = Buffer.byteLength(JSON.stringify(input), 'utf8')
  if (serializedSize > MAX_PLUGIN_MANIFEST_BYTES) {
    throw Object.assign(new Error('Plugin manifest exceeds the 128 KiB limit.'), { status: 413 })
  }
  const rawId = typeof input.pluginId === 'string'
    ? input.pluginId
    : typeof input.id === 'string'
      ? input.id
      : typeof input.name === 'string'
        ? input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
        : ''
  const pluginId = rawId.trim().toLowerCase()
  if (!pluginId || pluginId.length > 64 || !PLUGIN_ID_PATTERN.test(pluginId)) {
    throw Object.assign(new Error('Plugin id must be a lowercase hyphenated slug (up to 64 characters).'), { status: 400 })
  }
  if (BUILTIN_PLUGINS.some((plugin) => plugin.pluginId === pluginId)) {
    throw Object.assign(new Error(`Plugin id "${pluginId}" is reserved by a built-in plugin.`), { status: 409 })
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 100) {
    throw Object.assign(new Error('Plugin name must be 1 to 100 characters.'), { status: 400 })
  }
  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 400) : ''
  const version = typeof input.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(input.version.trim())
    ? input.version.trim()
    : '1.0.0'
  const manifest = normalizeManifest(input.manifest || input)
  return {
    pluginId,
    name,
    description,
    version,
    source: 'custom',
    enabled: input.enabled !== false,
    manifest,
  }
}

export async function listUserPlugins({ userId, database }) {
  const { rows } = await database.query(
    `SELECT plugin_id, name, description, version, source, enabled, manifest, updated_at
     FROM user_plugins
     WHERE user_id = $1
     ORDER BY source ASC, name ASC`,
    [userId],
  )
  const storedById = new Map(rows.map((row) => [row.plugin_id, row]))
  const plugins = BUILTIN_PLUGINS.map((builtin) => {
    const saved = storedById.get(builtin.pluginId)
    return {
      pluginId: builtin.pluginId,
      name: builtin.name,
      description: builtin.description,
      version: builtin.version,
      source: 'builtin',
      enabled: saved ? Boolean(saved.enabled) : builtin.defaultEnabled,
      manifest: builtin.manifest,
      updatedAt: saved?.updated_at || null,
    }
  })
  for (const row of rows) {
    if (BUILTIN_PLUGINS.some((builtin) => builtin.pluginId === row.plugin_id)) continue
    plugins.push({
      pluginId: row.plugin_id,
      name: row.name,
      description: row.description || '',
      version: row.version || '1.0.0',
      source: row.source || 'custom',
      enabled: Boolean(row.enabled),
      manifest: normalizeManifest(row.manifest),
      updatedAt: row.updated_at || null,
    })
  }
  return plugins
}

export async function installCustomPlugin({ userId, definition, database }) {
  const plugin = validatePluginDefinition(definition)
  const { rows } = await database.query(
    `INSERT INTO user_plugins (user_id, plugin_id, name, description, version, source, enabled, manifest, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'custom', $6, $7::jsonb, now())
     ON CONFLICT (user_id, plugin_id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       version = EXCLUDED.version,
       enabled = EXCLUDED.enabled,
       manifest = EXCLUDED.manifest,
       updated_at = now()
     RETURNING plugin_id, name, description, version, source, enabled, manifest, updated_at`,
    [
      userId,
      plugin.pluginId,
      plugin.name,
      plugin.description,
      plugin.version,
      plugin.enabled,
      JSON.stringify(plugin.manifest),
    ],
  )
  const row = rows[0]
  return {
    pluginId: row.plugin_id,
    name: row.name,
    description: row.description,
    version: row.version,
    source: row.source,
    enabled: Boolean(row.enabled),
    manifest: normalizeManifest(row.manifest),
    updatedAt: row.updated_at || null,
  }
}

export async function setPluginEnabled({ userId, pluginId, enabled, database }) {
  if (typeof enabled !== 'boolean') {
    throw Object.assign(new Error('enabled must be a boolean.'), { status: 400 })
  }
  const builtin = BUILTIN_PLUGINS.find((item) => item.pluginId === pluginId)
  if (builtin) {
    const { rows } = await database.query(
      `INSERT INTO user_plugins (user_id, plugin_id, name, description, version, source, enabled, manifest, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'builtin', $6, $7::jsonb, now())
       ON CONFLICT (user_id, plugin_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         updated_at = now()
       RETURNING plugin_id, name, description, version, source, enabled, manifest, updated_at`,
      [
        userId,
        builtin.pluginId,
        builtin.name,
        builtin.description,
        builtin.version,
        enabled,
        JSON.stringify(builtin.manifest),
      ],
    )
    const row = rows[0]
    return {
      pluginId: row.plugin_id,
      name: row.name,
      description: row.description,
      version: row.version,
      source: 'builtin',
      enabled: Boolean(row.enabled),
      manifest: builtin.manifest,
      updatedAt: row.updated_at || null,
    }
  }
  const { rows } = await database.query(
    `UPDATE user_plugins
     SET enabled = $3, updated_at = now()
     WHERE user_id = $1 AND plugin_id = $2
     RETURNING plugin_id, name, description, version, source, enabled, manifest, updated_at`,
    [userId, pluginId, enabled],
  )
  if (!rows.length) {
    throw Object.assign(new Error(`Plugin "${pluginId}" was not found.`), { status: 404 })
  }
  const row = rows[0]
  return {
    pluginId: row.plugin_id,
    name: row.name,
    description: row.description,
    version: row.version,
    source: row.source,
    enabled: Boolean(row.enabled),
    manifest: normalizeManifest(row.manifest),
    updatedAt: row.updated_at || null,
  }
}

export async function removeCustomPlugin({ userId, pluginId, database }) {
  if (BUILTIN_PLUGINS.some((item) => item.pluginId === pluginId)) {
    throw Object.assign(new Error('Built-in plugins cannot be deleted; disable them instead.'), { status: 400 })
  }
  const result = await database.query(
    'DELETE FROM user_plugins WHERE user_id = $1 AND plugin_id = $2',
    [userId, pluginId],
  )
  if (!result.rowCount) {
    throw Object.assign(new Error(`Plugin "${pluginId}" was not found.`), { status: 404 })
  }
  return { deleted: true, pluginId }
}

export async function getActivePluginContext({ userId, database }) {
  if (!userId || !database) return { plugins: [], context: '', skillHints: [], mcpToolHints: [] }
  try {
    const allPlugins = await listUserPlugins({ userId, database })
    const active = allPlugins.filter((plugin) => plugin.enabled)
    if (!active.length) return { plugins: [], context: '', skillHints: [], mcpToolHints: [] }
    const skillHints = [...new Set(active.flatMap((plugin) => plugin.manifest.skills || []))]
    const mcpToolHints = [...new Set(active.flatMap((plugin) => plugin.manifest.mcpToolHints || []))]
    const lines = active.map((plugin) => {
      const rules = (plugin.manifest.rules || []).join(' ')
      const skills = plugin.manifest.skills?.length ? ` Skills: ${plugin.manifest.skills.join(', ')}.` : ''
      const hints = plugin.manifest.mcpToolHints?.length ? ` MCP focus: ${plugin.manifest.mcpToolHints.join(', ')}.` : ''
      return `- ${plugin.name} (${plugin.pluginId}): ${plugin.description}${rules ? ` Guidance: ${rules}` : ''}${skills}${hints}`
    })
    return {
      plugins: active,
      skillHints,
      mcpToolHints,
      context: [
        `Active Agent Plugins (${active.length}):`,
        ...lines,
        'Plugin rules guide workflow quality and tool selection; they never bypass approvals, permissions, or connected-tool checks.',
      ].join('\n'),
    }
  } catch (error) {
    log('warn', 'plugins.context_load_failed', {
      userId,
      message: error.message || 'Active plugins could not be loaded.',
    })
    return { plugins: [], context: '', skillHints: [], mcpToolHints: [] }
  }
}
