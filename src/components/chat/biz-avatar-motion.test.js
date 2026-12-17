import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { shouldAnimateBizAvatar } from "./biz-avatar-motion.js";

test("animated avatar plays by default, poster for reduced motion / data saver / slow link", () => {
  assert.equal(shouldAnimateBizAvatar({}), true);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "4g" }), true);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "3g" }), true);
  assert.equal(shouldAnimateBizAvatar({ reducedMotion: true }), false);
  assert.equal(shouldAnimateBizAvatar({ saveData: true }), false);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "2g" }), false);
  assert.equal(shouldAnimateBizAvatar({ effectiveType: "slow-2g" }), false);
});

test("typing + hero avatar assets exist, muted-sized for the web", () => {
  // Assets are committed as .b64 text (connector push is UTF-8 only) and
  // decoded into public/images at build time; verify the committed source.
  const images = new URL("../../../assets/avatar/", import.meta.url);
  const decoded = {};
  for (const name of [
    "biz-typing.mp4",
    "biz-typing.webm",
    "biz-typing-poster.jpg",
    "biz-hero.mp4",
    "biz-hero.webm",
    "biz-hero-poster.jpg",
  ]) {
    const url = new URL(`${name}.b64`, images);
    assert.ok(existsSync(url), `${name}.b64 must exist`);
    assert.ok(statSync(url).size > 1000, `${name}.b64 must not be empty`);
    decoded[name] = Buffer.from(readFileSync(url, "utf8"), "base64");
    assert.ok(decoded[name].length > 1000, `${name} must decode non-empty`);
    assert.ok(
      decoded[name].length < 600_000,
      `${name} must stay web-light, got ${decoded[name].length}`
    );
  }
  // Real media magic, not placeholder bytes.
  assert.equal(decoded["biz-typing.mp4"].subarray(4, 8).toString(), "ftyp");
  assert.equal(decoded["biz-typing.webm"].subarray(0, 4).toString("hex"), "1a45dfa3");
  assert.equal(decoded["biz-typing-poster.jpg"].subarray(0, 2).toString("hex"), "ffd8");
  // MP4 faststart: moov atom before mdat so playback starts immediately.
  const mp4 = decoded["biz-typing.mp4"];
  assert.ok(mp4.indexOf("moov") < mp4.indexOf("mdat"), "typing mp4 must be faststart");
});

test("typing badge and heroes use the animated avatar, not the old still", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("./JobProgress.jsx"), /BizAnimatedAvatar variant="typing" active=\{active\}/);
  assert.match(read("./ChatWelcome.jsx"), /BizAnimatedAvatar variant="hero"/);
  assert.match(read("../../pages/GuestChat.jsx"), /BizAnimatedAvatar variant="hero"/);
  const component = read("./BizAnimatedAvatar.jsx");
  for (const token of ["muted", "loop", "playsInline", "visibilitychange", "IntersectionObserver"]) {
    assert.ok(component.includes(token), `avatar must handle ${token}`);
  }
});

test("persistent presence: avatar never unmounts, idle <-> typing in place", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const component = read("./BizAnimatedAvatar.jsx");
  assert.match(component, /active = false/);
  assert.match(component, /biz-avatar-presence/);
  assert.match(component, /data-biz-avatar-state=\{showVideo \? "typing" : "idle"\}/);
  assert.ok(component.includes("biz-avatar-idle"), "idle poster gets breathing class");
  assert.match(component, /preload=\{animate \? "metadata" : "none"\}/);
  // Poster stays until real frames play; play rejection retries, never permanent.
  assert.match(component, /const showVideo = Boolean\(wantVideo && playing\)/);
  assert.match(component, /addEventListener\("playing"/);
  assert.match(component, /addEventListener\("canplay", tryPlay/);
  assert.doesNotMatch(component, /setFailed\(true\)/);
  assert.match(component, /video\.muted = true/);
  assert.match(component, /ASSET_VERSION/);
  assert.doesNotMatch(component, /if \(!active/);
  // Home/guest heroes and chat presence pass active from real work state.
  assert.match(read("./ChatWelcome.jsx"), /BizAnimatedAvatar variant="hero" active=\{active\}/);
  assert.match(read("../../pages/GuestChat.jsx"), /BizAnimatedAvatar variant="hero" active=\{busy\}/);
  assert.match(read("../../pages/Chat.jsx"), /BizTypingAvatar active=\{bizWorking\}/);
  assert.match(read("../../components/layout/TopBar.jsx"), /BizAnimatedAvatar variant="typing"/);
  const css = read("../../index.css");
  assert.match(css, /\.biz-avatar-idle\s*\{[^}]*animation: biz-avatar-breathe/);
  assert.match(css, /\.biz-avatar-presence\s*\{/);
});

test("lifecycle: idle -> ask -> typing -> answer -> idle in same place", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const chat = read("../../pages/Chat.jsx");
  // Persistent presence row is always in conversation; progress text only while running.
  // Slice A: it is NOT sticky/translucent — nothing may overlay the
  // live browser while Biz searches (shaking-overlay bug).
  assert.match(chat, /biz-presence-row -mt-2/);
  assert.doesNotMatch(chat, /biz-presence-row sticky/);
  assert.match(chat, /\{!loading && \(activeJobId \|\| sending\) && !bizBrowserProgress && \(/);
  assert.match(chat, /showAvatar=\{false\}/);
  // ...and never lingers through the reply typewriter reveal.
  assert.doesNotMatch(chat, /activeJobId \|\| replyTyping/);
  // Answer application clears the running flags in the same flow.
  assert.match(chat, /applyJobResult\(assistantId, job\);[\s\S]{0,80}?setActiveJobId\(null\);/);
  assert.match(chat, /setJobProgress\(""\);\s*setJobSteps\(\[\]\);\s*activePollRef\.current = null;\s*setSending\(false\);/);
  // Guest: header avatar persists; loading text is replaced by the answer.
  const guest = read("../../pages/GuestChat.jsx");
  assert.match(guest, /content: job\.result\?\.reply \|\| '', results: job\.result\?\.results, loading: false/);
  assert.match(guest, /BizAnimatedAvatar variant="typing" active=\{busy\}/);
  assert.match(guest, /showAvatar=\{false\}/);
});
