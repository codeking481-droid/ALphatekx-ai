import test from "node:test";
import assert from "node:assert/strict";
import { typeReply } from "./reply-typewriter.js";

test("reply typewriter reveals chunks progressively and pauses at punctuation", async () => {
  const updates = [];
  const pauses = [];
  const delays = [];
  const completed = await typeReply("Hello, wonderful world.", {
    onUpdate: (text) => updates.push(text),
    onThinking: (thinking) => pauses.push(thinking),
    random: () => 0.5,
    delay: async (ms) => {
      delays.push(ms);
      return true;
    },
  });

  assert.equal(completed, true);
  assert.equal(updates[0], "Hello,");
  assert.equal(updates.at(-1), "Hello, wonderful world.");
  assert.ok(updates.length > 1);
  assert.deepEqual(pauses, [true, false]);
  assert.ok(delays.includes(60));
  assert.ok(delays.some((ms) => ms >= 20 && ms <= 30));
});

test("reply typewriter stops immediately when its signal is aborted", async () => {
  const updates = [];
  const controller = new AbortController();
  const completed = await typeReply("This reply must stop before it reaches the final sentence.", {
    signal: controller.signal,
    onUpdate: (text) => updates.push(text),
    delay: async () => {
      controller.abort();
      return false;
    },
  });

  assert.equal(completed, false);
  assert.deepEqual(updates, ["This reply must stop before it r"]);
});

test("reduced motion displays the real reply immediately without animation", async () => {
  const updates = [];
  const pauses = [];
  const completed = await typeReply("Full reply.", {
    reducedMotion: true,
    onUpdate: (text) => updates.push(text),
    onThinking: (thinking) => pauses.push(thinking),
    delay: async () => {
      assert.fail("Reduced motion must not schedule typing delays");
    },
  });

  assert.equal(completed, true);
  assert.deepEqual(updates, ["Full reply."]);
  assert.deepEqual(pauses, []);
});

test("long replies render instantly without typing delays", async () => {
  const reply = "x".repeat(12000);
  const updates = [];
  const completed = await typeReply(reply, {
    onUpdate: (text) => updates.push(text),
    delay: async () => assert.fail("Long replies must render immediately"),
  });

  assert.equal(completed, true);
  assert.equal(updates.at(-1), reply);
  assert.deepEqual(updates, [reply]);
});
