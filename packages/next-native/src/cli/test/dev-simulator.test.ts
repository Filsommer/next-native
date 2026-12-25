// `dev ios` without --sim: the app's own simulator, never another live session's (ios/sim-claims.ts,
//). A fake xcrun/simctl/open on PATH drives ensureSimulator end to end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-devsim-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.NN_HOME = path.join(tmp, 'home');

// fake simctl: devices in $FAKE/devices.json; `create` appends one, `boot` flips it to Booted; every call is logged
const fake = path.join(tmp, 'fake');
fs.mkdirSync(fake);
const devicesFile = path.join(fake, 'devices.json');
const callLog = path.join(fake, 'calls.log');
fs.writeFileSync(path.join(fake, 'simctl.mjs'), `
import fs from 'node:fs';
const [, , ...a] = process.argv;
if (a[0] === '--set') a.splice(0, 2);
fs.appendFileSync(${JSON.stringify(callLog)}, a.join(' ') + '\\n');
const devs = JSON.parse(fs.readFileSync(${JSON.stringify(devicesFile)}, 'utf8'));
const save = () => fs.writeFileSync(${JSON.stringify(devicesFile)}, JSON.stringify(devs));
const rt = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0';
if (a[0] === 'list' && a[1] === 'devices') console.log(JSON.stringify({ devices: { [rt]: devs } }));
else if (a[0] === 'list' && a[1] === 'runtimes') console.log(JSON.stringify({ runtimes: [{ identifier: rt, platform: 'iOS', isAvailable: true, version: '27.0' }] }));
else if (a[0] === 'create') { const udid = 'NEW-' + devs.length; devs.push({ udid, name: a[1], state: 'Shutdown', isAvailable: true, deviceTypeIdentifier: a[2] }); save(); console.log(udid); }
else if (a[0] === 'boot') { devs.find((d) => d.udid === a[1]).state = 'Booted'; save(); }
`);
const sh = (name: string, body: string) => fs.writeFileSync(path.join(fake, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const tools = path.join(fake, 'Xcode 27.app/Contents/Developer/usr/bin');
const hub = path.join(fake, 'Xcode 27.app/Contents/Applications/DeviceHub.app');
fs.mkdirSync(tools, { recursive: true });
fs.symlinkSync(path.join(fake, 'simctl'), path.join(tools, 'simctl'));
sh('xcrun', `[ "$1" = --find ] && { echo ${JSON.stringify(path.join(tools, 'simctl'))}; exit 0; }; exit 1`);
sh('simctl', `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(fake, 'simctl.mjs'))} "$@"`);
sh('open', `echo "open $*" >> ${JSON.stringify(callLog)}
if [ "$FAIL_OPEN" = 1 ]; then echo "no application" >&2; exit 1; fi`);
process.env.PATH = `${fake}:${process.env.PATH}`;

const { appSimName, chooseDevSim, claimLive, claimSim, otherClaim, readClaim, rememberedSim, rememberSim } = await import('../ios/sim-claims.ts');
const { ensureSimulator } = await import('../ios/simulators.ts');
const { log } = await import('../util/log.ts');
type Dev = { udid: string; name: string; state: string; isAvailable: boolean; runtime: string; deviceTypeIdentifier?: string };

const rt = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0';
const dev = (udid: string, name: string, state = 'Shutdown', runtime = rt): Dev =>
  ({ udid, name, state, isAvailable: true, runtime, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro' });
const free = () => undefined;
const held = (...udids: string[]) => (u: string) => (udids.includes(u) ? { pid: 4242, started: 0, app: '/other/app' } : undefined);

test('chooseDevSim: the remembered simulator, else the app-named one, else a new one; never a booted stranger', () => {
  const stranger = dev('S', 'wpib-iphone17pro', 'Booted');
  const mine = dev('M', appSimName('Shop'));
  const last = dev('L', 'iPhone 17 Pro');
  // remembered and free: used even when another simulator is booted
  assert.equal(chooseDevSim([stranger, mine, last], { remembered: 'L', appName: 'Shop', claimed: free }).device?.udid, 'L');
  // nothing remembered: the app-named one; none: create one (the booted stranger is never taken)
  assert.equal(chooseDevSim([stranger, mine], { appName: 'Shop', claimed: free }).device?.udid, 'M');
  assert.deepEqual(chooseDevSim([stranger], { appName: 'Shop', claimed: free }), { create: 'next-native · Shop', note: undefined });
  // another app's simulator is not this app's
  assert.equal(chooseDevSim([dev('O', appSimName('Inbox'))], { appName: 'Shop', claimed: free }).create, 'next-native · Shop');
  // not iOS / unavailable: skipped
  assert.equal(chooseDevSim([{ ...mine, runtime: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4' }, { ...dev('U', appSimName('Shop')), isAvailable: false }],
    { appName: 'Shop', claimed: free }).create, 'next-native · Shop 2'); // the names are taken, so ' 2'
});

test('chooseDevSim: a remembered simulator that is gone or claimed by another live session is passed over, with a note', () => {
  const last = dev('L', 'iPhone 17 Pro', 'Booted');
  const gone = chooseDevSim([], { remembered: 'L', appName: 'Shop', claimed: free });
  assert.equal(gone.create, 'next-native · Shop');
  assert.match(gone.note!, /last simulator \(L\) no longer exists/);
  const claimed = chooseDevSim([last, dev('M', appSimName('Shop'))], { remembered: 'L', appName: 'Shop', claimed: held('L') });
  assert.equal(claimed.device?.udid, 'M');
  assert.match(claimed.note!, /iPhone 17 Pro \(L\).*in use by another next-native dev session \(pid 4242, \/other\/app\)/);
  // the app-named ones claimed too (the same app in a second terminal): a new one, numbered; free numbered ones reused
  const both = [dev('M', appSimName('Shop')), dev('M2', `${appSimName('Shop')} 2`)];
  assert.equal(chooseDevSim(both, { appName: 'Shop', claimed: held('M', 'M2') }).create, 'next-native · Shop 3');
  assert.equal(chooseDevSim(both, { appName: 'Shop', claimed: held('M') }).device?.udid, 'M2');
  // a booted app-named one before a shut-down one
  assert.equal(chooseDevSim([dev('M', appSimName('Shop')), dev('M2', `${appSimName('Shop')} 2`, 'Booted')], { appName: 'Shop', claimed: free }).device?.udid, 'M2');
});

test('claims: live pid holds; a dead pid or a reused pid (other start time) does not; release only removes our own', async () => {
  const release = claimSim('C1', '/apps/shop');
  assert.equal(readClaim('C1')?.pid, process.pid);
  assert.equal(otherClaim('C1'), undefined); // our own claim is not another session's
  assert.ok(claimLive(readClaim('C1')!));

  const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
  const started = Date.now();
  await new Promise((r) => setTimeout(r, 200));
  try {
    assert.ok(claimLive({ pid: sleeper.pid!, started, app: '/apps/inbox' }), 'a running session holds its claim');
    assert.ok(!claimLive({ pid: sleeper.pid!, started: started - 3_600_000, app: '/apps/inbox' }), 'pid reused by a later process');
  } finally {
    sleeper.kill();
  }
  await new Promise((r) => sleeper.once('exit', r));
  assert.ok(!claimLive({ pid: sleeper.pid!, started, app: '/apps/inbox' }), 'dead pid');
  assert.ok(!claimLive({ pid: 1, started: Date.now(), app: '/x' }), "launchd's pid (EPERM) with a later start time");

  // another session took the simulator over (its claim replaced ours): our release leaves it
  fs.writeFileSync(path.join(process.env.NN_HOME!, 'sims', 'C1'), JSON.stringify({ pid: 1, started: 0, app: '/y' }));
  release();
  assert.equal(readClaim('C1')?.pid, 1);
  claimSim('C1', '/apps/shop')();
  assert.equal(readClaim('C1'), undefined);
});

test('remembered simulator per app (.next-native/simulator.json)', () => {
  const out = path.join(tmp, 'app-r', '.next-native');
  assert.equal(rememberedSim(out), undefined);
  rememberSim(out, dev('R', 'next-native · R') as never);
  assert.equal(rememberedSim(out), 'R');
});

test('ensureSimulator with app (dev ios): creates and claims its own, then reuses it; skips one another live session claimed', async () => {
  const stranger = dev('S', 'wpib-iphone17pro', 'Booted');
  fs.writeFileSync(devicesFile, JSON.stringify([stranger]));
  const shop = { name: 'Shop', dir: path.join(tmp, 'shop'), out: path.join(tmp, 'shop', '.next-native') };
  const first = await ensureSimulator({ app: shop });
  assert.equal(first.action, 'created');
  assert.equal(first.device.name, 'next-native · Shop');
  assert.equal(rememberedSim(shop.out), first.device.udid);
  assert.equal(readClaim(first.device.udid)?.app, shop.dir);
  const calls = () => fs.readFileSync(callLog, 'utf8');
  assert.doesNotMatch(calls(), /open -a/, 'do not take focus while the app builds');
  await first.show!();
  assert.match(calls(), new RegExp(`open -a Simulator --args -CurrentDeviceUDID ${first.device.udid}`));
  assert.doesNotMatch(calls(), /boot S|CurrentDeviceUDID S/, 'the booted stranger is left alone');
  first.release!();

  fs.writeFileSync(callLog, '');
  const again = await ensureSimulator({ app: shop });
  assert.equal(again.device.udid, first.device.udid);
  assert.equal(again.action, 'reused'); // booted by the first run, no create
  assert.doesNotMatch(calls(), /create/);
  await again.show!();
  assert.match(calls(), /CurrentDeviceUDID/, 'brought to the front even when already booted');
  again.release!();

  // a live session of another process holds Shop's simulator: a second one is made
  const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(path.join(process.env.NN_HOME!, 'sims', first.device.udid), JSON.stringify({ pid: holder.pid, started: Date.now(), app: '/elsewhere' }));
    const second = await ensureSimulator({ app: shop });
    assert.notEqual(second.device.udid, first.device.udid);
    assert.equal(second.device.name, 'next-native · Shop 2');
    second.release!();
  } finally {
    holder.kill();
  }
  // without app (preview, run, bench): unchanged, a booted simulator (the stranger too) and no claim
  fs.writeFileSync(devicesFile, JSON.stringify([stranger]));
  const plain = await ensureSimulator({ remember: false });
  assert.equal(plain.device.udid, 'S');
  assert.equal(plain.release, undefined);
  assert.equal(readClaim('S'), undefined);
});

test('Xcode 27 opens the selected device in the active Xcode, on first boot and reuse', async (t) => {
  fs.mkdirSync(hub, { recursive: true });
  const ios = dev('HUB', 'My phone');
  fs.writeFileSync(devicesFile, JSON.stringify([ios]));
  const app = { name: 'Demo', dir: tmp, out: path.join(tmp, 'hub') };
  const show = async (headless = false) => {
    fs.writeFileSync(callLog, '');
    const target = await ensureSimulator({ app, udid: ios.udid, headless });
    await target.show?.();
    target.release!();
    return fs.readFileSync(callLog, 'utf8').split('\n').filter((s) => s.startsWith('open '));
  };
  const expected = [`open -a ${hub} devices://device/open?id=HUB`];
  assert.deepEqual(await show(), expected);
  assert.deepEqual(await show(), expected);
  assert.deepEqual(await show(true), []);
  const warn = t.mock.method(log, 'warn', (_msg: string) => {});
  const step = t.mock.method(log, 'step', (_msg: string) => {});
  process.env.FAIL_OPEN = '1';
  try {
    assert.deepEqual(await show(), expected);
    assert.match(warn.mock.calls[0].arguments[0], /Device Hub.*My phone.*no application/);
    assert.ok(!step.mock.calls.some((c) => c.arguments[0].includes('My phone')));
  } finally { delete process.env.FAIL_OPEN; }
});
