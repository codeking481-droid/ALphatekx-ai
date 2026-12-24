import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isChunkLoadError, loadDraft, loadWithRetry, reloadOnceForChunk, saveDraft,
} from "./resilience.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};

test("chunk errors are recognised, ordinary errors are not", () => {
  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module")), true);
  assert.equal(isChunkLoadError(new Error("Loading chunk 42 failed")), true);
  assert.equal(isChunkLoadError(new Error("network offline")), false);
});

test("lazy page import retries then succeeds", async () => {
  let calls = 0;
  const mod = await loadWithRetry(async () => {
    calls += 1;
    if (calls < 3) throw new Error("Loading chunk failed");
    return { default: "page" };
  }, { sleep: async () => {} });
  assert.equal(mod.default, "page");
  assert.equal(calls, 3);
});

test("stale chunk reloads once per session, never loops", () => {
  const storage = fakeStorage();
  let reloads = 0;
  const opts = { storage, reload: () => { reloads += 1; } };
  assert.equal(reloadOnceForChunk(new Error("Loading chunk failed"), opts), true);
  assert.equal(reloadOnceForChunk(new Error("Loading chunk failed"), opts), false);
  assert.equal(reloadOnceForChunk(new Error("other"), opts), false);
  assert.equal(reloads, 1);
});

test("drafts persist per chat and clear on send", () => {
  const storage = fakeStorage();
  saveDraft(storage, "chat-a", "hello sister");
  saveDraft(storage, null, "new chat draft");
  assert.equal(loadDraft(storage, "chat-a"), "hello sister");
  assert.equal(loadDraft(storage, "chat-b"), "");
  assert.equal(loadDraft(storage, null), "new chat draft");
  saveDraft(storage, "chat-a", "");
  assert.equal(loadDraft(storage, "chat-a"), "");
});

test("Powered by Alphatekx is obvious across signed-in and public surfaces", async () => {
  const files = [
    "src/components/layout/TopBar.jsx",
    "src/components/Brand.jsx",
    "src/components/layout/SiteFooter.jsx",
    "src/pages/Chat.jsx",
    "src/pages/GuestChat.jsx",
    "index.html",
  ];
  for (const file of files) {
    const text = await readFile(path.join(root, file), "utf8");
    assert.match(text, /Powered by|PoweredByAlphatekx/, file);
  }
  const brand = await readFile(path.join(root, "src/components/Brand.jsx"), "utf8");
  assert.match(brand, /Powered by <span[^>]*>Alphatekx<\/span>/);
});
