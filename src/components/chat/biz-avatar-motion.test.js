import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { shouldAnimateBizAvatar } from "./biz-avatar-motion.js";

test("character motion plays by default, still for reduced motion / data saver / slow link", () => {
  assert.equal(shouldAnimateBizAvatar({}), true);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "4g" }), true);
  assert.equal(shouldAnimateBizAvatar({ reducedMotion: true }), false);
  assert.equal(shouldAnimateBizAvatar({ saveData: true }), false);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "2g" }), false);
});

test("Biz character 3 assets are committed as b64 and web-light", () => {
  const images = new URL("../../../assets/avatar/", import.meta.url);
  for (const name of ["biz-character.webp","biz-face.webp","biz-thinking.webp","biz-happy.webp","biz-done.webp","biz-sleepy.webp","biz-cap.webp","biz-avatar.png","favicon.png","favicon.ico","icon-192.png","icon-512.png"]) {
    const url = new URL(`${name}.b64`, images);
    assert.ok(existsSync(url), `${name}.b64 must exist`);
    const decoded = Buffer.from(readFileSync(url, "utf8"), "base64");
    assert.ok(decoded.length > 500 && decoded.length < 120_000, `${name} web-light`);
    if (name.endsWith(".webp")) assert.equal(decoded.subarray(0,4).toString(), "RIFF");
    if (name.endsWith(".png")) assert.equal(decoded.subarray(1,4).toString(), "PNG");
  }
});

test("character 3 everywhere: brand, home, chat, guest, loading, buddy", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("../Brand.jsx"), /biz-face\.webp/);
  assert.match(read("./ChatWelcome.jsx"), /BizAnimatedAvatar variant="hero"/);
  assert.match(read("../../pages/GuestChat.jsx"), /guestSuccessPulse/);
  assert.match(read("../../pages/Chat.jsx"), /bizSuccessPulse/);
  assert.match(read("../../App.jsx"), /BizCharacter state="loading"/);
  assert.match(read("./BizBuddy.jsx"), /BizCharacter/);
  const component = read("./BizCharacter.jsx");
  for (const token of ["biz-character.webp","biz-thinking.webp","biz-done.webp","biz-sleepy.webp","biz-cap.webp","biz-character__phone","biz-character__eyelid","data-biz-character-state"]) {
    assert.ok(component.includes(token), `character must include ${token}`);
  }
  assert.doesNotMatch(component, /biz-typing\.mp4|biz-hero\.mp4/);
});

test("animation states, reduced motion and no layout shift", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const css = read("../../index.css");
  for (const token of ["biz-char-breathe","biz-cap-bounce","biz-char-blink","biz-phone-glow","biz-char-think","biz-char-typing","biz-char-success","biz-char-loading","aspect-ratio:1/1","prefers-reduced-motion:reduce"]) {
    assert.ok(css.includes(token), `css must include ${token}`);
  }
  assert.match(css, /\.biz-character__layer\{position:absolute;inset:0/);
  assert.match(read("../../pages/Chat.jsx"), /BizTypingAvatar active=\{bizWorking\} state=\{bizSuccessPulse/);
});
