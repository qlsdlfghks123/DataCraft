// Renders the app icons from app/icon.svg (the one source of the logo).
//
//   node scripts/make-icons.mjs
//
// Needs Playwright with a Chromium build (tests/e2e installs one); NODE_PATH
// may point at it. Writes app/favicon.ico (16-256 px, also the icon of the
// desktop shortcut and the launcher window), app/apple-icon.png and the
// manifest icons in public/icons/. Run it again after changing icon.svg.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svg = readFileSync(path.join(root, "app/icon.svg"), "utf8");
// Maskable: the background fills the square and the mark stays inside the
// 80 % safe zone that launchers may crop to a circle.
const maskable = svg
  .replace('rx="14"', 'rx="0"')
  .replace('<g fill=', '<g transform="translate(6.4 6.4) scale(0.8)" fill=');

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
async function render(source, size) {
  await page.setViewportSize({ width: size, height: size });
  const url = `data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}`;
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}</style><img src="${url}" width="${size}" height="${size}" style="display:block">`,
  );
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

// ICO with PNG entries (Windows Vista and later read these).
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
const images = [];
for (const size of sizes) images.push({ size, png: await render(svg, size) });
writeFileSync(path.join(root, "app/favicon.ico"), ico(images));
writeFileSync(path.join(root, "app/apple-icon.png"), await render(svg, 180));
writeFileSync(path.join(root, "public/icons/icon-192.png"), await render(svg, 192));
writeFileSync(path.join(root, "public/icons/icon-512.png"), await render(svg, 512));
writeFileSync(path.join(root, "public/icons/icon-maskable-512.png"), await render(maskable, 512));
await browser.close();
console.log("icons written");
