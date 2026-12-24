import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  LEGACY_PENDING_JOB_KEY,
  PENDING_JOBS_KEY,
  addResumePlaceholders,
  loadPendingJobs,
  mergePendingJobs,
  otherPendingJobs,
  pendingForConversation,
  reconcileJobResultMessage,
  reconcilePendingJobs,
  removePendingJob,
  resumedAssistantId,
  upsertPendingJob,
} from "./pending-jobs.js";

// EX-27: leave chat mid-job, close the app, return — every pending
// job (multi-job, multi-chat, voice) is visible and its result lands
// exactly once. The old single-slot storage evicted earlier jobs.

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

test("multi-job: saving a second job never evicts the first", () => {
  const storage = fakeStorage();
  upsertPendingJob(storage, { jobId: "job-a", conversationId: "chat-a", message: "report A" });
  upsertPendingJob(storage, { jobId: "job-b", conversationId: "chat-b", message: "report B", source: "voice" });
  const list = loadPendingJobs(storage);
  assert.deepEqual(list.map((entry) => entry.jobId), ["job-a", "job-b"]);
  assert.equal(list[1].source, "voice");
});

test("completing or cancelling one job removes only that job", () => {
  const storage = fakeStorage();
  upsertPendingJob(storage, { jobId: "job-a", conversationId: "chat-a", message: "A" });
  upsertPendingJob(storage, { jobId: "job-b", conversationId: "chat-b", message: "B" });
  removePendingJob(storage, "job-a");
  assert.deepEqual(loadPendingJobs(storage).map((entry) => entry.jobId), ["job-b"]);
  removePendingJob(storage, "job-missing");
  assert.deepEqual(loadPendingJobs(storage).map((entry) => entry.jobId), ["job-b"]);
});

test("legacy single pending job migrates into the list and is cleared", () => {
  const storage = fakeStorage({
    [LEGACY_PENDING_JOB_KEY]: JSON.stringify({ jobId: "job-old", conversationId: "chat-a", message: "old" }),
  });
  assert.deepEqual(loadPendingJobs(storage).map((entry) => entry.jobId), ["job-old"]);
  upsertPendingJob(storage, { jobId: "job-new", conversationId: "chat-b", message: "new" });
  assert.deepEqual(loadPendingJobs(storage).map((entry) => entry.jobId), ["job-old", "job-new"]);
  assert.equal(storage.map.has(LEGACY_PENDING_JOB_KEY), false);
  assert.equal(storage.map.has(PENDING_JOBS_KEY), true);
});

test("corrupt storage yields no pending jobs instead of throwing", () => {
  const storage = fakeStorage({ [PENDING_JOBS_KEY]: "{nope", [LEGACY_PENDING_JOB_KEY]: "[]" });
  assert.deepEqual(loadPendingJobs(storage), []);
  assert.deepEqual(loadPendingJobs(null), []);
});

test("server active enriches local jobs and adds unseen ones, deduped", () => {
  const local = [
    { jobId: "job-a", conversationId: null, message: "started in new chat" },
    { jobId: "job-done-away", conversationId: "chat-a", message: "finished while away" },
  ];
  const serverActive = [
    { id: "job-a", conversation_id: "chat-real", message: "started in new chat" },
    { id: "job-other-device", conversation_id: "chat-b", message: "from phone" },
  ];
  const merged = mergePendingJobs(local, serverActive);
  assert.deepEqual(
    merged.map((entry) => entry.jobId),
    ["job-a", "job-done-away", "job-other-device"],
  );
  // Real conversation learned from the server; finished-while-away
  // job survives locally even though it left the active list.
  assert.equal(merged[0].conversationId, "chat-real");
  assert.deepEqual(
    pendingForConversation(merged, "chat-a").map((entry) => entry.jobId),
    ["job-done-away"],
  );
  assert.deepEqual(
    otherPendingJobs(merged, "chat-a").map((entry) => entry.jobId),
    ["job-a", "job-other-device"],
  );
});

test("resume placeholders: one pair per job, idempotent, same-prompt counted", () => {
  const pending = [
    { jobId: "job-a", conversationId: "chat-a", message: "same prompt" },
    { jobId: "job-b", conversationId: "chat-a", message: "same prompt" },
    { jobId: "job-c", conversationId: "chat-a", message: "saved prompt" },
  ];
  const saved = [{ id: "user-saved", role: "user", content: "saved prompt" }];
  const once = addResumePlaceholders(saved, pending);
  const twice = addResumePlaceholders(once, pending);
  assert.deepEqual(twice, once);
  assert.equal(once.filter((m) => m.role === "user" && m.content === "same prompt").length, 2);
  assert.equal(once.filter((m) => m.role === "user" && m.content === "saved prompt").length, 1);
  for (const jobId of ["job-a", "job-b", "job-c"]) {
    assert.equal(once.filter((m) => m.id === resumedAssistantId(jobId)).length, 1, jobId);
  }
});

test("result lands exactly once: saved copy, placeholder, and missing placeholder", () => {
  const final = { id: "assistant-saved", role: "assistant", content: "Report" };
  const placeholderId = resumedAssistantId("job-a");
  // Finished while away: reload already contains the saved reply.
  const withSaved = [
    { id: "assistant-saved", role: "assistant", content: "Report" },
    { id: placeholderId, role: "assistant", content: "" },
  ];
  const reconciled = reconcileJobResultMessage(withSaved, placeholderId, final);
  assert.deepEqual(reconciled.map((m) => m.id), ["assistant-saved"]);
  assert.deepEqual(reconcileJobResultMessage(reconciled, placeholderId, final), reconciled);
  // Still running on return: placeholder becomes the result.
  const withPlaceholder = [{ id: placeholderId, role: "assistant", content: "partial" }];
  const landed = reconcileJobResultMessage(withPlaceholder, placeholderId, final);
  assert.deepEqual(landed, [{ id: "assistant-saved", role: "assistant", content: "Report" }]);
  assert.deepEqual(reconcileJobResultMessage(landed, placeholderId, final), landed);
  // Placeholder wiped by leaving/returning: append once, never twice.
  const appended = reconcileJobResultMessage([], placeholderId, final);
  assert.deepEqual(appended, [final]);
  assert.deepEqual(reconcileJobResultMessage(appended, placeholderId, final), appended);
});

test("Chat wiring: every job road saves pending, removal is by job id only", async () => {
  const chat = await readFile(new URL("../pages/Chat.jsx", import.meta.url), "utf8");
  // Text, voice, approval-continuation and computer-result jobs all
  // persist before polling, so leaving mid-job keeps them visible.
  assert.match(chat, /savePendingJob\(\{\s*jobId: submittedJobId/);
  assert.match(chat, /savePendingJob\(\{\s*jobId: data\.job_id,[\s\S]{0,200}source: "voice"/);
  assert.match(chat, /savePendingJob\(\{\s*jobId: result\.job_id,[\s\S]{0,200}source: "approval"/);
  assert.match(chat, /savePendingJob\(\{\s*jobId,\s*conversationId: conversationId \|\| null,\s*message: "",\s*source: "computer"/);
  // No unconditional clear that would wipe another chat's job.
  assert.doesNotMatch(chat, /savePendingJob\(null\)/);
  assert.match(chat, /clearPendingJob\(submittedJobId\)/);
  assert.match(chat, /clearPendingJob\(data\.job_id\)/);
  // Resume covers ALL pending jobs for the chat, merged with the
  // server active list, and other chats' jobs stay visible.
  assert.match(chat, /reconcilePendingJobs\(loadPendingJobs\(localStorage\), items/);
  assert.match(chat, /pendingForConversation\(merged, conversationId \|\| null\)/);
  assert.match(chat, /otherPendingJobs\(merged, conversationId \|\| null\)/);
  assert.match(chat, /Biz has \{otherPending\.length/);
  // Leaving a chat aborts its polls but keeps pending entries, so
  // return resumes instead of losing or duplicating the result.
  assert.match(chat, /abortAllPolls\(\)/);
  assert.match(chat, /reconcileJobResultMessage\(/);
});

test("stale local jobs prune against server active; banner clears", () => {
  const now = Date.parse("2026-12-24T00:00:00Z");
  const local = [
    { jobId: "stale-other", conversationId: "chat-b", message: "old", savedAt: "2026-12-23T20:00:00Z" },
    { jobId: "live-other", conversationId: "chat-b", message: "live", savedAt: "2026-12-23T20:00:00Z" },
    { jobId: "fresh-other", conversationId: "chat-c", message: "just sent", savedAt: "2026-12-23T23:59:30Z" },
    { jobId: "mine-done", conversationId: "chat-a", message: "collect me", savedAt: "2026-12-23T20:00:00Z" },
  ];
  const server = [{ id: "live-other", conversation_id: "chat-b", message: "live" }];
  const { kept, pruned, merged } = reconcilePendingJobs(local, server, { now, keepConversationId: "chat-a" });
  assert.deepEqual(pruned.map((e) => e.jobId), ["stale-other"]);
  assert.deepEqual(kept.map((e) => e.jobId), ["live-other", "fresh-other", "mine-done"]);
  assert.deepEqual(otherPendingJobs(merged, "chat-a").map((e) => e.jobId), ["live-other", "fresh-other"]);
  // Once the fresh job also leaves the server list and grace passes,
  // nothing remains for the banner.
  const later = reconcilePendingJobs(kept, [], { now: now + 10 * 60 * 1000, keepConversationId: "chat-a" });
  assert.deepEqual(otherPendingJobs(later.merged, "chat-a"), []);
});
