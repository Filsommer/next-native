// review-2 #11-#13: a URL in CSS (the app's, a remote sheet's) never reads or writes
// a file outside its folder; a remote sheet / font is never fetched from this Mac's network; a client reference
// manifest is parsed, never run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { bundleStyles } from '../bundle.ts';
import { manifestsOf } from '../module-map.ts';
import { nextStaticFile } from '../next-output.ts';
import { fetchRemote, remoteCacheDir } from '../remote-css.ts';

const REPO = path.resolve(import.meta.dirname, '../../../../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-review2-paths-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(name: string, files: Record<string, string | Buffer>): string {
  const dir = path.join(tmp, name, 'app');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('#11 nextStaticFile: an encoded ../ in a /_next/ URL stays below .next', () => {
  const dir = project('static', {});
  assert.throws(() => nextStaticFile(dir, '/_next/static/media/..%2F..%2F..%2F..%2Fsecret.txt'), /outside/);
  assert.equal(nextStaticFile(dir, '/_next/static/media/a%20b.woff2'), path.join(dir, '.next', 'static', 'media', 'a b.woff2'));
});

test('#11 bundleStyles: a /_next/static/media font URL with encoded ../ does not embed a file from outside .next', async () => {
  const dir = project('read', { '.next/static/chunks/a.css': '@font-face{font-family:Leak;src:url(/_next/static/media/..%2F..%2F..%2Fsecret.woff2)}\n.t{font-family:Leak}', 'secret.woff2': 'SECRET-BYTES' });
  const outDir = path.join(dir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  await bundleStyles({ projectDir: dir, outDir, hrefs: ['/_next/static/chunks/a.css'], release: true, platform: 'ios' }).catch(() => null);
  const fonts = path.join(outDir, 'fonts');
  const leaked = fs.existsSync(fonts) && fs.readdirSync(fonts).some((f) => fs.readFileSync(path.join(fonts, f), 'utf8') === 'SECRET-BYTES');
  assert.equal(leaked, false, 'the project file outside .next was embedded as a font');
});

test('#11 bundleStyles: a public/ font URL with encoded ../ neither reads nor writes outside its folders', async () => {
  const dir = project('write', { '.next/static/chunks/a.css': '@font-face{font-family:Out;src:url(/fonts/..%2F..%2F..%2Fpwn.woff2)}\n.t{font-family:Out}' });
  fs.writeFileSync(path.join(dir, '..', 'pwn.woff2'), 'OUTSIDE'); // next to the project, not in public/
  const outDir = path.join(dir, 'out', 'a');
  fs.mkdirSync(outDir, { recursive: true });
  await bundleStyles({ projectDir: dir, outDir, hrefs: ['/_next/static/chunks/a.css'], release: true, platform: 'ios' }).catch(() => null);
  assert.equal(fs.existsSync(path.join(dir, 'pwn.woff2')), false, 'a font was written outside the bundle (fonts/../../../)');
});

test('#13 manifestsOf: a manifest in another shape is parsed, not run', () => {
  delete process.env.NN_REVIEW2_RAN;
  const src = 'globalThis.__RSC_MANIFEST=globalThis.__RSC_MANIFEST||{};globalThis.__RSC_MANIFEST["/page"]={"clientModules":{"a.js":{"id":1}},"entryCSSFiles":{"x":[]}};process.env.NN_REVIEW2_RAN="1";';
  const m = manifestsOf(Buffer.from(src));
  assert.equal(process.env.NN_REVIEW2_RAN, undefined, 'the manifest file ran');
  assert.deepEqual(m.map((x) => [x.route, Object.keys(x.clientModules), x.entryCSSFiles]), [['/page', ['a.js'], { x: [] }]]);
});

test('#12 fetchRemote: no loopback, private or link-local target (an IP or a DNS name), a size cap', async () => {
  delete process.env.NN_REMOTE_ALLOW_PRIVATE;
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (req.url === '/big') { res.writeHead(200); res.write(Buffer.alloc(1 << 20)); return setTimeout(() => res.end(Buffer.alloc(40 << 20)), 10); }
    res.end('.a{color:red}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const cache = path.join(tmp, 'cache');
  try {
    for (const url of [`http://127.0.0.1:${port}/a.css`, `http://localhost:${port}/b.css`, `http://[::ffff:127.0.0.1]:${port}/c.css`, 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/x.css', 'http://[fe80::1]/x.css']) {
      await assert.rejects(fetchRemote(url, cache), /private|loopback|not allowed/, url);
    }
    assert.equal(hits, 0, 'the Mac\'s own server was reached');
    process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; // (the tests' own servers)
    await assert.rejects(fetchRemote(`http://127.0.0.1:${port}/big`, cache), /too large|bytes/);
  } finally {
    delete process.env.NN_REMOTE_ALLOW_PRIVATE;
    server.close();
  }
});

test('#12 remoteCacheDir: no shared temp folder without node_modules', () => {
  const dir = path.join(tmp, 'no-modules');
  fs.mkdirSync(dir, { recursive: true });
  assert.ok(!remoteCacheDir(dir).startsWith(os.tmpdir()), remoteCacheDir(dir));
});
