import path from 'node:path';
import { output, run, type RunOptions } from '../util/exec.ts';
import { UserError } from '../util/log.ts';

export interface SimDevice {
  udid: string;
  name: string;
  state: 'Booted' | 'Shutdown' | string;
  isAvailable: boolean;
  runtime: string; // com.apple.CoreSimulator.SimRuntime.iOS-27-0
  deviceTypeIdentifier?: string;
  /** Why an unavailable device cannot run ("The iOS 14.3 simulator runtime is not supported on hosts after …"). */
  availabilityError?: string;
}

export interface SimRuntime {
  identifier: string; // com.apple.CoreSimulator.SimRuntime.iOS-27-0
  platform: string;
  isAvailable: boolean;
  version: string; // 27.0
  /** The device types the runtime can run: a runtime can be for one device only (iOS 27.1: the iPhone Duo). */
  supportedDeviceTypes?: { name: string; identifier: string }[];
}

/**
 * The newest available iOS runtime that supports the first of `deviceTypes` (names or identifiers, in preference
 * order) any runtime supports, and that device type. The newest runtime is not enough: iOS 27.1 runs only the iPhone
 * Duo, so "iPhone 17 Pro" needs iOS 27.0. A runtime that does not list its device types is taken to support all.
 */
export function pickRuntime(runtimes: SimRuntime[], deviceTypes: string[]): { runtime: SimRuntime; deviceType: string } {
  const ios = runtimes.filter((r) => r.platform === 'iOS' && r.isAvailable)
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  if (!ios.length) throw new Error('no iOS simulator runtime installed (Xcode ▸ Settings ▸ Components)');
  const supports = (r: SimRuntime, t: string) => !r.supportedDeviceTypes || r.supportedDeviceTypes.some((d) => d.name === t || d.identifier === t);
  for (const deviceType of deviceTypes) {
    const runtime = ios.find((r) => supports(r, deviceType));
    if (runtime) return { runtime, deviceType };
  }
  throw new Error(`no installed iOS simulator runtime supports ${deviceTypes.join(' or ')} (Xcode ▸ Settings ▸ Components)`);
}

let simctlBin: Promise<string> | undefined;

/** `xcrun` costs ~35 ms per call, so resolve the simctl binary once and call it directly. */
function bin(): Promise<string> {
  return (simctlBin ??= output('xcrun', ['--find', 'simctl']).catch(async () => {
    throw new UserError(await noXcodeMessage());
  }));
}

/** Stops with the fix when Xcode is missing: before `dev ios` / `build ios` start next dev or next build. */
export const requireXcode = (): Promise<string> => bin();

/** iOS builds need macOS (Xcode): the reason on any other host, else null. */
export function iosHostProblem(platform: string = process.platform): string | null {
  if (platform === 'darwin') return null;
  return `iOS builds need macOS with Xcode 26 or 27; this is ${platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform}: `
    + 'build and run Android here (next-native dev android, build android), iOS on a Mac';
}

/** Why xcrun finds no simctl: Xcode is missing or not selected (the Command Line Tools alone have none), with the fix. */
export async function noXcodeMessage(): Promise<string> {
  const host = iosHostProblem();
  if (host) return host;
  const dir = await output('xcode-select', ['-p']).catch(() => '');
  const clt = !dir || dir.includes('CommandLineTools');
  return `iOS builds need Xcode 26 or 27, and ${clt ? `the selected developer folder is ${dir ? `the Command Line Tools (${dir})` : 'missing'}` : `xcrun finds no simctl in ${dir}`}. `
    + 'Install Xcode from the App Store, open it once (it installs an iOS simulator), then: sudo xcode-select -s /Applications/Xcode.app (next-native doctor checks it)';
}

/** A failed `simctl boot`: simctl's own text, then the way out (a runtime problem: Xcode's Components; else reset the
 *  device or pick another). */
export function bootFailure(udid: string, stderr: string, set?: string): string {
  const simctl = `xcrun simctl${set ? ` --set "${set}"` : ''}`;
  const fix = /runtime/i.test(stderr)
    ? 'its iOS runtime is missing or not supported here: Xcode ▸ Settings ▸ Components installs a current one; then pass another simulator with --sim, or drop --sim'
    : `${simctl} erase ${udid} resets it (its apps and data go), or pass another with --sim <udid> (${simctl} list devices available)`;
  return `simulator ${udid} did not boot: simctl boot says:\n${stderr.trim()}\nFix: ${fix}`;
}

/** `--sim <udid>` names no usable simulator: a non-iOS one (a watch) says so; an unavailable one says why (simctl's
 *  availabilityError) and the fix. */
export function simNotFound(udid: string, all: SimDevice[], set?: string): string {
  const list = `xcrun simctl${set ? ` --set "${set}"` : ''} list devices available`;
  const d = all.find((x) => x.udid === udid);
  const os = d?.runtime.match(/SimRuntime\.(\w+)-([\d-]+)$/);
  const what = d && `${d.name}${os ? `, ${os[1]} ${os[2].replace(/-/g, '.')}` : ''}`;
  if (d && !/\.iOS-/.test(d.runtime)) {
    return `simulator ${udid} (${what}) is not an iOS simulator: next-native runs on iPhone and iPad simulators. `
      + `Pass one with --sim <udid> (${list} iOS) or drop --sim`;
  }
  if (d) {
    return `simulator ${udid} (${what}) is unavailable: ${d.availabilityError?.replace(/\.$/, '') ?? 'simctl lists it as unavailable'}. `
      + `Pass another with --sim <udid> (${list}) or drop --sim (Xcode ▸ Settings ▸ Components installs current runtimes)`;
  }
  return `simulator ${udid} not found${set ? ' in the headless set' : ''}: ${list} lists the ones --sim takes (or drop --sim)`;
}

/** simctl bound to a device set (the default set, or a private one for headless devices). */
export class Simctl {
  readonly set: string | undefined;

  constructor(set?: string) {
    this.set = set;
  }

  async run(args: string[], o: RunOptions = {}) {
    return run(await bin(), this.set ? ['--set', this.set, ...args] : args, o);
  }

  private async out(args: string[], o?: RunOptions) {
    return (await this.run(args, o)).stdout.trim();
  }

  async list(): Promise<SimDevice[]> {
    const json = JSON.parse(await this.out(['list', 'devices', '-j'])) as { devices: Record<string, Omit<SimDevice, 'runtime'>[]> };
    return Object.entries(json.devices).flatMap(([runtime, devices]) => devices.map((d) => ({ ...d, runtime })));
  }

  async device(udid: string): Promise<SimDevice | undefined> {
    return (await this.list()).find((d) => d.udid === udid);
  }

  async runtimes(): Promise<SimRuntime[]> {
    return (JSON.parse(await this.out(['list', 'runtimes', '-j'])) as { runtimes: SimRuntime[] }).runtimes;
  }

  /** The newest iOS runtime that can run one of `deviceTypes` (in preference order), with that device type. */
  async runtimeFor(deviceTypes: string[]): Promise<{ runtime: SimRuntime; deviceType: string }> {
    return pickRuntime(await this.runtimes(), deviceTypes);
  }

  create(name: string, deviceType: string, runtime: string): Promise<string> {
    return this.out(['create', name, deviceType, runtime]);
  }

  async boot(udid: string): Promise<void> {
    const r = await this.run(['boot', udid], { allowFail: true });
    // 149 / "current state: Booted" means it already was; anything else is a real failure.
    if (r.code !== 0 && !/current state: Booted/.test(r.stderr)) throw new UserError(bootFailure(udid, r.stderr, this.set));
  }

  async bootstatus(udid: string): Promise<void> {
    await this.run(['bootstatus', udid, '-b']);
  }

  async install(udid: string, app: string): Promise<void> {
    await this.run(['install', udid, app]);
  }

  /**
   * Launches (terminating a running instance). `env` reaches the app via SIMCTL_CHILD_*.
   * Returns the pid.
   */
  async launch(udid: string, bundleId: string, o: { env?: Record<string, string>; args?: string[] } = {}): Promise<number> {
    const env = { ...process.env };
    for (const [k, v] of Object.entries(o.env ?? {})) env[`SIMCTL_CHILD_${k}`] = v;
    const out = await this.out(['launch', '--terminate-running-process', udid, bundleId, ...(o.args ?? [])], { env });
    return Number(out.match(/:\s*(\d+)\s*$/)?.[1] ?? 0);
  }

  async terminate(udid: string, bundleId: string): Promise<void> {
    await this.run(['terminate', udid, bundleId], { allowFail: true });
  }

  /** simctl resolves relative paths against the CoreSimulator service's cwd, so always pass absolute. */
  async screenshot(udid: string, file: string): Promise<string> {
    const abs = path.resolve(file);
    await this.run(['io', udid, 'screenshot', abs]);
    return abs;
  }

  /** Path of the installed app bundle or data container, or null when not installed. */
  async container(udid: string, bundleId: string, kind: 'app' | 'data' = 'app'): Promise<string | null> {
    const r = await this.run(['get_app_container', udid, bundleId, kind], { allowFail: true });
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** NNNativeHash stamped into the installed shell's Info.plist (null: not installed / unstamped). */
  async installedHash(udid: string, bundleId: string): Promise<string | null> {
    const app = await this.container(udid, bundleId);
    return app ? readPlistKey(path.join(app, 'Info.plist'), 'NNNativeHash') : null;
  }
}

export async function readPlistKey(plist: string, key: string): Promise<string | null> {
  const r = await run('plutil', ['-extract', key, 'raw', '-o', '-', plist], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}
