// Biz's animated-avatar media (robot typing loop + posters) is committed as
// base64 text (assets/avatar/*.b64) because the GitHub connector push path
// is UTF-8 only and cannot carry binary files. This step materializes the
// real .mp4/.webm/.jpg files into public/images/ before Vite copies them
// to dist, so a fresh clone + `npm run build` reproduces the exact assets
// on Cloudflare Pages and Oracle. Decoded binaries are gitignored.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = join(root, "assets", "avatar");
const imagesDir = join(root, "public", "images");

let decoded = 0;
for (const name of readdirSync(sourceDir)) {
  if (!name.endsWith(".b64")) continue;
  const target = join(imagesDir, name.slice(0, -".b64".length));
  const bytes = Buffer.from(readFileSync(join(sourceDir, name), "utf8"), "base64");
  if (bytes.length === 0) throw new Error(`Avatar asset ${name} decoded to zero bytes`);
  writeFileSync(target, bytes);
  decoded += 1;
}
console.log(`Decoded ${decoded} Biz avatar asset(s) into public/images/`);
