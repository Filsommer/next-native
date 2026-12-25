// Generates the 300 product images (public/img/p-000.jpg … p-299.jpg, 600×600 JPEG) from seeded gradient + shape
// compositions. Deterministic; skips images that already exist (`--force` regenerates). Run by `predev`/`prebuild`.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const COUNT = 300;
const PER_CATEGORY = 25; // lib/data.ts: images c*25 … c*25+24 belong to category c
const SIZE = 600;
const GRAIN_ALPHA = 24;
const outDir = path.join(import.meta.dirname, "..", "public", "img");
const force = process.argv.includes("--force");

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Film grain (seeded): a translucent gray RGBA layer, so the JPEGs have photo-like detail (~30–60 KB). */
function grain(n) {
  const rand = random(n * 7907 + 3);
  const pixels = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels.fill(Math.floor(rand() * 256), i, i + 3);
    pixels[i + 3] = GRAIN_ALPHA;
  }
  return { input: pixels, raw: { width: SIZE, height: SIZE, channels: 4 } };
}

/** One product-shot-like composition: backdrop gradient, a soft light, a floor shadow and a shaded object. */
function svg(n) {
  const rand = random(n * 9973 + 1);
  const category = Math.floor(n / PER_CATEGORY);
  const hue = (category * 30 + rand() * 24) % 360;
  const objectHue = (hue + 150 + rand() * 60) % 360;
  const angle = Math.round(rand() * 360);
  const cx = 300 + (rand() - 0.5) * 60;
  const w = 180 + rand() * 140;
  const h = 160 + rand() * 180;
  const radius = [w / 2, 36, 12, 80][Math.floor(rand() * 4)];
  const top = 330 - h / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs>
    <linearGradient id="bg" gradientTransform="rotate(${angle} .5 .5)">
      <stop offset="0" stop-color="hsl(${hue} 55% 90%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 35) % 360} 60% 72%)"/>
    </linearGradient>
    <radialGradient id="light" cx=".3" cy=".25" r=".6">
      <stop offset="0" stop-color="#fff" stop-opacity=".7"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="obj" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${objectHue} 65% 62%)"/>
      <stop offset="1" stop-color="hsl(${(objectHue + 20) % 360} 70% 32%)"/>
    </linearGradient>
    <radialGradient id="shadow">
      <stop offset="0" stop-color="#000" stop-opacity=".35"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#light)"/>
  <ellipse cx="${cx}" cy="${top + h + 18}" rx="${w * 0.62}" ry="26" fill="url(#shadow)"/>
  <rect x="${cx - w / 2}" y="${top}" width="${w}" height="${h}" rx="${Math.min(radius, w / 2, h / 2)}" fill="url(#obj)"/>
  <ellipse cx="${cx - w * 0.18}" cy="${top + h * 0.22}" rx="${w * 0.22}" ry="${h * 0.08}" fill="#fff" opacity=".28"/>
</svg>`;
}

fs.mkdirSync(outDir, { recursive: true });
const started = performance.now();
let made = 0;
let bytes = 0;
await Promise.all(
  Array.from({ length: COUNT }, async (_, n) => {
    const file = path.join(outDir, `p-${String(n).padStart(3, "0")}.jpg`);
    if (!force && fs.existsSync(file)) return;
    const info = await sharp(Buffer.from(svg(n))).composite([grain(n)]).jpeg({ quality: 82, mozjpeg: true }).toFile(file);
    made++;
    bytes += info.size;
  }),
);
if (made) {
  const ms = Math.round(performance.now() - started);
  console.log(`images: generated ${made} in ${ms} ms, ${(bytes / made / 1024).toFixed(1)} KB average → public/img`);
}
