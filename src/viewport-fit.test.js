import test from "node:test";
import assert from "node:assert/strict";
import { runViewportCheck } from "../scripts/exam-viewport-check.mjs";

// EX-50: real Chromium phone-fit proof on the preview shell with a
// mocked API (see scripts/exam-viewport-check.mjs for honest scope).
test("phone viewport fit 360x740 and 320x568: no overflow, composer and sidebar usable", async () => {
  const results = await runViewportCheck();
  assert.equal(results.length, 2);
  for (const { viewport, failures } of results) {
    assert.deepEqual(failures, [], `${viewport.width}x${viewport.height} failures`);
  }
});
