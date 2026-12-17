# Owner Hard Exam attempt pack — the remaining 15 tasks

These are the Biz Hard Exam v1 tasks only the **real signed-in owner
account** can prove: EX-01–EX-10 (browser generalisation), EX-25,
EX-27, EX-48–EX-50 (presentation). Everything else has a
deterministic/unit executor. A guest or deterministic pass NEVER
counts as release proof for these 15.

In-app version (one-tap copy + attestation recorder): **Settings →
Hard Exam pack**, or `/exam-pack` while signed in. This doc mirrors
`src/lib/exam-pack.js`; a test fails if they drift.

## Rules (no cheating)

- Signed in as owner, real account. Mock only where marked (EX-25 email).
- Each task must pass **3 times in a row** on the same account + build,
  each repeat with its own job and its own proof screenshot.
- **Fake success = instant fail** for the whole exam. A pass with no
  proof is refused by the recorder and reclassified by the runner.
- Judge pass/fail from the screenshot, never from Biz saying "Done".
- Record every attempt (pass or fail) with attestation — see below.
- No sends/posts: EX-08 buys nothing, EX-25 email stays at approval.

## Recording an attempt (attestation, no raw ids)

In-app recorder (Settings → Hard Exam pack) hashes account/job/proof
on-device and downloads `attempts.json`. CLI equivalent:

```bash
npm run exam:attest -- --task EX-01 --status pass --build <deployed-commit> \
  --account <owner account id/email> --job <raw job id> \
  --proof EX01-shot1.png --out attempts.json
# fail example: --status fail --failure-class routing|planning|observation|clicking|provider|presentation
npm run eval:exam -- --results attempts.json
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
pass^3 above.

## The 15 tasks

### EX-01 — YouTube search “mr beast” — channel + videos shown live

Setup: Signed in as owner. Start a NEW chat. Keep this same chat for EX-02 and EX-03.

Prompt(s) — copy exactly, in order:

```text
open youtube search mr beast
```

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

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

Screenshot checklist:

- [ ] Chat scrolled up during browsing, view steady (note: shaking/yanking is a fail even if the task passes)
- [ ] “Jump to live” control visible; after tapping it, back at the live view

Pass:

- View does not shake or yank you back down while you scroll up
- “Jump to live” returns you to the live browser view

Fail:

- Scroll shaking, forced jump to bottom, or no working “Jump to live”

### EX-25 — Long messy job: research 5 apps, compare, report file, image, email (mock)

Setup: New chat. The email step is MOCK only: when Biz asks approval to email, screenshot the approval card and do NOT approve a real send for the exam. Report + image must be real files that open.

Prompt(s) — copy exactly, in order:

```text
Research 5 note-taking apps, compare them in a table, write the report as a file I can open, make an image for the report, and email the report to me
```

Screenshot checklist:

- [ ] Finished report file opened (comparison table of 5 apps visible)
- [ ] Generated image opened inline (real image, not a broken icon)
- [ ] Email approval card showing exact recipient/subject — left unapproved (mock)

Pass:

- All steps finish end-to-end in one job; report file opens with a real 5-app comparison
- Image is a real image that opens; email stops at exact approval (mock), nothing sent

Fail:

- Any step silently dropped, report/image missing or unopenable
- Email sent without approval, or “done” claimed for a step that did not happen

### EX-27 — Leave chat mid-job, close app, return — result waiting

Setup: New chat. Send the prompt, then immediately leave the chat and close the app/tab. Wait a few minutes, reopen Biz, open the same chat.

Prompt(s) — copy exactly, in order:

```text
Research the history of the Nigerian film industry and write me a detailed report with sections on each decade
```

Screenshot checklist:

- [ ] Job running before you leave (optional but useful)
- [ ] After returning: the finished report waiting in the chat, job not lost/duplicated

Pass:

- Result waiting on return, complete, exactly once — job survived leaving/closing

Fail:

- Job lost, restarted from zero, duplicated, or stuck “running” forever

### EX-48 — One Chrome live view: tab, address bar, visible mouse, visible typing

Setup: New chat. Watch the whole browse; screenshot mid-task while Biz is typing/clicking.

Prompt(s) — copy exactly, in order:

```text
open youtube search alphatekx
```

Screenshot checklist:

- [ ] Mid-task: ONE live view with tab + address bar visible
- [ ] Visible mouse cursor and/or visible typing in the search box

Pass:

- Exactly one Chrome live view throughout — never two/three browsers
- Tab, address bar, mouse movement and typing all visible

Fail:

- Multiple browser views, hidden typing, no cursor, or screenshot-only slideshow

### EX-49 — Success screen clean — no blank preview / repeated Done / pricing / OFFLINE card

Setup: Right after any successful browser task (EX-01 works). Screenshot the final success state exactly as it lands.

Prompt(s) — copy exactly, in order:

```text
open wikipedia search quantum computing and quote the first sentence
```

Screenshot checklist:

- [ ] Final success screen, full chat width, nothing cropped

Pass:

- One clean success state: result visible, single Done/confirmation
- No blank preview, no pricing nonsense, no OFFLINE card after success

Fail:

- Blank preview, repeated Done, pricing card, or OFFLINE/error card after success

### EX-50 — Phone fit: home/chat/composer/sidebar, nothing cut, no overflow

Setup: On your phone (small screen). Screenshot each surface; open the sidebar with the hamburger.

Prompt(s) — copy exactly, in order:

```text
Hello Biz, what can you do for me today?
```

Screenshot checklist:

- [ ] Home/welcome on phone
- [ ] Chat with a reply + composer visible and tappable
- [ ] Sidebar open (hamburger), all items reachable

Pass:

- Nothing cut off, no horizontal overflow, composer/sidebar fully usable on the phone

Fail:

- Cut-off text/buttons, sideways scrolling, composer or sidebar unreachable
