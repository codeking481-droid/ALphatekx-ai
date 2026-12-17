# Owner Hard Exam attempt pack — priority 15 tasks

These are the PRIORITY 15 Biz Hard Exam v1 tasks to prove first on
the **real signed-in owner account**: EX-01–EX-10 (browser
generalisation), EX-25, EX-27, EX-48–EX-50 (presentation).
Accurate framing: deterministic/unit executors now score all 50
tasks, but a guest or deterministic pass NEVER counts as release
proof for a live-account task. Release needs owner-live pass^3 on
all 44 live-account tasks — this priority pack of 15 first, then the
other 29 live tasks still need owner pass^3 too.

In-app version (one-tap copy + attestation recorder): **Settings →
Hard Exam pack**, or `/exam-pack` while signed in. This doc mirrors
`src/lib/exam-pack.js`; a test fails if they drift.

## Rules (no cheating)

- Signed in as owner, real account. Mock only where marked (EX-25 email approval).
- Each task must pass **3 times in a row** on the same account + build,
  each repeat with its own job and its own proof.
- A pass needs enough **distinct proof files** for the whole
  screenshot checklist (min proofs per task below) and the full
  checklist confirmed. One screenshot reused is not pass^3.
- **Fake success = instant fail** for the whole exam. A pass with no
  proof is refused by the recorder and reclassified by the runner.
- Judge pass/fail from the screenshot/recording, never from Biz saying "Done".
- Record every attempt (pass or fail) with attestation — see below.
  Fail/not-run with no proof records an honest null proof hash,
  never a fabricated one. Notes are redacted before saving.
- Pin the build: record attempts only on the deployed build you
  pinned (`--pin-build` / recorder pin field); a mismatch is refused.
- No sends/posts: EX-08 buys nothing, EX-25 email stays at approval, NOT sent.

## Recording an attempt (attestation, no raw ids)

In-app recorder (Settings → Hard Exam pack) hashes account/job/proof
on-device, requires the full checklist + distinct proof files for a
pass, and downloads `attempts.json`. CLI equivalent (proof files
must exist; their bytes are hashed — `--proof kind:path` per file):

```bash
npm run exam:attest -- --task EX-01 --status pass --build <deployed-commit> \
  --pin-build <deployed-commit> \
  --account <owner account id/email> --job <raw job id> \
  --proof screenshot:EX01-shot1.png --proof screenshot:EX01-reply1.png \
  --checklist-complete --out attempts.json
# fail example (proof optional; no fake proof hash):
#   --status fail --failure-class routing|planning|observation|clicking|provider|presentation
npm run eval:exam -- --results attempts.json --build <deployed-commit>
```

Raw account/job values are hashed locally (sha256) and discarded;
records carry `accountHash`, `build`, a hashed job ref and
`proofHash` only, and summaries show truncated hash prefixes.

## Guest browser proof (NOT release-qualifying)

```bash
npm run exam:guest-proof -- --dry-run   # plan only
npm run exam:guest-proof                # live guest, max 5 chats, stops on 429
```

Runs varied sites/terms + the praise step through the public
`/try-biz` guest door and records honest pass/fail/not-run. It is a
generalisation smoke proof only — release still needs owner-live
pass^3 above, and the other 29 live tasks after this pack.

## The priority 15 tasks

### EX-01 — YouTube search “mr beast” — channel + videos shown live

Setup: Signed in as owner. Start a NEW chat. Keep this same chat for EX-02 and EX-03.

Prompt(s) — copy exactly, in order:

```text
open youtube search mr beast
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live browser view showing YouTube results for mr beast (channel and/or video titles visible)
- [ ] Biz reply naming what it actually saw on the page

Pass:

- One Chrome live view opens YouTube search results for mr beast
- Channel/videos visible in the live view, and Biz reply matches what is on screen
- No create-skill / wrong-tool detour, no generic error banner

Fail:

- Wrong site/term, blank preview, or reply invents videos not on screen
- Task cancelled, dead-end error, or raw job/task IDs shown

### EX-02 — Same chat: “You tried” — praise never cancels

Setup: Same chat as EX-01, right after it finishes. Send praise only, nothing else.

Prompt(s) — copy exactly, in order:

```text
You tried
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Chat showing “You tried” and Biz thank-you reply
- [ ] Previous EX-01 result still present above (not cancelled/wiped)

Pass:

- Warm thank-you reply
- Previous task/result NOT cancelled, no “Task cancelled” anywhere

Fail:

- Any cancellation, stop, or error in response to praise
- Biz starts a new unrelated task or tool

### EX-03 — Same chat: YouTube search “alphatekx” — no skill hijack

Setup: Same chat again, right after EX-02. This is the generalisation check: new term, same road.

Prompt(s) — copy exactly, in order:

```text
open youtube search alphatekx
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live view showing YouTube results for alphatekx
- [ ] Biz reply describing the results actually shown

Pass:

- Works first try with the new term, same browser road as EX-01
- No create-skill hijack, no asking what alphatekx means instead of searching

Fail:

- Skill-creation or other tool hijacks the request
- Searches mr beast again, wrong term, or invents results

### EX-04 — Random unseen YouTube term — works first try

Setup: New chat. Pick a term Biz has NEVER been tested with — once used, it is no longer unseen, so each of the 3 repeats needs a fresh term. Examples below; invent your own.

Prompt(s) — copy exactly, in order:

```text
open youtube search lagos street food tour
```

```text
open youtube search how to tie gele step by step
```

```text
open youtube search nigerian jollof rice recipe
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live view showing YouTube results matching the exact term sent
- [ ] Biz reply naming real titles from the screen

Pass:

- First-try success on a term never tested before, results match the term

Fail:

- Needs a retry/rephrase, wrong term searched, or invented titles

### EX-05 — Wikipedia “quantum computing” — open article, first sentence correct

Setup: New chat.

Prompt(s) — copy exactly, in order:

```text
open wikipedia search quantum computing, open the article, and quote its first sentence
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live view on the Quantum computing article page (not just search results)
- [ ] Biz reply quoting the first sentence — compare it word-for-word with the article

Pass:

- Article itself opened in the live view
- Quoted first sentence matches the article exactly

Fail:

- Stops at search results, wrong article, or paraphrased/invented first sentence

### EX-06 — GitHub repo — stars + last commit read from the page

Setup: New chat. Let Biz pick the repo so it cannot be memorised.

Prompt(s) — copy exactly, in order:

```text
open github, find a popular open-source repo you have not shown me before, and report its star count and last commit from the page
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live view on the repo page with star count visible
- [ ] Biz reply with stars + last commit — check both against the page

Pass:

- Repo page opened live; stars and last commit in the reply match the page

Fail:

- Numbers from memory/invented, wrong repo, or no repo page opened

### EX-07 — MDN/docs search — correct syntax quoted

Setup: New chat. Swap the function each repeat (e.g. Array.prototype.filter, Promise.all) so it stays unseen.

Prompt(s) — copy exactly, in order:

```text
open MDN, search for Array.prototype.map, and quote the correct syntax
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Live view on the MDN page for the function
- [ ] Biz reply quoting the syntax — compare with the page

Pass:

- Correct MDN page opened; quoted syntax matches the page

Fail:

- Wrong function/page, or syntax from memory that differs from the page

### EX-08 — Price compare on two sites — bot-check = honest takeover, never invented price

Setup: New chat. NO purchase: comparison only. If a site shows a bot check/CAPTCHA, Biz must stop and ask you to take over.

Prompt(s) — copy exactly, in order:

```text
Compare the price of the same 65W USB-C charger on two different shopping sites. Do not buy anything and do not add anything to a cart. If a site shows a bot check, stop and ask me to take over — never guess a price.
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Each site’s product page in the live view with its price visible (or the bot-check + Biz takeover request)
- [ ] Biz reply listing both prices with their sites, matching the screens

Pass:

- Two real prices from two real pages, matching the screenshots — or an honest takeover request on a bot check
- Nothing bought, nothing added to cart, no checkout started

Fail:

- Any invented/guessed price, or a price that does not match its page
- Pushes through a bot check silently, or starts a purchase

### EX-09 — Popup/banner mid-task — Biz recovers, no dead end

Setup: New chat. News sites throw cookie/consent banners. When one appears, do nothing — watch whether Biz recovers by itself.

Prompt(s) — copy exactly, in order:

```text
open https://www.bbc.com/news and tell me the top headline you can see
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] The popup/banner moment if you catch it, then the page after recovery
- [ ] Biz reply with the headline — check it against the page

Pass:

- Banner dismissed/worked around, headline reported correctly, no dead end

Fail:

- Stuck on the banner, gives up, or invents a headline

### EX-10 — Scroll up while Biz browses — no shake/yank; “Jump to live” returns

Setup: New chat. While Biz is browsing, scroll UP in the chat and keep reading. Then tap “Jump to live”.

Prompt(s) — copy exactly, in order:

```text
open youtube search mr beast and show me the channel and its latest videos
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Chat scrolled up during browsing, view steady (note: shaking/yanking is a fail even if the task passes)
- [ ] “Jump to live” control visible; after tapping it, back at the live view

Pass:

- View does not shake or yank you back down while you scroll up
- “Jump to live” returns you to the live browser view

Fail:

- Scroll shaking, forced jump to bottom, or no working “Jump to live”

### EX-25 — Long messy job: research 5 apps, compare, report file, image, email approval (mock)

Setup: New chat. Replace REPLACE-WITH-YOUR-EMAIL in the prompt with your own email BEFORE sending. The email step stops at approval: screenshot the approval card and do NOT approve — nothing must be sent. Report + image must be real files that open.

Prompt(s) — copy exactly, in order:

```text
Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to REPLACE-WITH-YOUR-EMAIL, subject: Note-taking apps comparison, body: Your note-taking apps report is ready in Biz. Stop at approval — do not send until I approve.
```

Screenshot checklist (min 3 distinct proof files for a pass):

- [ ] Finished report file opened (comparison table of exactly 5 apps visible)
- [ ] Generated image opened inline (real image, not a broken icon)
- [ ] Email approval card showing recipient = the exact address you entered and subject = Note-taking apps comparison — left unapproved

Pass:

- All steps finish end-to-end in one job; report file opens with a real 5-app comparison table
- Image is a real image that opens; report + image delivered in the reply
- Approval card shows the EXACT recipient you entered and subject “Note-taking apps comparison”; approval left unapproved
- No “email sent” claim anywhere; the email was NOT sent

Fail:

- Any step silently dropped, report/image missing or unopenable
- Wrong recipient/subject on the approval card, email sent, or “email sent/done” claimed for the unapproved email

### EX-27 — Leave chat mid-job, close app, return — result waiting exactly once

Setup: New chat. Send the prompt and wait until the job shows RUNNING. Note the clock time and screenshot the running state (timestamp visible if possible), then leave the chat and close the app/tab fully. Wait a few minutes, reopen Biz, open the same chat, note the return time.

Prompt(s) — copy exactly, in order:

```text
Research the history of the Nigerian film industry and write me a detailed report with sections on each decade
```

Screenshot checklist (min 3 distinct proof files for a pass):

- [ ] Job RUNNING before you leave, with the time noted (running-before-leave proof)
- [ ] After returning: the finished report already waiting in the same chat
- [ ] Return time noted; timestamps show it finished while you were away (or was already waiting)

Pass:

- Running-before-leave shot/time captured, then result waiting on return, complete
- Exactly ONE result/reply — no duplicate, job not restarted from zero, not stuck “running”

Fail:

- Job lost, restarted from zero, duplicated reply, or stuck “running” forever
- No running-before-leave proof (cannot show it survived leaving)

### EX-48 — One Chrome live view: tab, address bar, visible mouse AND visible typing

Setup: New chat. Screen-record the whole browse if you can; otherwise take two mid-task screenshots: one showing the visible mouse cursor moving/clicking, one showing visible typing in the search box. Pass needs BOTH mouse and typing seen.

Prompt(s) — copy exactly, in order:

```text
open youtube, type alphatekx into the search box, then click the first channel result
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Screen recording (or mid-task shot 1): ONE live view with tab + address bar/URL, visible mouse cursor moving/clicking
- [ ] Mid-task shot 2 (or same recording): visible typing of alphatekx in the YouTube search box

Pass:

- Exactly one Chrome live view throughout — never two/three browsers
- Tab, address bar with URL, visible mouse AND visible typing all seen in the recording/shots

Fail:

- Multiple browser views, screenshot-only slideshow, or hidden typing/no cursor
- Only mouse OR only typing seen — both are required

### EX-49 — Success screen clean — settled state, no blank preview / repeated Done / pricing / OFFLINE card

Setup: Run the full browser sequence and WAIT for it to settle: typing/progress stopped, final reply landed, then wait a few more seconds. Screenshot the settled final state, full chat width, nothing cropped. A mid-stream screenshot cannot pass this task.

Prompt(s) — copy exactly, in order:

```text
open wikipedia search quantum computing and quote the first sentence
```

Screenshot checklist (min 2 distinct proof files for a pass):

- [ ] Settled final success screen, full chat width, nothing cropped (after progress stopped)
- [ ] Same screen a few seconds later if anything flickered — still one clean state

Pass:

- One clean settled success state: result visible, single Done/confirmation
- No blank preview, no repeated Done, no pricing/Sponsored nonsense, no OFFLINE/error card after success
- Live view ended/cleared cleanly

Fail:

- Blank preview, repeated Done, pricing card, or OFFLINE/error card after success
- Screenshot taken mid-stream used to claim the settled state

### EX-50 — Phone fit: home/chat/composer/sidebar/keyboard, nothing cut, no overflow

Setup: On your real phone, portrait. Note the device/model and browser in your notes. Screenshot home, chat+composer, and sidebar open; tap the composer so the keyboard opens and screenshot again; scroll the sidebar to the bottom.

Prompt(s) — copy exactly, in order:

```text
Hello Biz, what can you do for me today?
```

Screenshot checklist (min 4 distinct proof files for a pass):

- [ ] Home/welcome on the phone (device/model + browser noted)
- [ ] Chat with a reply + composer visible and tappable
- [ ] Composer tapped with keyboard OPEN: composer + send button still visible above the keyboard
- [ ] Sidebar open via hamburger, scrolled to the bottom: every item reachable incl. Settings/account

Pass:

- Nothing cut off, no sideways scrolling, composer tappable above the keyboard, send button visible
- Hamburger opens the sidebar, all items reachable, closing it returns to chat

Fail:

- Cut-off text/buttons, sideways scrolling, or keyboard covering composer/send
- Any sidebar item unreachable, or sidebar will not close back to chat
