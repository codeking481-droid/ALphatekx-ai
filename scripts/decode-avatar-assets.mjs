// Biz single-pose media is committed as base64 text (assets/avatar/*.b64)
// because the GitHub connector push path is UTF-8 only. This materializes
// the real character/favicon/icon files before Vite copies public/ to dist,
// so a fresh clone + `npm run build` reproduces Biz exactly on Pages/Oracle.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(root, "assets", "avatar");
const TARGETS = {
  "biz-character.webp": "public/images/biz-character.webp",
  "biz-face.webp": "public/images/biz-face.webp",
  "biz-thinking.webp": "public/images/biz-thinking.webp",
  "biz-happy.webp": "public/images/biz-happy.webp",
  "biz-done.webp": "public/images/biz-done.webp",
  "biz-sleepy.webp": "public/images/biz-sleepy.webp",
  "biz-cap.webp": "public/images/biz-cap.webp",
  "biz-avatar.png": "public/images/biz-avatar.png",
  "biz-hero-poster.jpg": "public/images/biz-hero-poster.jpg",
  "biz-hero-loop.webm": "public/images/biz-hero-loop.webm",
  "biz-hero-loop.mp4": "public/images/biz-hero-loop.mp4",
  "biz-hero-poster.webp": "public/images/biz-hero-poster.webp",
  "biz-typing-poster.jpg": "public/images/biz-typing-poster.jpg",
  "apple-touch-icon.png": "public/apple-touch-icon.png",
  "icon-192.png": "public/icon-192.png",
  "icon-512.png": "public/icon-512.png",
  "favicon.png": "public/favicon.png",
  "favicon.ico": "public/favicon.ico",
  "biz-apple-touch-icon-white.png": "public/biz-apple-touch-icon-white.png",
  "biz-icon-white-192.png": "public/biz-icon-white-192.png",
  "biz-icon-white-512.png": "public/biz-icon-white-512.png",
  "biz-favicon-white.png": "public/biz-favicon-white.png",
  "biz-favicon-white.ico": "public/biz-favicon-white.ico",
};

let decoded = 0;
for (const name of readdirSync(sourceDir)) {
  if (!name.endsWith(".b64")) continue;
  const asset = name.slice(0, -".b64".length);
  const relative = TARGETS[asset];
  if (!relative) continue; // retired robot loops stay undecoded
  const target = join(root, relative);
  const bytes = Buffer.from(readFileSync(join(sourceDir, name), "utf8"), "base64");
  if (bytes.length === 0) throw new Error(`Biz character asset ${name} decoded to zero bytes`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  decoded += 1;
}
if (!existsSync(join(root, "public/images/biz-character.webp"))) {
  throw new Error("Biz single-pose asset missing after decode");
}
console.log(`Decoded ${decoded} Biz character asset(s)`);
