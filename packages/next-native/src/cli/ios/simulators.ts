import fs from 'node:fs';
import path from 'node:path';
import { plainText } from '../dev/logs.ts';
import { run } from '../util/exec.ts';
import { log, UserError } from '../util/log.ts';
import { requireXcode, Simctl, simNotFound, type SimDevice } from './simctl.ts';
import { isSlim, simslimAvailable, slim, slimProfile } from './simslim.ts';
import { chooseDevSim, claimSim, otherClaim, rememberedSim, rememberSim } from './sim-claims.ts';
import { headlessSet, readState, updateState } from './state.ts';

export interface SimOptions {
  /** Explicit device (`--sim <udid>`). */
  udid?: string;
  /** Use a CLI-owned device in the private set `~/.next-native/devices`. */
  headless?: boolean;
  /** Apply `simslim on` with simslim.ts's profile (CLI-owned devices only). */
  slim?: boolean;
  /** Record the device as last used (default true). */
  remember?: boolean;
  /** `dev ios`: the app's own simulator (sim-claims.ts), claimed for this session and brought to the front. */
  app?: { name: string; dir: string; out: string };
}

export interface SimTarget {
  simctl: Simctl;
  device: SimDevice;
  /** What it took to get a booted device. */
  action: 'reused' | 'booted' | 'created';
  slim: boolean;
  /** Releases the session's claim (`app` given). */
  release?: () => void;
  /** In dev, bring this device to the front once the app has launched. */
  show?: () => Promise<void>;
}

const ownedName = 'next-native iPhone';

/**
 * Finds or prepares a booted simulator (devloop.md §2.6): reuse a booted device (prefer the last
 * used one) → boot the last-used / CLI-owned one → create a CLI-owned device as a last resort.
 * With `app` (dev ios): the app's own simulator instead (sim-claims.ts chooseDevSim), never another live session's.
 * Never shuts anything down.
 */
export async function ensureSimulator(o: SimOptions): Promise<SimTarget> {
  const headless = !!o.headless;
  if (headless) fs.mkdirSync(headlessSet, { recursive: true });
  const simctl = new Simctl(headless ? headlessSet : undefined);
  const state = readState();
  const lastUsed = state.lastUsed[headless ? 'headless' : 'default'];
  const all = await simctl.list();
  const devices = all.filter((d) => d.isAvailable && d.runtime.includes('.iOS-'));
  const owned = devices.filter((d) => state.owned[d.udid]).sort(by(lastUsed));

  let device: SimDevice | undefined;
  let name = ownedName;
  if (o.udid) {
    device = devices.find((d) => d.udid === o.udid);
    if (!device) throw new UserError(simNotFound(o.udid, all, simctl.set));
    const c = o.app && otherClaim(device.udid);
    if (c) log.warn(`${device.name} is also in use by another next-native dev session (pid ${c.pid}, ${c.app})`);
  } else if (headless) {
    device = owned.find((d) => !(o.app && otherClaim(d.udid)));
  } else if (o.app) {
    const choice = chooseDevSim(devices, { remembered: rememberedSim(o.app.out), appName: o.app.name, claimed: otherClaim });
    if (choice.note) log.step(`${choice.note}: taking another`);
    device = choice.device;
    name = choice.create ?? name;
  } else if (o.slim) {
    device = owned[0];
  } else {
    const iphones = devices.filter((d) => /iPhone/.test(d.deviceTypeIdentifier ?? d.name)).sort(by(lastUsed));
    device = iphones.find((d) => d.state === 'Booted') ?? iphones.find((d) => d.udid === lastUsed) ?? owned[0];
  }

  let action: SimTarget['action'] = 'reused';
  if (!device) {
    device = await createOwned(simctl, headless, name);
    action = 'created';
  }

  const { udid } = device;
  const release = o.app ? claimSim(udid, o.app.dir) : undefined;
  if (o.app && !headless) rememberSim(o.app.out, device);
  let isSlimmed = false;
  let booted = device.state === 'Booted';
  if (o.slim) {
    isSlimmed = await applySlim(simctl, device); // `simslim on` (re)boots the device
    booted = (await simctl.device(udid))?.state === 'Booted';
  }

  // A device that was already booted is used as is (0 s); waiting on bootstatus only pays off after a boot.
  if (!booted) {
    await simctl.boot(udid);
    if (action === 'reused') action = 'booted';
  }
  if (!headless && !booted && !o.app) await openWindow(device);
  if (!booted) await simctl.bootstatus(udid);

  if (o.remember !== false) updateState((s) => (s.lastUsed[headless ? 'headless' : 'default'] = udid));
  const show = o.app && !headless ? () => openWindow(device) : undefined;
  return { simctl, device, action, slim: isSlimmed, release, show };
}

/** Use the same Xcode as simctl. Device Hub accepts a device URL even when it is already running. */
async function openWindow({ udid, name }: SimDevice): Promise<void> {
  const developer = path.resolve(path.dirname(await requireXcode()), '../..');
  const hub = path.resolve(developer, '../Applications/DeviceHub.app');
  const simulator = path.join(developer, 'Applications/Simulator.app');
  const useHub = fs.existsSync(hub);
  const viewer = useHub ? 'Device Hub' : 'Simulator';
  const args = useHub
    ? ['-a', hub, `devices://device/open?id=${encodeURIComponent(udid)}`]
    : ['-a', fs.existsSync(simulator) ? simulator : 'Simulator', '--args', '-CurrentDeviceUDID', udid];
  const label = plainText(`"${name}" (${udid})`);
  try {
    const result = await run('open', args, { allowFail: true });
    if (result.code !== 0) throw new Error(result.stderr.trim() || `open exited with code ${result.code}`);
    log.step(`Opening ${label} in ${viewer}…`);
  } catch (e) {
    log.warn(`Could not open ${viewer}. Select ${label} manually. ${plainText((e as Error).message)}`);
  }
}

/** Sort comparator that puts `udid` first. */
const by = (udid?: string) => (a: SimDevice, b: SimDevice) => Number(b.udid === udid) - Number(a.udid === udid);

/** The CLI-owned device's type, in preference order (the newest runtime that supports one wins: simctl.ts). */
export const ownedDeviceTypes = ['iPhone 17 Pro', 'iPhone 16 Pro', 'iPhone 15 Pro'];

async function createOwned(simctl: Simctl, headless: boolean, name: string): Promise<SimDevice> {
  const { runtime, deviceType } = await simctl.runtimeFor(ownedDeviceTypes);
  const udid = await simctl.create(name, deviceType, runtime.identifier);
  updateState((s) => (s.owned[udid] = { headless, slim: false, createdAt: new Date().toISOString() }));
  log.step(plainText(`Created simulator "${name}" (${deviceType}, iOS ${runtime.version}). Starting it for the first time…`));
  return (await simctl.device(udid))!;
}

/** Slims a CLI-owned device once; the overrides persist across boots. */
async function applySlim(simctl: Simctl, device: SimDevice): Promise<boolean> {
  const owned = readState().owned[device.udid];
  if (!owned) {
    log.warn(`--slim ignored: ${device.name} was not created by next-native (slimming disables push, iCloud, …)`);
    return false;
  }
  if (!(await simslimAvailable())) {
    log.warn('--slim ignored: simslim not installed (brew install mobai-app/tap/simslim)');
    return false;
  }
  // Slimming persists across boots, so the record is trusted (`simslim verify` costs ~1 s). Without
  // one (e.g. an interrupted run), or slimmed with an older profile (which leaked memory: simslim.ts),
  // a booted device is verified before re-slimming (a reboot).
  const current = owned.slim && owned.slimProfile === slimProfile;
  const slimmed = current || (device.state === 'Booted' && (await isSlim(device.udid, simctl.set)));
  if (!slimmed) {
    log.step(`slimming ${device.name} (simslim on ${slimProfile}; one-time, ~10–20 s)`);
    await slim(device.udid, simctl.set);
  }
  if (!current) updateState((s) => Object.assign(s.owned[device.udid], { slim: true, slimProfile }));
  return true;
}
