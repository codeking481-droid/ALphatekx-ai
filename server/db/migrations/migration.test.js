import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('initial migration defines isolated application data and encrypted credential columns', async () => {
  const migration = await readFile(new URL('./001_initial.sql', import.meta.url), 'utf8')
  for (const table of [
    '"user"', '"session"', '"account"', '"verification"', '"twoFactor"', 'user_settings',
    'conversations', 'messages', 'attachments', 'ai_providers', 'provider_configurations',
    'models', 'projects', 'tasks', 'agent_definitions', 'agent_runs', 'tool_definitions',
    'tool_executions', 'memory_records', 'approval_requests', 'audit_logs', 'integration_accounts', 'ai_usage_events',
  ]) {
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${escaped}`))
  }
  assert.match(migration, /"twoFactorEnabled" BOOLEAN/)
  assert.match(migration, /"failedVerificationCount" INTEGER NOT NULL DEFAULT 0/)
  assert.match(migration, /"lockedUntil" TIMESTAMPTZ/)
  assert.match(migration, /encrypted_credentials BYTEA NOT NULL/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
})

test('request observability migration adds correlation to AI usage without dropping data', async () => {
  const migration = await readFile(new URL('./002_request_observability.sql', import.meta.url), 'utf8')
  assert.match(migration, /ADD COLUMN IF NOT EXISTS request_id TEXT/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS ai_usage_request_idx/)
  assert.match(migration, /ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects\(id\) ON DELETE SET NULL/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('durable jobs migration adds restart-safe job state without destructive changes', async () => {
  const migration = await readFile(new URL('./003_durable_jobs.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS jobs/)
  for (const column of ['status', 'input', 'result', 'progress', 'attempts', 'cancel_requested_at', 'lease_owner', 'lease_expires_at', 'heartbeat_at']) {
    assert.match(migration, new RegExp(`\\b${column}\\b`))
  }
  assert.match(migration, /CREATE INDEX IF NOT EXISTS jobs_claim_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('web push migration stores encrypted device subscriptions per user without destructive changes', async () => {
  const migration = await readFile(new URL('./022_web_push_subscriptions.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS web_push_subscriptions/)
  assert.match(migration, /endpoint_hash TEXT PRIMARY KEY/)
  assert.match(migration, /encrypted_subscription BYTEA NOT NULL/)
  assert.match(migration, /credential_key_version TEXT NOT NULL/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS web_push_subscriptions_user_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('MCP tool catalog migration stores tool names and MCP server labels without destructive changes', async () => {
  const initialSchema = await readFile(new URL('./001_initial.sql', import.meta.url), 'utf8')
  const migration = await readFile(new URL('./024_mcp_tool_catalog.sql', import.meta.url), 'utf8')
  const toolDefinitions = initialSchema.match(/CREATE TABLE IF NOT EXISTS tool_definitions \(([\s\S]*?)\n\);/)
  assert.ok(toolDefinitions)
  assert.match(toolDefinitions[1], /id TEXT PRIMARY KEY/)
  assert.match(toolDefinitions[1], /description TEXT NOT NULL/)
  assert.match(toolDefinitions[1], /input_schema JSONB NOT NULL/)
  assert.doesNotMatch(toolDefinitions[1], /\bname\s+TEXT\b/)
  assert.match(migration, /ADD COLUMN IF NOT EXISTS name TEXT/)
  assert.match(migration, /ADD COLUMN IF NOT EXISTS mcp_server TEXT/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS tool_definitions_mcp_server_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('tool permission grants are scoped to a user, tool, and workspace without destructive changes', async () => {
  const migration = await readFile(new URL('./004_tool_permission_grants.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS tool_permission_grants/)
  assert.match(migration, /PRIMARY KEY \(user_id, tool_id, scope\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('open skills migration stores user-scoped enablement and pending approvals additively', async () => {
  const migration = await readFile(new URL('./005_open_skills.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS user_skills/)
  assert.match(migration, /PRIMARY KEY \(user_id, name\)/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS skill_install_requests/)
  assert.match(migration, /CHECK \(action IN \('install', 'enable'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('smart memory migration allows the four memory types without deleting existing records', async () => {
  const migration = await readFile(new URL('./006_smart_memory.sql', import.meta.url), 'utf8')
  for (const kind of ['fact', 'preference', 'project', 'lesson-learned']) {
    assert.match(migration, new RegExp(`'${kind}'`))
  }
  for (const legacyKind of ['conversation_context', 'project_context', 'task_history', 'agent_history']) {
    assert.match(migration, new RegExp(`'${legacyKind}'`))
  }
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('LinkedIn migration stores encrypted user credentials and short-lived approvals additively', async () => {
  const migration = await readFile(new URL('./007_linkedin_connections.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS linkedin_connections/)
  assert.match(migration, /token_encrypted BYTEA NOT NULL/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS linkedin_oauth_states/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS linkedin_action_approvals/)
  assert.match(migration, /CHECK \(action IN \('post', 'reply'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('BYOK plan foundation and scheduled posts migrations are additive and user-scoped', async () => {
  const plan = await readFile(new URL('./008_mcp_byok_plan.sql', import.meta.url), 'utf8')
  const scheduledPosts = await readFile(new URL('./009_scheduled_linkedin_posts.sql', import.meta.url), 'utf8')
  assert.match(plan, /CREATE TABLE IF NOT EXISTS user_plans/)
  assert.match(plan, /plan TEXT NOT NULL DEFAULT 'free'/)
  assert.match(plan, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.match(scheduledPosts, /CREATE TABLE IF NOT EXISTS scheduled_linkedin_posts/)
  assert.match(scheduledPosts, /REFERENCES tool_executions\(id\) ON DELETE SET NULL/)
  assert.match(scheduledPosts, /CHECK \(status IN \('pending', 'publishing', 'published', 'failed', 'cancelled'\)\)/)
  for (const migration of [plan, scheduledPosts]) {
    assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
  }
})

test('skill source migration stores display provenance without deleting existing data', async () => {
  const migration = await readFile(new URL('./010_skill_sources.sql', import.meta.url), 'utf8')
  assert.match(migration, /ALTER TABLE user_skills/)
  assert.match(migration, /ALTER TABLE skill_install_requests/)
  assert.match(migration, /source TEXT NOT NULL DEFAULT 'upload'/)
  assert.match(migration, /details->>'source'/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('skill supporting files migration adds inert file metadata without deleting existing data', async () => {
  const migration = await readFile(new URL('./011_skill_supporting_files.sql', import.meta.url), 'utf8')
  assert.match(migration, /ALTER TABLE skill_install_requests/)
  assert.match(migration, /ADD COLUMN IF NOT EXISTS supporting_files JSONB NOT NULL DEFAULT '\[\]'::jsonb/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('automation migration adds isolated tables and due indexes without destructive SQL', async () => {
  const migration = await readFile(new URL('./012_automations.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS automations/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS automation_runs/)
  assert.match(migration, /REFERENCES projects/)
  assert.match(migration, /CHECK \(status IN \('active', 'paused', 'deleted'\)\)/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS automations_due_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('Gmail migration adds a user-scoped duplicate ledger additively', async () => {
  const migration = await readFile(new URL('./013_gmail_email.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS gmail_sent_duplicates/)
  assert.match(migration, /UNIQUE \(user_id, fingerprint\)/)
  assert.match(migration, /REFERENCES "user"/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('Google Sheets migration adds a user-scoped duplicate ledger additively', async () => {
  const migration = await readFile(new URL('./014_google_sheets.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS sheets_write_duplicates/)
  assert.match(migration, /UNIQUE \(user_id, fingerprint\)/)
  assert.match(migration, /CHECK \(status IN \('pending', 'completed'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS sheets_write_duplicates_recent_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('Google Calendar migration adds a user-scoped duplicate ledger additively', async () => {
  const migration = await readFile(new URL('./015_google_calendar.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS calendar_create_duplicates/)
  assert.match(migration, /UNIQUE \(user_id, fingerprint\)/)
  assert.match(migration, /CHECK \(status IN \('pending', 'completed'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS calendar_create_duplicates_recent_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('Google OAuth migration encrypts per-user service tokens and expires one-time states additively', async () => {
  const migration = await readFile(new URL('./017_google_oauth.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS oauth_tokens/)
  assert.match(migration, /access_token_encrypted BYTEA NOT NULL/)
  assert.match(migration, /refresh_token_encrypted BYTEA NOT NULL/)
  assert.match(migration, /PRIMARY KEY \(user_id, service\)/)
  assert.match(migration, /CHECK \(service IN \('gmail', 'sheets', 'calendar'\)\)/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS google_oauth_states/)
  assert.match(migration, /state_hash TEXT PRIMARY KEY/)
  assert.match(migration, /expires_at TIMESTAMPTZ NOT NULL/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('computer agent migration stores one-time user-scoped commands and screenshot audit references additively', async () => {
  const migration = await readFile(new URL('./016_computer_agent.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS computer_agent_sessions/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS computer_agent_commands/)
  assert.match(migration, /tool_execution_id UUID NOT NULL UNIQUE/)
  assert.match(migration, /screenshot_before BYTEA/)
  assert.match(migration, /screenshot_after BYTEA/)
  assert.match(migration, /CHECK \(status IN \('pending', 'claimed', 'completed', 'failed', 'cancelled'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('computer action extension migration allows the added local GUI commands without deleting data', async () => {
  const migration = await readFile(new URL('./018_computer_action_extensions.sql', import.meta.url), 'utf8')
  for (const toolId of ['computer_open_file', 'computer_open_url', 'computer_list_windows']) {
    assert.match(migration, new RegExp(`'${toolId}'`))
  }
  assert.match(migration, /DROP CONSTRAINT IF EXISTS computer_agent_commands_tool_id_check/)
  assert.match(migration, /ADD CONSTRAINT computer_agent_commands_tool_id_check/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('computer pairing migration stores only expiring code and token hashes', async () => {
  const migration = await readFile(new URL('./019_computer_agent_pairings.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS computer_agent_pairings/)
  assert.match(migration, /code_hash TEXT NOT NULL/)
  assert.match(migration, /token_hash TEXT NOT NULL/)
  assert.match(migration, /expires_at TIMESTAMPTZ NOT NULL/)
  assert.match(migration, /CHECK \(status IN \('pending', 'authorized', 'paired', 'revoked', 'expired'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('LinkedIn series migration adds completed automations and approval-linked run history', async () => {
  const migration = await readFile(new URL('./020_linkedin_content_series.sql', import.meta.url), 'utf8')
  assert.match(migration, /'completed'/)
  assert.match(migration, /ADD COLUMN IF NOT EXISTS approval_id UUID REFERENCES approval_requests\(id\) ON DELETE SET NULL/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS automation_runs_approval_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('plugins migration stores per-user plugins additively without deleting data', async () => {
  const migration = await readFile(new URL('./025_plugins.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS user_plugins/)
  assert.match(migration, /PRIMARY KEY \(user_id, plugin_id\)/)
  assert.match(migration, /REFERENCES "user"\(id\) ON DELETE CASCADE/)
  assert.match(migration, /CREATE INDEX IF NOT EXISTS user_plugins_user_enabled_idx/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('secure email auth migration grandfathers without faking verification', async () => {
  const migration = await readFile(new URL('./027_secure_email_auth.sql', import.meta.url), 'utf8')
  assert.match(migration, /authGrandfatheredAt/)
  assert.match(migration, /ageConfirmed18At/)
  assert.doesNotMatch(migration, /"emailVerified"\s*=\s*TRUE/i)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('biz ads migration seeds house ads and stores no conversation text', async () => {
  const migration = await readFile(new URL('./028_biz_ads.sql', import.meta.url), 'utf8')
  for (const table of ['ad_advertisers','ad_campaigns','ad_creatives','ad_impressions']) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`))
  }
  for (const name of ['Alphatekx','Alpha Study','SkinSnap']) assert.ok(migration.includes(name))
  assert.match(migration, /pricing_model.*cpc.*cpm/s)
  assert.doesNotMatch(migration, /conversation_text|message_text|prompt_text/i)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('workflow migration adds versioned DAG tables additively with idempotency index', async () => {
  const migration = await readFile(new URL('./030_workflows.sql', import.meta.url), 'utf8')
  for (const table of ['workflows', 'workflow_versions', 'workflow_runs', 'workflow_step_runs']) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`))
  }
  assert.match(migration, /graph_hash TEXT NOT NULL/)
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_idempotency_idx/)
  assert.match(migration, /UNIQUE \(workflow_run_id, step_id\)/)
  assert.match(migration, /REFERENCES approval_requests\(id\)/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('workflow condition-skip migration only widens the step status check', async () => {
  const migration = await readFile(new URL('./031_workflow_condition_skip.sql', import.meta.url), 'utf8')
  assert.match(migration, /'skipped_condition'/)
  assert.match(migration, /ADD CONSTRAINT workflow_step_runs_status_check/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('browser recipes migration is per-user, parameterized, additive', async () => {
  const migration = await readFile(new URL('./032_browser_recipes.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS browser_recipes/)
  assert.match(migration, /user_id TEXT NOT NULL REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.match(migration, /UNIQUE \(user_id, site_host, start_path, intent_template\)/)
  assert.match(migration, /steps JSONB NOT NULL/)
  assert.match(migration, /CHECK \(status IN \('active', 'invalid'\)\)/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('proactivity migration adds notification log and feedback additively', async () => {
  const migration = await readFile(new URL('./033_proactivity_notifications.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS notification_events/)
  assert.match(migration, /klass TEXT NOT NULL CHECK \(klass IN \('interrupt', 'digest', 'silent'\)\)/)
  assert.match(migration, /action TEXT NOT NULL CHECK \(action IN \('push', 'digest', 'store_only'\)\)/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS proactivity_feedback/)
  assert.match(migration, /verdict TEXT NOT NULL CHECK \(verdict IN \('not_useful', 'useful'\)\)/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('quota/admin migration is additive: not_before queueing and admin grants, no seeded admin', async () => {
  const migration = await readFile(new URL('./035_quotas_admin_bootstrap.sql', import.meta.url), 'utf8')
  assert.match(migration, /ADD COLUMN IF NOT EXISTS not_before TIMESTAMPTZ/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS admin_grants/)
  assert.doesNotMatch(migration, /INSERT INTO admin_grants/i)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('memory code-word cleanup denies fragments and normalizes legacy rows without deleting data', async () => {
  const migration = await readFile(new URL('./040_memory_code_word_cleanup.sql', import.meta.url), 'utf8')
  assert.match(migration, /denied_malformed_meta_fragment/)
  assert.match(migration, /denied_duplicate_legacy_code_word/)
  assert.match(migration, /normalized_legacy_code_word/)
  assert.match(migration, /'original_content', (?:memory\.)?content/)
  assert.match(migration, /'Code word: ' \|\| parsed\.code_value/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('agent roster migration is additive, user-scoped and approval-gated', async () => {
  const migration = await readFile(new URL('./042_agent_roster.sql', import.meta.url), 'utf8')
  for (const table of [
    'agent_roster', 'agent_project_assignments', 'agent_dispatches',
    'agent_assignments', 'agent_assignment_events',
  ]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`))
  }
  assert.match(migration, /UNIQUE \(user_id, slug\)/)
  assert.match(migration, /heartbeat_at TIMESTAMPTZ/)
  assert.match(migration, /last_proof JSONB/)
  assert.match(migration, /'waiting_approval'/)
  assert.match(migration, /approval_status TEXT NOT NULL DEFAULT 'not_required'/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('free-first ads migration: account opt-out, flat packages, sensible house ads', async () => {
  const migration = await readFile(new URL('./043_free_first_ads.sql', import.meta.url), 'utf8')
  assert.match(migration, /"adsOptOutAt"/)
  assert.match(migration, /pricing_model IN \('cpc','cpm','flat'\)/)
  assert.match(migration, /sponsor_package/)
  assert.match(migration, /duration_days/)
  // Alphatekx no longer loops into Biz chat; each house ad matches its context.
  assert.match(migration, /alphatekx-ai\.pages\.dev\/about#contact/)
  assert.match(migration, /ARRAY\['business'\]/)
  assert.match(migration, /ARRAY\['education'\]/)
  assert.match(migration, /ARRAY\['beauty'\]/)
  assert.match(migration, /no free trial/i)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})

test('no-BYOK migration deletes only saved user AI/Tavily keys', async () => {
  const migration = await readFile(new URL('./044_remove_bring_your_own_keys.sql', import.meta.url), 'utf8')
  assert.match(migration, /DELETE FROM integration_accounts/)
  assert.match(migration, /provider_id LIKE 'byok:%'/)
  assert.match(migration, /provider_id = 'tavily_search'/)
  assert.doesNotMatch(migration, /mcp:|gmail_direct|coder:|DROP\s+(?:TABLE|COLUMN)|TRUNCATE/i)
})

test('account bans migration is additive and preserves user data', async () => {
  const migration = await readFile(new URL('./045_account_bans.sql', import.meta.url), 'utf8')
  assert.match(migration, /CREATE TABLE IF NOT EXISTS account_bans/)
  assert.match(migration, /REFERENCES "user"\("id"\) ON DELETE CASCADE/)
  assert.doesNotMatch(migration, /\bDROP\s+(?:TABLE|COLUMN)|\bDELETE\s+FROM|\bTRUNCATE\b/i)
})
