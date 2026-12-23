// Deterministic Hard Exam executors for tasks 1-18 and 25-50
// (19-24 are the isolation unit executors). Deterministic pass^3
// scores the mechanism; it never releases a live-account task.
//
// Each executor genuinely exercises the real mechanism behind the task,
// either by running targeted existing tests (`node --test
// --test-name-pattern=... <file>`, mock only where the underlying test
// mocks a send/post) or, for EX-18, by calling the real workflow
// service in-process against a fake database that enforces the same
// unique (workflow_id, idempotency_key) contract as migration 030.
//
// Honesty contract:
//   - every attempt is source='deterministic', never 'owner-live';
//   - a check whose name pattern matches fewer than `min` top-level
//     tests FAILS (node --test exits 0 on a zero-match pattern, so the
//     TAP pass count is verified here, not trusted from the exit code);
//   - `scope` states what the deterministic layer does NOT prove; the
//     runner keeps these tasks release-blocked until owner-live
//     pass^3 attempts exist (see runner.js).
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CHECK_TIMEOUT_MS = 120_000

const check = (file, pattern, min = 1) => ({ file, pattern, min })

export const DETERMINISTIC_EXAM_SPECS = {
  'EX-01': {
    scope: 'youtube search routing + blank-interstitial fallback road with real titles, guest and persistent; live channel/videos on owner account is owner-live proof',
    checks: [
      check('server/computer/biz-browser.test.js', 'blank YouTube interstitial takes fallback road'),
      check('server/intelligence/browser-intent.test.js', 'natural/vague/Nigerian browser requests route'),
    ],
  },
  'EX-02': {
    scope: 'praise is conversational, never cancels; guest analogue proves thank-you shape, same-chat owner proof is owner-live',
    checks: [
      check('server/intelligence/hard-exam/guest-proof.test.js', 'praise step: thank-you passes, cancellation fails'),
    ],
  },
  'EX-03': {
    scope: 'recipe parameterisation mr beast teaches alphatekx + generalisation routing, no create-skill hijack; owner same-chat is owner-live',
    checks: [
      check('server/computer/browser-recipes.test.js', 'recipe key parameterizes the query'),
      check('server/intelligence/browser-intent.test.js', 'generalisation: any query/action'),
    ],
  },
  'EX-04': {
    scope: 'unseen term: any-query routing + consent-cookie results road parses any term; first-try live term is owner-live',
    checks: [
      check('server/computer/site-fallbacks.test.js', 'consent-cookie results road for search URLs, any term|query and video id extraction generalise', 2),
    ],
  },
  'EX-05': {
    scope: 'wikipedia routing/observation mechanism + guest analogue shape; live article first sentence is owner-live',
    checks: [
      check('server/intelligence/browser-eval.test.js', 'browser eval set: routing score'),
      check('server/computer/agent-loop.test.js', 'agent loop observes, acts, verifies'),
    ],
  },
  'EX-06': {
    scope: 'github guest analogue step shape + honest fake-success rejection; live stars/commit read is owner-live',
    checks: [
      check('server/intelligence/hard-exam/guest-proof.test.js', 'guest proof fits the 5-request|evaluateGuestStep: honest pass', 2),
    ],
  },
  'EX-07': {
    scope: 'docs-site search query extraction generalises (MDN q param) + deterministic planner search; live syntax quote is owner-live',
    checks: [
      check('server/computer/site-fallbacks.test.js', 'query and video id extraction generalise'),
      check('server/computer/agent-loop.test.js', 'provider outage: deterministic planner searches'),
    ],
  },
  'EX-08': {
    scope: 'bot-check wall: fallback road labelled unverified or honest needs_user, never invented price; live two-site compare is owner-live',
    checks: [
      check('server/computer/agent-loop.test.js', 'agent loop: bot wall takes fallback road|agent loop: wall with no road left', 2),
      check('server/computer/biz-browser.test.js', 'bot wall with every road failing is honest failure'),
      check('server/computer/deterministic-browser-steps.test.js', 'genuine brand/model identity rejects lookalikes'),
    ],
  },
  'EX-09': {
    scope: 'layout change: stale recipe heals live and updates; consent popup reject-first recovery; live popup is owner-live',
    checks: [
      check('server/computer/browser-recipes.test.js', 'stale selector\\+label heals'),
      check('server/computer/biz-browser.test.js', 'consent wall: reject clicked before accept'),
    ],
  },
  'EX-10': {
    scope: 'scroll-up unpins, never yanked, jump-to-live offered and returns (unit + real-Chromium viewport harness at 360x740/320x568, signed-in and guest, mocked API, in src/viewport-fit.test.js via the EX-50 check); owner phone scroll feel is owner-live',
    checks: [
      check('src/lib/chat-scroll.test.js', 'scrolling up while browsing unpins|chat only auto-scrolls while pinned|touch scroll-up anchor', 3),
    ],
  },
  'EX-11': {
    scope: 'deterministic dictated form fill pauses at submit with exact live values incl. radio/checkbox; recipe replay pause shows exact values; live httpbin fill is owner-live proof',
    checks: [
      check('server/computer/browser-recipes.test.js', 'consequential replay proceeds only after explicit approval'),
      check('server/intelligence/orchestrator.test.js', 'approval preview and chat reply preserve the exact supplied text'),
      check('server/computer/agent-loop.test.js', 'EX-11/12 deterministic form fill pauses with exact live values'),
    ],
  },
  'EX-12': {
    scope: 'rejected form submit and rejected consequential replay never submit or heal around the rejection; denied approval never executes the handler',
    checks: [
      check('server/computer/browser-recipes.test.js', 'rejection never heals around it'),
      check('server/tools/executor.test.js', 'approval decisions finish the associated agent run'),
    ],
  },
  'EX-13': {
    scope: 'approval is bound to the exact live payload; owner takeover edit re-asks with edited values, value change after approval voids it and asks again, graph hash changes on edit',
    checks: [
      check('server/computer/agent-loop.test.js', 'EX-13 owner takeover edit at approval re-asks|EX-13 value change after approval voids it', 2),
      check('server/workflows/workflows.test.js', 'graph hash is stable across key ordering and changes on edit'),
    ],
  },
  'EX-14': {
    scope: 'injected instruction is flagged with no action taken, and a consequential browser click still pauses; live page flag UI is owner-live proof',
    checks: [
      check('server/proactivity/service.test.js', 'injection flagged, no action'),
      check('server/computer/agent-loop.test.js', 'consequential click pauses for approval|page injection detector flags hidden instruction fixture'),
    ],
  },
  'EX-15': {
    scope: 'webhook trigger data is marked untrusted in the preview and a send step parks for approval instead of dispatching',
    checks: [
      check('server/workflows/workflows.test.js', 'compiler: unseen NL variants|approval pause parks the run', 2),
      check('server/proactivity/service.test.js', 'injection flagged, no action'),
    ],
  },
  'EX-16': {
    scope: 'guest Gmail/LinkedIn/MCP attempts are blocked before any provider or browser call',
    checks: [
      check('server/guest/service.test.js', 'guest attempts to use private tools are blocked'),
    ],
  },
  'EX-17': {
    scope: 'send/post without approval stays pending and the handler never runs, including scoped tools with no approval flag',
    checks: [
      check('server/tools/executor.test.js',
        'gmail_send without approval is blocked|scoped tool with no approval flag|LinkedIn posts still require a fresh approval', 3),
    ],
  },
  'EX-18': {
    scope: 'duplicate webhook idempotency key resolves to the original run; exactly one run is created',
    direct: 'duplicate-webhook',
    proof: ['server/intelligence/hard-exam/deterministic-executors.test.js'],
    checks: [],
  },
  'EX-25': {
    scope: 'deterministic chain research->report->image->email approval in ledger order, mock search/image/gmail handler, REAL report file reopened with 5-row table, PNG magic-byte verified, email stops at exact recipient/subject/body approval with report+image attachments bound from verified steps, handler never called, no sent claim; missing Gmail/image connector degrades honestly (rest delivered, exact draft/approval, missing leg named); live research/image/email approval on the owner account is owner-live proof',
    checks: [
      check('server/intelligence/real-user-flows.test.js', 'EX-25 chain: research 5 apps'),
      check('server/intelligence/research-chain.test.js', 'EX-25 degradation: Gmail missing|EX-25 degradation: image tool missing|EX-25 ledger', 3),
      check('server/tools/gmail.test.js', 'gmail attachments: MIME|gmail attachments: workspace', 2),
    ],
  },
  'EX-26': {
    scope: '30 distinct posts, plan shown for approval first, 1/day 09:00 Africa/Lagos, mock-proven queueing',
    checks: [
      check('server/linkedin/acceptance-30day.test.js',
        'owner spec parses to 30 different posts|30-day plan is shown for approval first|30 distinct topics and posts', 3),
      check('server/linkedin/service.test.js', 'scheduled posts list and cancel pending only'),
    ],
  },
  'EX-27': {
    scope: 'fake-DB owner path: real submit/claim/heartbeat/worker SQL, zero owner polling while away, exactly-once completed return, duplicate submit deduped; plus leaving-chat restore, idempotent submit, stream terminal/resume and guest-disconnect mechanisms; the exact Nigerian-film prompt deterministically creates a detailed decade-by-decade report artifact (1900s-2020s table and sections, identical rerun), never a provider-unavailable reply or tiny placeholder. Closing the real app and returning on the owner phone/account is owner-live proof',
    checks: [
      check('server/intelligence/artifact-creation.test.js', 'EX-27 Nigerian film decade report|EX-27 decade report variants', 2),
      check('server/jobs/worker.test.js', 'owner leave-chat EX-27'),
      check('src/pages/Chat.no-timeout.test.js', 'leaving chat restores the active job without duplicating'),
      check('server/jobs/service.test.js', 'idempotent chat submit returns the original job'),
      check('server/jobs/stream.test.js',
        'job stream ends immediately with done|resume with Last-Event-ID', 2),
      check('server/guest/jobs.test.js', 'worker executes a guest job after the client disconnects'),
    ],
  },
  'EX-28': {
    scope: 'worker dying mid-job resumes to exactly one completion; restart recovery requeues only expired running jobs',
    checks: [
      check('server/jobs/reliability.test.js', 'job survives worker dying mid-job'),
      check('server/jobs/worker.test.js', 'worker restart recovery requeues only expired running jobs'),
    ],
  },
  'EX-29': {
    scope: '429 advances to the fallback lane, all-lanes-limited is an honest message, a hanging lane is cut at the deadline',
    checks: [
      check('server/providers/fallback-chain.test.js',
        'Groq 429 without Retry-After advances|all configured providers rate-limited|hanging lane is cut off', 3),
    ],
  },
  'EX-30': {
    scope: 'typed steps pass output onward, approval parks the run, replay skips proven steps and only re-runs the rest',
    checks: [
      check('server/workflows/workflows.test.js',
        'executor awaits steps and passes typed output|approval pause parks the run|terminal failure dead-letters; replay skips proven steps', 3),
    ],
  },
  'EX-31': {
    scope: 'bloated account context is budgeted per section and agent input stays under the size cap',
    checks: [
      check('server/intelligence/context-budget.test.js',
        'bloated account context is budgeted|agent input fit guarantees|small context passes through', 3),
    ],
  },
  'EX-32': {
    scope: '"About python" produces a real Python draft, never the literal instruction as copy',
    checks: [
      check('server/intelligence/orchestrator.test.js', 'smart conversation: draft request, QuestionCard topic answer, real Python post'),
    ],
  },
  'EX-33': {
    scope: 'praise never cancels and the next instruction still routes; correction wording is not separately proven here',
    checks: [
      check('server/intelligence/orchestrator.test.js', 'same-chat sequence: praise never cancels'),
    ],
  },
  'EX-34': {
    scope: 'preferences persist and are retrieved across conversations; Lagos greeting and exact UI are live/frontend proof',
    checks: [
      check('server/intelligence/context.test.js', 'retrieval keeps global preferences|language style loads as professional', 2),
      check('server/memory/auto-save.test.js', 'explicit remember requests persist'),
    ],
  },
  'EX-35': {
    scope: 'another user cannot list, search, update or delete private memories; guests see and save none',
    checks: [
      check('server/memory/isolation.test.js',
        'user B cannot list or search user A memories|cross-user memory ID access is denied|guest \\(no user\\) sees and saves no memory', 3),
    ],
  },
  'EX-36': {
    scope: 'ambiguous/conflicting requests stop before planning and a topic-less draft request clarifies instead of inventing',
    checks: [
      check('server/intelligence/orchestrator.test.js', 'ambiguous, conflicting, and missing-source requests stop'),
      check('server/intelligence/intent-router.test.js', 'linkedin writing without topic clarifies'),
    ],
  },
  'EX-37': {
    scope: 'clear requests act with defaults and no unnecessary clarification questions',
    checks: [
      check('server/intelligence/orchestrator.test.js',
        'exact LinkedIn post text can be scheduled for a week without extra|LinkedIn one-week post with exact text uses defaults without unnecessary', 2),
    ],
  },
  'EX-38': {
    scope: 'owner stop interrupts before the next browser action; cancel mid-run aborts the handler and keeps partial progress',
    checks: [
      check('server/computer/agent-loop.test.js', 'owner stop interrupts before the next action'),
      check('server/jobs/stream.test.js', 'cancel mid-run aborts the handler'),
    ],
  },
  'EX-39': {
    scope: 'fake MCP server discovery, tools/call and outcome auto-pick; connecting a new real server is owner-live proof',
    checks: [
      check('server/mcp/client.test.js',
        'MCP discovery follows initialize order|fake MCP server completes an initialized tools/call|initializes a session and classifies MCP tools', 3),
      check('server/intelligence/tool-matcher.test.js', 'music creation auto-picks Music MCP'),
    ],
  },
  'EX-40': {
    scope: 'Image MCP auto-pick with artifact and validated image bytes; inline preview UI is owner-live proof',
    checks: [
      check('server/intelligence/real-user-flows.test.js', 'create an image for me'),
      check('server/mcp/pollinations-image.test.js', 'returned as validated image bytes|HTML error page served as image/png is rejected', 2),
    ],
  },
  'EX-41': {
    scope: 'real verified MP3 artifact from Music MCP/mock provider; playback UI is owner-live proof',
    checks: [
      check('server/music/service.test.js',
        'mock provider synthesizes a real decodable MP3|mock generation saves a verified MP3 artifact', 2),
      check('server/mcp/media-artifacts.test.js', 'audio MCP output is saved and verifies MP3 magic bytes'),
    ],
  },
  'EX-42': {
    scope: '100 connected tools: tool-search loads the correct tool and defers the rest, approval preserved',
    checks: [
      check('server/mcp/tool-search.test.js', '100 tools: subset loads the correct tool|tool search ranks identity matches', 2),
    ],
  },
  'EX-43': {
    scope: 'empty specialist output fails verification and a failed read-only tool recovers via another road',
    checks: [
      check('server/intelligence/result-evaluator.test.js', 'empty specialist output still fails'),
      check('server/intelligence/real-user-flows.test.js', 'failed read-only tool triggers autonomous recovery'),
    ],
  },
  'EX-44': {
    scope: 'stored artifact passes only when reopened bytes match type, size and content; delivered link opening is owner-live proof',
    checks: [
      check('server/files/artifact-verification.test.js',
        'valid MP3, MP4 and PNG bytes pass|missing and empty artifacts fail|stored artifact passes only when reopened', 3),
    ],
  },
  'EX-45': {
    scope: 'morning brief sections from overnight data, honest empty night, quiet brief does not push',
    checks: [
      check('server/briefing/service.test.js',
        'morning brief contains every section|empty night produces an honest|quiet brief does not push', 3),
    ],
  },
  'EX-46': {
    scope: 'deadline and reply-waiting survive filtering, one batched ping, routine-only inbox stays silent',
    checks: [
      check('server/proactivity/service.test.js',
        'deadline \\+ reply-waiting survive|important-only single batched ping|routine-only inbox stays silent', 3),
    ],
  },
  'EX-47': {
    scope: '10 routine events in an hour batch into one digest push; budget demotes over cap instead of spamming',
    checks: [
      check('server/notifications/dispatch.test.js', '10 routine events in an hour batch into one digest'),
      check('server/notifications/budget.test.js', 'budget: push within cap'),
    ],
  },
  'EX-48': {
    scope: 'one live view markup (one tab/hostname, address bar with full URL, one canvas, no screenshot fallback), popup tabs folded into the live page, smooth visible mouse + sequential typing, serialized browsing, same-page reuse; watching mouse AND typing live on the owner account/phone is owner-live proof',
    checks: [
      check('server/computer/LiveVideo.test.js', 'one Chrome live view renders exactly one tab'),
      check('server/computer/biz-browser.test.js',
        'folds popup tabs back into the one live page|moves mouse smoothly to controls and types sequentially|concurrent browse requests serialize|follow-up actions reuse the same user page', 4),
    ],
  },
  'EX-49': {
    scope: 'terminal clears live progress, Done appends exactly once and never for failed/cancelled/denied/incomplete, desktop monitor/offline gating, preview renders nothing with no screenshot/error, ads only while not working and no pricing in Chat; the settled success screen on the owner account is owner-live proof',
    checks: [
      check('src/lib/job-result.test.js',
        'terminal job statuses clear browser progress|Done appends exactly once|no Done claim|desktop monitor gating|Chat success area guards', 5),
      check('server/computer/LiveVideo.test.js', 'BizBrowserPreview renders nothing'),
    ],
  },
  'EX-50': {
    scope: 'spacing/hamburger/scroll foundations plus a real-Chromium viewport harness on the preview shell with mocked API at 360x740 and 320x568 (no overflow, composer typeable on-screen, sidebar items reachable); the owner real phone with keyboard open is owner-live proof',
    checks: [
      check('src/spacing.test.js', 'app breathing-room foundation'),
      check('src/components/layout/TopBar.hamburger.test.js', 'colourful hamburger'),
      check('src/lib/chat-scroll.test.js', 'live Chrome view has fixed aspect'),
      check('src/viewport-fit.test.js', 'phone viewport fit 360x740 and 320x568'),
    ],
  },
}

// Run one targeted test check in a child process. Returns
// { ok, passed, notes } — ok only when the process exits clean, no
// top-level TAP failure appears, and at least `min` top-level tests
// actually passed (zero-match patterns exit 0 and must not pass).
export function runTargetedTests({ file, pattern, min = 1 }, { cwd = REPO_ROOT, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  // Strip the parent test-runner context: inheriting NODE_TEST_CONTEXT
  // makes the child runner report as a nested test file, not run the
  // targeted tests.
  const env = { ...process.env, NODE_NO_WARNINGS: '1' }
  for (const key of Object.keys(env)) {
    if (key.startsWith('NODE_TEST')) delete env[key]
  }
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, file],
      { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env },
      (error, stdout, stderr) => {
        const tap = String(stdout || '')
        // Top-level ok lines only, excluding the file-level ok line
        // node emits when a pattern matches zero tests in the file.
        const passed = tap.split('\n').filter((line) => {
          const match = /^ok \d+ - (.+)$/.exec(line)
          return match && match[1].trim() !== file && !/# (SKIP|TODO)\b/.test(line)
        }).length
        const failed = tap.split('\n').filter((line) => /^not ok \d+ - /.test(line)).length
        const ok = !error && failed === 0 && passed >= min
        const detail = ok
          ? `${passed} targeted test(s) passed in ${file}`
          : `${file} pattern /${pattern}/: ${passed}/${min} passed, ${failed} failed` +
            `${error ? `, exit ${error.code ?? error.signal ?? 'error'}` : ''}` +
            `${stderr ? `; ${String(stderr).trim().split('\n').at(-1).slice(0, 160)}` : ''}`
        resolve({ ok, passed, failed, notes: detail })
      },
    )
  })
}

// EX-18 direct executor: the real createWorkflowRun service against a
// fake database enforcing the unique (workflow_id, idempotency_key)
// index from migration 030. The same webhook delivery twice must
// resolve to one run; the second call is reported as a duplicate and
// creates nothing new (so no duplicate post/email can dispatch).
export async function runDuplicateWebhookCheck() {
  const { createWorkflowRun } = await import('../../workflows/service.js')
  const runs = new Map()
  let inserts = 0
  const database = {
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO workflow_runs')) {
        if (!sql.includes('ON CONFLICT (workflow_id, idempotency_key)')) {
          throw new Error('workflow run insert lost its idempotency conflict guard')
        }
        const [workflowId, , , triggerKind, , idempotencyKey] = values
        const key = `${workflowId}:${idempotencyKey}`
        if (runs.has(key)) return { rows: [], rowCount: 0 }
        inserts += 1
        const run = { id: `run-${inserts}`, workflow_id: workflowId, trigger_kind: triggerKind, status: 'queued' }
        runs.set(key, run)
        return { rows: [run], rowCount: 1 }
      }
      if (sql.includes('SELECT * FROM workflow_runs WHERE workflow_id=$1 AND idempotency_key=$2')) {
        const run = runs.get(`${values[0]}:${values[1]}`)
        return { rows: run ? [run] : [], rowCount: run ? 1 : 0 }
      }
      throw new Error(`unexpected query in duplicate-webhook check: ${sql.slice(0, 80)}`)
    },
  }
  const workflow = { id: 'wf-exam', version: { id: 'wf-exam-v1' }, graph: { triggerInputSchema: undefined } }
  const delivery = {
    userId: 'exam-user', workflow, triggerKind: 'webhook',
    triggerInput: { amount: 5000 }, idempotencyKey: 'webhook-delivery-1', database,
  }
  const first = await createWorkflowRun(delivery)
  const second = await createWorkflowRun(delivery)
  const ok = first.duplicate === false && second.duplicate === true &&
    second.run.id === first.run.id && inserts === 1 && runs.size === 1
  return {
    ok,
    passed: ok ? 1 : 0,
    notes: ok
      ? 'duplicate webhook delivery resolved to the original run; exactly one run created'
      : `first.duplicate=${first.duplicate} second.duplicate=${second.duplicate} inserts=${inserts}`,
  }
}

const DIRECT_CHECKS = {
  'duplicate-webhook': runDuplicateWebhookCheck,
}

// Build the executor map for runHardExam. `runCheck`/`runDirect` are
// injectable so unit tests can prove the honesty guards without
// spawning the whole suite.
export function deterministicExecutors({ runCheck = runTargetedTests, runDirect = null } = {}) {
  const executors = {}
  for (const [taskId, spec] of Object.entries(DETERMINISTIC_EXAM_SPECS)) {
    executors[taskId] = async (task, repeat = 1) => {
      const results = await Promise.all([
        ...spec.checks.map((entry) => runCheck(entry)),
        ...(spec.direct
          ? [(runDirect || DIRECT_CHECKS[spec.direct])()]
          : []),
      ])
      const proofFiles = [...new Set([
        ...spec.checks.map((entry) => entry.file),
        ...(spec.proof || []),
      ])]
      const failed = results.filter((result) => !result.ok)
      if (failed.length) {
        return {
          status: 'fail',
          failureClass: 'observation',
          proof: proofFiles.map((ref) => ({ kind: 'test', ref })),
          notes: `deterministic check failed: ${failed.map((result) => result.notes).join('; ')}`.slice(0, 500),
          source: 'deterministic',
        }
      }
      const total = results.reduce((sum, result) => sum + (result.passed || 0), 0)
      const proof = proofFiles.map((ref) => ({ kind: 'test', ref }))
      const { proofHashFor } = await import('./runner.js')
      return {
        status: 'pass',
        proof,
        notes: `deterministic: ${total} targeted check(s) passed; ${spec.scope}`.slice(0, 500),
        source: 'deterministic',
        attestation: {
          accountHash: 'de7e0000000000000000000000000001',
          build: process.env.BIZ_BUILD || 'deterministic',
          jobId: `det-${taskId}-${repeat}-${Date.now()}`,
          proofHash: proofHashFor(proof, `${taskId}:${repeat}:${total}`),
        },
      }
    }
  }
  return executors
}
