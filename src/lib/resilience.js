// Biz must never strand a tester on a blank or dead page.
// A deploy can retire the JS chunk an already-open tab points at;
// retry the import, then reload once for the fresh index.html.
export const CHUNK_RELOAD_KEY = "biz-chunk-reload-v1";

export function isChunkLoadError(error) {
  const text = `${error?.name || ""} ${error?.message || error || ""}`;
  return /ChunkLoadError|Loading chunk|dynamically imported module|Importing a module script failed|Failed to fetch dynamically imported/i.test(text);
}

export async function loadWithRetry(importer, {
  attempts = 3,
  delays = [350, 900],
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await importer();
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) break;
      await sleep(delays[Math.min(attempt, delays.length - 1)] ?? 500);
    }
  }
  throw lastError;
}

// Reload at most once per tab session for a stale chunk, so a real
// outage shows the recovery card instead of looping forever.
export function reloadOnceForChunk(error, {
  storage = globalThis.sessionStorage,
  reload = () => globalThis.location?.reload(),
} = {}) {
  if (!isChunkLoadError(error)) return false;
  try {
    if (storage?.getItem(CHUNK_RELOAD_KEY)) return false;
    storage?.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  reload();
  return true;
}

export function clearChunkReloadGuard(storage = globalThis.sessionStorage) {
  try { storage?.removeItem(CHUNK_RELOAD_KEY); } catch {}
}

// Composer drafts survive reloads, tab kills and connection drops.
export function draftKey(conversationId) {
  return `biz-draft-v1:${conversationId || "new"}`;
}

export function loadDraft(storage, conversationId) {
  try { return storage?.getItem(draftKey(conversationId)) || ""; } catch { return ""; }
}

export function saveDraft(storage, conversationId, value) {
  try {
    if (value) storage?.setItem(draftKey(conversationId), String(value).slice(0, 20000));
    else storage?.removeItem(draftKey(conversationId));
  } catch {}
}
