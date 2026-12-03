import test from "node:test";
import assert from "node:assert/strict";
import { getBizBuddyEnabled, getBizBuddyState, setBizBuddyEnabled } from "./biz-buddy.js";

test("Biz Buddy selects each chat activity state in priority order", () => {
  assert.equal(getBizBuddyState(), "idle");
  assert.equal(getBizBuddyState({ value: "Hello" }), "typing");
  assert.equal(getBizBuddyState({ sending: true }), "thinking");
  assert.equal(getBizBuddyState({ activeJobId: "job-1", jobStage: "tool_call" }), "working");
  assert.equal(getBizBuddyState({ activeJobId: "job-1", jobStage: "synthesizing" }), "thinking");
  assert.equal(getBizBuddyState({ replyTyping: true }), "responding");
  assert.equal(getBizBuddyState({ replyTyping: true, replyThinking: true }), "thinking");
  assert.equal(getBizBuddyState({ done: true }), "done");
});

test("Biz Buddy hides when disabled and current work takes priority over typing", () => {
  assert.equal(getBizBuddyState({ enabled: false, value: "Hello" }), null);
  assert.equal(getBizBuddyState({ activeJobId: "job-1", value: "Hello" }), "working");
  assert.equal(getBizBuddyState({ sending: true, value: "Hello" }), "thinking");
});

test("Biz Buddy setting persists its enabled state on this device", () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
    },
  });

  try {
    assert.equal(getBizBuddyEnabled(), true);
    assert.equal(setBizBuddyEnabled(false), true);
    assert.equal(getBizBuddyEnabled(), false);
    assert.equal(setBizBuddyEnabled(true), true);
    assert.equal(getBizBuddyEnabled(), true);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  }
});
