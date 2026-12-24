// EX-27 leave-chat foundation: pending jobs are a LIST, not a single
// slot. The old biz-pending-job-v1 entry held exactly one job, so
// starting a second job (another chat, or by voice) silently evicted
// the first, and clearing on completion/cancel wiped whichever job
// happened to be stored. This module keeps every pending job keyed by
// jobId, migrates the legacy single entry, merges the server's active
// list (jobs started on another device / before local storage was
// cleared) without duplicates, and reconciles resumed placeholders so
// a result that finished while the user was away lands exactly once.

export const PENDING_JOBS_KEY = "biz-pending-jobs-v2";
export const LEGACY_PENDING_JOB_KEY = "biz-pending-job-v1";

export function normalizePendingJob(entry) {
  if (!entry || typeof entry !== "object") return null;
  const jobId = typeof entry.jobId === "string" && entry.jobId
    ? entry.jobId
    : typeof entry.id === "string" && entry.id ? entry.id : null;
  if (!jobId) return null;
  const conversationId = entry.conversationId ?? entry.conversation_id ?? null;
  return {
    jobId,
    conversationId: typeof conversationId === "string" && conversationId ? conversationId : null,
    message: typeof entry.message === "string" ? entry.message : "",
    ...(typeof entry.clientMessageId === "string" && entry.clientMessageId
      ? { clientMessageId: entry.clientMessageId }
      : {}),
    ...(typeof entry.source === "string" && entry.source ? { source: entry.source } : {}),
    ...(typeof entry.savedAt === "string" && entry.savedAt ? { savedAt: entry.savedAt } : {}),
  };
}

/** Dedupe by jobId (later fields enrich earlier), preserving order. */
export function dedupePendingJobs(entries) {
  const byId = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const normalized = normalizePendingJob(entry);
    if (!normalized) continue;
    const existing = byId.get(normalized.jobId);
    byId.set(normalized.jobId, existing
      ? {
          ...existing,
          ...normalized,
          // A null conversation (job started in a brand-new chat)
          // must never erase a real one learned later, and an empty
          // message must never erase the saved prompt.
          conversationId: normalized.conversationId || existing.conversationId,
          message: normalized.message || existing.message,
        }
      : normalized);
  }
  return [...byId.values()];
}

export function parsePendingJobs(raw, legacyRaw) {
  let parsed = null;
  try { parsed = JSON.parse(raw || "null"); } catch { parsed = null; }
  const entries = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  let legacy = null;
  try { legacy = JSON.parse(legacyRaw || "null"); } catch { legacy = null; }
  if (legacy) entries.push(legacy);
  return dedupePendingJobs(entries);
}

export function loadPendingJobs(storage) {
  if (!storage) return [];
  try {
    return parsePendingJobs(
      storage.getItem(PENDING_JOBS_KEY),
      storage.getItem(LEGACY_PENDING_JOB_KEY),
    );
  } catch {
    return [];
  }
}

export function persistPendingJobs(storage, entries) {
  const list = dedupePendingJobs(entries);
  if (!storage) return list;
  try {
    if (list.length) storage.setItem(PENDING_JOBS_KEY, JSON.stringify(list));
    else storage.removeItem(PENDING_JOBS_KEY);
    // Legacy single slot is migrated into the list on first persist;
    // removing it stops a stale job resurrecting after completion.
    storage.removeItem(LEGACY_PENDING_JOB_KEY);
  } catch {}
  return list;
}

/** Add/update one job without evicting any other pending job. */
export function upsertPendingJob(storage, entry) {
  const normalized = normalizePendingJob(entry);
  if (!normalized) return loadPendingJobs(storage);
  return persistPendingJobs(storage, [
    ...loadPendingJobs(storage),
    { savedAt: new Date().toISOString(), ...normalized },
  ]);
}

/** Remove ONLY the named job; other chats' jobs stay pending. */
export function removePendingJob(storage, jobId) {
  return persistPendingJobs(
    storage,
    loadPendingJobs(storage).filter((entry) => entry.jobId !== jobId),
  );
}

/**
 * Local pending + server active, deduped by jobId. The server row
 * enriches a local entry (real conversation_id for a job started in a
 * new chat, prompt text) and contributes jobs this device never saved.
 * A job that already finished while away is absent from the server
 * active list but survives locally, so its result is still fetched
 * and shown exactly once on return.
 */
export function mergePendingJobs(localEntries, serverActive) {
  const server = (Array.isArray(serverActive) ? serverActive : []).map((job) => ({
    jobId: job?.id,
    conversationId: job?.conversation_id ?? null,
    message: typeof job?.message === "string" ? job.message : "",
  }));
  return dedupePendingJobs([...(Array.isArray(localEntries) ? localEntries : []), ...server]);
}

/**
 * Reconcile local pending against the server's active list.
 * The server is authoritative for "still running": a local entry the
 * server no longer lists finished (or was collected) elsewhere, so
 * after a short grace for just-submitted jobs it is pruned instead
 * of haunting the other-chat banner forever. Entries for the chat
 * being opened are kept regardless — their terminal result is
 * fetched and shown exactly once on return.
 */
export const PENDING_JOB_GRACE_MS = 2 * 60 * 1000;
export function reconcilePendingJobs(localEntries, serverActive, { now = Date.now(), keepConversationId = undefined } = {}) {
  const serverIds = new Set((Array.isArray(serverActive) ? serverActive : [])
    .map((job) => job?.id || job?.jobId).filter(Boolean));
  const kept = [];
  const pruned = [];
  for (const entry of dedupePendingJobs(localEntries)) {
    const savedAt = entry.savedAt ? new Date(entry.savedAt).getTime() : null;
    const fresh = savedAt !== null && Number.isFinite(savedAt) && now - savedAt < PENDING_JOB_GRACE_MS;
    const keepForChat = keepConversationId !== undefined &&
      (entry.conversationId || null) === (keepConversationId || null);
    if (serverIds.has(entry.jobId) || fresh || keepForChat) kept.push(entry);
    else pruned.push(entry);
  }
  return { kept, pruned, merged: mergePendingJobs(kept, serverActive) };
}

export function pendingForConversation(entries, conversationId) {
  return dedupePendingJobs(entries).filter(
    (entry) => (entry.conversationId || null) === (conversationId || null),
  );
}

export function otherPendingJobs(entries, conversationId) {
  return dedupePendingJobs(entries).filter(
    (entry) => (entry.conversationId || null) !== (conversationId || null),
  );
}

export function resumedAssistantId(jobId) {
  return `assistant-resumed-${jobId}`;
}

/**
 * One user+assistant placeholder pair per pending job, idempotent:
 * calling again on return/re-render adds nothing. User placeholders
 * are counted per prompt text so two jobs with the same prompt each
 * get their own user line, while a prompt the server already saved
 * is not duplicated.
 */
export function addResumePlaceholders(messages, pendingEntries) {
  const list = Array.isArray(messages) ? [...messages] : [];
  const existingUserCounts = new Map();
  for (const message of list) {
    if (message?.role === "user" && typeof message.content === "string") {
      existingUserCounts.set(message.content, (existingUserCounts.get(message.content) || 0) + 1);
    }
  }
  const pendingUserSeen = new Map();
  for (const entry of dedupePendingJobs(pendingEntries)) {
    const assistantId = resumedAssistantId(entry.jobId);
    if (entry.message) {
      const seen = (pendingUserSeen.get(entry.message) || 0) + 1;
      pendingUserSeen.set(entry.message, seen);
      const userId = `user-resumed-${entry.jobId}`;
      if (seen > (existingUserCounts.get(entry.message) || 0)
        && !list.some((message) => message.id === userId)) {
        list.push({ id: userId, role: "user", content: entry.message });
      }
    }
    if (!list.some((message) => message.id === assistantId)) {
      list.push({ id: assistantId, role: "assistant", content: "" });
    }
  }
  return list;
}

/**
 * Land a terminal job result exactly once:
 * - saved reply already in the list (finished while away and the
 *   conversation reload included it): drop the placeholder, keep the
 *   one saved copy;
 * - placeholder present: it becomes the final message;
 * - placeholder gone (left and returned mid-flight): append once.
 * Re-applying the same result is a no-op beyond the first landing.
 */
export function reconcileJobResultMessage(messages, placeholderId, finalMessage) {
  const list = Array.isArray(messages) ? messages : [];
  if (!finalMessage?.id) return list;
  const savedExists = list.some(
    (message) => message.id === finalMessage.id && message.id !== placeholderId,
  );
  if (savedExists) {
    return list.filter((message) => message.id !== placeholderId);
  }
  let landed = false;
  const next = list.map((message) => {
    if (message.id === placeholderId && !landed) {
      landed = true;
      return { ...message, ...finalMessage };
    }
    return message;
  });
  if (!landed && !next.some((message) => message.id === finalMessage.id)) {
    next.push(finalMessage);
  }
  // Belt and braces: never two copies of the final message id.
  const seen = new Set();
  return next.filter((message) => {
    if (message.id !== finalMessage.id) return true;
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}
