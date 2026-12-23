import test from "node:test";
import assert from "node:assert/strict";
import { runViewportCheck } from "../scripts/exam-viewport-check.mjs";

// EX-50 phone-fit + EX-10 Jump to live scroll proof: real Chromium
// on the app shell with a mocked API (see
// scripts/exam-viewport-check.mjs for honest scope). EX-10 covers
// signed-in chat and guest chat at both phone shapes: scroll up
// while Biz browses, never yanked as content grows below, jump pill
// appears without shrinking the scroll viewport, tap returns live.
test("phone viewport fit 360x740 and 320x568: no overflow, composer and sidebar usable, EX-10 Jump to live holds", async () => {
  const results = await runViewportCheck();
  assert.equal(results.length, 2);
  for (const { viewport, failures } of results) {
    assert.deepEqual(failures, [], `${viewport.width}x${viewport.height} failures`);
  }
});
