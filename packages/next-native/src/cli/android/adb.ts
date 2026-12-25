// adb for the CLI's Android targets: devices, install, launch. An online device is
// used; `dev android` boots an emulator when none is (pickDevice). With NN_ADB_LOCK_DIR set (a machine shared by several agents), installs and
// measurements hold that directory as an atomic mkdir lock with an owner file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findSdk, findToolchain, tool } from '../../../android/scripts/toolchain.mjs';
import { readState, recordShell, updateState } from '../ios/state.ts';
import { packageStamp, stampId } from '../version.ts';
import { output, run } from '../util/exec.ts';
import { log, UserError } from '../util/log.ts';

export interface AndroidDevice { serial: string; state: string; emulator: boolean; model?: string; avd?: string }

export function adbPath(): string {
  const sdk = findSdk();
  const adb = sdk && tool(path.join(sdk, 'platform-tools/adb'));
  if (!adb || !fs.existsSync(adb)) throw new UserError('adb not found: install the Android SDK platform-tools (ANDROID_HOME)');
  return adb;
}

/** The host of `ADB_SERVER_SOCKET=tcp:<host>:<port>` when it is another machine (null: unset or this machine). That
 *  server runs `adb reverse`, so the device reaches the dev ports on that machine, not on this one. */
export function remoteAdbServer(env: NodeJS.ProcessEnv = process.env): string | null {
  const host = /^tcp:(.+):\d+$/.exec(env.ADB_SERVER_SOCKET ?? '')?.[1].replace(/^\[(.*)\]$/, '$1');
  return host && !/^(localhost|127(\.\d+){3}|::1)$/i.test(host) ? host : null;
}

export async function listDevices(): Promise<AndroidDevice[]> {
  const out = await output(adbPath(), ['devices', '-l']);
  return out.split('\n').slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [serial, state, ...rest] = l.split(/\s+/);
    const model = rest.find((r) => r.startsWith('model:'))?.slice(6);
    return { serial, state, emulator: serial.startsWith('emulator-'), model };
  });
}

const listed = (ds: AndroidDevice[]) => ds.map((d) => `${d.serial}${d.model ? ` (${d.model})` : ''}`).join(', ') || 'none';

/**
 * The Android device a command runs on. `query`: `--device [serial|name]` (`--serial` too): '' = the one online
 * physical device (a phone over USB or Wi-Fi debugging), else a serial or a model name (`Pixel_9`, `pixel 9`, a
 * substring). Without it: ANDROID_SERIAL, else the one online device for run/bench/preview.
 * Dev (boot) defaults to the one online emulator, never an implicit phone. With no devices online it boots
 * the last used emulator (else the first AVD).
 */
export async function pickDevice(query?: string, o: { boot?: boolean } = {}): Promise<Adb> {
  const connect = await selectDevice(query, o);
  return connect();
}

/** Resolve ambiguity before starting a native build. Connecting (including an AVD boot) can overlap the build. */
export async function selectDevice(query?: string, o: { boot?: boolean } = {}): Promise<() => Promise<Adb>> {
  const want = query ?? (process.env.ANDROID_SERIAL || undefined);
  const all = await listDevices();
  const online = all.filter((d) => d.state === 'device');
  const unauthorized = all.filter((d) => d.state === 'unauthorized');
  const authorize = unauthorized.length ? `; ${listed(unauthorized)} waits for "Allow USB debugging" on the phone (authorize this Mac)` : '';
  if (want === '') { // bare --device: the phone
    const phones = online.filter((d) => !d.emulator);
    if (phones.length === 1) return () => Adb.remember(phones[0]);
    if (!phones.length) throw new UserError(`no Android phone online (adb devices: ${listed(online)}${authorize}): connect it with USB debugging on and allow debugging on the phone`);
    throw new UserError(`several Android phones online (${listed(phones)}): pass --device <serial|name>`);
  }
  if (want) {
    const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, ' ');
    const found = online.find((d) => d.serial === want) ?? online.filter((d) => d.model && norm(d.model).includes(norm(want)));
    if (!Array.isArray(found)) return () => Adb.remember(found);
    if (found.length === 1) return () => Adb.remember(found[0]);
    if (found.length > 1) throw new UserError(`several Android devices match "${want}" (${listed(found)}): pass a serial`);
    throw new UserError(`Android device ${want} is not online (adb devices: ${listed(online)}${authorize})`);
  }
  if (o.boot && online.length) {
    const emulators = online.filter((d) => d.emulator);
    if (emulators.length === 1) return () => Adb.remember(emulators[0]);
    if (emulators.length > 1) throw new UserError(`several Android emulators online (${listed(emulators)}): choose one with --device <serial>`);
    throw new UserError('no Android emulator online: start one in Android Studio → Device Manager, or run npx next-native dev android --device for a phone');
  }
  if (online.length === 1) return () => Adb.remember(online[0]);
  if (online.length > 1) throw new UserError(`several Android devices online (${listed(online)}): pass --device <serial|name> (bare --device: the phone)`);
  if (unauthorized.length) throw new UserError(`no Android device online${authorize}`);
  if (!o.boot) throw new UserError('no Android device online: start an emulator or connect a phone (adb devices), then rerun');
  return async () => Adb.remember(await bootEmulator());
}

/** The emulator binary of the SDK, or null. */
function emulatorPath(): string | null {
  const sdk = findToolchain().sdk as string | null;
  const bin = sdk && tool(path.join(sdk, 'emulator', 'emulator'));
  return bin && fs.existsSync(bin) ? bin : null;
}

/** Boots the last used AVD (else the first one) with its window and waits until Android has booted. */
async function bootEmulator(timeoutMs = Number(process.env.NN_EMULATOR_BOOT_TIMEOUT ?? 240_000)): Promise<AndroidDevice> {
  const bin = emulatorPath();
  if (!bin) throw new UserError('no Android device online and no emulator in the Android SDK (install it in Android Studio → SDK Manager), or connect a phone');
  const avds = (await output(bin, ['-list-avds'])).split('\n').map((l) => l.trim()).filter((l) => l && !/^(INFO|WARNING|ERROR)\b/.test(l));
  const last = readState().lastAvd;
  const avd = last && avds.includes(last) ? last : avds[0];
  if (!avd) throw new UserError('no Android device online and no emulator to boot: create one in Android Studio → Device Manager, or connect a phone');
  log.step(`no Android device online: booting the emulator ${avd} (${avd === last ? 'the last one used' : 'the first AVD'}; it keeps running after dev stops)`);
  const before = new Set((await listDevices()).map((d) => d.serial));
  const extra = process.env.NN_EMULATOR_ARGS?.split(' ').filter(Boolean) ?? [];
  const child = spawn(bin, ['-avd', avd, ...extra], { detached: true, stdio: 'ignore' });
  let exited: number | null = null;
  child.once('exit', (code) => (exited = code ?? 1));
  child.unref();
  for (const end = Date.now() + timeoutMs; Date.now() < end; await delay(1000)) {
    if (exited !== null) throw new UserError(`the emulator ${avd} exited (${exited}) while booting: start it from Android Studio to see why`);
    const d = (await listDevices()).find((x) => x.emulator && !before.has(x.serial) && x.state === 'device');
    if (d && (await output(adbPath(), ['-s', d.serial, 'shell', 'getprop', 'sys.boot_completed']).catch(() => '')).trim() === '1') {
      return { ...d, avd };
    }
  }
  throw new UserError(`the emulator ${avd} did not boot within ${timeoutMs / 1000} s`);
}

export class Adb {
  readonly serial: string;
  readonly model?: string;
  /** The emulator's AVD (null: a phone). */
  avd?: string | null;
  constructor(serial: string, model?: string) {
    this.serial = serial;
    this.model = model;
  }
  get label() { return `${this.model ? `${this.model.replace(/_/g, ' ')} · ` : ''}${this.serial}${this.avd ? ` (${this.avd})` : ''}`; }
  /** A short name for log tags. */
  get name() { return this.model?.replace(/_/g, ' ') ?? this.serial; }

  /** The device as an Adb; an emulator's AVD is remembered as the one `dev android` boots when none is online. */
  static async remember(d: AndroidDevice): Promise<Adb> {
    const adb = new Adb(d.serial, d.model);
    if (!d.emulator) return adb;
    adb.avd = d.avd ?? ((await output(adbPath(), ['-s', d.serial, 'emu', 'avd', 'name']).catch(() => '')).split('\n')[0].trim() || null);
    if (adb.avd && readState().lastAvd !== adb.avd) updateState((s) => (s.lastAvd = adb.avd!));
    return adb;
  }

  run(args: string[]) { return run(adbPath(), ['-s', this.serial, ...args]); }
  /** Runs `argv` on the device. adb joins `adb shell`'s arguments into one line for the device's `sh -c`, so each is
   *  single-quoted: a route's `&` or `;` stays in its argument (review-2 #2). */
  async exec(argv: string[]): Promise<string> { return (await this.run(['shell', argv.map(shellQuote).join(' ')])).stdout.trim(); }

  /** versionName of the installed package, or null ("1.0+<hash8>" for next-native shells). */
  async installedVersion(pkg: string): Promise<string | null> {
    const out = await this.exec(['dumpsys', 'package', packageName(pkg)]);
    return /versionName=(\S+)/.exec(out)?.[1] ?? null;
  }

  /**
   * Installs `apk` unless the installed versionName already carries `versionName`; returns whether it installed. A
   * release build's `<name>.dm` beside it (the baseline profile, build-direct.mjs) goes along, as Play installs one:
   * ART compiles the profiled code at install (API 31+; 35+ also take the APK's embedded copy without it).
   */
  async install(apk: string, pkg: string, versionName: string | undefined, projectDir: string): Promise<boolean> {
    const record = () => recordShell('android', this.serial, this.label, pkg, stampId(packageStamp()), projectDir); // doctor's
    if (versionName && (await this.installedVersion(pkg)) === versionName) {
      record();
      return false;
    }
    const dm = apk.replace(/\.apk$/, '.dm');
    const args = fs.existsSync(dm) && (await this.sdk()) >= 31 ? ['install-multiple', '-r', apk, dm] : ['install', '-r', apk];
    await withDeviceLock(`install ${path.basename(apk)}`, () => this.run(args));
    record();
    return true;
  }

  private sdkLevel: number | null = null;
  /** ro.build.version.sdk (0 when unreadable). */
  async sdk(): Promise<number> {
    return (this.sdkLevel ??= Number(await this.exec(['getprop', 'ro.build.version.sdk'])) || 0);
  }

  /** `am start -S`: stops the app first, then starts the activity; extras as `-e k v` / `--ez k true`. `wait: false`
   *  returns once the intent is sent instead of when the launch completes (`-W`), `stop: false` skips the force-stop
   *  (`dev android`'s relaunch right after `install -r`, which killed the app already; it waits for the shell's hello). */
  async launch(pkg: string, activity: string, extras: string[] = [], wait = true, stop = true): Promise<string> {
    if (!/^\.?[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(activity)) throw new UserError(`${JSON.stringify(activity)} is not a valid activity name`);
    return this.exec(['am', 'start', ...(stop ? ['-S'] : []), ...(wait ? ['-W'] : []), '-n', `${packageName(pkg)}/${activity}`, ...extras]);
  }

  async reverse(port: number, to = port) { await this.run(['reverse', `tcp:${port}`, `tcp:${to}`]); }
  /** The Mac's `local` port to the device's `remote` one (the islands debugger). */
  async forward(local: number, remote: number) { await this.run(['forward', `tcp:${local}`, `tcp:${remote}`]); }
  async unforward(local: number) { await this.run(['forward', '--remove', `tcp:${local}`]).catch(() => {}); }
  /** The Mac's port already forwarded to the device's `remote` one (an earlier session's), or null. */
  async forwarded(remote: number): Promise<number | null> {
    const out = await output(adbPath(), ['forward', '--list']).catch(() => '');
    const line = out.split('\n').map((l) => l.trim().split(/\s+/)).find(([s, , r]) => s === this.serial && r === `tcp:${remote}`);
    return line ? Number(line[1].slice(4)) || null : null;
  }
}

/** One word of a device shell command line, single-quoted. */
export const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** `pkg` when it is an Android package name (applicationId: dot-separated Java identifiers), else a UserError. */
export function packageName(pkg: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) throw new UserError(`${JSON.stringify(pkg)} is not a valid Android package name (android.applicationId: letters, digits and _ in dot-separated parts, such as com.example.app)`);
  return pkg;
}

/** Runs `fn` while holding NN_ADB_LOCK_DIR (no-op without it). */
export async function withDeviceLock<T>(what: string, fn: () => Promise<T>): Promise<T> {
  const dir = process.env.NN_ADB_LOCK_DIR;
  if (!dir) return fn();
  for (let warned = false; ;) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (!warned) log.step(`waiting for the device lock ${dir} (${readOwner(dir)})`);
      warned = true;
      await delay(5000);
    }
  }
  fs.writeFileSync(path.join(dir, 'owner'), `next-native pid ${process.pid} ${new Date().toISOString()} ${what}\n`);
  try {
    return await fn();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readOwner(dir: string): string {
  try { return fs.readFileSync(path.join(dir, 'owner'), 'utf8').trim(); } catch { return 'no owner file'; }
}
