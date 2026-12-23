import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bizPresence, isBizDoneStatus, isBizGenerating } from "./biz-presence.js";

test("presence: idle Ready before ask, typing only while generating, Done then Ready", () => {
  assert.deepEqual(bizPresence(), { state: "idle", label: "Ready" });
  assert.deepEqual(bizPresence({ working: true }), { state: "typing", label: "Typing…" });
  assert.deepEqual(bizPresence({ working: true, done: true }), { state: "typing", label: "Typing…" });
  assert.deepEqual(bizPresence({ done: true }), { state: "success", label: "Done" });
  for (const state of ["typing", "thinking", "working", "responding"]) assert.equal(isBizGenerating(state), true, state);
  for (const state of ["idle", "success", "done", "loading", "happy", undefined]) assert.equal(isBizGenerating(state), false, String(state));
});

test("Done only for completed work, never failed/cancelled/waiting/denied", () => {
  assert.equal(isBizDoneStatus("completed", {}), true);
  assert.equal(isBizDoneStatus("completed", { pending_approval_id: "a1" }), false);
  assert.equal(isBizDoneStatus("waiting_approval", {}), false);
  assert.equal(isBizDoneStatus("failed", {}), false);
  assert.equal(isBizDoneStatus("cancelled", {}), false);
  assert.equal(isBizDoneStatus("completed", {}, "denied"), false);
});

test("no fake typewriter after answer arrives; hero video only while generating", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const chat = read("../pages/Chat.jsx");
  assert.doesNotMatch(chat, /typeReply|reply-typewriter|setReplyTyping\(true\)/);
  assert.match(chat, /showAssistantReply/);
  assert.match(chat, /bizPresence\(\{ working: bizWorking, done: bizSuccessPulse \}\)/);
  const character = read("../components/chat/BizCharacter.jsx");
  assert.match(character, /variant === "hero" && motion && generating/);
  assert.doesNotMatch(character, /variant === "hero" && motion \?/);
  const guest = read("../pages/GuestChat.jsx");
  assert.match(guest, /bizPresence\(\{ working: busy, done: guestSuccessPulse \}\)/);
  assert.doesNotMatch(guest, /wasGuestBusyRef/);
});
