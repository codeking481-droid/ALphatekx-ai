import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Jimp from "jimp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Biz entry point links the favicon, Apple icon, and web app manifest", async () => {
  const html = await readFile(path.join(root, "index.html"), "utf8");
  assert.match(html, /rel="icon" href="\/biz-favicon-white\.ico"/);
  assert.match(html, /rel="icon" href="\/biz-favicon-white\.png"/);
  assert.match(html, /rel="icon" href="\/biz-favicon-white\.svg"/);
  assert.match(html, /rel="apple-touch-icon" href="\/biz-apple-touch-icon-white\.png"/);
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /name="theme-color" content="#ffffff"/);
  assert.match(html, /class="biz-boot"/);
  assert.match(html, /Powered by Alphatekx/);
  assert.match(html, /src="\/biz-icon-white-512\.png"/);
  assert.doesNotMatch(html, />B</);
});

test("Biz favicon and install icons have valid formats, sizes, and single cream cap-and-phone character on pure white", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "public", "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.name, "Biz — Powered by Alphatekx");
  assert.match(manifest.description, /Powered by Alphatekx/);
  assert.equal(manifest.short_name, "Biz");
  assert.equal(manifest.background_color, "#ffffff");
  assert.equal(manifest.theme_color, "#ffffff");
  assert.deepEqual(manifest.icons.map(({ src }) => src), ["/biz-icon-white-192.png", "/biz-icon-white-192.png", "/biz-icon-white-512.png", "/biz-icon-white-512.png"]);

  const icons = [
    { file: "biz-apple-touch-icon-white.png", size: 180 },
    { file: "biz-icon-white-192.png", size: 192 },
    { file: "biz-icon-white-512.png", size: 512 },
  ];
  for (const { file, size } of icons) {
    const bytes = await readFile(path.join(root, "public", file));
    const image = await Jimp.read(bytes);
    assert.equal(image.bitmap.width, size);
    assert.equal(image.bitmap.height, size);
    let emeraldPixels = 0;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const color = Jimp.intToRGBA(image.getPixelColor(x, y));
        if (color.g > color.r * 1.03 && color.g >= color.b) emeraldPixels += 1;
      }
    }
    assert.ok(emeraldPixels > size * size * 0.02, `${file} should visibly contain the mint Biz character`);
    const background = Jimp.intToRGBA(image.getPixelColor(0, 0));
    assert.deepEqual(background, { r: 255, g: 255, b: 255, a: 255 }, `${file} should use a pure white background`);
  }

  const ico = await readFile(path.join(root, "public", "biz-favicon-white.ico"));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
  assert.equal(ico.readUInt8(6), 32);
  assert.equal(ico.readUInt8(7), 32);
  assert.equal(ico.subarray(ico.readUInt32LE(18), ico.readUInt32LE(18) + 8).toString("hex"), "89504e470d0a1a0a");
});
