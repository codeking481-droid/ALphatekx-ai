import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('Automations counts: blocked jobs and expired approvals are labelled separately', async () => {
  const source = await readFile(new URL('./Automations.jsx', import.meta.url), 'utf8')
  // The blocked-jobs stat must not masquerade as an expired count next
  // to the expired-approvals banner (7 blocked vs 8 expired read as a
  // contradiction when both said "expired").
  assert.match(source, /label: "Blocked jobs", value: summary\.blockedBackgroundJobs/)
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
