import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILTIN_PLUGINS,
  getActivePluginContext,
  installCustomPlugin,
  listUserPlugins,
  removeCustomPlugin,
  setPluginEnabled,
  validatePluginDefinition,
} from './service.js'

function createFakeDatabase(initialRows = []) {
  const rows = [...initialRows]
  return {
    rows,
    async query(sql, params = []) {
      if (/FROM user_plugins/i.test(sql) && /SELECT/i.test(sql)) {
        const [userId] = params
        return { rows: rows.filter((row) => row.user_id === userId) }
      }
      if (/INSERT INTO user_plugins/i.test(sql)) {
        const isBuiltin = /'builtin'/.test(sql)
        const [userId, pluginId, name, description, version] = params
        const source = isBuiltin ? 'builtin' : 'custom'
        const enabled = isBuiltin ? params[5] : params[5]
        const manifestJson = params[6]
        const manifest = typeof manifestJson === 'string' ? JSON.parse(manifestJson) : manifestJson
        const idx = rows.findIndex((row) => row.user_id === userId && row.plugin_id === pluginId)
        const nextRow = {
          user_id: userId,
          plugin_id: pluginId,
          name,
          description,
          version,
          source: source || 'builtin',
          enabled,
          manifest,
          updated_at: '2026-12-08T10:00:00.000Z',
        }
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...nextRow }
          return { rows: [rows[idx]] }
        }
        rows.push(nextRow)
        return { rows: [nextRow] }
      }
      if (/UPDATE user_plugins/i.test(sql)) {
        const [userId, pluginId, enabled] = params
        const row = rows.find((item) => item.user_id === userId && item.plugin_id === pluginId)
        if (!row) return { rows: [] }
        row.enabled = enabled
        row.updated_at = '2026-12-08T10:00:00.000Z'
        return { rows: [row] }
      }
      if (/DELETE FROM user_plugins/i.test(sql)) {
        const [userId, pluginId] = params
        const idx = rows.findIndex((row) => row.user_id === userId && row.plugin_id === pluginId)
        if (idx < 0) return { rowCount: 0 }
        rows.splice(idx, 1)
        return { rowCount: 1 }
      }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }
}

test('validatePluginDefinition normalizes valid custom plugin manifests and rejects reserved ids', () => {
  const valid = validatePluginDefinition({
    name: 'Growth Ops',
    description: 'Automates research and outreach drafts.',
    rules: ['Always verify source URLs.'],
    skills: ['manage-linkedin'],
    mcpToolHints: ['notion', 'slack'],
  })
  assert.equal(valid.pluginId, 'growth-ops')
  assert.equal(valid.source, 'custom')
  assert.deepEqual(valid.manifest.skills, ['manage-linkedin'])
  assert.deepEqual(valid.manifest.mcpToolHints, ['notion', 'slack'])

  assert.throws(
    () => validatePluginDefinition({ pluginId: BUILTIN_PLUGINS[0].pluginId, name: 'Duplicate' }),
    /reserved by a built-in plugin/i,
  )
})

test('listUserPlugins, setPluginEnabled, installCustomPlugin, and removeCustomPlugin manage per-user plugins', async () => {
  const database = createFakeDatabase()
  const initial = await listUserPlugins({ userId: 'user-1', database })
  assert.equal(initial.length, BUILTIN_PLUGINS.length)
  assert.equal(initial.find((item) => item.pluginId === 'autonomous-work-ops')?.enabled, true)

  const disabled = await setPluginEnabled({
    userId: 'user-1',
    pluginId: 'autonomous-work-ops',
    enabled: false,
    database,
  })
  assert.equal(disabled.enabled, false)

  const custom = await installCustomPlugin({
    userId: 'user-1',
    definition: {
      name: 'Customer Support Pro',
      description: 'Drafts empathetic support replies.',
      rules: ['Lead with empathy and clear next steps.'],
      mcpToolHints: ['gmail', 'slack'],
    },
    database,
  })
  assert.equal(custom.pluginId, 'customer-support-pro')
  assert.equal(custom.enabled, true)

  const activeContext = await getActivePluginContext({ userId: 'user-1', database })
  assert.match(activeContext.context, /Customer Support Pro/)
  assert.doesNotMatch(activeContext.context, /Autonomous Work Ops/)
  assert.ok(activeContext.mcpToolHints.includes('gmail'))

  const removed = await removeCustomPlugin({
    userId: 'user-1',
    pluginId: 'customer-support-pro',
    database,
  })
  assert.equal(removed.deleted, true)
})
