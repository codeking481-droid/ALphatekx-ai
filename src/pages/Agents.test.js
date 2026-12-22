import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("Agents control room: routed, in sidebar, existing APIs with roster fallback", async () => {
  const [page, app, sidebar, client] = await Promise.all([
    read("./Agents.jsx"),
    read("../App.jsx"),
    read("../components/layout/SidebarNav.jsx"),
    read("../api/client.js"),
  ]);
  assert.match(app, /path="\/agents" element=\{<Agents \/>\}/);
  assert.match(sidebar, /\{ label: "Agents", to: "\/agents", icon: Bot \}/);
  // Existing truth first; future roster endpoint merged when present.
  assert.match(page, /api\.portfolio\(\)/);
  assert.match(page, /api\.jobs\.active\(\)/);
  assert.match(page, /api\.approvals\.list\(\)/);
  assert.match(page, /api\.projects\.list\(\)/);
  assert.match(page, /api\.agents\.roster\(\)/);
  assert.match(client, /\/api\/agents/);
  assert.match(page, /buildAgentRoster/);
  // Live refresh without disturbing the owner.
  assert.match(page, /15_000/);
  assert.match(page, /document\.hidden/);
});

test("Agents control room: status, proof, approvals and takeover entry points", async () => {
  const page = await read("./Agents.jsx");
  assert.match(page, /Take over/);
  assert.match(page, /takeoverHref/);
  assert.match(page, /Review approvals/);
  assert.match(page, /to="\/approvals"/);
  assert.match(page, /title="Proof — recorded evidence"/);
  assert.match(page, /No proof on record yet/);
  assert.match(page, /StatusPill/);
  // Standing agents keep real controls via existing automation routes.
  assert.match(page, /api\.automations\.run\(agent\.automationId\)/);
  assert.match(page, /api\.automations\.update\(agent\.automationId, \{ status: "paused" \}\)/);
  assert.match(page, /api\.automations\.update\(agent\.automationId, \{ status: "active" \}\)/);
});

test("Agents control room: one-screen responsive, green rationed, no raw ids rendered", async () => {
  const [page, css] = await Promise.all([read("./Agents.jsx"), read("../index.css")]);
  // Fixed header/summary/filters; roster scrolls in its own column.
  assert.match(page, /flex h-full min-h-0 w-full max-w-6xl flex-col/);
  assert.match(page, /aria-label="Agent roster" className="min-h-0 overflow-y-auto/);
  // Desktop inspector + phone bottom sheet for the same detail.
  assert.match(page, /hidden min-h-0 flex-col overflow-hidden rounded-3xl[^"]*lg:flex/);
  assert.match(page, /biz-agent-sheet absolute inset-x-0 bottom-0/);
  assert.match(page, /max-h-\[88dvh\]/);
  // Deep green is the primary action / live signal, not every surface.
  assert.match(page, /bg-\[#123528\] px-4 py-2 text-\[13px\] font-semibold text-\[#d9ffe9\]/);
  assert.doesNotMatch(page, /bg-primary/);
  assert.match(css, /\.biz-live-dot/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\n  \.biz-live-dot, \.biz-agent-sheet/);
  // Internal keys/ids are routing only — never rendered as text.
  assert.doesNotMatch(page, />\s*\{agent\.(key|automationId|conversationId)\}\s*</);
  assert.doesNotMatch(page, />\s*\{selected\.(key|automationId|conversationId)\}\s*</);
});

test("Agents: one title + summary sentence, no zero KPI tiles", async () => {
  const page = await read("./Agents.jsx");
  // Summary sentence carries only non-zero facts; tiles are gone.
  assert.match(page, /const summaryLine = loading/);
  assert.match(page, /Nothing needs you right now/);
  assert.match(page, /working now/);
  assert.match(page, /approval.*waiting for you/);
  assert.match(page, /blocked or expired/);
  assert.match(page, /Next run /);
  assert.doesNotMatch(page, /Control room summary/);
  assert.doesNotMatch(page, /const stats = \[/);
  assert.doesNotMatch(page, /Your team\. Done means proven/);
  // Approvals waiting = live pending; blocked/expired stays separate.
  assert.match(page, /summary\.pendingApprovals/);
  assert.match(page, /summary\.needsYou/);
  assert.match(page, /Proof means recorded evidence/);
});

test("Agents schedules are plain words, never raw cron", async () => {
  const page = await read("./Agents.jsx");
  assertPlainSchedules(loadPlainSchedule(page));
  assert.match(page, /plainSchedule\(agent\.scheduleLabel\)/);
  assert.doesNotMatch(page, />\s*\{agent\.scheduleLabel\}\s*</);
});

// plainSchedule is a pure helper inside the JSX page; extract and run it
// so conversions are tested for real, not just pattern-matched.
function loadPlainSchedule(source) {
  const start = source.indexOf("export function plainSchedule");
  const end = source.indexOf("\n}\n", start) + 3;
  assert.ok(start >= 0 && end > start, "plainSchedule helper present");
  return new Function(`${source.slice(start, end).replace("export function", "function")} return plainSchedule;`)();
}

function assertPlainSchedules(plainSchedule) {
  const lagos = "Africa/Lagos";
  // Raw cron never shows; common patterns read as plain words.
  assert.equal(plainSchedule("Cron 0 */2 * * * (Africa/Lagos)", lagos), "Every 2 hours");
  assert.equal(plainSchedule("0 */2 * * *", lagos), "Every 2 hours");
  assert.equal(plainSchedule("Cron */15 * * * * (Africa/Lagos)", lagos), "Every 15 minutes");
  assert.equal(plainSchedule("Cron 0 * * * * (Africa/Lagos)", lagos), "Every hour");
  assert.equal(plainSchedule("Cron 0 9 * * * (Africa/Lagos)", lagos), "Every day at 9:00am");
  assert.equal(plainSchedule("Cron 30 9 * * 1 (Africa/Lagos)", lagos), "Every Monday at 9:30am");
  assert.equal(plainSchedule("Cron 0 9 * * 1-5 (Africa/Lagos)", lagos), "Weekdays at 9:00am");
  assert.equal(plainSchedule("Cron 0 9 1 * * (Africa/Lagos)", lagos), "Monthly on day 1 at 9:00am");
  assert.doesNotMatch(plainSchedule("Cron 7 3 9 4 2 (Africa/Lagos)", lagos), /[*\/]|\d+ \d+/);
  // Server word labels tidy up; a different timezone is kept, local dropped.
  assert.equal(plainSchedule("Every day 09:00 (Africa/Lagos)", lagos), "Every day at 9:00am");
  assert.equal(plainSchedule("Every Monday 09:30 (UTC)", lagos), "Every Monday at 9:30am (UTC)");
  assert.equal(plainSchedule("Manual / event trigger", lagos), "Manual");
  assert.equal(plainSchedule(null, lagos), null);
}
