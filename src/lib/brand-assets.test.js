import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Jimp from "jimp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Biz entry point links the favicon, Apple icon, and web app manifest", async () => {
  const html = await readFile(path.join(root, "index.html"), "utf8");
  assert.match(html, /rel="icon" href="\/favicon\.ico"/);
  assert.match(html, /rel="icon" href="\/favicon\.png"/);
  assert.match(html, /rel="icon" href="\/favicon\.svg"/);
  assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
});

test("Biz favicon and install icons have valid formats, sizes, and mint character on cream pixels", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "public", "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.name, "Biz — AI assistant");
  assert.equal(manifest.short_name, "Biz");
  assert.deepEqual(manifest.icons.map(({ sizes }) => sizes), ["192x192", "512x512"]);

  const icons = [
    { file: "apple-touch-icon.png", size: 180 },
    { file: "icon-192.png", size: 192 },
    { file: "icon-512.png", size: 512 },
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
    assert.ok(background.r > 220 && background.g > 210 && background.b > 200, `${file} should use the cream character theme`);
  }

  const ico = await readFile(path.join(root, "public", "favicon.ico"));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
  assert.equal(ico.readUInt8(6), 32);
  assert.equal(ico.readUInt8(7), 32);
  assert.equal(ico.subarray(ico.readUInt32LE(18), ico.readUInt32LE(18) + 8).toString("hex"), "89504e470d0a1a0a");
});
