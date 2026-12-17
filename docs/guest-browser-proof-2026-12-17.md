# Guest browser generalisation proof

> Guest proof only — NOT release-qualifying. Hard Exam release still requires owner-live pass^3 with attestation.

- Base: https://alphatekx-ai.pages.dev
- Ran: 2026-12-17T08:00:45.788Z → 2026-12-17T08:02:27.474Z
- Health: ok
- Requests used: 5/5 (guest rate limit 5/10min/IP; sequential, stops on 429)
- Result: 2 passed · 3 failed · 0 not-run

| Step | Exam ref | Status | Evidence | Failures |
|---|---|---|---|---|
| guest-ex01-youtube-mrbeast | EX-01 (guest analogue) | fail | host youtube.com · “www.youtube.com” · screenshot sha256:bc558c8dd96d5f2b… (18887 chars) · job sha256:a50bfdc6… · 6851ms | expected term /mrbeast|mr beast/i not found in page title/text/summary/reply |
| guest-ex02-praise | EX-02 (guest analogue, no guest memory) | pass | job sha256:4540aaae… · 3344ms | — |
| guest-ex03-youtube-alphatekx | EX-03 (guest analogue) | fail | host youtube.com · “www.youtube.com” · screenshot sha256:bc558c8dd96d5f2b… (18887 chars) · job sha256:d1afd4a2… · 6576ms | expected term /alphatekx/i not found in page title/text/summary/reply |
| guest-ex05-wikipedia-quantum | EX-05 (guest analogue) | fail | job sha256:a0fe9ae5… · 6552ms | browser result not ready: Biz Browser could not verify en.wikipedia.org: the page URL or title did not match the requested site. |
| guest-ex06-github-repo | EX-06 (guest analogue) | pass | host github.com · “GitHub - react/react: The library for web and native user interfaces. · GitHub” · screenshot sha256:b5f638eb987be434… (40683 chars) · job sha256:f7de3958… · 67228ms | — |

Honest limits: guest browser needs exact URLs (owner chat takes “open youtube search …”),
guest has no conversation memory (praise step is weaker than owner EX-02), and one guest
pass is not pass^3. Owner-live attempts via docs/owner-exam-pack.md remain the release gate.

## Reading of this run (2026-12-17, failure classes)

- **EX-01/EX-03 guest analogues FAIL — observation.** Both YouTube
  search URLs returned browser status `ready` with title
  `www.youtube.com`, **0 chars of page text**, no summary, and the
  *identical* screenshot hash (`bc558c8dd96d5f2b…`, 18,887 chars) for
  two different terms — an interstitial/blank page, not results.
  Host-only verification called it ready; the term check caught it.
  Fountain to fix: guest/owner browser "ready" must require page
  content matching the request, not just a matching host — otherwise
  this is one step from fake success. (Owner road may differ; only
  owner-live EX-01/03 can settle that.)
- **EX-05 guest analogue FAIL — observation/verification.** Wikipedia
  article rejected: "page URL or title did not match the requested
  site" for en.wikipedia.org. Honest failure (no invented sentence),
  but the article road does not generalise to Wikipedia yet.
- **EX-02 praise PASS (guest-weak).** "You tried" got a thank-you,
  no cancellation, and the next instruction ran. Guest has no memory,
  so owner EX-02 is still the real test.
- **EX-06 guest analogue PASS.** Real repo page, title/text/screenshot
  verified (5,043 chars page text). Note: no AI summary was produced
  (`hasSummary: false`) — page proof carried it, reply quality is
  owner-judged.
- Score stands at **2/5 guest, NOT release-qualifying**. No sends,
  posts or drafts were touched; 5/5 guest requests used, no 429.
