import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Automations counts: blocked jobs and expired approvals are labelled separately', async () => {
  const source = await readFile(new URL('./Automations.jsx', import.meta.url), 'utf8')
  // The blocked-jobs stat must not masquerade as an expired count next
  // to the expired-approvals banner (7 blocked vs 8 expired read as a
  // contradiction when both said "expired").
  // Blocked jobs are named in the summary sentence / expired banner,
  // never as a KPI tile that could read as an expired count.
  assert.match(source, /blocked job/)
  assert.doesNotMatch(source, /label: "Blocked jobs"/)
  assert.doesNotMatch(source, /Blocked · expired/)
  assert.match(source, /\{summary\.expiredApprovals\} expired approval/)
  assert.match(source, /background job.*blocked on/)
  // Pending banner uses the summary total, not the capped queue length,
  // so it always matches the Needs approval stat.
  assert.match(source, /\{summary\.pendingApprovals\} action/)
  assert.doesNotMatch(source, /approvals\.length/)
})

test('Approvals header and badge use API totals, not capped list length', async () => {
  const approvals = await readFile(new URL('./Approvals.jsx', import.meta.url), 'utf8')
  assert.match(approvals, /counts\?\.pending/)
  assert.match(approvals, /counts\?\.expired/)
  const shell = await readFile(
    new URL('../components/layout/AppShell.jsx', import.meta.url), 'utf8')
  assert.match(shell, /counts\?\.pending/)
})

test('Automations: one title + summary sentence, no zero KPI tiles', async () => {
  const source = await readFile(new URL('./Automations.jsx', import.meta.url), 'utf8')
  assert.match(source, /<PageContainer title="Automations" description=\{summaryLine\}>/)
  assert.match(source, /Nothing running right now/)
  assert.doesNotMatch(source, /Control room summary/)
  assert.doesNotMatch(source, /const stats =/)
  assert.doesNotMatch(source, /Set it once\. Biz keeps it moving/)
  // Handlers preserved through the hierarchy pass.
  assert.match(source, /api\.automations\.fromChat/)
  assert.match(source, /api\.automations\.run\(selected\.id\)/)
  assert.match(source, /api\.automations\.remove\(selected\.id\)/)
  assert.match(source, /api\.workflows\.approve/)
})

test('Automations schedules are plain words, never raw cron', async () => {
  const source = await readFile(new URL('./Automations.jsx', import.meta.url), 'utf8')
  assertPlainSchedules(loadPlainSchedule(source))
  assert.match(source, /plainSchedule\(item\.scheduleLabel, timezone\)/)
  assert.match(source, /plainSchedule\(selected\.scheduleLabel, timezone\)/)
  assert.match(source, /plainSchedule\(roomCard\.scheduleLabel, timezone\)/)
  assert.doesNotMatch(source, />\s*\{(item|selected)\.scheduleLabel\}\s*</)
})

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
