import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { shouldAnimateBizAvatar } from "./biz-avatar-motion.js";

test("character motion plays by default, still for reduced motion / data saver / slow link", () => {
  assert.equal(shouldAnimateBizAvatar({}), true);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "4g" }), true);
  assert.equal(shouldAnimateBizAvatar({ reducedMotion: true }), false);
  assert.equal(shouldAnimateBizAvatar({ saveData: true }), false);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "2g" }), false);
});

test("Biz single-pose assets are committed as b64 and web-light", () => {
  const images = new URL("../../../assets/avatar/", import.meta.url);
  for (const name of ["biz-character.webp","biz-face.webp","biz-thinking.webp","biz-happy.webp","biz-done.webp","biz-sleepy.webp","biz-avatar.png","favicon.png","favicon.ico","icon-192.png","icon-512.png"]) {
    const url = new URL(`${name}.b64`, images);
    assert.ok(existsSync(url), `${name}.b64 must exist`);
    const decoded = Buffer.from(readFileSync(url, "utf8"), "base64");
    assert.ok(decoded.length > 500 && decoded.length < 120_000, `${name} web-light`);
    if (name.endsWith(".webp")) assert.equal(decoded.subarray(0,4).toString(), "RIFF");
    if (name.endsWith(".png")) assert.equal(decoded.subarray(1,4).toString(), "PNG");
  }
  const master = readFileSync(new URL("biz-character.webp.b64", images), "utf8");
  for (const name of ["biz-thinking.webp","biz-happy.webp","biz-done.webp","biz-sleepy.webp"]) {
    assert.equal(readFileSync(new URL(`${name}.b64`, images), "utf8"), master, `${name} must be the same single pose`);
  }
});

test("single Biz pose everywhere: brand, home, chat, guest, loading, buddy", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("../Brand.jsx"), /biz-face\.webp/);
  assert.match(read("../layout/TopBar.jsx"), /BizAnimatedAvatar[\s\S]*variant="hero"/);
  assert.match(read("../../pages/GuestChat.jsx"), /guestSuccessPulse/);
  assert.match(read("../../pages/Chat.jsx"), /bizSuccessPulse/);
  assert.match(read("../../App.jsx"), /BizCharacter state="loading"/);
  assert.match(read("./BizBuddy.jsx"), /BizCharacter/);
  const component = read("./BizCharacter.jsx");
  for (const token of ["biz-character.webp","biz-character__phone-glow","biz-character__thought","data-biz-character-state","hero-video-v1","biz-hero-loop.webm","biz-hero-loop.mp4","biz-hero-poster.webp","autoPlay","playsInline"]) {
    assert.ok(component.includes(token), `character must include ${token}`);
  }
  assert.equal(component.match(/<img/g)?.length, 1, "one character image, not many poses");
  assert.doesNotMatch(component, /biz-thinking|biz-done|biz-sleepy|biz-cap|biz-character__eyelid|biz-typing\.mp4/);
  assert.match(component, /variant === "hero" && motion && generating/, "hero video only while generating; idle/Done poster still");
});

test("animation states, reduced motion and no layout shift", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const css = read("../../index.css");
  for (const token of ["biz-char-breathe","biz-phone-glow","biz-thought-dot","biz-char-think","biz-char-typing","biz-char-success","biz-char-loading","aspect-ratio:1/1","prefers-reduced-motion:reduce"]) {
    assert.ok(css.includes(token), `css must include ${token}`);
  }
  assert.match(css, /\.biz-character__layer\{position:absolute;inset:0/);
  assert.match(read("../../pages/Chat.jsx"), /bizPresence\(\{ working: bizWorking, done: bizSuccessPulse \}\)/);
});

test("hero loop assets are optimized and poster exists", () => {
  for (const name of ["biz-hero-loop.webm","biz-hero-loop.mp4","biz-hero-poster.webp"]) {
    const url = new URL(`../../../public/images/${name}`, import.meta.url);
    assert.ok(existsSync(url), `${name} must exist`);
    const bytes = readFileSync(url).length;
    assert.ok(bytes > 1000 && bytes < 600_000, `${name} optimized (${bytes})`);
  }
});
