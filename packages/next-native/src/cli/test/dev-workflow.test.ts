// The dev workflow: target syntax, this app's next dev vs another one on the port, a
// next dev that stops, free companion ports, Android device choice and the emulator boot, monorepo apps, log filters,
// the restart of a session whose linked checkout changed.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { macOnly } from './host.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dev-workflow-'));
process.env.NN_HOME = path.join(tmp, 'home'); // devices.json (the last used AVD) is the test's own
const { parseDevArgs, isFrameworkJs, startupProgress, startupSpinner, waitForHello, watchFramework } = await import('../dev/session.ts');
const { DeviceHub } = await import('../dev/hub.ts');
const { log } = await import('../util/log.ts');
const { answersOnLan, freePort, iphoneHost, isPortOpen, lanAddress } = await import('../util/net.ts');
const { planNextDev, startNextDev } = await import('../next.ts');
const { devAppKey, loadProject } = await import('../project.ts');
const { matchesTarget } = await import('../dev/logs.ts');
const { pickTarget } = await import('../dev/agent-client.ts');
const { startCompanion } = await import('../dev/companion.ts');
const { pickDevice } = await import('../android/adb.ts');
const { readState, updateState } = await import('../ios/state.ts');

const children: ChildProcess[] = [];
after(() => {
  for (const c of children) try { process.kill(-c.pid!, 'SIGKILL'); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});
const until = async (cond: () => boolean | Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; !(await cond()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 25));
  assert.ok(await cond(), 'condition not reached');
};
const availablePort = () => freePort(41000 + Math.floor(Math.random() * 4000));

test('dev launch waits for the selected simulator even if the old app reconnects', async (t) => {
  const hub = new DeviceHub();
  const old = { id: 'ios-1', app: 'dev.example', device: 'Demo (Simulator)', connectedAt: 'old' };
  const other = { ...old, id: 'ios-2', device: 'Second (Simulator)' };
  const fresh = { ...old, connectedAt: 'new' };
  const live = [old];
  t.mock.method(hub, 'list', () => [...live]);
  const result = await waitForHello(hub, 1000, old.app, async () => {
    hub.emit('hello', old);
    live.push(other);
    setImmediate(() => {
      hub.emit('hello', other);
      hub.emit('hello', { ...fresh, app: 'wrong.app' });
      live[0] = fresh;
      hub.emit('hello', fresh);
    });
  }, 'Demo');
  assert.equal(result, fresh);
  assert.equal(hub.listenerCount('hello'), 0);

  live.length = 0;
  assert.equal(await waitForHello(hub, 100, old.app, async () => {
    live.push(fresh);
    hub.emit('hello', fresh);
  }, 'Demo'), fresh, 'a fast launch can connect before the launch command returns');
  assert.equal(await waitForHello(hub, 5, old.app, async () => {}, 'Demo'), null);
  await assert.rejects(waitForHello(hub, 5, old.app, async () => { throw new Error('device unavailable'); }), /device unavailable/);
  assert.equal(hub.listenerCount('hello'), 0);
});

test('one live startup line follows the active targets and clears after the last one', (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'status', (msg: string) => lines.push(msg));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const terminal = { isTTY: true, columns: 80 };
  const spinner = startupSpinner(terminal, {});
  assert.ok(spinner);
  const ios = startupProgress({ platform: 'ios' }, 'ios: ', spinner);
  assert.match(lines.at(-1)!, /0s .*Preparing the simulator/);
  const initial = lines.at(-1);
  t.mock.timers.tick(100);
  assert.notEqual(lines.at(-1), initial);
  ios.buildReady();
  assert.match(lines.at(-1)!, /Waiting for the simulator/);
  const android = startupProgress({ platform: 'android' }, 'android: ', spinner);
  t.mock.timers.tick(1900);
  assert.match(lines.at(-1)!, /2s .*android: Preparing/);
  android.stop();
  assert.match(lines.at(-1)!, /ios: .*simulator/);
  ios.deviceReady();
  ios.install();
  assert.match(lines.at(-1)!, /Installing/);
  ios.launch();
  ios.connecting();
  assert.match(lines.at(-1)!, /Waiting for the app to connect/);
  terminal.columns = 19;
  t.mock.timers.tick(100);
  assert.ok(lines.at(-1)!.replace(/\x1b\[\d+m/g, '').length < 19);
  ios.stop();
  assert.equal(lines.at(-1), '');
  const count = lines.length;
  ios.stop();
  android.buildReady();
  t.mock.timers.tick(20_000);
  assert.equal(lines.length, count);
});

test('startup uses basic characters on the Linux console and non-UTF-8 terminals', (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'status', (msg: string) => lines.push(msg.replace(/\x1b\[\d+m/g, '')));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  for (const env of [{ TERM: 'linux', LANG: 'en_US.UTF-8' }, { TERM: 'xterm', LC_ALL: 'C', LANG: 'en_US.UTF-8' }]) {
    const spinner = startupSpinner({ isTTY: true, columns: 32 }, env);
    const p = startupProgress({ platform: 'android' }, '', spinner);
    t.mock.timers.tick(100);
    assert.match(lines.at(-2)!, /^\| 0s  Android - Preparing[ -~]+\.$/);
    assert.match(lines.at(-1)!, /^\/ 0s  Android - Preparing[ -~]+\.$/);
    p.stop();
  }
});

test('startup animation stays out of pipes, CI and dumb terminals and cannot restart after shutdown', (t) => {
  assert.equal(startupSpinner({}, {}), undefined);
  assert.equal(startupSpinner({ isTTY: true }, { CI: 'true' }), undefined);
  assert.equal(startupSpinner({ isTTY: true }, { TERM: 'dumb' }), undefined);
  const lines: string[] = [];
  t.mock.method(log, 'status', (msg: string) => lines.push(msg));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const spinner = startupSpinner({ isTTY: true, columns: 40 }, {})!;
  const ios = startupProgress({ platform: 'ios', device: '' }, 'ios \x1b[31mphone\nname: ', spinner);
  assert.doesNotMatch(lines.at(-1)!, /\x1b\[31m|\n/);
  spinner.stop();
  ios.install();
  t.mock.timers.tick(200);
  assert.equal(lines.length, 2);
  assert.equal(lines.at(-1), '');
});

test('native startup reports the outstanding step while Xcode boots a simulator', (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const progress = startupProgress({ platform: 'ios' }, '');
  assert.match(lines.at(-1)!, /iOS .*Preparing the simulator/);
  t.mock.timers.tick(3100);
  progress.buildReady();
  assert.match(lines.at(-1)!, /Waiting for the simulator/);
  for (const seconds of [13, 23, 33]) {
    t.mock.timers.tick(10_000);
    assert.match(lines.at(-1)!, new RegExp(`Waiting for the simulator.*${seconds} s elapsed`));
  }
  progress.deviceReady();
  progress.install();
  t.mock.timers.tick(10_000);
  assert.match(lines.at(-1)!, /Installing.*43 s elapsed/);
  progress.launch();
  assert.match(lines.at(-1)!, /Launching/);
  progress.connecting();
  t.mock.timers.tick(10_000);
  assert.match(lines.at(-1)!, /connect.*53 s elapsed/);
  progress.stop();
  const done = lines.length;
  t.mock.timers.tick(30_000);
  assert.equal(lines.length, done);
});

test('a slow build and a failed device start have independent progress timers', (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const ios = startupProgress({ platform: 'ios', device: '' }, 'ios phone: ');
  const android = startupProgress({ platform: 'android' }, 'android: ');
  ios.stop();
  ios.buildReady();
  android.deviceReady('Pixel · emulator-5554');
  t.mock.timers.tick(10_000);
  assert.equal(lines.length, 4);
  assert.match(lines.at(-1)!, /android: Pixel · emulator-5554 ready.*Building.*10 s elapsed/);
  android.install(true);
  assert.match(lines.at(-1)!, /Approve the install on your phone/);
  assert.ok(lines.every((l) => !l.includes('simulator')));
  android.stop();
});

test('iPhone startup names the permission before the connection timeout', (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  const ios = startupProgress({ platform: 'ios', device: '' }, '');
  ios.connecting();
  ios.stop();
  assert.match(lines.at(-1)!, /Allow Local Network access/);
});

test('dev targets: platform words start targets, flags after them are theirs', () => {
  const t = (argv: string) => parseDevArgs(argv.split(' ').filter(Boolean)).targets;
  assert.deepEqual(t('ios'), [{ platform: 'ios' }]);
  assert.deepEqual(t('ios android'), [{ platform: 'ios' }, { platform: 'android' }]);
  // the phones: a bare --device before a platform word or at the end
  assert.deepEqual(t('ios --device android --device'), [{ platform: 'ios', device: '' }, { platform: 'android', device: '' }]);
  assert.deepEqual(t('ios --device 00008110-X android --device R5CT'), [{ platform: 'ios', device: '00008110-X' }, { platform: 'android', device: 'R5CT' }]);
  // backward compatible: --serial, --sim, flags before the platform word
  assert.deepEqual(t('android --serial emulator-5554'), [{ platform: 'android', device: 'emulator-5554' }]);
  assert.deepEqual(t('--sim ABC ios --slim'), [{ platform: 'ios', sim: 'ABC', slim: true }]);
  assert.deepEqual(t('ios --device --headless'), [{ platform: 'ios', device: '', headless: true }]);
  const all = parseDevArgs(['ios', '--port', '3005', 'android', '--route=/todos', '--companion-port', '4100', '--verbose']);
  assert.deepEqual([all.port, all.companionPort, all.verbose, all.targets[1].route], [3005, 4100, true, '/todos']);
  assert.throws(() => parseDevArgs([]), /expected a target/);
  assert.throws(() => parseDevArgs(['web']), /targets are ios and android/);
  assert.throws(() => parseDevArgs(['android', '--sim', 'X']), /iOS flags/);
  assert.throws(() => parseDevArgs(['ios', '--port']), /needs a value/);
  // the islands' engine: hermes or none (lean-audit removed QuickJS-ng: a typo or the old name is refused, not built)
  assert.deepEqual(t('android --engine none'), [{ platform: 'android', engine: 'none' }]);
  assert.throws(() => parseDevArgs(['android', '--engine', 'quickjs']), /--engine quickjs: hermes \(the default\) or none/);
});

// A fake `next`: records its pid and port, answers Flight; `appDir` gets the lock Next 16 writes.
function fakeApp(name: string): string {
  const dir = path.join(tmp, name);
  const bin = path.join(dir, 'node_modules/next/dist/bin/next');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `{"name":"${name}","dependencies":{"next":"*"}}`);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true }); // dev refuses a folder that is not a Next App Router app
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'node_modules/next/package.json'), '{"name":"next"}');
  fs.writeFileSync(bin, `
const fs = require('fs'), http = require('http'), path = require('path');
const requested = Number(process.argv[process.argv.indexOf('-p') + 1]);
const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/x-component', 'x-app': ${JSON.stringify(name)} }).end('0:{}\\n'));
server.listen(requested, () => {
  const { port } = server.address();
  fs.mkdirSync('.next/dev', { recursive: true });
  fs.writeFileSync('.next/dev/lock', JSON.stringify({ pid: process.pid, port, hostname: 'localhost', appUrl: 'http://localhost:' + port, startedAt: Date.now() }));
  fs.appendFileSync(path.join(process.cwd(), 'pids'), process.pid + ' ' + port + '\\n');
});
`);
  return dir;
}
const starts = (dir: string) => (fs.existsSync(path.join(dir, 'pids')) ? fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number)) : []);
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
/** next dev started by the developer in another terminal (not by the session). */
async function startOwnNext(dir: string) {
  // Wait for this child's lock and bound port. Another process can already answer a guessed port.
  const c = spawn(process.execPath, [path.join(dir, 'node_modules/next/dist/bin/next'), 'dev', '-p', '0'], { cwd: dir, stdio: 'ignore', detached: true });
  children.push(c);
  await until(() => starts(dir)[0]?.[0] === c.pid);
  const [pid, port] = starts(dir)[0];
  return { pid, port };
}

test("another app's next dev on the port is not used: the session's next dev starts on the next free port", async () => {
  const other = fakeApp('other-app');
  const app = fakeApp('this-app');
  const { port } = await startOwnNext(other);
  const next = await freePort(port + 1);
  const plan = await planNextDev(app, port);
  assert.equal(plan.reuse, null);
  assert.equal(plan.port, next);
  assert.match(plan.note!, /in use by another process/);
  const server = await startNextDev(loadProject(app), { port: plan.port, reuse: plan.reuse });
  const res = await fetch(`${server.origin}/?_rsc`, { headers: { RSC: '1' } });
  assert.equal(res.headers.get('x-app'), 'this-app');
  await server.stop();
});

test("this app's running next dev is used on its port; when it stops, the session starts its own there", async () => {
  const app = fakeApp('reused-app');
  const user = await startOwnNext(app);
  const { port } = user;
  const plan = await planNextDev(app, 3000); // the lock wins over --port
  assert.equal(plan.port, port);
  assert.equal(plan.reuse?.pid, user.pid);
  const lines: string[] = [];
  const server = await startNextDev(loadProject(app), { port: plan.port, reuse: plan.reuse, onLine: (l) => lines.push(l) });
  assert.equal(server.reused, true);
  process.kill(-user.pid, 'SIGTERM'); // the developer quits it
  await until(() => starts(app).length === 2 && alive(starts(app)[1][0]));
  assert.equal(starts(app)[1][1], port, 'on the same port');
  await until(() => isPortOpen(port));
  assert.ok(lines.some((l) => /stopped: starting next-native's own on :\d+/.test(l)), lines.join('\n'));
  const own = starts(app)[1][0];
  await server.stop();
  await until(() => !alive(own));
});

test('a dead lock is not used', async () => {
  const app = fakeApp('dead-lock-app');
  fs.mkdirSync(path.join(app, '.next/dev'), { recursive: true });
  fs.writeFileSync(path.join(app, '.next/dev/lock'), JSON.stringify({ pid: 999999, port: 3000 }));
  const port = await availablePort();
  assert.deepEqual(await planNextDev(app, port), { port, reuse: null });
});

test('the companion takes the next free port when its port is in use', async (t) => {
  const busy = http.createServer().listen(0, '127.0.0.1');
  t.after(() => { busy.close(); });
  await new Promise((r) => busy.once('listening', r)); // (its event, not an 8 s poll: merge-check-flakes)
  const { port } = busy.address() as { port: number };
  const next = await freePort(port + 1);
  const dir = fakeApp('companion-app');
  const stub = {
    convertStyles: () => ({ table: {}, warnings: [] }), cssHrefs: () => [], buildModuleMap: async () => ({}), buildRouting: () => ({ pages: [] }),
    readServerReferences: () => ({}), webIslandsCss: () => '', watchWebIslands: () => ({ close: async () => {} }),
    buildIslands: async () => ({ ok: true, bytes: 0, ms: 0, modules: [] }),
  };
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: 'http://localhost:1', compiler: stub as never, port, islandsFile: path.join(dir, 'i.js') });
  t.after(() => c.close());
  assert.equal(c.origin, `http://localhost:${next}`);
});

test('Android: --device picks a phone, a serial or a model; none online boots the last used emulator with its window', async () => {
  // a fake SDK: adb reads the online devices from a file, the emulator adds itself to it once "booted"
  const sdk = path.join(tmp, 'sdk');
  const devices = path.join(sdk, 'devices.txt');
  const script = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'); const a = process.argv.slice(2);\n${body}`, { mode: 0o755 });
  };
  script(path.join(sdk, 'platform-tools/adb'), `
if (a[0] === 'devices') { console.log('List of devices attached'); console.log(fs.existsSync(${JSON.stringify(devices)}) ? fs.readFileSync(${JSON.stringify(devices)}, 'utf8') : ''); }
else if (a.includes('sys.boot_completed')) console.log('1');
else if (a.at(-1)?.includes('dumpsys')) console.log('versionName=1.0+abcd1234');
else if (a.includes('emu')) console.log(a[1] === 'emulator-5560' ? 'Pixel_B' : 'Pixel_A'), console.log('OK');`);
  script(path.join(sdk, 'emulator/emulator'), `
if (a[0] === '-list-avds') console.log('INFO    | Storing crashdata\\nPixel_A\\nPixel_B');
else {
  fs.writeFileSync(${JSON.stringify(path.join(sdk, 'emulator-pid'))}, String(process.pid));
  fs.writeFileSync(${JSON.stringify(path.join(sdk, 'emulator-args'))}, a.join(' '));
  setTimeout(() => fs.appendFileSync(${JSON.stringify(devices)}, 'emulator-5560 device product:sdk model:Pixel_9 device:x\\n'), 300);
  setTimeout(() => {}, 1e9);
}`);
  const env = { ANDROID_HOME: process.env.ANDROID_HOME, ANDROID_SERIAL: process.env.ANDROID_SERIAL };
  process.env.ANDROID_HOME = sdk;
  delete process.env.ANDROID_SERIAL;
  try {
    // The setup steps for agents must never implicitly choose a phone, even when it is the only online target.
    const prompt = fs.readFileSync(new URL('../../../skill/next-native/references/setup.md', import.meta.url), 'utf8');
    const command = prompt.match(/npx next-native dev (android[^\n]*)/)![1];
    const [target] = parseDevArgs(command.split(' ')).targets;
    fs.writeFileSync(devices, 'R5CT123 device usb:1 model:Pixel_8_Pro\n');
    await assert.rejects(pickDevice(undefined, { boot: true }), /no Android emulator online.*dev android --device/);
    assert.equal((await pickDevice('', { boot: true })).serial, 'R5CT123');
    await assert.rejects(pickDevice(target.device, { boot: true }), /not online/);
    assert.match(prompt, /adb devices -l/);
    assert.match(target.device!, /^emulator-\d+$/);
    fs.appendFileSync(devices, target.device + ' device model:sdk_gphone64\n');
    assert.equal((await pickDevice(target.device)).serial, target.device);

    fs.writeFileSync(devices, 'emulator-5554 device product:sdk model:sdk_gphone64 device:emu\nR5CT123 device usb:1 product:p model:Pixel_8_Pro device:husky\nXYZ unauthorized usb:2\n');
    assert.equal((await pickDevice('')).serial, 'R5CT123'); // bare --device: the phone
    assert.equal((await pickDevice('R5CT123')).serial, 'R5CT123');
    assert.equal((await pickDevice('pixel 8')).serial, 'R5CT123'); // a model name
    assert.equal((await pickDevice('emulator-5554')).avd, 'Pixel_A');
    assert.equal(readState().lastAvd, 'Pixel_A', 'an emulator used is remembered');
    await assert.rejects(pickDevice(), /several Android devices online/); // run/bench/preview
    assert.equal((await pickDevice(undefined, { boot: true })).serial, 'emulator-5554');
    process.env.ANDROID_SERIAL = '';
    assert.equal((await pickDevice(undefined, { boot: true })).serial, 'emulator-5554');
    process.env.ANDROID_SERIAL = 'R5CT123';
    assert.equal((await pickDevice(undefined, { boot: true })).serial, 'R5CT123');
    delete process.env.ANDROID_SERIAL;
    fs.appendFileSync(devices, 'emulator-5560 device model:Pixel_9\n');
    await assert.rejects(pickDevice(undefined, { boot: true }), /several Android emulators.*5554.*5560.*--device/);
    assert.equal((await pickDevice('', { boot: true })).serial, 'R5CT123');
    process.env.ANDROID_SERIAL = 'emulator-5554';
    assert.equal((await pickDevice(undefined, { boot: true })).serial, 'emulator-5554');
    assert.equal((await pickDevice('emulator-5560', { boot: true })).serial, 'emulator-5560');
    assert.equal((await pickDevice('', { boot: true })).serial, 'R5CT123');
    delete process.env.ANDROID_SERIAL;
    await assert.rejects(pickDevice('nope'), /not online.*Allow USB debugging/);
    fs.writeFileSync(devices, 'emulator-5554 device product:sdk model:sdk_gphone64 device:emu\n');
    await assert.rejects(pickDevice(''), /no Android phone online/);

    fs.writeFileSync(devices, '');
    await assert.rejects(pickDevice(undefined), /no Android device online/); // run/bench never boot one
    updateState((s) => (s.lastAvd = 'Pixel_B'));
    const booted = await pickDevice(undefined, { boot: true });
    assert.equal(booted.serial, 'emulator-5560');
    assert.equal(fs.readFileSync(path.join(sdk, 'emulator-args'), 'utf8'), '-avd Pixel_B', 'the last used AVD, with its window');
    assert.equal(booted.label, 'Pixel 9 · emulator-5560 (Pixel_B)');
    const project = fakeApp('same-shell');
    assert.equal(await booted.install('unused.apk', 'dev.example.app', '1.0+abcd1234', project), false);
    const record = readState().shells?.['android:emulator-5560:dev.example.app'];
    assert.equal(record?.project, devAppKey(project), 'an unchanged shell also records its owner');
    assert.equal(record?.device, booted.label);
  } finally {
    for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    const pid = path.join(sdk, 'emulator-pid');
    if (fs.existsSync(pid)) process.kill(Number(fs.readFileSync(pid, 'utf8')), 'SIGTERM');
  }
});

test('monorepos: pnpm workspaces, the app by folder, package name or cwd, several apps need --app', () => {
  const root = path.join(tmp, 'mono');
  const app = (rel: string, name: string) => {
    fs.mkdirSync(path.join(root, rel, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, rel, 'package.json'), JSON.stringify({ name }));
    fs.writeFileSync(path.join(root, rel, 'next.config.ts'), 'export default {};');
    fs.writeFileSync(path.join(root, rel, 'next-native.config.json'), JSON.stringify({ name }));
  };
  fs.mkdirSync(path.join(root, 'packages/ui'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"mono","private":true}');
  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'   # the apps\n  - \"packages/*\"\nonlyBuiltDependencies: []\n");
  app('apps/web', '@mono/web');
  assert.equal(loadProject(root).dir, path.join(root, 'apps/web'), 'the one app from the root');
  app('apps/admin', '@mono/admin');
  assert.throws(() => loadProject(root), /several apps \(apps\/admin, apps\/web\): pass --app/);
  assert.equal(loadProject(path.join(root, 'apps/admin/src')).dir, path.join(root, 'apps/admin'), 'by cwd');
  assert.equal(loadProject(root, 'web').dir, path.join(root, 'apps/web'), 'by folder');
  assert.equal(loadProject(root, '@mono/admin').dir, path.join(root, 'apps/admin'), 'by package name');
  assert.equal(loadProject(root, 'apps/web').dir, path.join(root, 'apps/web'), 'by path');
  assert.throws(() => loadProject(root, 'mobile'), /no such app \(the workspace's apps: apps\/admin, apps\/web\)/);
});

test('logs: one target of the session by platform, web (next dev) or device name; agent commands by target', () => {
  const entries = [
    { source: 'device' as const, device: 'iPhone 17 Pro', platform: 'ios' as const },
    { source: 'device' as const, device: 'Pixel 9 Pro', platform: 'android' as const },
    { source: 'next' as const },
  ];
  const pick = (w?: string) => entries.filter((e) => matchesTarget(e, w)).map((e) => e.device ?? 'next');
  assert.deepEqual(pick(), ['iPhone 17 Pro', 'Pixel 9 Pro', 'next']);
  assert.deepEqual(pick('ios'), ['iPhone 17 Pro']);
  assert.deepEqual(pick('android'), ['Pixel 9 Pro']);
  assert.deepEqual(pick('web'), ['next']);
  assert.deepEqual(pick('pixel'), ['Pixel 9 Pro']);
  const session = { targets: [
    { platform: 'sim' as const, target: 'SIM-UDID', label: 'iPhone 17 Pro', companion: 'http://localhost:3101', bundleId: 'a', env: {} },
    { platform: 'android' as const, target: 'emulator-5554', label: 'Pixel 9 Pro · emulator-5554', name: 'Pixel 9 Pro', companion: 'http://localhost:3102', bundleId: 'a', env: {} },
  ] };
  assert.equal(pickTarget(session, 'android')?.companion, 'http://localhost:3102');
  assert.equal(pickTarget(session, 'ios')?.companion, 'http://localhost:3101');
  assert.equal(pickTarget(session, 'emulator-5554')?.platform, 'android');
  assert.equal(pickTarget(session, 'some-hub-id'), undefined);
});

test('two dev sessions of one app (`dev ios` in one terminal, `dev android` in another): dev.json keeps both; a stop removes its own (racketshop-trial)', async () => {
  const { writeSession, removeSession } = await import('../dev/session.ts');
  const { readSession } = await import('../dev/agent-client.ts');
  const app = path.join(tmp, 'two-sessions');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'two', dependencies: { next: '16.0.0' } }));
  const p = loadProject(app);
  // the other terminal's session: a live process that is not this one
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
  children.push(other);
  const ios = { platform: 'sim' as const, target: 'SIM-UDID', label: 'iPhone 17 Pro', companion: 'http://localhost:3101', bundleId: 'a', env: {} };
  const android = { platform: 'android' as const, target: 'emulator-5580', label: 'Pixel', companion: 'http://localhost:3102', bundleId: 'a', env: {} };
  fs.mkdirSync(p.out, { recursive: true });
  fs.writeFileSync(path.join(p.out, 'dev.json'), JSON.stringify({ pid: other.pid, startedAt: '', next: 'http://localhost:3000', ...ios, targets: [ios] }));
  writeSession(p, 'http://localhost:3000', [android]);
  assert.equal(pickTarget(readSession(p), 'android')?.companion, 'http://localhost:3102');
  assert.equal(pickTarget(readSession(p), 'ios')?.companion, 'http://localhost:3101', "the other terminal's simulator stays");
  removeSession(p);
  assert.equal(pickTarget(readSession(p), 'ios')?.companion, 'http://localhost:3101', 'stopping this session keeps the other');
  assert.equal(pickTarget(readSession(p), 'android'), undefined);
  // the other session ends without removing its record (killed): its targets are gone for agent commands
  writeSession(p, 'http://localhost:3000', [android]);
  process.kill(other.pid!, 'SIGKILL');
  await until(() => { try { process.kill(other.pid!, 0); return false; } catch { return true; } });
  assert.equal(pickTarget(readSession(p), 'ios'), undefined);
  removeSession(p);
  assert.ok(!fs.existsSync(path.join(p.out, 'dev.json')), 'the last session takes the file with it');
});

test("a linked checkout's CLI, compiler or runtime change restarts the session (the supervisor starts it again)", async () => {
  assert.ok(isFrameworkJs('src/compiler/dom.ts'));
  assert.ok(isFrameworkJs('src/runtime/prelude.js'));
  assert.ok(isFrameworkJs('src/cli/commands/dev.ts'));
  assert.ok(isFrameworkJs('src/next.cjs'));
  assert.ok(!isFrameworkJs('src/compiler/test/dom.test.ts'));
  assert.ok(!isFrameworkJs('ios/Runtime/NNBox.swift'), 'native: the native watch rebuilds the shell');
  assert.ok(!isFrameworkJs('README.md'));
  // the supervisor: a worker that asks for a restart once (exit 75), then ends
  const runs = path.join(tmp, 'runs');
  const worker = path.join(tmp, 'worker.mjs');
  fs.writeFileSync(worker, `import fs from 'fs'; fs.appendFileSync(${JSON.stringify(runs)}, (process.env.NN_DEV_SUPERVISED ?? '-') + '\\n'); process.exit(fs.readFileSync(${JSON.stringify(runs)}, 'utf8').split('\\n').length > 2 ? 0 : 75);`);
  const supervisor = path.join(tmp, 'supervisor.mjs');
  fs.writeFileSync(supervisor, `const { superviseDev } = await import(${JSON.stringify(fileURLToPath(new URL('../dev/session.ts', import.meta.url)))}); await superviseDev([${JSON.stringify(worker)}]);`);
  const env = { ...process.env };
  delete env.NN_DEV_SUPERVISED;
  const sup = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', supervisor], { stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 30_000 });
  let out = '';
  sup.stdout!.on('data', (d) => (out += d));
  const code = await new Promise((r) => sup.once('exit', r));
  assert.equal(code, 0);
  assert.deepEqual(fs.readFileSync(runs, 'utf8').trim().split('\n'), ['1', '1']);
  assert.match(out, /restarting next-native dev/);
});

test("a linked checkout's in-place edits restart the session while the session's other watchers open and close", async () => {
  // libuv runs every fs.watch of a process on one FSEvents stream and recreates it when a watcher opens or closes:
  // the events in flight are lost (an iOS session ignored `echo >> doctor.ts` for minutes; 0/8 appends seen with a
  // watcher opened and closed every 100 ms)
  const root = path.join(tmp, 'checkout');
  const file = path.join(root, 'src/cli/commands/doctor.ts');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.join(root, 'src/runtime'), { recursive: true });
  fs.writeFileSync(file, 'x\n');
  fs.writeFileSync(path.join(root, 'src/runtime/forms.js'), 'x\n');
  const other = path.join(tmp, 'app');
  fs.mkdirSync(other, { recursive: true });
  const churn = setInterval(() => fs.watch(other, { recursive: true }, () => {}).close(), 100);
  const batches: string[][] = [];
  const stop = watchFramework((files) => batches.push(files), root);
  try {
    await new Promise((r) => setTimeout(r, 1500));
    let seen = 0;
    for (let i = 0; i < 3; i++) {
      const before = batches.length;
      fs.appendFileSync(file, '//x\n');
      for (const t0 = Date.now(); batches.length === before && Date.now() - t0 < 5000;) await new Promise((r) => setTimeout(r, 50));
      if (batches.slice(before).some((b) => b.includes('src/cli/commands/doctor.ts'))) seen++;
    }
    assert.equal(seen, 3, 'every in-place append restarts the session');
    // a pull writes many files: one restart, after they stopped changing
    const before = batches.length;
    fs.appendFileSync(file, '//y\n');
    fs.writeFileSync(path.join(root, 'src/runtime/forms.js'), 'y\n');
    for (const t0 = Date.now(); batches.length === before && Date.now() - t0 < 5000;) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(batches.slice(before).map((b) => b.sort()), [['src/cli/commands/doctor.ts', 'src/runtime/forms.js']]);
  } finally {
    clearInterval(churn);
    stop();
  }
});

test('iPhone host: let the phone resolve this Mac on its link when Ethernet and Wi-Fi are both up', (t) => {
  const ipv4 = (address: string): os.NetworkInterfaceInfo => ({
    address, family: 'IPv4', netmask: '255.255.255.0', internal: false, cidr: address + '/24', mac: '',
  });
  const nics: ReturnType<typeof os.networkInterfaces> = {
    en0: [ipv4('192.168.0.117')], en1: [ipv4('169.254.1.1')], utun0: [ipv4('10.0.0.1')],
  };
  t.mock.method(os, 'networkInterfaces', () => nics);
  const local = () => 'mini.local';
  assert.equal(iphoneHost(true, undefined, local), '192.168.0.117');
  nics.en1!.push(ipv4('192.168.1.64'));
  assert.equal(iphoneHost(true, undefined, local), 'mini.local');
  assert.equal(iphoneHost(true, undefined, () => null), '192.168.0.117');
  assert.equal(iphoneHost(false), undefined);
});

test('iPhone host: --host selects the Mac in a mixed dev session', () => {
  const args = parseDevArgs(['ios', '--device', 'android', '--device', '--host', '192.168.1.64']);
  assert.equal(args.host, '192.168.1.64');
  assert.equal(iphoneHost(true, args.host), '192.168.1.64');
  assert.equal(parseDevArgs(['ios', '--device', '--host=mini.local']).host, 'mini.local');
  assert.throws(() => parseDevArgs(['ios', '--device', '--host']), /needs a value/);
  assert.throws(() => iphoneHost(false, 'mini.local'), /--device/);
  for (const bad of ['', 'http://mac', 'mac:1234', 'a,b', 'user@mac', '*.local', 'mac/path']) {
    assert.throws(() => iphoneHost(true, bad), /--host/);
  }
});

test("an iPhone session asks the reused next dev's socket, not its lock, whether the LAN reaches it", async (t) => {
  // a plain `next dev` (no -H) writes "hostname":"localhost" in .next/dev/lock but listens on all interfaces: the
  // lock said the iPhone could not reach it while GET http://<LAN>:port/ answered 200
  if (!lanAddress()) return t.skip('no LAN address');
  const listen = (host?: string) => new Promise<http.Server>((r) => { const s = http.createServer((_q, a) => a.end('ok')); s.listen(0, host, () => r(s)); });
  const all = await listen();
  const loopback = await listen('127.0.0.1');
  try {
    assert.equal(await answersOnLan((all.address() as { port: number }).port), true, 'all interfaces (next dev without -H): no warning');
    assert.equal(await answersOnLan((loopback.address() as { port: number }).port), false, '-H 127.0.0.1: the warning');
  } finally {
    all.close();
    loopback.close();
  }
});

// install-dx-leftovers F11: Ctrl-C (SIGINT to the terminal's foreground group: the CLI, not next dev, which runs in its
// own group) ends a session with exit code 0, as `next dev` does, and stops the next dev it started. A bogus simulator
// id: no device is touched; the signal lands while the session starts.
test('Ctrl-C: dev exits 0 and stops its next dev', { skip: macOnly }, async () => {
  const app = fakeApp('ctrl-c-app');
  const port = await availablePort();
  const bin = path.resolve(import.meta.dirname, '../../../bin/next-native.mjs');
  const cli = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', bin, 'dev', 'ios', '--sim', '00000000-0000-4000-8000-000000000000',
    '--port', String(port), '--companion-port', String(port + 7)], { cwd: app, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NN_DEV_RESTART: '0' } });
  children.push(cli);
  let out = '';
  cli.stdout!.on('data', (d) => (out += d));
  cli.stderr!.on('data', (d) => (out += d));
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => cli.once('exit', (c, s) => resolve([c, s])));
  await until(() => starts(app).length === 1 && isPortOpen(port), 20_000);
  const next = starts(app)[0][0];
  process.kill(-cli.pid!, 'SIGINT');
  const [code, signal] = await exited;
  assert.deepEqual([code, signal], [0, null], out);
  assert.match(out, /stopping/);
  await until(() => !alive(next));
});
