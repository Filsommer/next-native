// vela-trial-gaps: what a real Turborepo + pnpm app (Vela's apps/mais-vela, 2026-11-21) hit in the CLI and in
// withNextNative, as shapes of that app (no Vela code):
// (3) the warm-up request and dev's style discovery (fetchRsc) sent Node fetch's `Accept-Language: *`; the app's locale
//     middleware (Negotiator + @formatjs/intl-localematcher's match, which canonicalizes each language) threw on it;
// (4) withNextNative added next-native in the workspace's node_modules as a Turbopack additional root, inside the
//     workspace root Turbopack uses: "Invalid Turbopack additional root … overlaps the project root";
// (6) doctor said nothing about pnpm 7 on the PATH in a pnpm@9.15.9 workspace.
// vela-trial-gaps-2 (7): every other request next-native makes to the app's server (dev's CSS chunks, the release
//     build's deployment manifest, the dev payload) goes through the same helper (compiler/next-config.ts appFetch).
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/vela-trial.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { declaredPackageManager, packageManagerCheck } from '../commands/doctor.ts';
import { fetchRsc } from '../next.ts';

const PKG = fileURLToPath(new URL('../../../', import.meta.url));
const REPO = path.resolve(PKG, '../..');
const require = createRequire(import.meta.url);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vela-cli-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('(3) fetchRsc sends a language list a locale matcher takes (MAIN: Node fetch\'s "*")', async () => {
  let header: string | undefined;
  const server = http.createServer((req, res) => { header = req.headers['accept-language']; res.end('0:{}\n'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await (await fetchRsc(`http://127.0.0.1:${(server.address() as { port: number }).port}`, '/')).text();
  } finally { server.close(); }
  assert.ok(header && header !== '*', `Accept-Language: ${header}`);
  // the app's middleware: Negotiator's languages, then match() → Intl.getCanonicalLocales (a RangeError for "*")
  const Negotiator = require(path.join(REPO, 'node_modules/negotiator')) as new (r: { headers: Record<string, string> }) => { languages(): string[] };
  const languages = new Negotiator({ headers: { 'accept-language': header! } }).languages();
  assert.doesNotThrow(() => Intl.getCanonicalLocales(languages), `${header} → ${languages}`);
  assert.match(header!, /^[a-z]{2,3}(-[A-Za-z0-9]+)*(,[a-z]{2,3};q=0\.9)?$/, 'CFNetwork\'s form: the first language and its base');
});

test('(4) withNextNative: next-native in a pnpm workspace\'s node_modules is inside Turbopack\'s root, no additional root', () => {
  // <root>/pnpm-workspace.yaml, <root>/apps/web (the app), <root>/node_modules/@next-native/core (installed: a copy), next
  const root = path.join(tmp, 'turbo');
  const app = path.join(root, 'apps/web');
  const nn = path.join(root, 'node_modules/@next-native/core');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(nn, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"turbo","private":true,"packageManager":"pnpm@9.15.9"}');
  fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"web","private":true}');
  fs.copyFileSync(path.join(PKG, 'src/next.cjs'), path.join(nn, 'src/next.cjs'));
  fs.copyFileSync(path.join(PKG, 'package.json'), path.join(nn, 'package.json'));
  fs.symlinkSync(path.join(REPO, 'node_modules/next'), path.join(root, 'node_modules/next'));
  const { linkedRoots } = require(path.join(nn, 'src/next.cjs')) as { linkedRoots: (dir: string, config?: object) => object | null };
  assert.equal(linkedRoots(app), null, 'MAIN: { nextNative: <root>/node_modules/@next-native/core } (overlaps the project root)');
  // the app's own turbopack.root (here: the app folder) leaves the package outside: an additional root again
  assert.deepEqual(linkedRoots(app, { turbopack: { root: app } }), { nextNative: { path: nn } });
  // and a linked checkout (the package outside the workspace) still gets one
  const { linkedRoots: fromRepo } = require(path.join(PKG, 'src/next.cjs')) as { linkedRoots: (dir: string, config?: object) => object | null };
  assert.deepEqual(fromRepo(app), { nextNative: { path: fs.realpathSync(PKG) } });
});

test('(6) doctor: the PATH\'s package manager against package.json "packageManager" (the workspace root\'s)', () => {
  const app = path.join(tmp, 'turbo/apps/web');
  const declared = declaredPackageManager(app);
  assert.deepEqual(declared && { name: declared.name, version: declared.version }, { name: 'pnpm', version: '9.15.9' });
  const pnpm7 = packageManagerCheck(declared, '7.26.1');
  assert.equal(pnpm7.status, 'warn');
  assert.match(pnpm7.detail, /pnpm@9\.15\.9 · the PATH's pnpm is 7\.26\.1/);
  assert.match(pnpm7.fix ?? '', /corepack enable/);
  assert.equal(packageManagerCheck(declared, '9.12.0').status, 'ok');
  assert.equal(packageManagerCheck(declared, null).status, 'warn');
  assert.equal(packageManagerCheck(null, null).status, 'info');
});

// Tailwind 3's dev chunk as next dev serves it for such a layout: the Google Fonts @import kept first, a package's CSS
// imported before `@tailwind base`, preflight, the root layout's utilities
const CHUNK = `@import "https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap";
/* [project]/node_modules/day-picker/style.css [app-client] (css) */
.rdp { --rdp-cell-size: 40px; }
/* [project]/apps/web/app/globals.css [app-client] (css) */
*, :before, :after { box-sizing: border-box; border: 0 solid #e5e7eb; }
body { margin: 0; line-height: inherit; }
.h-screen { height: 100vh; }
.min-h-full { min-height: 100%; }
.min-h-screen { min-height: 100vh; }
.flex-auto { flex: auto; }
.bg-cover { background-size: cover; }
.font-sans { font-family: Poppins, system-ui, sans-serif; }
`;

test('(5) dev styles behind a locale middleware: the Tailwind 3 table has the layout\'s classes and preflight (MAIN: UA only)', async () => {
  const { DevStyles } = await import('../dev/styles.ts');
  const { loadCompiler } = await import('../compiler.ts');
  const Negotiator = require(path.join(REPO, 'node_modules/negotiator')) as new (r: { headers: Record<string, string> }) => { languages(): string[] };
  const href = '/_next/static/chunks/%5Broot-of-the-server%5D__globals.css';
  const next = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/static/')) { res.setHeader('content-type', 'text/css'); return res.end(CHUNK); }
    try { // the app's middleware: match(new Negotiator(req).languages(), ["pt", "en"], "pt")
      Intl.getCanonicalLocales(new Negotiator({ headers: { 'accept-language': String(req.headers['accept-language'] ?? 'pt') } }).languages());
    } catch (e) { res.statusCode = 500; return res.end(`Internal Server Error: ${(e as Error).message}`); }
    res.end(`:HL["${href}","style"]\n0:{}\n`);
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  try {
    const styles = new DevStyles(`http://127.0.0.1:${(next.address() as { port: number }).port}`, await loadCompiler());
    const table = JSON.parse(await styles.json('/')) as { classes: Record<string, unknown>; tags: Record<string, unknown> };
    for (const c of ['h-screen', 'font-sans', 'min-h-full', 'min-h-screen', 'bg-cover', 'flex-auto']) assert.ok(table.classes[c], `.${c}`);
    assert.ok(JSON.stringify(table.tags.body ?? '').includes('margin'), `preflight's body rule: ${JSON.stringify(table.tags.body)}`);
  } finally { next.close(); }
});

// dev-first-build-wait fix: next dev's route requests (`untimed`: node:http, no 300 s timeout) behave as fetch did: a
// locale middleware's redirect followed with the same headers, the status and content type kept
test('fetchRsc untimed: a redirect followed with RSC and Accept-Language, the answer as fetch gives it', async () => {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.url} ${req.headers.rsc} ${req.headers['accept-language'] && req.headers['accept-language'] !== '*'}`);
    if (req.url!.startsWith('/?')) return void res.writeHead(307, { location: '/en?_rsc' }).end();
    res.writeHead(404, { 'content-type': 'text/x-component' }).end('0:{"b":"dev"}\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetchRsc(`http://127.0.0.1:${(server.address() as { port: number }).port}`, '/', { untimed: true });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('content-type'), 'text/x-component');
    assert.equal(await res.text(), '0:{"b":"dev"}\n');
  } finally { server.close(); }
  assert.deepEqual(seen, ['/?_rsc 1 true', '/en?_rsc 1 true']);
});

test('(7) every next-native request to the app\'s server sends that Accept-Language (MAIN: "*" for dev\'s CSS chunks and the server check\'s manifest)', async () => {
  const { DevStyles } = await import('../dev/styles.ts');
  const { loadCompiler } = await import('../compiler.ts');
  const { serverEnvWarning } = await import('../server-env.ts');
  const { fetchPayload } = await import('../../compiler/next-output.ts');
  const seen: string[] = [];
  // a locale middleware in front of every path (a matcher that does not leave out /_next/static): "*" is a 500
  const next = http.createServer((req, res) => {
    const lang = String(req.headers['accept-language']);
    seen.push(`${req.url!.replace(/\?.*/, '')} ${lang}`);
    if (lang === '*' || lang === 'undefined') { res.statusCode = 500; return res.end('Internal Server Error: Incorrect locale information provided'); }
    if (req.url!.startsWith('/_next/static/nn/')) { res.setHeader('content-type', 'application/json'); return res.end('{"publicEnv":{"NEXT_PUBLIC_A":"server"}}'); }
    if (req.url!.startsWith('/_next/static/')) { res.setHeader('content-type', 'text/css'); return res.end('.h-screen{height:100vh}'); }
    res.setHeader('x-nextjs-deployment-id', 'dpl1');
    res.end(':HL["/_next/static/chunks/app.css","style"]\n0:{"b":"dpl1"}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(next.address() as { port: number }).port}`;
  try {
    await fetchPayload(origin, '/');
    const table = JSON.parse(await new DevStyles(origin, await loadCompiler()).json('/')) as { classes: Record<string, unknown> };
    assert.ok(table.classes['h-screen'], 'the chunk\'s class');
    const warning = await serverEnvWarning({ projectDir: tmp, serverUrl: origin, initialRoute: '/', platform: 'ios', embedded: { NEXT_PUBLIC_A: 'here' } });
    assert.match(String(warning), /NEXT_PUBLIC_A/, 'the server check read the manifest');
  } finally { next.close(); }
  assert.ok(seen.some((l) => l.startsWith('/_next/static/chunks/app.css ')) && seen.some((l) => l.startsWith('/_next/static/nn/dpl1/ios.json ')), seen.join('\n'));
  assert.deepEqual(seen.filter((l) => / (\*|undefined)$/.test(l)), [], seen.join('\n'));
});
