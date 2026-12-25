import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { AgentClient, companionTarget, type Session } from '../dev/agent-client.ts';
import { scalePng } from '../util/png.ts';

/** A PNG of `w` × `h` RGBA pixels `px(x, y)`, each row with the filter `filter(y)` (0–4), as encoders write them. */
function png(w: number, h: number, px: (x: number, y: number) => number[], filter: (y: number) => number = () => 0): Buffer {
  const stride = w * 4, raw = Buffer.alloc((stride + 1) * h), img = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.set(px(x, y), y * stride + x * 4);
  for (let y = 0; y < h; y++) {
    const f = filter(y);
    raw[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? img[y * stride + i - 4] : 0, b = y ? img[(y - 1) * stride + i] : 0, c = i >= 4 && y ? img[(y - 1) * stride + i - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw[y * (stride + 1) + 1 + i] = (img[y * stride + i] - pred) & 255;
    }
  }
  const chunk = (kind: string, data: Buffer) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The RGBA pixels of a PNG this file wrote or scalePng returned (filter 0 rows). */
function pixels(p: Buffer): { w: number; h: number; at: (x: number, y: number) => number[] } {
  const w = p.readUInt32BE(16), h = p.readUInt32BE(20);
  const raw = zlib.inflateSync(p.subarray(41, 41 + p.readUInt32BE(33)));
  return { w, h, at: (x, y) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 5 + x * 4)] };
}

test('scalePng: every row filter decodes, and each output pixel averages the square it covers', () => {
  // 6 × 4, rows filtered None / Sub / Up / Average / Paeth: a gradient that differs per channel
  const src = png(6, 4, (x, y) => [x * 40, y * 60, (x + y) * 20, 255 - x * 10], (y) => [0, 1, 2, 3, 4][y % 5]);
  const out = pixels(scalePng(src, 3));
  assert.deepEqual([out.w, out.h], [3, 2]);
  // the top-left 2 × 2 square: x 0–1, y 0–1
  assert.deepEqual(out.at(0, 0), [20, 30, 20, 250]);
  // the bottom-right one: x 4–5, y 2–3
  assert.deepEqual(out.at(2, 1), [180, 150, 140, 210]);
  // same size or larger: unchanged
  assert.equal(scalePng(src, 6), src);
  assert.equal(scalePng(src, 12), src);
});

test('screenshot: while the system keyboard is up, the platform capture at the app image\'s size', async (t) => {
  // the app's image: 2 × 2 (scale 1 of a 2-point window); the platform's: 6 × 6 device pixels, red where the keyboard is
  const app = png(2, 2, () => [255, 255, 255, 255]);
  const device = png(6, 6, (_, y) => (y >= 3 ? [255, 0, 0, 255] : [255, 255, 255, 255]));
  let keyboard = true;
  const companion = http.createServer((req, res) => {
    assert.match(req.url!, /^\/__nn\/agent\/screenshot\.png\?scale=1/);
    res.writeHead(200, { 'content-type': 'image/png', ...(keyboard ? { 'x-nn-keyboard': '1' } : {}) }).end(app);
  });
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', r));
  t.after(() => companion.close());
  // a fake SDK whose adb prints the device's capture for `-s emulator-5999 exec-out screencap -p`
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-shot-sdk-'));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sdk, 'platform-tools'));
  fs.writeFileSync(path.join(sdk, 'device.png'), device);
  fs.writeFileSync(path.join(sdk, 'platform-tools/adb'), `#!/bin/sh\n[ "$*" = "-s emulator-5999 exec-out screencap -p" ] && exec cat "${sdk}/device.png"\nexit 1\n`, { mode: 0o755 });
  const home = process.env.ANDROID_HOME;
  process.env.ANDROID_HOME = sdk;
  t.after(() => (home === undefined ? delete process.env.ANDROID_HOME : (process.env.ANDROID_HOME = home)));
  const session = { platform: 'android', target: 'emulator-5999' } as Session;
  const client = new AgentClient(`http://127.0.0.1:${(companion.address() as AddressInfo).port}`, session);

  const shot = await client.screenshot({ scale: 1 });
  assert.equal(shot.via, 'adb');
  const p = pixels(shot.png);
  assert.deepEqual([p.w, p.h, p.at(0, 0), p.at(0, 1)], [2, 2, [255, 255, 255, 255], [255, 0, 0, 255]]);

  keyboard = false; // no keyboard: the app's own image (its windows: toasts, dialogs)
  const own = await client.screenshot({ scale: 1 });
  assert.deepEqual([own.via, own.png.equals(app)], ['app', true]);
});

// chatbot-template-compat: `dev ios android` wrote the iOS target first; `--companion` of the Android one captured the
// simulator while the keyboard was up (the fallback took the session's first target)
test('companionTarget: --companion picks its own target of a two-platform session', () => {
  const targets = [
    { platform: 'sim', target: 'SIM-UDID', companion: 'http://localhost:3721' },
    { platform: 'android', target: 'emulator-5580', companion: 'http://localhost:3722' },
  ] as Session['targets'];
  assert.equal(companionTarget({ targets }, 'http://localhost:3722')?.target, 'emulator-5580');
  assert.equal(companionTarget({ targets }, 'http://127.0.0.1:3722/')?.target, 'emulator-5580');
  assert.equal(companionTarget({ targets }, 'http://localhost:3721')?.target, 'SIM-UDID');
  assert.equal(companionTarget({ targets }, 'http://localhost:3101'), undefined);
  assert.equal(companionTarget(null, 'http://localhost:3722'), undefined);
});

// agent-cli-papercuts: the app's image has no status bar (the system draws it, outside the app's windows); --status-bar
// takes the platform's capture, at the app image's size with a scale; an iPhone has no such capture
test('screenshot --status-bar: the device capture (at the app image\'s size with a scale); an iPhone session says why not', async (t) => {
  const app = png(2, 2, () => [255, 255, 255, 255]);
  const device = png(6, 6, (_, y) => (y < 3 ? [0, 0, 255, 255] : [255, 255, 255, 255])); // blue: the status bar
  const companion = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(app));
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', r));
  t.after(() => companion.close());
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-shot-sdk-'));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sdk, 'platform-tools'));
  fs.writeFileSync(path.join(sdk, 'device.png'), device);
  fs.writeFileSync(path.join(sdk, 'platform-tools/adb'), `#!/bin/sh\n[ "$*" = "-s emulator-5999 exec-out screencap -p" ] && exec cat "${sdk}/device.png"\nexit 1\n`, { mode: 0o755 });
  const home = process.env.ANDROID_HOME;
  process.env.ANDROID_HOME = sdk;
  t.after(() => (home === undefined ? delete process.env.ANDROID_HOME : (process.env.ANDROID_HOME = home)));
  const base = `http://127.0.0.1:${(companion.address() as AddressInfo).port}`;
  const client = new AgentClient(base, { platform: 'android', target: 'emulator-5999' } as Session);

  assert.deepEqual([(await client.screenshot()).via, (await client.screenshot()).png.equals(app)], ['app', true]);
  const full = await client.screenshot({ statusBar: true });
  assert.deepEqual([full.via, full.png.equals(device)], ['adb', true]);
  const scaled = pixels((await client.screenshot({ statusBar: true, scale: 1 })).png);
  assert.deepEqual([scaled.w, scaled.h, scaled.at(0, 0), scaled.at(0, 1)], [2, 2, [0, 0, 255, 255], [255, 255, 255, 255]]);

  const phone = new AgentClient(base, { platform: 'device', target: '00008140-X' } as Session);
  await assert.rejects(phone.screenshot({ statusBar: true }), /--status-bar: an iPhone draws it outside the app/);
});
