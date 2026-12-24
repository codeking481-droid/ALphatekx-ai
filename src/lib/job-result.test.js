import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  isTerminalJobStatus,
  shouldClearBrowserProgress,
  terminalJobResponse,
} from "./job-result.js";
import { shouldShowBizComputerMonitor } from "../components/chat/biz-computer-monitor-state.js";

// EX-49 settled success screen: terminal clears the live preview,
// Done appends exactly once, monitor/offline cannot linger, and no
// pricing/ads nonsense enters the success area.
test("terminal job statuses clear browser progress, running and waiting do not", () => {
  for (const status of ["completed", "failed", "cancelled"]) {
    assert.equal(isTerminalJobStatus(status), true, status);
    assert.equal(shouldClearBrowserProgress({ status }), true, status);
  }
  for (const status of ["queued", "running", "waiting_approval"]) {
    assert.equal(isTerminalJobStatus(status), false, status);
    assert.equal(shouldClearBrowserProgress({ status }), false, status);
  }
  assert.equal(shouldClearBrowserProgress(null), false);
});

test("Done appends exactly once for an approved completed execution", () => {
  const job = {
    status: "completed",
    result: { reply: "Opened the channel. 12 videos found.", execution: { complete: true } },
  };
  const once = terminalJobResponse(job, "approved");
  assert.equal(once, "Opened the channel. 12 videos found.\n\nDone ✅");
  // Replay/resume with the settled reply never duplicates Done.
  const replayed = terminalJobResponse(
    { status: "completed", result: { reply: once, execution: { complete: true } } },
    "approved",
  );
  assert.equal(replayed, once);
  assert.equal((replayed.match(/Done ✅/g) || []).length, 1);
  // Empty reply still settles as a single Done.
  assert.equal(
    terminalJobResponse({ status: "completed", result: { reply: "", execution: { complete: true } } }, "approved"),
    "Done ✅",
  );
});

test("no Done claim for failed, cancelled, denied, incomplete or unapproved jobs", () => {
  const failed = terminalJobResponse({ status: "failed", error: { message: "Browser timed out." }, result: { reply: "Done" } });
  assert.match(failed, /Reason: Browser timed out\./);
  assert.match(failed, /Tap Retry/);
  assert.doesNotMatch(failed, /^The task failed/);
  assert.equal(
    terminalJobResponse({ status: "cancelled", result: { reply: "Done" } }),
    "Task cancelled. No further action was taken.",
  );
  assert.equal(
    terminalJobResponse({ status: "completed", result: { reply: "Sent.", execution: { complete: true } } }, "denied"),
    "Task cancelled. No further action was taken.",
  );
  assert.equal(
    terminalJobResponse({ status: "completed", result: { reply: "Partial work.", execution: { complete: false } } }, "approved"),
    "Partial work.",
  );
  assert.equal(
    terminalJobResponse({ status: "completed", result: { reply: "Plain answer.", execution: { complete: true } } }),
    "Plain answer.",
  );
});

test("desktop monitor gating: only an active desktop job shows it, never after success", () => {
  assert.equal(shouldShowBizComputerMonitor("job-1", { lane: "desktop" }), true);
  // Terminal success clears the active job: monitor + Offline card gone.
  assert.equal(shouldShowBizComputerMonitor(null, { lane: "desktop" }), false);
  assert.equal(shouldShowBizComputerMonitor("job-1", { lane: "browser" }), false);
  assert.equal(shouldShowBizComputerMonitor("job-1", null), false);
  assert.equal(shouldShowBizComputerMonitor(null, null), false);
});

test("Chat success area guards: ads only while not working, no pricing card, monitor gated by helper", async () => {
  const chat = await readFile(new URL("../pages/Chat.jsx", import.meta.url), "utf8");
  assert.match(chat, /showAds=\{showAds && !bizWorking\}/);
  assert.match(chat, /enabled=\{shouldShowBizComputerMonitor\(activeJobId, bizBrowserProgress\)\}/);
  assert.match(chat, /shouldClearBrowserProgress\(job\)/);
  assert.doesNotMatch(chat, /[Pp]ricing/);
  // EX-49 settled screen: Sponsored never mounts below a browser
  // presentation/screenshot result, free plan or not.
  const list = await readFile(new URL("../components/chat/MessageList.jsx", import.meta.url), "utf8");
  assert.match(list, /message\.presentation \|\| message\.screenshot/);
});
