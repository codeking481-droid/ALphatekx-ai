import test from "node:test";
import assert from "node:assert/strict";
import { cleanLabel, humanStatus } from "./clean-label.js";

test("approval labels hide raw ids and tool ids", () => {
  assert.equal(cleanLabel("linkedin_post"), "linkedin post");
  assert.equal(
    cleanLabel("Run task_42 for 123e4567-e89b-12d3-a456-426614174000 now"),
    "Run this task for now"
  );
  assert.equal(humanStatus("waiting_approval"), "Waiting for approval");
  assert.equal(humanStatus("awaiting_local_agent"), "Waiting for your computer");
});
