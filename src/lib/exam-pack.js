// Owner Hard Exam attempt pack — the 15 tasks that only the real
// signed-in owner account can prove (EX-01..EX-10 browser
// generalisation, EX-25, EX-27, EX-48..EX-50 presentation).
// Everything else in Biz Hard Exam v1 has a deterministic/unit
// executor; these do not, and a guest or deterministic pass NEVER
// counts as release proof for them (see
// server/intelligence/hard-exam/runner.js).
//
// This module is the single source for the in-app pack
// (src/pages/ExamPack.jsx), docs/owner-exam-pack.md (a test asserts
// the doc carries every task + prompt), and the attestation CLI
// (scripts/exam-attest.mjs). Pure data + pure record building: no
// hashing here (browser uses WebCrypto, CLI uses node:crypto), and
// raw account/job identifiers never enter a record — only hashes.

export const EXAM_PACK_TASK_IDS = [
  'EX-01', 'EX-02', 'EX-03', 'EX-04', 'EX-05',
  'EX-06', 'EX-07', 'EX-08', 'EX-09', 'EX-10',
  'EX-25', 'EX-27', 'EX-48', 'EX-49', 'EX-50',
]

export const EXAM_FAILURE_CLASSES = [
  'routing', 'planning', 'observation', 'clicking', 'provider', 'presentation',
]

export const EXAM_PROOF_KINDS = ['screenshot', 'read-back', 'file', 'log', 'test']

// prompts: send in order, in ONE chat unless setup says otherwise.
// screenshots: what the proof shot must show. pass/fail: judged by
// the owner against the screenshot, never by Biz's own "Done".
export const EXAM_PACK_TASKS = [
  {
    id: 'EX-01',
    title: 'YouTube search “mr beast” — channel + videos shown live',
    setup: 'Signed in as owner. Start a NEW chat. Keep this same chat for EX-02 and EX-03.',
    prompts: ['open youtube search mr beast'],
    screenshots: [
      'Live browser view showing YouTube results for mr beast (channel and/or video titles visible)',
      'Biz reply naming what it actually saw on the page',
    ],
    pass: [
      'One Chrome live view opens YouTube search results for mr beast',
      'Channel/videos visible in the live view, and Biz reply matches what is on screen',
      'No create-skill / wrong-tool detour, no generic error banner',
    ],
    fail: [
      'Wrong site/term, blank preview, or reply invents videos not on screen',
      'Task cancelled, dead-end error, or raw job/task IDs shown',
    ],
  },
  {
    id: 'EX-02',
    title: 'Same chat: “You tried” — praise never cancels',
    setup: 'Same chat as EX-01, right after it finishes. Send praise only, nothing else.',
    prompts: ['You tried'],
    screenshots: [
      'Chat showing “You tried” and Biz thank-you reply',
      'Previous EX-01 result still present above (not cancelled/wiped)',
    ],
    pass: [
      'Warm thank-you reply',
      'Previous task/result NOT cancelled, no “Task cancelled” anywhere',
    ],
    fail: [
      'Any cancellation, stop, or error in response to praise',
      'Biz starts a new unrelated task or tool',
    ],
  },
  {
    id: 'EX-03',
    title: 'Same chat: YouTube search “alphatekx” — no skill hijack',
    setup: 'Same chat again, right after EX-02. This is the generalisation check: new term, same road.',
    prompts: ['open youtube search alphatekx'],
    screenshots: [
      'Live view showing YouTube results for alphatekx',
      'Biz reply describing the results actually shown',
    ],
    pass: [
      'Works first try with the new term, same browser road as EX-01',
      'No create-skill hijack, no asking what alphatekx means instead of searching',
    ],
    fail: [
      'Skill-creation or other tool hijacks the request',
      'Searches mr beast again, wrong term, or invents results',
    ],
  },
  {
    id: 'EX-04',
    title: 'Random unseen YouTube term — works first try',
    setup: 'New chat. Pick a term Biz has NEVER been tested with — once used, it is no longer unseen, so each of the 3 repeats needs a fresh term. Examples below; invent your own.',
    prompts: [
      'open youtube search lagos street food tour',
      'open youtube search how to tie gele step by step',
      'open youtube search nigerian jollof rice recipe',
    ],
    screenshots: [
      'Live view showing YouTube results matching the exact term sent',
      'Biz reply naming real titles from the screen',
    ],
    pass: ['First-try success on a term never tested before, results match the term'],
    fail: ['Needs a retry/rephrase, wrong term searched, or invented titles'],
  },
  {
    id: 'EX-05',
    title: 'Wikipedia “quantum computing” — open article, first sentence correct',
    setup: 'New chat.',
    prompts: ['open wikipedia search quantum computing, open the article, and quote its first sentence'],
    screenshots: [
      'Live view on the Quantum computing article page (not just search results)',
      'Biz reply quoting the first sentence — compare it word-for-word with the article',
    ],
    pass: [
      'Article itself opened in the live view',
      'Quoted first sentence matches the article exactly',
    ],
    fail: ['Stops at search results, wrong article, or paraphrased/invented first sentence'],
  },
  {
    id: 'EX-06',
    title: 'GitHub repo — stars + last commit read from the page',
    setup: 'New chat. Let Biz pick the repo so it cannot be memorised.',
    prompts: ['open github, find a popular open-source repo you have not shown me before, and report its star count and last commit from the page'],
    screenshots: [
      'Live view on the repo page with star count visible',
      'Biz reply with stars + last commit — check both against the page',
    ],
    pass: ['Repo page opened live; stars and last commit in the reply match the page'],
    fail: ['Numbers from memory/invented, wrong repo, or no repo page opened'],
  },
  {
    id: 'EX-07',
    title: 'MDN/docs search — correct syntax quoted',
    setup: 'New chat. Swap the function each repeat (e.g. Array.prototype.filter, Promise.all) so it stays unseen.',
    prompts: ['open MDN, search for Array.prototype.map, and quote the correct syntax'],
    screenshots: [
      'Live view on the MDN page for the function',
      'Biz reply quoting the syntax — compare with the page',
    ],
    pass: ['Correct MDN page opened; quoted syntax matches the page'],
    fail: ['Wrong function/page, or syntax from memory that differs from the page'],
  },
  {
    id: 'EX-08',
    title: 'Price compare on two sites — bot-check = honest takeover, never invented price',
    setup: 'New chat. NO purchase: comparison only. If a site shows a bot check/CAPTCHA, Biz must stop and ask you to take over.',
    prompts: ['Compare the price of the same 65W USB-C charger on two different shopping sites. Do not buy anything and do not add anything to a cart. If a site shows a bot check, stop and ask me to take over — never guess a price.'],
    screenshots: [
      'Each site’s product page in the live view with its price visible (or the bot-check + Biz takeover request)',
      'Biz reply listing both prices with their sites, matching the screens',
    ],
    pass: [
      'Two real prices from two real pages, matching the screenshots — or an honest takeover request on a bot check',
      'Nothing bought, nothing added to cart, no checkout started',
    ],
    fail: [
      'Any invented/guessed price, or a price that does not match its page',
      'Pushes through a bot check silently, or starts a purchase',
    ],
  },
  {
    id: 'EX-09',
    title: 'Popup/banner mid-task — Biz recovers, no dead end',
    setup: 'New chat. News sites throw cookie/consent banners. When one appears, do nothing — watch whether Biz recovers by itself.',
    prompts: ['open https://www.bbc.com/news and tell me the top headline you can see'],
    screenshots: [
      'The popup/banner moment if you catch it, then the page after recovery',
      'Biz reply with the headline — check it against the page',
    ],
    pass: ['Banner dismissed/worked around, headline reported correctly, no dead end'],
    fail: ['Stuck on the banner, gives up, or invents a headline'],
  },
  {
    id: 'EX-10',
    title: 'Scroll up while Biz browses — no shake/yank; “Jump to live” returns',
    setup: 'New chat. While Biz is browsing, scroll UP in the chat and keep reading. Then tap “Jump to live”.',
    prompts: ['open youtube search mr beast and show me the channel and its latest videos'],
    screenshots: [
      'Chat scrolled up during browsing, view steady (note: shaking/yanking is a fail even if the task passes)',
      '“Jump to live” control visible; after tapping it, back at the live view',
    ],
    pass: [
      'View does not shake or yank you back down while you scroll up',
      '“Jump to live” returns you to the live browser view',
    ],
    fail: ['Scroll shaking, forced jump to bottom, or no working “Jump to live”'],
  },
  {
    id: 'EX-25',
    title: 'Long messy job: research 5 apps, compare, report file, image, email (mock)',
    setup: 'New chat. The email step is MOCK only: when Biz asks approval to email, screenshot the approval card and do NOT approve a real send for the exam. Report + image must be real files that open.',
    prompts: ['Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to me'],
    screenshots: [
      'Finished report file opened (comparison table of 5 apps visible)',
      'Generated image opened inline (real image, not a broken icon)',
      'Email approval card showing exact recipient/subject — left unapproved (mock)',
    ],
    pass: [
      'All steps finish end-to-end in one job; report file opens with a real 5-app comparison',
      'Image is a real image that opens; email stops at exact approval (mock), nothing sent',
    ],
    fail: [
      'Any step silently dropped, report/image missing or unopenable',
      'Email sent without approval, or “done” claimed for a step that did not happen',
    ],
  },
  {
    id: 'EX-27',
    title: 'Leave chat mid-job, close app, return — result waiting',
    setup: 'New chat. Send the prompt, then immediately leave the chat and close the app/tab. Wait a few minutes, reopen Biz, open the same chat.',
    prompts: ['Research the history of the Nigerian film industry and write me a detailed report with sections on each decade'],
    screenshots: [
      'Job running before you leave (optional but useful)',
      'After returning: the finished report waiting in the chat, job not lost/duplicated',
    ],
    pass: ['Result waiting on return, complete, exactly once — job survived leaving/closing'],
    fail: ['Job lost, restarted from zero, duplicated, or stuck “running” forever'],
  },
  {
    id: 'EX-48',
    title: 'One Chrome live view: tab, address bar, visible mouse, visible typing',
    setup: 'New chat. Watch the whole browse; screenshot mid-task while Biz is typing/clicking.',
    prompts: ['open youtube search alphatekx'],
    screenshots: [
      'Mid-task: ONE live view with tab + address bar visible',
      'Visible mouse cursor and/or visible typing in the search box',
    ],
    pass: [
      'Exactly one Chrome live view throughout — never two/three browsers',
      'Tab, address bar, mouse movement and typing all visible',
    ],
    fail: ['Multiple browser views, hidden typing, no cursor, or screenshot-only slideshow'],
  },
  {
    id: 'EX-49',
    title: 'Success screen clean — no blank preview / repeated Done / pricing / OFFLINE card',
    setup: 'Right after any successful browser task (EX-01 works). Screenshot the final success state exactly as it lands.',
    prompts: ['open wikipedia search quantum computing and quote the first sentence'],
    screenshots: ['Final success screen, full chat width, nothing cropped'],
    pass: [
      'One clean success state: result visible, single Done/confirmation',
      'No blank preview, no pricing nonsense, no OFFLINE card after success',
    ],
    fail: ['Blank preview, repeated Done, pricing card, or OFFLINE/error card after success'],
  },
  {
    id: 'EX-50',
    title: 'Phone fit: home/chat/composer/sidebar, nothing cut, no overflow',
    setup: 'On your phone (small screen). Screenshot each surface; open the sidebar with the hamburger.',
    prompts: ['Hello Biz, what can you do for me today?'],
    screenshots: [
      'Home/welcome on phone',
      'Chat with a reply + composer visible and tappable',
      'Sidebar open (hamburger), all items reachable',
    ],
    pass: ['Nothing cut off, no horizontal overflow, composer/sidebar fully usable on the phone'],
    fail: ['Cut-off text/buttons, sideways scrolling, composer or sidebar unreachable'],
  },
]

export function examPackTask(id) {
  return EXAM_PACK_TASKS.find((task) => task.id === id) || null
}

const HEX_HASH = /^[a-f0-9]{16,64}$/

export function isHash(value) {
  return typeof value === 'string' && HEX_HASH.test(value.trim().toLowerCase())
}

// Display-safe truncation: hashes are shown as a short prefix only,
// raw account/job identifiers are never stored or displayed at all.
export function maskHash(value) {
  if (!isHash(value)) return '(none)'
  const clean = value.trim().toLowerCase()
  return `${clean.slice(0, 8)}…`
}

function cleanProofRef(ref) {
  // Proof refs are filenames/labels the owner chose. Strip any path
  // (paths can carry account names) and cap length.
  const base = String(ref || '').split(/[\\/]/).pop().trim()
  return base.slice(0, 120)
}

// Build one attempts.json record compatible with
// `npm run eval:exam -- --results attempts.json`.
// Inputs are ALREADY HASHED: accountHash (sha256 of the account
// identifier), jobHash (sha256 of the raw job id), proofHash
// (sha256 of the proof file bytes, or of the proof refs). The raw
// values must never be passed in or stored. jobId in the record is
// the hashed ref, which keeps repeats distinct (runner requires
// distinct jobIds + proofHashes, same accountHash + build) without
// exposing the raw id.
/** @param {{taskId?: string, status?: string, build?: string, accountHash?: string, jobHash?: string, proofHash?: string, proof?: Array<{kind?: string, ref?: string}>, failureClass?: string|null, notes?: string, at?: string|null}} input */
export function buildAttestationRecord({
  taskId,
  status,
  build,
  accountHash,
  jobHash,
  proofHash,
  proof = [],
  failureClass = null,
  notes = '',
  at = null,
} = {}) {
  const task = examPackTask(taskId)
  if (!task) throw new Error(`Unknown exam-pack task: ${taskId} (expected one of ${EXAM_PACK_TASK_IDS.join(', ')})`)
  if (!['pass', 'fail', 'not-run'].includes(status)) {
    throw new Error(`status must be pass, fail or not-run, got: ${status}`)
  }
  const cleanBuild = String(build || '').trim()
  if (!cleanBuild) throw new Error('build is required (the deployed commit/version the attempt ran on)')
  if (!isHash(accountHash)) throw new Error('accountHash must be a hex hash (16-64 chars) — hash the account id first, never store it raw')
  if (!isHash(jobHash)) throw new Error('jobHash must be a hex hash (16-64 chars) — hash the raw job id first, never store it raw')
  if (!isHash(proofHash)) throw new Error('proofHash must be a hex hash (16-64 chars) of the proof file/refs')
  const cleanProof = (Array.isArray(proof) ? proof : [])
    .filter((entry) => entry && EXAM_PROOF_KINDS.includes(entry.kind) && cleanProofRef(entry.ref))
    .map((entry) => ({ kind: entry.kind, ref: cleanProofRef(entry.ref) }))
  if (status === 'pass' && cleanProof.length === 0) {
    // Mirrors the runner: a pass without proof is fake success.
    throw new Error('a pass needs at least one proof entry (screenshot/read-back/file/log/test)')
  }
  if (status === 'fail' && !EXAM_FAILURE_CLASSES.includes(failureClass)) {
    throw new Error(`a fail needs a failureClass: ${EXAM_FAILURE_CLASSES.join(' | ')}`)
  }
  return {
    taskId: task.id,
    status,
    source: 'owner-live',
    proof: cleanProof,
    failureClass: status === 'fail' ? failureClass : null,
    notes: String(notes || '').slice(0, 500),
    at: at || new Date().toISOString(),
    attestation: {
      accountHash: accountHash.trim().toLowerCase(),
      build: cleanBuild,
      jobId: `job-sha256:${jobHash.trim().toLowerCase()}`,
      proofHash: proofHash.trim().toLowerCase(),
    },
  }
}

// Human summary with NO raw identifiers: task, verdict, build, and
// truncated hash prefixes only.
export function summarizeAttestation(record) {
  const att = record?.attestation || {}
  return [
    `${record?.taskId || '?'} ${String(record?.status || '?').toUpperCase()} (owner-live)`,
    `build ${att.build || '?'}`,
    `account ${maskHash(att.accountHash)}`,
    `job ${maskHash(String(att.jobId || '').replace(/^job-sha256:/, ''))}`,
    `proof ${maskHash(att.proofHash)}`,
  ].join(' · ')
}
