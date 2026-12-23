# AlphaTekx deployment checklist

**Preparation only:** no deployment, Oracle connection, migration execution, commit, or push was performed for this checklist. The code must be committed and pushed to `main` before a server can receive it with `git pull`.

## 1. Confirm the release and back up data

1. Confirm the intended commit is on `origin/main` and the Oracle checkout has no local changes that need preserving.
2. Take and verify a PostgreSQL backup before applying schema changes. Migrations are additive; keep the backup until post-deploy checks pass.
3. Confirm the API, worker, database, persistent uploads/workspace directories, and secret-manager values are available.
4. Google OAuth requires registering both Google redirect URIs: `/api/auth/callback/google` for sign-in and `https://alphatekx-ai.pages.dev/api/oauth/google/callback` for Gmail, Sheets, and Calendar. The latter must exactly match `GOOGLE_REDIRECT_URI`.

## 2. Apply migrations 008–018 in order

`npm run db:migrate` applies every unapplied migration in version order, including any earlier migrations absent from the database. The following files are present:

| Version | Migration | Purpose | Migration test coverage |
| --- | --- | --- | --- |
| 008 | [008_mcp_byok_plan.sql](./server/db/migrations/008_mcp_byok_plan.sql) | User plan foundation | BYOK plan and scheduled-post test |
| 009 | [009_scheduled_linkedin_posts.sql](./server/db/migrations/009_scheduled_linkedin_posts.sql) | LinkedIn scheduled posts | BYOK plan and scheduled-post test |
| 010 | [010_skill_sources.sql](./server/db/migrations/010_skill_sources.sql) | Skill provenance | Skill source migration test |
| 011 | [011_skill_supporting_files.sql](./server/db/migrations/011_skill_supporting_files.sql) | Supporting skill-file metadata | Skill supporting-files migration test |
| 012 | [012_automations.sql](./server/db/migrations/012_automations.sql) | Automations and run history | Automation migration test |
| 013 | [013_gmail_email.sql](./server/db/migrations/013_gmail_email.sql) | Gmail duplicate ledger | Gmail migration test |
| 014 | [014_google_sheets.sql](./server/db/migrations/014_google_sheets.sql) | Sheets duplicate ledger | Google Sheets migration test |
| 015 | [015_google_calendar.sql](./server/db/migrations/015_google_calendar.sql) | Calendar duplicate ledger | Google Calendar migration test |
| 016 | [016_computer_agent.sql](./server/db/migrations/016_computer_agent.sql) | Local computer-agent sessions and commands | Computer-agent migration test |
| 017 | [017_google_oauth.sql](./server/db/migrations/017_google_oauth.sql) | Encrypted Google OAuth tokens and one-use states | Google OAuth migration test |
| 018 | [018_computer_action_extensions.sql](./server/db/migrations/018_computer_action_extensions.sql) | Adds allowlisted local GUI actions to existing computer command records | Computer-action migration test |

Coverage is in [migration.test.js](./server/db/migrations/migration.test.js). These tests assert migration structure and additive safeguards; they do not replace running the migration against the production database.

## 3. Configure Oracle environment variables

Set values in the Oracle secret manager or the environment files for the API and worker. **Do not copy secret values into this document, source control, `VITE_*` variables, or browser storage.** The names below are taken from `.env.example` and `.env.production.example`; configure optional variables only when using that feature.

### Required/runtime and API settings

- Both API and worker: `NODE_ENV`, `DATABASE_URL`, `BETTER_AUTH_SECRET`, `WORKSPACE_DIR`, `AI_REQUEST_TIMEOUT_MS`.
- API: `PORT`, `WEB_ORIGIN`, `BETTER_AUTH_URL`, `UPLOAD_DIR`.
- API and worker when the database requires TLS: `PGSSLMODE`.
- Use one stable `BETTER_AUTH_SECRET` for both processes; it also protects encrypted credentials. Do not rotate it without a credential re-encryption plan.
- Keep `WORKSPACE_DIR` and `UPLOAD_DIR` on the intended persistent storage. The worker must be able to access the workspace used by the API.

### Google OAuth: Gmail, Sheets, and Calendar

Set these on both API and worker so OAuth can start/callback and the worker can refresh stored tokens:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`

Set `GOOGLE_REDIRECT_URI` to the exact registered callback URL, normally `https://alphatekx-ai.pages.dev/api/oauth/google/callback`. The Google OAuth client must also retain the existing sign-in callback `https://alphatekx-ai.pages.dev/api/auth/callback/google`.

If any Google OAuth variable is missing or `GOOGLE_REDIRECT_URI` is malformed (not HTTPS/localhost ending `/api/oauth/google/callback`), `/api/oauth/status` reports `configured: false` and the Connections **Connect with Google** button stays disabled. A well-formed URI still fails at Google with `redirect_uri_mismatch` if it is not registered exactly in Google Cloud Console — only a real connect attempt proves registration.

### LinkedIn

Set on the API and worker:

- `LINKEDIN_CLIENT_ID`
- `LINKEDIN_CLIENT_SECRET`
- `LINKEDIN_REDIRECT_URI`
- `LINKEDIN_API_VERSION`
- `LINKEDIN_TOKEN_ENCRYPTION_KEY`

### AI providers and web search

- API and worker: `GROQ_API_KEYS` (or legacy `GROQ_API_KEY`), `GEMINI_API_KEYS` (or legacy `GEMINI_API_KEY`), `OPENROUTER_API_KEYS` (or legacy `OPENROUTER_API_KEY`), `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`.
- Worker: `TAVILY_API_KEY` (optional server-side fallback; per-user keys can instead be saved and tested in Settings → Web Search and are encrypted in PostgreSQL).
- Optional provider endpoint configuration: `AI_PROVIDER_URL_1`, `AI_PROVIDER_URL_2`.
- Optional/legacy provider credentials and model names from `.env.example`: `AI_MODEL_OPENAI`, `OPENAI_API_KEY`, `AI_MODEL_ANTHROPIC`, `ANTHROPIC_API_KEY`, `AI_MODEL_DEEPSEEK`, `DEEPSEEK_API_KEY`, `AI_MODEL_MISTRAL`, `MISTRAL_API_KEY`, `AI_MODEL_XAI`, `XAI_API_KEY`. The free primary chain remains fixed; do not set these unless the corresponding supported integration is intentionally used.
- Optional review/tuning settings: `AI_REVIEW_PROVIDERS`, `AI_REVIEW_MODE`, `AI_PROVIDER_QUALITY_SCORE_OPENAI`, `AI_PROVIDER_LATENCY_SCORE_OPENAI`, `AI_PROVIDER_COST_SCORE_OPENAI`.

### Password-reset email

Configure on the API only if password-reset email is enabled:

- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USER`
- `SMTP_PASSWORD`
- `SMTP_FROM`

Google OAuth tokens, Gmail app-password credentials, Pipedream credentials, and MCP credentials are stored per user in the database with encryption; they are not Oracle environment variables. `BIZ_COMPUTER_API_URL` and `BIZ_COMPUTER_ALLOWED_ORIGIN` are optional settings for the user's **local Windows computer agent**, not Oracle.

## 4. Added direct npm packages

The direct dependencies added for Sections 1–8 are present in both `package.json` and `package-lock.json`:

- `@nut-tree-fork/nut-js` — `^4.2.6`
- `googleapis` — `^190.0.0`
- `jimp` — `^0.22.10`
- `ws` — `^8.18.3`

The lockfile also records their transitive dependencies; install from the repository manifest/lockfile rather than adding packages manually on Oracle.

## 5. Update the server checkout and restart services

These are instructions for a later approved deployment; they have **not** been run:

```bash
cd /path/to/alphatekx-ai
git status --short
git pull --ff-only origin main
npm install
npm test
npm run lint
npm run typecheck
npm run build
npm run db:migrate
pm2 list
pm2 restart <actual-api-process-name> <actual-worker-process-name>
pm2 status
curl -fsS --max-time 10 https://alphatekx-ai.pages.dev/api/health
```

Confirm the health response reports both `"status":"ok"` and `"database":"ok"`. Check API and worker logs for startup/migration errors without printing environment values or tokens.

**Process-manager note:** this repository does not define PM2 process names or an ecosystem file; its README documents separately managed API and worker services (currently described as Oracle/systemd-managed). Use `pm2 restart` only if this host already runs those two processes under PM2, replacing the placeholders with names from `pm2 list`. If systemd owns them, restart the existing API and worker units instead; do not start a second copy under PM2. The static frontend is built separately and must go through the established Cloudflare Pages release process.

## 6. Post-deploy live checks

Use a test account and test data. Confirm write approvals in **Approvals** before any external change.

1. **LinkedIn:** connect/status works; create a draft, approve it, and verify the resulting post. Confirm scheduled posts remain queued and require approval.
2. **Time:** ask Biz for the current time and confirm the returned time/timezone.
3. **Projects:** create or select a project, verify the chat action is scoped to it, and confirm another project is unaffected.
4. **Automations:** create “Every day 10am, tell me time,” approve the proposed automation, verify the saved timezone/schedule, pause it, and check its run history.
5. **Gmail/OAuth:** connect Gmail from **Connections**, allow the requested Google scopes, confirm “Connected via Google,” read metadata, then send a test message only after approving it. Check Sent and confirm the tool reports Google as the provider.
6. **Sheets:** connect Google Sheets, read a known range, then append a test row and approve the write. Verify the row and duplicate protection.
7. **Calendar:** connect Google Calendar, list test events, create an event with an explicit timezone after approval, verify it in Google Calendar, and verify deletion also waits for approval.
8. **Web Search:** run a concrete search and check that titles and URLs are provider-returned; confirm the clear missing-key error when search is not configured.
9. **Biz MCP:** use an authenticated MCP client to initialize, list tools, call `time_now`, and call a write tool; verify writes create an approval rather than executing immediately.
10. **Computer Use:** on the user's Windows PC (not Oracle), start `npm run agent:computer`, pair it in Biz Settings, request a screenshot, then approve one Notepad open/type action at a time. Verify screenshots and the audit record; do not attempt terminal, payment, deletion, or other blocked actions.
11. **OAuth lifecycle:** verify Gmail, Sheets, and Calendar status and disconnect controls; test reconnect status using an invalidated/revoked test grant. Confirm no token is present in frontend responses or browser storage.

Record failures and request IDs for follow-up. Do not claim completion for any external action unless the provider confirms it.

## 7. Phase 4 reliability runbook — NOT YET APPLIED

**Status: repo artifacts only. Nothing in this section has been applied
to the Oracle host. Each step needs explicit owner approval before it is
run live.** Code-side fixes (artifact verification, worker crash
hardening, localhost bind defaults) ship with the Phase 4 commit; the
host-side steps below are how they are switched on and proven live.

### 7.1 Localhost binds (API, Biz Computer, websockify/VNC)

The API now binds `HOST` (default `127.0.0.1`) instead of `0.0.0.0`;
the Biz Computer daemon binds `BIZ_COMPUTER_HOST` (default `127.0.0.1`);
websockify binds `WEBSOCKIFY_HOST` (default `127.0.0.1`) and x11vnc
already runs with `-localhost`. Nginx remains the only public door.

Owner-approved apply steps:

1. Confirm nginx proxies to `127.0.0.1:3001` (API) and that no external
   client connects to the API port directly.
2. Set `HOST=127.0.0.1` in the API environment (or leave unset — the
   default is already localhost). Only set `HOST=0.0.0.0` deliberately
   if a non-proxied deployment truly needs it.
3. Restart the API and Biz Computer processes (PM2/systemd as already
   managed on the host; do not start duplicates).
4. Verify: `ss -ltnp | grep -E ':(3001|3020|5900|6080)\b'` shows
   `127.0.0.1` for every one of those ports, and
   `curl -fsS http://127.0.0.1:3001/api/health` still reports
   `"status":"ok"` and `"database":"ok"`.
5. Set PM2 `kill_timeout` above the worker shutdown grace
   (`WORKER_SHUTDOWN_GRACE_MS`, default 25000) so SIGTERM drains the
   in-flight job instead of SIGKILLing it; a job that cannot finish in
   the grace window keeps its lease and is requeued by stale-job
   recovery on the next worker.

### 7.2 Backups (scripts/backup.sh)

1. Preview: `scripts/backup.sh --dry-run` (prints every planned
   command, executes nothing, never prints `DATABASE_URL`).
2. First real run (owner-approved): with `DATABASE_URL`, `BACKUP_DIR`,
   `UPLOAD_DIR`, `WORKSPACE_DIR` set in the host environment, run
   `scripts/backup.sh`. It writes a timestamped directory containing
   `database.dump` (pg_dump custom format, verified with
   `pg_restore --list`), `uploads.tar.gz`, `workspace.tar.gz`, and
   prunes backups older than `RETENTION_DAYS` (default 14).
3. Prove the backup: restore `database.dump` into a scratch database
   and confirm row counts before trusting the schedule.
4. Schedule (owner-approved), e.g. daily 03:15 UTC:
   `15 3 * * * cd /path/to/alphatekx-ai && ./scripts/backup.sh >> /var/log/alphatekx-backup.log 2>&1`
   with the environment supplied by the host's secret manager/env file,
   not inline in the crontab.

### 7.3 Rollback (scripts/rollback.sh)

1. Preview: `scripts/rollback.sh --dry-run --backup <backup-dir> --previous-release`.
2. Real rollback (owner-approved, destructive): stop writers, restore
   the database (`pg_restore --clean --if-exists`), extract uploads,
   optionally switch the `current` symlink to the previous release
   under `RELEASES_DIR`, restart API + worker, and check
   `http://127.0.0.1:3001/api/health`.
3. `--previous-release` alone rolls back code without touching data;
   use it first when the failure is code-only.

### 7.4 Certbot renewal (scripts/certbot-renewal-check.sh)

1. Check: `scripts/certbot-renewal-check.sh` lists certificates,
   confirms the `certbot.timer` renewal timer, and runs
   `certbot renew --dry-run` (staging simulation, no real issuance).
   `--dry-run` on the script itself only prints the planned commands.
2. If the check fails (expired timer, failing simulation), fix the
   reported cause first (timer disabled, nginx config, DNS), re-run
   the check until the simulation passes.
3. Apply (owner-approved): `scripts/certbot-renewal-check.sh --apply`
   renews for real, validates nginx (`nginx -t`), and reloads it.

### 7.5 Restart-cause follow-up (still open)

The audit saw PM2 API 198 / worker 285 restarts with the live cause
unknown (no Oracle log access in Phase 4). Code-level causes fixed in
the Phase 4 commit: unhandled-rejection crashes, worker poll loop dying
on database claim failures, poison jobs, fail/progress record errors
killing the loop, boot crash-looping on a briefly-down database, and
missing graceful SIGTERM handling. After the owner-approved deploy,
watch `pm2 list` restart counts and the `*.unhandled_rejection`,
`job.worker.poll_failed`, and `job-worker.boot.retrying` log events to
confirm the counts stop climbing; if they do not, the remaining cause
is host-side (OOM, PM2 config, deploys) and needs the live logs.
