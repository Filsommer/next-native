// @next-native/core/image (modules/image): a client component that shrinks a picked
// photo with resizeImage before uploading it stays native (the canvas code is in index.web.ts, which islands never
// bundle), in release and dev, while the same component with its own canvas (the RecoTravels port's code) is a web
// island; the native bundle calls the `Image` module with an object URL and reads the result's bytes back; fitSize
// is the target size both native twins compute. The module itself runs on a simulator, an emulator and Chrome
// (the report's photo set).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/image-resize.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { register } from 'node:module';
import { fitSize, resolveOptions } from '../../../modules/image/types.ts';

// the module's files import './types' as bundlers do; node needs the extension
register('data:text/javascript,' + encodeURIComponent(
  'export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) {'
  + ' if (/^\\.\\.?\\//.test(s) && !/\\.\\w+$/.test(s)) return next(s + ".ts", c); throw e; } }'));
const { resizeImage: resizeNative } = await import('../../../modules/image/index.native.ts');
const { resizeImage: resizeWeb } = await import('../../../modules/image/index.web.ts');

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-image-resize-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const UPLOAD = (shrink: string) => `"use client";
import { useState } from "react";
${shrink}
export default function Upload() {
  const [size, setSize] = useState(0);
  return <input type="file" accept="image/*" onChange={async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const blob = await shrink(file);
    const body = new FormData();
    body.append("photo", blob, "photo.jpg");
    await fetch("/api/upload", { method: "POST", body });
    setSize(blob.size);
  }} />;
}
`;

const HELPER = 'import { resizeImage } from "@next-native/core/image";\n'
  + 'const shrink = (f: File) => resizeImage(f, { maxSide: 1280, type: "image/jpeg", quality: 0.8 });';
// what the port did before (juno-gaps-triage §2.5): a canvas, which makes the file a web island
const CANVAS = 'async function shrink(f: File) {\n'
  + '  const bitmap = await createImageBitmap(f);\n'
  + '  const canvas = document.createElement("canvas");\n'
  + '  canvas.width = 1280; canvas.height = Math.round(1280 * bitmap.height / bitmap.width);\n'
  + '  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);\n'
  + '  return new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/jpeg", 0.8));\n}';

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: a component using resizeImage stays native; its own canvas makes a web island`, async () => {
    const dir = project({ 'app/helper.tsx': UPLOAD(HELPER), 'app/canvas.tsx': UPLOAD(CANVAS) });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/canvas.tsx']);
    // release splits the bundle per client file (islands/app/*.js)
    // (node_modules is the repo's, linked: never walked; with go/showcase installed its @next-native/core links back
    // to the package, a loop)
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const js = walk(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    assert.match(js, /[`"']Image[`"'],\s*[`"']resize[`"']/);
    assert.match(js, /readFile/);
    // index.web.ts is not in the islands bundle (its createImageBitmap option; dev bundles carry React's Flight client,
    // whose errors say "cannot be encoded" too)
    assert.doesNotMatch(js, /resizeQuality/);
  });
}

test('fitSize: the longest side becomes maxSide, the other rounds, nothing is upscaled', () => {
  assert.deepEqual(fitSize(4032, 3024, { maxSide: 1600 }), [1600, 1200]);
  assert.deepEqual(fitSize(3024, 4032, { maxSide: 1600 }), [1200, 1600]);
  assert.deepEqual(fitSize(4000, 2999, { maxSide: 1000 }), [1000, 750]); // 749.75
  assert.deepEqual(fitSize(800, 600, { maxSide: 1600 }), [800, 600]);
  assert.deepEqual(fitSize(10000, 3, { maxSide: 100 }), [100, 1]);
});

// resize-image-max-width: expo-image-manipulator's `resize: { width }` (what RN apps port) sizes the width, so juno's
// 1280 px gallery preset gave Expo 1280×1707 and maxSide 1280 960×1280 on a portrait photo.
test('fitSize: maxWidth / maxHeight bound one side, portrait and landscape; with maxSide the tightest bound wins', () => {
  // portrait (as shown: an orientation-6 photo's 3024×4032)
  assert.deepEqual(fitSize(3024, 4032, { maxWidth: 1280 }), [1280, 1707]); // 1706.67
  assert.deepEqual(fitSize(3024, 4032, { maxHeight: 1280 }), [960, 1280]);
  assert.deepEqual(fitSize(3024, 4032, { maxWidth: 1280, maxHeight: 1280 }), [960, 1280]);
  assert.deepEqual(fitSize(3024, 4032, { maxWidth: 1280, maxSide: 1600 }), [1200, 1600]); // maxSide tighter
  assert.deepEqual(fitSize(3024, 4032, { maxWidth: 1000, maxSide: 1600 }), [1000, 1333]); // maxWidth tighter
  // landscape
  assert.deepEqual(fitSize(4032, 3024, { maxWidth: 1280 }), [1280, 960]);
  assert.deepEqual(fitSize(4032, 3024, { maxHeight: 1000 }), [1333, 1000]);
  assert.deepEqual(fitSize(4032, 3024, { maxWidth: 1280, maxHeight: 900 }), [1200, 900]);
  assert.deepEqual(fitSize(4000, 2999, { maxWidth: 1000 }), [1000, 750]);
  // never upscaled, at least 1 px, an absent bound does not limit
  assert.deepEqual(fitSize(800, 600, { maxWidth: 1280 }), [800, 600]);
  assert.deepEqual(fitSize(800, 600, { maxHeight: 4000, maxSide: 5000 }), [800, 600]);
  assert.deepEqual(fitSize(3, 10000, { maxWidth: 2 }), [2, 6667]);
  assert.deepEqual(fitSize(10000, 3, { maxWidth: 100 }), [100, 1]);
  assert.deepEqual(fitSize(4032, 3024, {}), [4032, 3024]);
  // the rounding never passes a whole-number bound
  for (let w = 1; w < 400; w += 7) for (let h = 1; h < 400; h += 11) for (const b of [37, 64, 99]) {
    const [x, y] = fitSize(w, h, { maxWidth: b, maxHeight: b + 3 });
    assert.ok(x <= Math.max(w > b ? b : w, 1) && y <= b + 3, `${w}×${h} -> ${x}×${y}`);
  }
});

test('resolveOptions: maxSide defaults to 1600 only without maxWidth / maxHeight; every bound a whole number', () => {
  assert.deepEqual(resolveOptions(), { type: 'image/jpeg', quality: 0.85, maxSide: 1600 });
  assert.deepEqual(resolveOptions({ maxWidth: 1280 }), { type: 'image/jpeg', quality: 0.85, maxWidth: 1280 });
  assert.deepEqual(resolveOptions({ maxHeight: 0.4, type: 'image/png' }), { type: 'image/png', quality: 0.85, maxHeight: 1 });
  assert.deepEqual(resolveOptions({ maxWidth: 1280.9, maxHeight: 720.2, maxSide: 2000.5, quality: 0.7 }),
    { type: 'image/jpeg', quality: 0.7, maxSide: 2000, maxWidth: 1280, maxHeight: 720 });
  assert.deepEqual(resolveOptions({ maxSide: 900, maxWidth: undefined }), { type: 'image/jpeg', quality: 0.85, maxSide: 900 });
});

// image-resize-helper-skeptic §2.1: maxSide 1000.6 on a 4032×3024 photo gave Chrome 1001×750 (fitSize kept the
// fraction) and both twins 1000×750 (they read maxSide as an integer). Both implementations, their platform APIs faked:
// the web resizes to, and the module is asked for, the same whole-number maxSide.
test('a fractional maxSide: the web resizes to 1000×750 and the native module is asked for maxSide 1000', async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = Object.fromEntries(['createImageBitmap', 'document', '__nnModules', '__nnWeb'].map((k) => [k, g[k]]));
  const sizes: number[][] = [];
  const calls: unknown[][] = [];
  try {
    g.createImageBitmap = async (_: Blob, o?: { resizeWidth: number; resizeHeight: number }) => {
      if (o) sizes.push([o.resizeWidth, o.resizeHeight]);
      return { width: o?.resizeWidth ?? 4032, height: o?.resizeHeight ?? 3024, close() {} };
    };
    g.document = { createElement: () => ({
      width: 0, height: 0, getContext: () => ({ drawImage() {} }),
      toBlob(cb: (b: Blob) => void, type: string) { sizes.push([this.width, this.height]); cb(new Blob(['x'], { type })); },
    }) };
    g.__nnModules = { call: async (...args: unknown[]) => { calls.push(args); return { path: '/x.jpg', type: 'image/jpeg' }; } };
    g.__nnWeb = { readFile: () => new Uint8Array(1) };
    const photo = new Blob(['jpeg'], { type: 'image/jpeg' });
    await resizeWeb(photo, { maxSide: 1000.6 });
    assert.deepEqual(sizes, [[1000, 750], [1000, 750]]); // createImageBitmap's resize, the canvas
    await resizeNative(photo, { maxSide: 1000.6 });
    await resizeNative(photo, { maxSide: 0.4 });
    await resizeNative(photo);
    const sides = calls.filter((c) => c[1] === 'resize').map((c) => (c[3] as { maxSide: number }).maxSide);
    assert.deepEqual(sides, [1000, 1, 1600]);
    // maxWidth: the web resizes the 4032×3024 photo to 1280×960; the module gets only the bounds given (no maxSide)
    sizes.length = calls.length = 0;
    await resizeWeb(photo, { maxWidth: 1280.5 });
    assert.deepEqual(sizes, [[1280, 960], [1280, 960]]);
    await resizeNative(photo, { maxWidth: 1280.5, maxHeight: 700, quality: 0.8 });
    assert.deepEqual(calls[0].slice(0, 2), ['Image', 'resize']);
    assert.deepEqual(calls[0][3], { type: 'image/jpeg', quality: 0.8, maxWidth: 1280, maxHeight: 700 });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete g[k]; else g[k] = v;
  }
});

test('the package exports @next-native/core/image with its native, types and web files', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.exports['./image'], {
    'next-native': './modules/image/index.native.ts', types: './modules/image/types.ts', default: './modules/image/index.web.ts',
  });
});
