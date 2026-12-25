import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { nextDevTimings, startNextDev, startNextStart } from '../next.ts';
import { loadProject } from '../project.ts';
import { isPortOpen } from '../util/net.ts';

// Keep dev server logs off the child process stream that carries node --test results.
// See companion.test.ts and.
const print = console.log;
console.log = console.error;
after(() => { console.log = print; });

// Mark each fixture as an app. With TMPDIR inside a workspace, loadProject can otherwise start a real parent app.
function fakeNext(app: string) {
  const bin = path.join(app, 'node_modules/next/dist/bin/next');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(path.join(app, 'next-native.config.json'), '{}');
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"app"}');
  fs.writeFileSync(path.join(app, 'node_modules/next/package.json'), '{"name":"next"}');
  assert.equal(loadProject(app).dir, path.resolve(app));
  return bin;
}

// A fake `next` package whose dev server records its pid, answers Flight requests and exits on /crash. It listens
// after the ms in `listen-delay`, if present (a file: next.ts passes the environment it had when it was imported). On
// /close it stops listening and stays alive, as next dev whose server process ended while the parent hangs.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-dev-'));
const bin = fakeNext(dir);
fs.writeFileSync(bin, `
const fs = require('fs'), http = require('http');
const port = Number(process.argv[process.argv.indexOf('-p') + 1]);
fs.appendFileSync(${JSON.stringify(path.join(dir, 'pids'))}, process.pid + ' ' + process.argv.slice(2).join(' ') + '\\n');
const delay = ${JSON.stringify(path.join(dir, 'listen-delay'))};
setTimeout(() => { const server = http.createServer((req, res) => {
  if (req.url === '/crash') { res.end(); process.exit(3); }
  if (req.url === '/close') { res.end(); server.close(); server.closeAllConnections(); setInterval(() => {}, 1000); return; }
  res.writeHead(200, { 'content-type': 'text/x-component' }).end('0:{}\\n');
}).listen(port); }, fs.existsSync(delay) ? Number(fs.readFileSync(delay, 'utf8')) : 0);
`);
const starts = () => fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').map((l) => l.split(' '));
const alive = (pid: string) => {
  try {
    return process.kill(Number(pid), 0);
  } catch {
    return false;
  }
};
const until = async (cond: () => boolean | Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; !(await cond()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
  assert.ok(await cond(), 'condition not reached');
};

after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a crashed next dev is restarted; stop() ends it for good', async () => {
  const port = 39000 + Math.floor(Math.random() * 1000);
  const lines: string[] = [];
  const server = await startNextDev(loadProject(dir), { port, hostname: '0.0.0.0', onLine: (l) => lines.push(l) });
  await server.firstRsc;
  assert.deepEqual(starts()[0].slice(1), ['dev', '-p', String(port), '-H', '0.0.0.0']);

  await fetch(`http://localhost:${port}/crash`);
  await until(() => starts().length === 2 && alive(starts()[1][0]));
  await until(() => isPortOpen(port));

  await server.stop();
  assert.equal(alive(starts()[1][0]), false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(starts().length, 2, 'not restarted after stop()');
});

// juno-gap-tooling (dev-session-under-load): next dev's server ended (an unhandled socket error on a loaded Mac) while
// its parent stayed: the session kept running with nothing on its port. MAIN: never restarted.
test('a next dev that runs with nothing on its port is started again', async () => {
  fs.rmSync(path.join(dir, 'pids'), { force: true });
  const grace = nextDevTimings.portGraceMs;
  nextDevTimings.portGraceMs = 1500;
  const port = 39000 + Math.floor(Math.random() * 1000);
  const lines: string[] = [];
  const server = await startNextDev(loadProject(dir), { port, onLine: (l) => lines.push(l) });
  try {
    await server.firstRsc;
    await fetch(`http://localhost:${port}/close`);
    await until(async () => !(await isPortOpen(port)));
    assert.ok(alive(starts()[0][0]), 'the first one still runs, port closed');
    await until(() => starts().length === 2 && alive(starts()[1][0]), 10_000);
    await until(() => isPortOpen(port), 5000);
    assert.equal(alive(starts()[0][0]), false, 'the hung one was killed');
    assert.ok(lines.some((l) => /nothing has listened on its port for 2 s/.test(l)), lines.join('\n'));
  } finally {
    nextDevTimings.portGraceMs = grace;
    await server.stop();
  }
});

// a loaded Mac: next dev took over a minute to listen and the session ended ("nothing listening on port … after 60000 ms")
test('a next dev slow to listen: the session says it waits, and goes on once it listens', async () => {
  fs.rmSync(path.join(dir, 'pids'), { force: true });
  fs.writeFileSync(path.join(dir, 'listen-delay'), '1500');
  const notice = nextDevTimings.listenNoticeMs;
  nextDevTimings.listenNoticeMs = 300;
  const lines: string[] = [];
  try {
    const server = await startNextDev(loadProject(dir), { port: 39000 + Math.floor(Math.random() * 1000), onLine: (l) => lines.push(l) });
    await server.firstRsc;
    assert.ok(lines.some((l) => /has not listened on :\d+ after 0 s \(a loaded Mac\?\): waiting while it runs, up to 10 min/.test(l)), lines.join('\n'));
    await server.stop();
  } finally {
    nextDevTimings.listenNoticeMs = notice;
    fs.rmSync(path.join(dir, 'listen-delay'), { force: true });
  }
});

test('aborting before next dev listens kills it', async () => {
  fs.rmSync(path.join(dir, 'pids'), { force: true });
  fs.writeFileSync(path.join(dir, 'listen-delay'), '60000'); // killed long before
  const abort = new AbortController();
  const started = startNextDev(loadProject(dir), { port: 39000 + Math.floor(Math.random() * 1000), signal: abort.signal });
  await until(() => fs.existsSync(path.join(dir, 'pids')));
  abort.abort();
  await assert.rejects(started, /exited before listening/);
  await until(() => !alive(starts()[0][0]));
});

test('next.config basePath: next dev and next start (preview) are warmed below it', async () => {
  // a fake `next` whose config has `basePath: '/docs'`, and whose server answers `/docs?_rsc` only (`/?_rsc` → 404)
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-basepath-'));
  try {
    const nextDir = path.join(app, 'node_modules/next');
    const nextBin = fakeNext(app);
    fs.mkdirSync(path.join(nextDir, 'dist/server'), { recursive: true });
    fs.writeFileSync(path.join(nextDir, 'constants.js'), 'exports.PHASE_DEVELOPMENT_SERVER = "dev"; exports.PHASE_PRODUCTION_BUILD = "build";');
    fs.writeFileSync(path.join(nextDir, 'dist/server/config.js'), 'exports.default = async () => ({ basePath: "/docs" });');
    fs.writeFileSync(nextBin, `
const http = require('http');
http.createServer((req, res) => res.writeHead(req.url === '/docs?_rsc' ? 200 : 404).end('0:{}\\n'))
  .listen(Number(process.argv[process.argv.indexOf('-p') + 1]));
`);
    const port = 40000 + Math.floor(Math.random() * 1000);
    const dev = await startNextDev(loadProject(app), { port });
    try {
      await dev.firstRsc; // rejects with "GET /?_rsc → 404" when warmed outside the basePath
    } finally {
      await dev.stop();
    }
    const start = await startNextStart(loadProject(app), { port: port + 1, onLine: () => {} }); // warmed /?_rsc: 404
    await start.stop();
    assert.equal(start.initialStatus, 200);
    // an initial route without a page (next-native.config.json "initialRoute": "/home"): the app's 404, not a failure
    fs.writeFileSync(path.join(app, 'next-native.config.json'), '{ "initialRoute": "/home" }');
    const missing = await startNextStart(loadProject(app), { port: port + 2, onLine: () => {} });
    await missing.stop();
    assert.equal(missing.initialStatus, 404);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// nda-host-leftovers: the app's own `next build` / `next dev` flags (package.json scripts) are passed on, or named with
// the reason they are not. MAIN ran plain `next build` / `next dev` (a webpack-only app's build failed under Turbopack)
test('the app\'s package.json next build / next dev flags: passed on, or a notice saying why not', async () => {
  const { appNextFlags } = await import('../next.ts');
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-flags-'));
  const scripts = (s: Record<string, string>) => fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'flags', scripts: s }));
  try {
    scripts({ build: 'prisma generate && next build --webpack --profile', dev: 'next dev --turbopack --experimental-https -p 4000' });
    assert.deepEqual(appNextFlags(app, 'build'), { flags: ['--webpack', '--profile'] });
    const dev = appNextFlags(app, 'dev');
    assert.deepEqual(dev.flags, ['--turbopack']);
    assert.match(dev.notice!, /--experimental-https not passed to next dev \(the native shells talk to next dev over http/);
    assert.match(dev.notice!, /-p 4000 not passed to next dev \(the dev session chooses the port/);
    scripts({ dev: 'next dev --webpack', build: 'next build --debug-build-paths app/page.tsx' });
    assert.match(appNextFlags(app, 'dev').notice!, /--webpack not passed to next dev \(the dev session runs next dev with Turbopack/);
    assert.deepEqual(appNextFlags(app, 'build').flags, []);
    assert.match(appNextFlags(app, 'build').notice!, /--debug-build-paths app\/page.tsx not passed to next build \(a partial build/);
    scripts({ build: 'node scripts/build.mjs' });
    assert.deepEqual(appNextFlags(app, 'build'), { flags: [] });
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
  // next dev itself gets them (the fake next records its arguments)
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', scripts: { dev: 'next dev --turbopack --webpack' } }));
  const lines: string[] = [];
  fs.rmSync(path.join(dir, 'listen-delay'), { force: true }); // (left by "aborting before next dev listens")
  let port = 39000 + Math.floor(Math.random() * 1000);
  while (await isPortOpen(port)) port++; // (a free one: the warm-up must reach this test's next dev)
  const server = await startNextDev(loadProject(dir), { port, onLine: (l) => lines.push(l) });
  try {
    await server.firstRsc;
    const args = starts().filter((l) => l.includes(String(port))).pop()!.slice(1);
    assert.deepEqual(args.slice(0, 4), ['dev', '--turbopack', '-p', String(port)]);
    assert.ok(lines.some((l) => /--webpack not passed to next dev/.test(l)), lines.join('\n'));
  } finally {
    await server.stop();
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}');
  }
});

test('a next dev that keeps crashing (a broken next.config) waits for a change to the app, then starts again', async () => {
  // its own app folder: the fake next's flag and log live beside it (a write inside it is a change)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-loop-'));
  const app = path.join(root, 'app');
  const broken = path.join(root, 'broken');
  const nextBin = fakeNext(app);
  fs.writeFileSync(nextBin, `
const fs = require('fs'), http = require('http');
fs.appendFileSync(${JSON.stringify(path.join(root, 'starts'))}, 'x');
if (fs.existsSync(${JSON.stringify(broken)})) {
  console.error(' ⨯ Failed to load next.config.ts, see more info here https://nextjs.org/docs/messages/next-config-error');
  console.error('Error: x Expression expected');
  console.error('');
  setTimeout(() => process.exit(1), 50);
} else http.createServer((req, res) => {
  if (req.url === '/crash') { res.end(); process.exit(1); }
  res.writeHead(200, { 'content-type': 'text/x-component' }).end('0:{}\\n');
}).listen(Number(process.argv[process.argv.indexOf('-p') + 1]));
`);
  const startCount = () => (fs.existsSync(path.join(root, 'starts')) ? fs.readFileSync(path.join(root, 'starts'), 'utf8').length : 0);
  const port = 39000 + Math.floor(Math.random() * 1000);
  const stopped: (string | null)[] = [];
  const server = await startNextDev(loadProject(app), { port, onStopped: (why) => stopped.push(why) });
  try {
    await server.firstRsc;
    fs.writeFileSync(broken, '');
    await fetch(`http://localhost:${port}/crash`).catch(() => {});
    await until(() => stopped.length === 1, 10_000);
    assert.equal(startCount(), 3, 'restarted twice, then waits');
    assert.match(stopped[0]!, /^next dev stopped \(it exited 3 times\): fix the error and save, the session starts it again\nFailed to load next\.config\.ts\nError: x Expression expected$/s);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(startCount(), 3, 'no restart without a change');

    fs.writeFileSync(path.join(app, 'next.config.ts'), 'export default { images: { remotePatterns: [ }'); // still broken
    await until(() => stopped.length === 2, 10_000);
    assert.equal(startCount(), 4, 'one start per change while it crashes');
    assert.match(stopped[1]!, /^next dev stopped \(it exited 4 times\)/);

    fs.rmSync(broken);
    fs.writeFileSync(path.join(app, 'next.config.ts'), 'export default {};'); // fixed
    await until(() => stopped.length === 3, 10_000);
    assert.equal(stopped[2], null, 'running again: the devices clear the error');
    assert.equal(startCount(), 5);
  } finally {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const status of [404, 500]) {
  test(`after a crash loop next dev answering ${status} (no page for the initialRoute / a page error) is running again; a fix in a subfolder restarts it`, async () => {
    // (error-dx-dev-on-device-skeptic: only a 200 cleared the devices' overlays; only top-level files restarted it)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-loop-'));
    const app = path.join(root, 'app');
    const broken = path.join(root, 'broken');
    const nextBin = fakeNext(app);
    fs.mkdirSync(path.join(app, 'config/deep'), { recursive: true });
    fs.writeFileSync(path.join(app, 'config/deep/images.ts'), 'export default [');
    fs.writeFileSync(nextBin, `
const fs = require('fs'), http = require('http');
fs.appendFileSync(${JSON.stringify(path.join(root, 'starts'))}, 'x');
if (fs.existsSync(${JSON.stringify(broken)})) {
  console.error(' ⨯ Failed to load next.config.ts');
  setTimeout(() => process.exit(1), 50);
} else http.createServer((req, res) => {
  if (req.url === '/crash') { res.end(); process.exit(1); }
  const status = fs.existsSync(${JSON.stringify(path.join(root, 'status'))}) ? Number(fs.readFileSync(${JSON.stringify(path.join(root, 'status'))}, 'utf8')) : 200;
  res.writeHead(status, { 'content-type': 'text/x-component' }).end('0:{}\\n');
}).listen(Number(process.argv[process.argv.indexOf('-p') + 1]));
`);
    const startCount = () => (fs.existsSync(path.join(root, 'starts')) ? fs.readFileSync(path.join(root, 'starts'), 'utf8').length : 0);
    let port = 39000 + Math.floor(Math.random() * 1000);
    while (await isPortOpen(port)) port++;
    const stopped: (string | null)[] = [];
    const server = await startNextDev(loadProject(app), { port, onStopped: (why) => stopped.push(why) });
    try {
      await server.firstRsc;
      fs.writeFileSync(broken, '');
      await fetch(`http://localhost:${port}/crash`).catch(() => {});
      await until(() => stopped.length === 1, 10_000);
      assert.equal(startCount(), 3);
      await new Promise((r) => setTimeout(r, 600)); // (mtimes after the wait began)
      fs.rmSync(broken);
      fs.writeFileSync(path.join(root, 'status'), String(status));
      fs.writeFileSync(path.join(app, 'config/deep/images.ts'), 'export default [];'); // fixed, two folders down
      await until(() => stopped.length === 2, 10_000);
      assert.equal(stopped[1], null, 'running again: the devices clear the error and reload');
      assert.equal(startCount(), 4);
    } finally {
      await server.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
