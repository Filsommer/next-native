// next-native go: the terminal QR code, Go's link, what needs a dev build, and the
// companion's Go routes behind the session token.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Compiler } from '../compiler.ts';
import { goLimits, goLink } from '../commands/go.ts';
import { startCompanion, type Companion } from '../dev/companion.ts';
import { loadProject } from '../project.ts';
import { encodePng } from '../util/png.ts';
import { qrMatrix, qrTerminal } from '../util/qr.ts';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-go-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const TEXTS = ['nngo://192.168.1.20:5141/?token=1c37fe0ecf26a760', 'http://10.0.0.2:3101/?token=0123456789abcdef', 'x',
  // version 7+ (version information blocks) and 10 (16-bit count)
  `nngo://${'a'.repeat(120)}`, `http://${'b'.repeat(200)}`];

test('qr: sizes, finder patterns and the quiet zone of the terminal code', () => {
  const m = qrMatrix(TEXTS[0]);
  assert.equal(m.length, 4 * 4 + 17, 'a LAN URL with its token: version 4 (33 modules)');
  for (const [x0, y0] of [[0, 0], [m.length - 7, 0], [0, m.length - 7]]) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      assert.equal(m[y0 + y][x0 + x], d !== 2, `finder at ${x0},${y0}`);
    }
  }
  assert.throws(() => qrMatrix('c'.repeat(300)), /too long/);
  const lines = qrTerminal('x').split('\n');
  assert.equal(lines.length, Math.ceil((qrMatrix('x').length + 4) / 2), 'two module rows per line, 2 modules of quiet zone');
  assert.ok(lines.every((l) => l.endsWith('\x1b[0m')), 'colours reset at each line end');
});

test('qr: CoreImage reads every code back', { skip: process.platform !== 'darwin' && 'CoreImage: macOS only' }, () => {
  const files = TEXTS.map((t, k) => {
    const m = qrMatrix(t), s = 6, q = 4, n = (m.length + 2 * q) * s;
    const data = Buffer.alloc(n * n * 4, 255);
    for (let y = 0; y < m.length; y++) for (let x = 0; x < m.length; x++) if (m[y][x]) {
      for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) { const o = (((y + q) * s + dy) * n + (x + q) * s + dx) * 4; data[o] = data[o + 1] = data[o + 2] = 0; }
    }
    const f = path.join(dir, `qr${k}.png`);
    fs.writeFileSync(f, encodePng({ width: n, height: n, channels: 4, data }));
    return f;
  });
  const swift = path.join(dir, 'decode.swift');
  fs.writeFileSync(swift, `import Foundation\nimport CoreImage\nlet d = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!\nfor p in CommandLine.arguments.dropFirst() {\n  let f = d.features(in: CIImage(contentsOf: URL(fileURLWithPath: p))!).compactMap { ($0 as? CIQRCodeFeature)?.messageString }\n  print(f.first ?? "<none>")\n}\n`);
  const out = execFileSync('xcrun', ['swift', swift, ...files], { encoding: 'utf8', timeout: 120_000 }).trim().split('\n');
  assert.deepEqual(out, TEXTS);
});

test("goLink: the session's address as Go's nngo:// link", () => {
  assert.equal(goLink('http://192.168.1.2:3101/?token=ab'), 'nngo://192.168.1.2:3101/?token=ab');
  assert.equal(goLink('https://x.test/?token=ab'), 'nngo://x.test/?token=ab');
});

test('goLimits: the app\'s own native code, overrides and entitlements need a dev build; a plain app needs none', async () => {
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(path.join(plain, 'app'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'package.json'), JSON.stringify({ name: 'plain' }));
  fs.writeFileSync(path.join(plain, 'next-native.config.json'), JSON.stringify({ name: 'Plain', ios: { bundleId: 'dev.plain' } }));
  const none = { discoverNative: async () => ({ overrides: [] }) } as unknown as Pick<Compiler, 'discoverNative'>;
  assert.deepEqual(await goLimits(loadProject(plain), none), []);

  const custom = path.join(dir, 'custom');
  fs.mkdirSync(path.join(custom, 'native/ios'), { recursive: true });
  fs.mkdirSync(path.join(custom, 'native/android/x'), { recursive: true });
  fs.mkdirSync(path.join(custom, 'app'), { recursive: true });
  fs.writeFileSync(path.join(custom, 'native/ios/Haptics.swift'), '');
  fs.writeFileSync(path.join(custom, 'native/android/x/Haptics.kt'), '');
  fs.writeFileSync(path.join(custom, 'package.json'), JSON.stringify({ name: 'custom' }));
  fs.writeFileSync(path.join(custom, 'next-native.config.json'), JSON.stringify({ name: 'Custom', ios: { bundleId: 'dev.custom' }, signIn: { apple: true } }));
  const two = { discoverNative: async () => ({ overrides: [{}, {}] }) } as unknown as Pick<Compiler, 'discoverNative'>;
  const limits = await goLimits(loadProject(custom), two);
  assert.deepEqual(limits.map((l) => l.what), ['custom native code', 'native component overrides', 'entitlements']);
  assert.equal(limits[0].detail, 'native/ios, native/android');
  assert.match(limits[1].detail, /^2 /);
  assert.equal(limits[2].detail, 'Sign in with Apple');
});

// ---- the companion's Go routes ---------------------------------------------------------------------------------------

const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
const TOKEN = 'c'.repeat(16);
const compiler = {
  convertStyles: () => ({ styles: {} }), cssHrefs: () => [], buildIslands: async () => ({ ok: true, ms: 1, modules: [], close: async () => {} }),
  buildModuleMap: async () => ({}), buildRouting: async () => ({}), readServerReferences: () => ({}), watchWebIslands: () => ({ close: async () => {} }), webIslandsCss: () => '',
} as unknown as Compiler;
let go: Companion, dev: Companion;

before(async () => {
  const app = path.join(dir, 'served');
  fs.mkdirSync(path.join(app, 'app'), { recursive: true });
  fs.writeFileSync(path.join(app, 'app/page.tsx'), 'export default 1\n');
  fs.writeFileSync(path.join(app, 'next-native.config.json'), JSON.stringify({ name: 'Served', ios: { bundleId: 'dev.served' } }));
  const base = { project: loadProject(app), nextOrigin: 'http://localhost:9', compiler, port: 0, islandsFile: path.join(app, '.next-native/dev/islands.js'), lan: { token: TOKEN } };
  go = await startCompanion({ ...base, go: { info: () => ({ v: 1, name: 'Served', app: 'k1' }), page: () => '<!doctype html><h2>Served</h2>' } });
  dev = await startCompanion(base);
});
after(() => { go?.close(); dev?.close(); });

function get(c: Companion, from: string, p: string): Promise<{ status: number; type: string; body: string }> {
  const port = Number(new URL(c.origin).port);
  return new Promise((resolve, reject) => {
    http.get({ host: from, port, path: p, headers: { host: `${from}:${port}` } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type']), body }));
    }).on('error', reject);
  });
}

test('companion: /__nn/go and / answer a phone with the session token only', { skip: !lanIp && 'no LAN address' }, async () => {
  for (const p of ['/__nn/go', '/', `/__nn/go?token=${'d'.repeat(16)}`]) assert.equal((await get(go, lanIp!, p)).status, 403, p);
  const info = await get(go, lanIp!, `/__nn/go?token=${TOKEN}`);
  assert.equal(info.status, 200);
  assert.deepEqual(JSON.parse(info.body), { v: 1, name: 'Served', app: 'k1' });
  const page = await get(go, lanIp!, `/?token=${TOKEN}`);
  assert.equal(page.status, 200);
  assert.match(page.type, /text\/html/);
  assert.match(page.body, /Served/);
});

test('companion: a dev session (no Go) serves neither route', async () => {
  assert.notEqual((await get(dev, '127.0.0.1', '/__nn/go')).status, 200);
  const root = await get(dev, '127.0.0.1', '/');
  assert.doesNotMatch(root.body, /Served<\/h2>/);
});

test('go: --token and --host are checked before anything starts', async () => {
  const { go } = await import('../commands/go.ts');
  await assert.rejects(go(['--token', 'NOT-HEX']), /--token needs 16 to 64 lowercase hex/);
  await assert.rejects(go(['--token', 'abc']), /--token needs 16 to 64/);
  await assert.rejects(go(['--host', 'a b']), /--host needs the name/);
});

test("Go's shell: NN_GO_SHOWCASE becomes Info.plist NNGoShowcase (escaped), only in the shell", async () => {
  const { iosExtraPlist } = await import('../native-packages.ts');
  const p = loadProject(path.join(import.meta.dirname, '../../../go/shell'));
  const saved = { shell: process.env.NN_GO_SHELL, showcase: process.env.NN_GO_SHOWCASE };
  try {
    process.env.NN_GO_SHOWCASE = 'http://192.168.1.20:5146/?token=0123456789abcdef&x=1';
    delete process.env.NN_GO_SHELL;
    assert.doesNotMatch(iosExtraPlist(p), /NNGo/);
    process.env.NN_GO_SHELL = '1';
    assert.match(iosExtraPlist(p), /<key>NNGo<\/key><true\/><key>NNGoShowcase<\/key><string>http:\/\/192\.168\.1\.20:5146\/\?token=0123456789abcdef&amp;x=1<\/string>/);
    process.env.NN_GO_SHOWCASE = 'javascript:alert(1)';
    assert.doesNotMatch(iosExtraPlist(p), /NNGoShowcase/);
  } finally {
    for (const [k, v] of [['NN_GO_SHELL', saved.shell], ['NN_GO_SHOWCASE', saved.showcase]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("the Showcase app: every entry's page and source files exist", () => {
  const dir = path.join(import.meta.dirname, '../../../go/showcase');
  const src = fs.readFileSync(path.join(dir, 'lib/entries.ts'), 'utf8');
  const entries = [...src.matchAll(/id: "(\w+)", title: "[^"]+", route: "([^"]+)",[\s\S]*?files: \[([^\]]+)\]/g)];
  assert.equal(entries.length, 8);
  for (const [, id, route, files] of entries) {
    assert.ok(fs.existsSync(path.join(dir, 'app', route, 'page.tsx')), `${id}: app${route}/page.tsx`);
    for (const f of files.match(/"[^"]+"/g)!) assert.ok(fs.existsSync(path.join(dir, JSON.parse(f))), `${id}: ${f}`);
  }
});
