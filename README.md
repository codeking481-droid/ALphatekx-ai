# AlphaTekx AI

AlphaTekx is a React/Vite application with an independent Node.js modular-monolith API and PostgreSQL persistence. Its AI assistant is named Biz. Provider credentials and authentication secrets are server-only.

## Architecture

```mermaid
flowchart TD
  UI[React presentation] --> API[Express API]
  API --> Auth[Better Auth / authorization]
  API --> App[Application services]
  App --> DB[(PostgreSQL)]
  App --> Core[Intelligence orchestration]
  Core --> Context[Conversation and scoped memory]
  Core --> Agents[Agent run manager]
  Core --> Selector[Capability-aware provider selection]
  Selector --> Registry[Provider registry and common contract]
  Registry --> Providers[Provider adapters]
  Core --> Tools[Approved tool executor]
  API --> Obs[Request IDs, logs, audit, rate limits]
  Core --> Obs
  Obs --> DB
```

The API owns request validation and authorization; services own application rules and persistence; the orchestrator depends on provider contracts rather than vendor SDKs. Project memory is only retrieved for its owning user and selected project, alongside that user's global memory.

## Requirements

- Node.js 20.19+ or 22.12+
- Docker with Compose, or a PostgreSQL 15+ server
- npm

## Local development

1. Copy `.env.example` to `.env` and set a random `BETTER_AUTH_SECRET` of at least 32 characters. `.env.production.example` lists the production-only settings to provide through the deployment's secret manager.
2. Start PostgreSQL: `docker compose up -d postgres`.
3. Install packages: `npm install`.
4. Apply migrations: `npm run db:migrate`.
5. Start API, the separate job worker, and frontend: `npm run dev`.

The Vite development server proxies `/api` to `http://localhost:3001`; leave `VITE_API_URL` unset locally to use this proxy. Cloudflare Pages uses `functions/api/[[path]].js` to proxy same-origin `/api/*` requests to the Oracle API. In Cloudflare Pages build settings, leave `VITE_API_URL` empty or remove it; production builds use relative `/api` requests regardless. On the Oracle API host, set `WEB_ORIGIN=https://alphatekx-ai.pages.dev` and `BETTER_AUTH_URL=https://alphatekx-ai.pages.dev`. Better Auth trusts the frontend origin and sets production cookies as `SameSite=Lax; Secure`; the browser receives them from Pages through the proxy. Register both Google redirect URIs for the shared OAuth client: `https://alphatekx-ai.pages.dev/api/auth/callback/google` for sign-in and `https://alphatekx-ai.pages.dev/api/oauth/google/callback` for Gmail, Sheets, and Calendar connections. Keep the existing Nginx `/api/` proxy to `127.0.0.1:3001` and its redirect for other paths. Also set `NODE_ENV=production` and `DATABASE_URL`; set `PGSSLMODE=require` when the database host requires TLS.

### Guest Biz test

Open `/try-biz` (for example, `http://localhost:5173/try-biz` during local development or `https://alphatekx-ai.pages.dev/try-biz` after deployment) to test Biz without signing in. The guest route does not load account data or persist conversations, drafts, or artifacts. It supports general chat, generated animated HTML, LinkedIn draft previews, and public HTTPS browsing; LinkedIn is never posted, scheduled, or added to Approvals from guest mode. Temporary HTML files are held in API memory for 15 minutes. Guest requests are rate-limited, and AI generation requires an AI provider configured on the API. Public browsing additionally requires Chromium installed on the API host as described below.

### LinkedIn connection

The optional LinkedIn connector uses the same-origin Pages API proxy. In the LinkedIn Developer Portal, add the exact redirect URI `https://alphatekx-ai.pages.dev/api/linkedin/callback` and request `openid`, `profile`, `email`, and `w_member_social`. On the Oracle API and worker, configure `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_REDIRECT_URI=https://alphatekx-ai.pages.dev/api/linkedin/callback`, `LINKEDIN_API_VERSION` to a currently supported LinkedIn version, and `LINKEDIN_TOKEN_ENCRYPTION_KEY`. Generate a unique 32-byte encryption key on a trusted machine with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` and store the result only in the server secret manager. Never commit or share the key. After configuring the secrets, apply migration 007 and restart the API and worker.

LinkedIn post requests create an approval with the exact draft text; Biz does not ask for a separate approval in chat. Publishing starts only after the user clicks **Approve** in **Approvals**. The composer shortcut submits through Biz's normal tool workflow and does not publish directly. OAuth tokens are encrypted per user with AES-256-GCM. LinkedIn may restrict comments access and people search to approved products/scopes; the requested OIDC and `w_member_social` scopes alone do not guarantee either feature. If LinkedIn denies access, request the appropriate product and permissions in the Developer Portal; the server reports the API error instead of bypassing access controls.

Scheduled LinkedIn posts also require approval of the exact post text and schedule. A one-week request defaults to seven daily posts at 9:00 AM in the user's timezone; an exact post supplied by the user is reused, while a topic request gets distinct drafts. Biz asks for the timezone only when it is unavailable. Once approved, posts are queued in PostgreSQL and the separate job worker checks for due posts every 30 seconds; they are not published immediately. Recurring schedules preserve the requested local posting time across daylight-saving changes. Apply migration 009 before starting the worker.

## Authentication and mail

Authentication, sessions, password hashing, and TOTP MFA use Better Auth with PostgreSQL. Google sign-in is enabled only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. Password recovery requires an SMTP host, credentials, and sender address; without them the server reports that recovery mail is not configured instead of claiming an email was sent. Set production cookie/origin values to the public application URL.

### Google service connections

Google Gmail, Sheets, and Calendar connections use the separate authenticated routes `/api/oauth/google/start?service=gmail|sheets|calendar`, `/api/oauth/google/callback`, `/api/oauth/status`, and `DELETE /api/oauth/google/:service`. Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in the Oracle API **and worker** environment; `GOOGLE_REDIRECT_URI` must exactly match the Google Cloud OAuth client's authorized redirect URI. If these variables are missing, Connections tells the user to ask the administrator to configure Google OAuth and links back to this setup section. Apply migration 017 before using the connections. OAuth states are one-use, time-limited, and stored as hashes. Access and refresh tokens are encrypted with the existing credential vault and never returned to the frontend. Expired access tokens refresh server-side; failed refreshes mark that user/service for reconnection. Gmail, Sheets, and Calendar try the user's Google OAuth token first and use an enabled Pipedream tool only when no Google OAuth connection exists. Gmail's pre-existing encrypted SMTP app-password fallback remains available after those providers.

## AI providers

Provider adapters and registry are in `server/providers/`. Biz uses this order: Groq (`openai/gpt-oss-120b`) → Gemini (`gemini-2.5-flash`) → OpenRouter (`google/gemma-4-31b-it:free`) → Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`, then `@cf/qwen/qwen2.5-coder-32b-instruct`) → optional AI Worker 1 (`AI_PROVIDER_URL_1`) → local text fallback. Set `GROQ_API_KEYS`, `GEMINI_API_KEYS`, and `OPENROUTER_API_KEYS` as comma-separated secrets on the Oracle API and job worker. Empty entries are ignored, whitespace is trimmed, and duplicate entries are removed. A non-empty plural variable takes precedence; the original single-key variables (`GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) remain supported when no usable plural value is set. Never put these secrets in client-side `VITE_*` variables or share them in chat. Signed-in and Guest chat use this same server-managed provider registry; personal API keys saved in Settings do not override Biz Chat. Chain models are fixed to these free-tier choices; paid model overrides are ignored. When an API key gets HTTP 429, 403, or 500, it is cooled down for five minutes and the next healthy key is tried immediately. Pool health is in-memory per API/worker process. The authenticated `/api/providers` response exposes key counts and sanitized error labels/codes only, never key material or key suffixes. AI Worker 1 is used only when `AI_PROVIDER_URL_1` contains its HTTPS endpoint; AI Worker 2 remains excluded from the primary chain. Motion generation uses this same registry. If no provider returns safe, genuinely animated HTML, Biz reports the failure and creates no motion file; it never substitutes a generic animation template. The local text fallback answers greetings and common grammar definitions; for other requests it clearly says when it cannot answer reliably instead of echoing the prompt.

Guest and signed-in Biz share the core system prompt, identity rules, and provider-fallback response path. Signed-in chat adds account-scoped memory, files, Skills, connectors, and approval-aware tools; Guest remains isolated from account data and stores temporary artifacts separately.

Transient provider errors are retried once with a shorter prompt when safe; pooled-key HTTP 429/403/500 failures rotate immediately, while OpenRouter HTTP 402 quota errors move to the next provider. If all configured providers return HTTP 429, Biz reports that they are rate-limited instead of presenting a successful answer. Provider fallback diagnostics stay out of assistant replies, which contain only the response. Provider logs use provider/key labels, error codes, upstream status, and sanitized diagnostics; API tokens are never logged or returned in provider status responses. Settings → AI provider can test Groq, Workers AI, OpenRouter, Gemini, and configured AI Worker 1 with a short model request.

When a provider is unconfigured, it is marked as skipped in the server-side fallback trace instead of implying it was tried. A same-provider retry that recovers is not described as a provider fallback. Groq requests use low reasoning effort to conserve its free-tier token budget. After all Groq keys are exhausted or cooling down, Biz tries Gemini, then OpenRouter, then Cloudflare Workers AI, followed by a configured AI Worker 1 before the local text fallback.

Capability declarations are intentionally conservative. Model discovery is available through the authenticated providers API where the upstream provider exposes it. Image understanding, arbitrary document extraction, embeddings, and complete structured-output support are not enabled in the initial chat path. File uploads are private to the owning account; chat extraction supports plain text, Markdown, CSV, JSON, PDF, and DOCX. The local filesystem upload adapter requires a persistent, access-controlled volume in production.

### Biz Computer and coder workflows

Selecting **Biz Computer** in Chat, or explicitly asking Biz to use its own browser, opens an isolated headless Chromium browser on the API host; it never controls the paired laptop. Exact HTTPS URLs and bare domains (for example `muse.ai`) open directly without search. Name searches prefer an exact title/host match and stop with candidate sites instead of opening a similar-name result when the match is ambiguous. Follow-up click, type, scroll, and screenshot requests target the user's last-opened public page for up to 60 seconds. Browser navigation and actions are approval-gated and limited to public HTTPS destinations; page scripts and non-GET/HEAD requests remain disabled. Topic searches use a configured search connector, then DuckDuckGo HTML, then a Google results page if both providers are unavailable; Biz does not guess a destination URL. Install Chromium with `npx playwright-core install chromium`, or set `PLAYWRIGHT_CHROMIUM_PATH` to an installed executable. `GET /api/biz-browser/health` (and the compatible `/api/computer/biz-browser/health`) probes both Chromium launchability and an actual CDP screencast frame, returning the executable path and `screencast` status. The worker sends the stream ID and polling URL with its first progress update. Chromium CDP streams JPEG frames over an authenticated WebSocket at up to 10 fps, and the authenticated `GET /api/computer/live/:streamId/frame` endpoint serves the latest frame when WebSocket viewing is unavailable. Chat displays transport errors and a real final screenshot instead of a repeating screenshot loop. The final small JPEG is saved with the assistant message and restored in conversation history. The stream is user-scoped and closes when its session expires. If the worker cannot reach the API over localhost, set `BIZ_BROWSER_STREAM_API_URL` to the API's internal HTTP origin. The public Pages/API reverse proxy must preserve WebSocket upgrades for `/api/computer/live/*`. The coder workflow creates project files in the per-user server workspace and runs dependency installation/builds inside Docker or Podman on the Oracle host. Install scripts are disabled during dependency installation; the build phase has no network and receives no application credentials. The generated `dist/` output is previewed with JavaScript disabled, so static HTML/CSS previews are supported; interactive scripts are not executed by the preview.

For coder builds, install and start Docker or Podman on the Oracle API host. GitHub publishing and Cloudflare Pages deployment are optional separate approval-gated actions. Connect their tokens in **Settings → Coder connections**; GitHub needs repository Contents read/write and repository creation permission for new private repositories. Cloudflare needs Account Read and Pages:Edit on the selected account. Tokens are tested and encrypted server-side. No local VS Code window is opened: the project workspace and build run on Oracle.

Apply migration 021 (`approval_requests.preview`) using `npm run db:migrate` before using Biz Computer approval screenshots. Install the dependencies with `npm install`, then install Chromium with `npx playwright-core install chromium` on the API host.

### MCP connections, BYOK, and plan placeholders

The **Connections** page can connect Pipedream or another user-managed MCP server that exposes Streamable HTTP over public HTTPS. Biz tests the connection before saving it, reports the last test as Connected or Failed with its reason, lists live tools, and lets the user enable or disable each tool for chat. Pipedream setup is URL/API-key based: paste the real Pipedream MCP URL, optionally enter a bearer API key or additional headers, and click Connect. There are no fake Pipedream/example URLs or vendor OAuth secrets in this repository. MCP OAuth is not implemented; use Pipedream credentials supplied by the user through the server-side encrypted credential fields. The client rejects private/local DNS destinations, URL credentials, and URL query strings; it supports a bearer API key or additional headers, but not MCP stdio servers. Server URLs and credentials are stored in the existing encrypted integration-credential store. Tool definitions are loaded into a per-user registry; mutating or unclassified tools require approval, while clearly read-only tools, including Pipedream Time tools, can run directly. MCP calls have a 30-second operation deadline; read-only calls retry one transient failure, while tools that may change data are not automatically retried. Failures identify the server and tool, preserve HTTP status and error details, and clearly identify offline servers. Verify a server's tool descriptions and schemas before connecting it.

#### Connect Claude Desktop or Cursor to Biz

Biz also exposes its authenticated MCP server at `http://localhost:3001/mcp` in local development, or `https://<your-api-host>/mcp` after you deploy the API. It supports Streamable HTTP `initialize`, `tools/list`, and `tools/call`. The allowed browser origins are localhost and `https://alphatekx-ai.pages.dev`; non-browser MCP clients may connect without an Origin header. Anonymous calls receive HTTP 401.

Use your Better Auth session token as the bearer credential (or configure the session cookie directly if your MCP client supports cookies). The token is a private login credential: do not paste it into source files, screenshots, shared settings, or a checked-in config. Example remote MCP configuration for clients that support URL + headers:

```json
{
  "mcpServers": {
    "biz": {
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer <BETTER_AUTH_SESSION_TOKEN>"
      }
    }
  }
}
```

In Claude Desktop, use its remote MCP/connector settings when available; in Cursor, add a remote Streamable HTTP MCP server with the same URL and header. For a deployed API, replace the local URL with the API's HTTPS `/mcp` URL. `time_now`, web search, Gmail read, Sheets read, and Calendar list can run as read-only tools. LinkedIn publish, Gmail send, Sheets writes, and Calendar changes create a Biz approval and do not execute until you approve them in **Approvals**.

**Settings → AI provider** shows the four free-tier providers and saved personal API keys; keys are encrypted server-side and only the last four characters are displayed. OpenRouter and Gemini credentials are configured server-side. Personal keys, including legacy OpenAI and Claude (Anthropic) keys, do not override the shared Biz Chat provider registry. The Free/Pro plan display and `user_plans` table are foundations only: plan changes, payments, and billing are not implemented. The Free-plan chat promotion is a dismissible placeholder shown after every ten messages; there is no ad network or ad targeting.

Apply pending migrations with `npm run db:migrate` before starting or restarting the API and worker. Migrations 008–018 add the plan record, LinkedIn queue, skill provenance and supporting files, automations, Gmail, Sheets, Calendar duplicate ledgers, the local computer-agent command queue and added GUI actions, and Google OAuth tokens.

The intelligence core routes simple questions to one model call. Requests needing research, file or artifact work, connected actions, or multiple steps use a model-generated task plan and the registered tool descriptions and schemas; read-only tool tasks are distinct from state-changing actions, which remain approval-gated. Plan tasks, conversation messages, and the audit record are persisted in one database transaction. Structured intent and plan responses are validated; malformed responses get one clean retry. If intent remains invalid, Biz handles ordinary questions conversationally and asks for clarification rather than planning an external action. Reversible creative details use sensible defaults; clarification is reserved for information that materially changes the result or blocks a safe action. The chat UI presents up to four essential clarifications in a compact answer card; choosing a single option advances immediately, while multi-select answers require the next-arrow action. Card clicks persist the question ID, question text, selected option, and answer so the worker can apply the choice and avoid repeating it. Skip and free-text answers are available, and approval is handled only in Approvals. Chat is submitted as a durable PostgreSQL job and processed by a separately managed Node worker, so the HTTP request does not remain open while a model task runs. Each turn receives recent history from its own conversation; the latest active task also retains its selected Skill and any pending LinkedIn schedule, drafts, and approval reference. Pending recurring LinkedIn drafts can be corrected by date without redrafting: the old pending approval is invalidated, the original text is preserved, and a new approval contains the corrected schedule while Biz confirms the computed local calendar dates. No LinkedIn post is published or scheduled until the user approves the exact replacement in Approvals. Cross-conversation preferences and facts use the separate memory system. The registered tool contracts are documented in `server/tools/registry.js`: `linkedin_post` (approved LinkedIn publish/schedule, 30s timeout), `time_now` (read-only confirmed server time and timezone, 5s timeout), `sheets_read` (read-only Pipedream Google Sheets, 30s timeout), `sheets_append`/`sheets_update` (approval-required Pipedream Google Sheets writes, 30s timeout), `web_search` (read-only Tavily/Pipedream public search, 20s timeout, no approval), `motion_graphics_create` (safe downloadable HTML animation, 30s timeout), `computer_screenshot` (read-only screenshot through a paired local Windows agent), `computer_click`/`computer_type`/`computer_scroll`/`computer_open_app`/`computer_key` (one approval per local GUI action), and workspace `file_list`/`file_read` (read-only) plus `file_write` (new files are created directly; replacing an existing file requires approval). Each contract defines a JSON input schema, permissions, timeout, verifier, and normalized failure shape. Unknown tools are rejected. MCP tools are dynamic per-user tools that use the same registration and approval contract. Workspace access is limited to a per-user subfolder; absolute paths, traversal, symbolic links, `.env` files, and common credential/key paths are blocked. File reads and writes are capped at 256 KiB, and listings at 200 entries. Existing-file write approvals can be bypassed only by an explicit user- and workspace-scoped grant, which can be revoked in Approvals. Arbitrary code execution remains disabled until a local operating-system sandbox can enforce filesystem and network isolation.

## Database and operations

Read-only PlanGraph tool tasks can pass verified earlier results to a later tool through complete-string JSON Pointer references such as `{{task-output:resolve-library#/content/0/text}}`. The source task must be a declared dependency and task output; these references are blocked for state-changing tools, which continue to use the normal approval workflow.

SQL migrations are versioned in `server/db/migrations/` and run with `npm run db:migrate`. Authentication, user settings, conversations, messages, attachments, provider/model metadata, projects/tasks, durable jobs, agent/tool runs, memory, approval, integration credentials, and audit records are represented in versioned migrations.

Provider keys are read from server environment variables. Set `TAVILY_API_KEY` in the server-side worker environment to enable Tavily web search; alternatively, save a per-user Tavily key under **Settings → Web Search**, where it is encrypted in the existing credential store and tested before use. Never place either key in a `VITE_*` variable or browser storage. Biz tries a connected read-only Brave/Web Search tool through Pipedream first, then the user's encrypted Tavily key or server-side key, and falls back to DuckDuckGo when Tavily is unavailable or fails. If both live providers fail, Biz reports the failure and does not invent search results. Web search is read-only and requires no approval. Set `AI_REVIEW_PROVIDERS` to explicitly enable independent reviews for complex tasks; review mode can be `parallel` or `sequential`. User integration credentials are encrypted with AES-256-GCM using a key derived from `BETTER_AUTH_SECRET`; rotate that secret only with a credential re-encryption plan. Configure a separate stable production secret and secure database/object-storage backups.

Every HTTP request receives a server-generated `X-Request-Id`; structured request logs and AI usage events use that correlation ID. Usage telemetry write failures are logged separately and do not replace a successful model response or mask a provider error. Chat is limited to 10 requests per authenticated user per minute per API process. Before running multiple API replicas, replace the in-process limiter with a shared store. Transient provider network, timeout, rate-limit, and upstream-server failures can trigger one alternate-provider attempt; non-retryable provider errors do not.

## Durable jobs and tool approvals

Run `npm run db:migrate` before starting the API and worker. `npm run dev` starts them as separate local processes; production should run `node server/index.js` and `node server/job-worker.js` as independent Oracle-managed services. The worker claims jobs with PostgreSQL row locks, renews a lease/heartbeat, exposes status/progress through `/api/jobs/:id`, handles cancellation, and requeues expired leases after a restart. The worker's current per-job ceiling is 15 minutes; the browser request only submits the job and polls its status.

`POST /api/chat` returns HTTP 202 with a job ID. The chat page polls `/api/jobs/:id`; `POST /api/jobs/:id/cancel` requests cancellation. A tool call requiring permission pauses as a pending approval; the owner approves or denies it from the Approvals page, and the API queues continuation for the worker instead of executing the tool in the HTTP process. To demonstrate read-only web search, connect a Pipedream Brave/Web Search tool or configure `TAVILY_API_KEY` in the worker environment, run all three local processes, and ask “Search web for [current topic]”. Biz returns provider-supplied result titles, URLs, and snippets without an approval step. A worker restart can be exercised by submitting a queued/running job, stopping the worker, then restarting it after its lease expires; the same job ID remains available for polling.

On Oracle, keep the Express API, PostgreSQL, job worker, and tool execution on the Oracle side. Cloudflare may serve the static frontend and provide DNS, edge protection, or a same-origin API proxy; do not move Express or PostgreSQL jobs into Workers. Configure the API and worker as separate services. The worker needs database and model-provider credentials; the search subprocess is launched with a minimal environment containing only `TAVILY_API_KEY` (plus `SystemRoot` on Windows), and Node's permission mode limits file reads to `server/tools/runtime`. Keep secrets in the Oracle secret manager/systemd environment rather than committed files.

### Local workspace file tools

The local workspace defaults to `./workspace` under the project root; set server-side `WORKSPACE_DIR` to use another dedicated folder. Each signed-in user gets an isolated subfolder. `file_list` and `file_read` are read-only. Creating a new file does not need approval; replacing an existing file waits for approval unless the user has explicitly granted file-write permission for that workspace. Biz verifies the saved file and returns authenticated download and, for HTML, preview links. The preview is sandboxed, blocks network access and external resources, and is not run on the server. Every tool request writes an audit record containing the user, tool, timestamp, and a safe input summary (file writes include path, byte count, and content hash, not a second copy of the source).

Local demo: apply migrations, start `npm run dev`, and ask Biz to create `site/index.html` with a “Hello AlphaTekx” button. A new file is saved and verified, then Biz returns download and preview links. If the path already exists, review the replacement in **Approvals** before it is written. Do not run model-generated code in an unrestricted local subprocess; enable a proper OS sandbox before adding `run_code`. This work remains local and does not configure Cloudflare or Oracle.

### Local computer use

Computer control runs only on the user's Windows PC. Start `npm run agent:computer` in a local terminal; it binds a WebSocket listener to `127.0.0.1:3002` and prints a random pairing token. In Biz **Settings → Local computer agent**, paste that token. Keep the token private; Biz stores it only in the current browser session. The browser relays authenticated, user-scoped commands through the API, so the API and job worker never pretend to have access to a server desktop. Without a connected local agent, computer tools fail with an explicit Windows-agent-required message. By default, file opening is restricted to the directory where the local agent was started; to select a different local workspace, set `BIZ_COMPUTER_WORKSPACE` to that directory before starting the agent. Only existing, regular, non-sensitive files beneath that root can be opened, and they are passed to Notepad (never executed).

For a deployed Biz instance, set `BIZ_COMPUTER_API_URL` on the local Windows PC to the reachable HTTPS API origin before starting the agent (the default is `https://alphatekx-ai.pages.dev`). If the Biz UI uses a different origin, set `BIZ_COMPUTER_ALLOWED_ORIGIN` to that exact origin as well. The agent retrieves the public verification key from the API; action tickets are signed server-side and are bound to one approved action. Restart the local agent if the server's `BETTER_AUTH_SECRET` is rotated.

Screenshots are compressed PNGs, resized to at most 1920×1080, and limited to 5 MB. Screenshot capture and visible-window listing are read-only. Each click, type, scroll, keypress, app launch, file open, or URL open creates its own one-time Biz approval; approving a planned task action never authorizes or chains the next action. Approvals shows the screenshot captured before each action and its exact proposal, and a successful command captures and audits an after screenshot. Pressing Enter is separate from typing. Clicks may target a unique accessible label or normalized screen coordinates, but only when the active window exposes a matching, non-dangerous accessible target; unidentified or ambiguous targets fail closed. The allowlisted apps are Notepad, Calculator, Chrome, Edge, Paint, File Explorer, and VS Code. Only HTTP(S) URLs without embedded credentials can be opened. The local agent rejects unknown/replayed commands, non-approved origins, password/secret-like text, dangerous button labels, dangerous key combinations, and unverified text-entry windows. Terminal, PowerShell, CMD, Settings, and Registry remain blocked. The local agent is a Windows-only process and is not installed or started on a server.

### Open Markdown skills

Skills are optional Markdown guidance. The built-in tools remain available when no optional skill is enabled. Bundled examples and the built-in `create-skill` are under `skills/`; user-installed skills are stored separately under `skills/users/<user-hash>/<skill-name>/SKILL.md`, and enablement is per account. The loader scans the folder on API and worker startup and refreshes the current user's skills for each job, so enable/disable changes apply on the next chat job without a restart. Invalid stored files are skipped and logged. Biz exposes `skill_list`, `skill_read`, and `skill_use` to list real installed skills, read their complete instructions, and load an enabled skill for the current task. Explicit skill names are resolved against the real installed list; missing or disabled names are reported without guessing. Skills cannot execute code.

The Skills page accepts a single Markdown file, a folder, or a ZIP up to 8 MiB containing exactly one `SKILL.md` at the root or in a subfolder. The Markdown is limited to 256 KiB. Up to 8 files (4 MiB total; 2 MiB each) under `scripts/`, `references/`, and `assets/` are retained as inert supporting files; uploaded scripts are never executed. Claude-style YAML metadata is accepted; Biz normalizes the name, description, version, keywords, creation types, suggested tools, and permissions. Missing or malformed frontmatter uses the filename and first useful body line as defaults. Unknown frontmatter fields are ignored.

The normalized frontmatter uses `name`, `description`, `version`, optional `keywords`, `permissions`, `tools`, and optional `creates` (`text`, `file`, `animation`). `permissions` are derived from registered tools and must exactly match their requirements. Skill matching considers the request, name, description, keywords, and intent. A matched Skill's instructions and bounded text from references/assets are passed to the model as untrusted context; scripts remain inert and are neither read nor executed. Declared tools are suggestions, not permissions or an exclusive allowlist: Biz selects from the tools registered for the current request, and every tool still uses its normal permission and approval checks. Skills requesting `file_write` or other designated dangerous tools require a separate install/enable approval; file writes still require their normal action approval. The chat shows which Skill was used, and the Skills page previews each `SKILL.md`. The built-in `motion-graphics` skill asks AI providers to create prompt-specific, self-contained HTML/CSS animations; explicit motion requests get a planning attempt even if intent parsing falls back, and the internal artifact tool remains subject to HTML safety validation. It rejects missing or unsafe model output instead of substituting a local template. Chat code fences labeled `html`, `css`, or `javascript` can be previewed in an isolated iframe; inline scripts run only after the user opens the preview. Generated code is never executed on the server, and preview CSP blocks network access, external resources, forms, workers, and nested frames. "Make it different" and similar requests use the prior animation as context and ask for a different visual direction. MP4 and GIF rendering are not implemented. The Skills page shows source, tools, creation types, a content preview, and enablement.

The authenticated `/api/skills` endpoint lists available and installed skills. `POST /api/skills/install` accepts a Markdown upload or ZIP; `PATCH /api/skills/:name` enables/disables; `DELETE /api/skills/:name` removes a personal skill. Pending dangerous-skill requests are shown on **Approvals**. Install, enable/disable, removal, approval, and skill-use events are audited. User-installed skills are personal; bundled examples are shared read-only and can be individually enabled or disabled.

Local demos (after `npm run db:migrate`, then `npm run dev`):

1. **Zero optional skills:** On **Skills**, disable the two example skills and remove personal skills. Ask “Create hello.html”. The request still uses built-in file tools and follows the existing file-write approval. The built-in `create-skill` instruction remains available only for explicit skill-creation requests and does not match this goal.
2. **Example skill:** On **Skills**, install `skills/example-sell-skinsnap/SKILL.md`. Ask “Sell SkinSnap to UK companies”. Web search runs read-only without approval when a search provider is connected; the assistant response shows **Used skill: example-sell-skinsnap**. Disable the skill to return to built-in-only matching.
3. **Create a skill:** Ask “Create a new skill for posting on X”. The creator researches with `web_search` when useful, then proposes a validated Markdown skill through the approval-gated `skill_create` tool. Web search does not need approval; approve skill creation and protected tool requests. Confirm the new skill appears enabled on **Skills**. It uses a dedicated writer for the isolated skills directory rather than weakening workspace-only `file_write`.

The additive `005_open_skills.sql` migration adds per-user enablement and pending skill-install approvals. Migration `010_skill_sources.sql` adds the displayed source for uploaded and Biz-created skills; migration `011_skill_supporting_files.sql` retains safe supporting files in pending approvals. Apply migrations locally with `npm run db:migrate`.

### Email

Gmail send uses Pipedream MCP first and the direct Gmail app-password/SMTP fallback second. Read uses Pipedream MCP only; direct SMTP does not expose inbox reading. `gmail_send` requires a valid recipient, subject, and body, and waits for Approvals before sending. Biz asks for a missing recipient instead of guessing a contact address. Duplicate sends with the same recipient, subject, and body are blocked for five minutes. Gmail read returns sender, subject, date, and snippet metadata only, never a full secret-bearing body.

In **Connections**, Pipedream Gmail tools can be enabled from a real Pipedream MCP URL. The direct fallback stores a Gmail address and app password encrypted server-side and says explicitly when it is using SMTP app-password mode.

### Google Sheets

Google Sheets uses enabled read, append, and update tools from a Pipedream MCP server named **Pipedream**. Connection credentials remain encrypted in the existing MCP integration store. Reads return row data with recognizable secret values redacted and do not require approval; appends and updates require approval in **Approvals**. Biz requires a spreadsheet ID or Google Sheets link and never invents one. Identical writes to the same spreadsheet and range are blocked for five minutes. A direct Google Sheets API/OAuth connection is not implemented; connect Pipedream in **Connections** and enable its Sheets tools.

### Google Calendar

Google Calendar uses enabled list, create, and delete tools from the Pipedream MCP server named **Pipedream**. Google sign-in is not used as Calendar API authorization. Calendar credentials remain encrypted in the MCP integration store. Event reads expose only title, start/end, attendees, location, and event ID. Event creation and deletion wait for explicit approval in **Approvals**. Biz asks for missing dates, times, timezones, attendee email addresses, or deletion IDs instead of inventing them. Local date/time values are converted using the requested IANA timezone; identical event title, start, and attendees are blocked for five minutes. Apply migration `015_google_calendar.sql` before using the duplicate guard.

### Automations

Automations reuse the durable `jobs` table (migration `003_durable_jobs.sql`) plus `automations` and `automation_runs` (migration `012_automations.sql`); run proof is stored in `what_was_done` and any resulting approval ID is linked on the run. The Automations page can create a one-time, daily, or five-field cron job, run it immediately, pause/resume it, cancel it, and inspect proof and approval links. Cron schedules use `minute hour day-of-month month weekday` in the selected IANA timezone; the worker checks due automations every minute and the frontend does not need to stay open. Chat can also create a scheduled automation through the approval-gated `automation_create` tool. Every scheduled task runs through Biz's normal planner with the owner's enabled Skills, MCP tools, and connectors. Sending, posting, deleting, and other external side effects still create a normal approval and wait for the user to click Approve; creating or running a schedule does not approve the future external action. This supports scheduled workflows, not arbitrary event/webhook triggers.

The app shows task toasts while open. To receive operating-system push alerts when the app is backgrounded or closed, apply migration `022_web_push_subscriptions.sql`, generate an application-owned VAPID key pair with `npx web-push generate-vapid-keys`, and set `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, and `WEB_PUSH_VAPID_SUBJECT` on both the API and worker. Keep the private key in the server secret store; only the public key is sent to browsers. Restart both processes, open **Settings → Task notifications**, and enable push on each device. Push subscriptions and their endpoint keys are encrypted at rest and scoped to the owning account; expired subscriptions are removed automatically. Push requires HTTPS and a supported browser. On iPhone/iPad, install Biz to the Home Screen and enable notifications for that installed web app. If VAPID is not configured, Biz reports that clearly and does not claim that push is enabled.

### Chat attachments and voice

Chat attachments are private to their owner and are read only as text. Biz extracts UTF-8 text from TXT, Markdown, CSV, and JSON files, selectable text from PDFs (up to 50 pages), and text from DOCX documents. Extracted content is capped at 50,000 characters, with truncation called out to the assistant. Word macros are not executed. Image understanding, scanned-PDF OCR, legacy DOC files, and XLSX parsing are not available; Biz reports unsupported formats instead of pretending it read them. Sending a supported file without a message asks Biz to summarize it.

Voice conversation uses the browser's speech-recognition and speech-synthesis APIs; browser support and microphone permission are required. Biz resumes listening after pauses, speaks long replies in short chunks at sentence boundaries, and lets the user interrupt speech by tapping the microphone. This is browser-assisted turn-taking, not a continuous server-side realtime audio model.

### Oracle upload volume and backups

The upload adapter writes files beneath `UPLOAD_DIR`. In production, set this to an absolute path on an Oracle Block Volume mounted persistently, for example `/var/lib/alphatekx/uploads`; production startup rejects a relative path. Mount the same volume at that path for the API (read/write) and worker (read-only for attachment processing), and restrict directory ownership/permissions to the AlphaTekx service account. Do not rely on the container writable layer or the repository's local `./uploads` directory.

Enable scheduled OCI Block Volume backups (daily, with a retention period matching the data policy) and encrypted PostgreSQL backups. Keep the database and volume backups from a compatible time window so attachment rows do not outlive their files, and periodically test a restore to a separate volume/database before promoting it. Never delete or overwrite the existing upload directory as part of deployment; migrate/copy files with a verified backup and reconciliation plan.

## Checks

- `npm test` — unit tests for orchestration, providers, and credential protection.
- `npm run build` — frontend production build.
- `npm run lint` — ESLint.
- `npm run typecheck` — project type check.

## Data migration status

No hosted data or account export was available in this repository. Existing hosted users, MFA factors, conversations, and uploaded files have not been copied. Do not decommission the old deployment or assume account continuity until data export, mapping, backups, reconciliation, and a rollback plan are completed.

### Smart memory

Memory remains in the existing PostgreSQL `memory_records` table. Migration `006_smart_memory.sql` expands the supported kinds to `fact`, `preference`, `project`, and `lesson-learned` while retaining the legacy kinds and rows. After a successful chat or completed approval continuation, a bounded first-person phrase extractor saves recognizable names, preferences, project/business details, sales/work facts, and lessons. Preferences are global; other extracted facts inherit the current project when one is selected. Saves are deduplicated and written in the same transaction as the completed conversation.

This is deliberately a conservative keyword/phrase system, not an LLM memory writer or vector database. It only saves recognized patterns; it does not infer general facts from arbitrary prose or attachments. Passwords, credential/API-key terms and formats, email addresses, and selected sensitive personal identifiers are rejected both on manual memory writes and before saved memories are sent back as context. Relevant memories are selected by keyword and project scope; global preferences are included in new chats. The assistant message shows the memories used. Users can review, edit, or delete one or all saved memories at `/memory` or from Settings.

Local memory demo (after `npm run db:migrate`, then `npm run dev`):

1. In one chat, say “I like simple English”.
2. Start a new chat and ask “Write about SkinSnap”. The response should show **Using memories: Likes simple English**, and the preference should affect the response.
3. Say “My business is SkinSnap, I sell in UK”. Open **Memory** to see those two memories saved automatically. Try editing one, then deleting it; use **Delete all** to clear the account’s memories.

### Projects page and chat linking

The authenticated `/projects` page lists owned projects with task/job counts and task completion progress. Selecting a project shows its tasks, related durable jobs, project-scoped memories, and skills used in its conversations. Add a task and mark it complete from the task list. Deleting a project requires confirmation; project tasks and project-specific memories are deleted, task dependencies from other projects are detached, and conversation history/jobs remain.

Create projects either from the page or in a new chat with “Create project Stickman Videos”. In a later new chat, mention that project’s name to associate the job and any planned tasks with it. Existing conversations keep their current project association. Project names are matched only against projects owned by the signed-in user.

The chat composer includes a **General / project** selector. Selecting a project sends `project_id` in the chat job and keeps that project association in the conversation. Typing a project name into chat, including case-insensitive or compact forms such as `skinsnap` or `SKINSNAP`, switches Biz to that owned project. `Create project <name>` creates or reuses the project and selects it for the next chat job. Project context is isolated to that project's description, tasks, project-scoped attachments, and project memories; account-level global preferences remain available, and General mode does not load project-specific data.

Local project demo:

1. In chat, say “Create project Stickman Videos”; open **Projects** and select it.
2. Add the task “Make 3 videos” and mark it complete. The progress indicator should update.
3. Send a new chat request mentioning “Stickman Videos”; its job should appear under that project. If the conversation creates a planned task, it is stored there as well.

All of these changes remain local. Apply migration 006 only to the intended local PostgreSQL database; no Cloudflare, Oracle, or production database changes are part of this work.
