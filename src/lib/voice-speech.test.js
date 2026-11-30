import test from "node:test";
import assert from "node:assert/strict";
import { splitSpeechIntoChunks } from "./voice-speech.js";

test("speech chunks preserve long replies without exceeding the utterance limit", () => {
  const reply = `${"A useful sentence with several words. ".repeat(20)}Final sentence.`;
  const chunks = splitSpeechIntoChunks(reply, 64);

  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 64));
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), reply.trim());
});

test("speech chunks keep sentence boundaries and speak links without markdown", () => {
  assert.deepEqual(
    splitSpeechIntoChunks("First sentence. [Read more](https://example.com)!"),
    ["First sentence. Read more!"],
  );
});

test("speech chunks replace code with an honest spoken notice and reject invalid limits", () => {
  assert.deepEqual(
    splitSpeechIntoChunks("Use this: ```js\nsecret code\n```"),
    ["Use this: Code omitted from voice reply."],
  );
  assert.throws(() => splitSpeechIntoChunks("hello", 0), RangeError);
});
