import fs from 'node:fs';
import { CommandError, run } from '../util/exec.ts';
import { UserError } from '../util/log.ts';
import { withTempFile } from '../util/temp.ts';

export interface PhysicalDevice {
  /** CoreDevice identifier (what devicectl --device takes). */
  id: string;
  name: string;
  udid: string;
  model: string;
  os: string;
  connected: boolean;
  developerMode: boolean;
  /** devicectl's transportType: 'wired' (cable), 'localNetwork', '' when unknown. */
  transport: string;
  /** Trusted on the phone ("Trust This Computer"); devicectl lists untrusted cabled phones too. */
  paired: boolean;
}

interface DevicectlEntry {
  identifier: string;
  deviceProperties?: { name?: string; osVersionNumber?: string; developerModeStatus?: string };
  hardwareProperties?: { udid?: string; marketingName?: string; deviceType?: string; platform?: string; reality?: string };
  connectionProperties?: { tunnelState?: string; transportType?: string; pairingState?: string };
}

/**
 * Runs `xcrun devicectl …` and returns the `result` of its `--json-output` (the only stable
 * interface). Failures become a readable UserError when the reason is known.
 */
async function devicectl<T>(args: string[], timeoutMs?: number): Promise<T> {
  return withTempFile('devicectl.json', async (file) => {
    try {
      await run('xcrun', ['devicectl', '--quiet', '--json-output', file, ...args], { timeoutMs });
      return (JSON.parse(fs.readFileSync(file, 'utf8')) as { result: T }).result;
    } catch (e) {
      throw (e instanceof CommandError && explain(e.result.stderr + e.result.stdout)) || e;
    }
  });
}

/** The bundle id is not installed on the phone (e.g. the user deleted the app). */
export class NotInstalledError extends UserError {}

/** Known devicectl failures → what to do about them. */
export function explain(output: string): UserError | null {
  const missing = output.match(/The requested application (\S+) is not installed/);
  if (missing) return new NotInstalledError(`${missing[1]} is not installed on the phone`);
  if (/BSErrorCodeDescription = Locked|could not be, unlocked/.test(output)) {
    return new UserError('the iPhone is locked: unlock it and run again (for long runs keep it plugged in with Settings ▸ Display & Brightness ▸ Auto-Lock ▸ Never)');
  }
  if (/invalid code signature|inadequate entitlements|profile has not been explicitly trusted|untrusted/i.test(output)) {
    return new UserError('iOS refused to launch the app: trust the developer on the phone (Settings ▸ General ▸ VPN & Device Management)');
  }
  if (/not paired|pairing (is )?(required|failed)|not trusted|trust (this|the) (computer|host)/i.test(output)) {
    return new UserError('the iPhone does not trust this Mac: unlock it, tap Trust on "Trust This Computer?" and enter the passcode (unplug and replug the cable if no prompt shows)');
  }
  if (/Developer Mode is (disabled|not enabled)/i.test(output)) {
    return new UserError('Developer Mode is off on the iPhone: Settings ▸ Privacy & Security ▸ Developer Mode');
  }
  const reason = output.split('\n').find((l) => l.startsWith('ERROR:'));
  return reason ? new UserError(`devicectl: ${reason.slice('ERROR:'.length).trim()}`) : null;
}

export async function listDevices(): Promise<PhysicalDevice[]> {
  const { devices } = await devicectl<{ devices: DevicectlEntry[] }>(['list', 'devices']);
  return devices
    .filter((d) => d.hardwareProperties?.reality === 'physical' && d.hardwareProperties?.platform === 'iOS')
    .map((d) => ({
      id: d.identifier,
      name: d.deviceProperties?.name ?? '?',
      udid: d.hardwareProperties?.udid ?? '',
      model: d.hardwareProperties?.marketingName ?? d.hardwareProperties?.deviceType ?? '',
      os: d.deviceProperties?.osVersionNumber ?? '',
      connected: d.connectionProperties?.tunnelState === 'connected',
      developerMode: d.deviceProperties?.developerModeStatus === 'enabled',
      transport: d.connectionProperties?.transportType ?? '',
      paired: (d.connectionProperties?.pairingState ?? 'paired') === 'paired',
    }));
}

/** How long one tunnel wake may take (a cabled phone answers in a few seconds). */
export const WAKE_TIMEOUT_MS = 20_000;

/**
 * Opens the CoreDevice tunnel to a paired phone that `list devices` shows as disconnected (it drops when the
 * phone sleeps or nothing used it for a while; devicectl only opens it on a command aimed at the device).
 * A cheap `device info details` brings it up; returns the phone re-listed, or throws why it cannot connect.
 */
export async function wakeTunnel(d: PhysicalDevice, timeoutMs = WAKE_TIMEOUT_MS): Promise<PhysicalDevice> {
  if (!d.paired) throw untrusted(d);
  let failure: unknown;
  try {
    await devicectl(['device', 'info', 'details', '--device', d.id], timeoutMs);
  } catch (e) {
    failure = e; // a known reason (locked, Developer Mode, trust) is the answer; anything else: re-list first
    if (e instanceof UserError && !/^devicectl: /.test(e.message)) throw e;
  }
  const now = (await listDevices()).find((x) => x.id === d.id);
  if (now?.connected) return now;
  if (!(now ?? d).developerMode) throw developerModeOff(d);
  const why = failure instanceof CommandError && /timed out after/.test(failure.result.stderr)
    ? `no answer within ${Math.round(timeoutMs / 1000)} s`
    : failure instanceof Error ? failure.message.split('\n')[0] : 'the tunnel stayed down';
  throw new UserError(`${d.name} is paired but devicectl could not connect to it (${why}): unlock it, check the cable / Wi-Fi, then run again (xcrun devicectl list devices shows tunnelState)`);
}

const untrusted = (d: PhysicalDevice) => new UserError(`${d.name} does not trust this Mac: unlock it, tap Trust on "Trust This Computer?" and enter the passcode`);
const developerModeOff = (d: PhysicalDevice) => new UserError(`${d.name}: Developer Mode is off: Settings ▸ Privacy & Security ▸ Developer Mode ▸ On (the phone restarts)`);

/** Cable first, then the network: the order disconnected phones are woken in. */
const transportRank = (d: PhysicalDevice) => (d.transport === 'wired' ? 0 : d.transport === 'localNetwork' ? 1 : 2);

/**
 * Resolves `--device <id|udid|name>`; without one, the connected device. A paired phone whose tunnel is down
 * (tunnelState disconnected: a cabled phone after sleep) is woken first: the matching one, else cabled before Wi-Fi.
 */
export async function resolveDevice(query?: string): Promise<PhysicalDevice> {
  // Connected phones first, then cabled: a name can belong to several paired devices (an old phone keeps its name).
  const devices = (await listDevices()).sort((a, b) => Number(b.connected) - Number(a.connected) || transportRank(a) - transportRank(b));
  const matches = query ? devices.filter((d) => [d.id, d.udid, d.name].includes(query)) : devices;
  if (!matches.length) throw new UserError(query ? `no paired device matches "${query}"` : 'no iOS device paired with this Mac (connect the iPhone by cable, unlock it, tap Trust)');
  const connected = matches.find((d) => d.connected);
  if (connected) return connected;
  // Wake one phone, not every paired one: an old phone in a drawer would cost a full timeout each.
  const pick = matches.find((d) => d.transport === 'wired') ?? (query || matches.length === 1 ? matches[0] : null);
  if (!pick) throw new UserError(`no connected iOS device: ${matches.map((d) => d.name).join(', ')} paired but not on a cable; plug one in and unlock it, or pass --device <name>`);
  return wakeTunnel(pick);
}

/** The doctor's view: cabled phones with a down tunnel are woken (in parallel, bounded) before they are judged. */
export async function listDevicesWoken(): Promise<PhysicalDevice[]> {
  const list = await listDevices();
  return Promise.all(list.map((d) => (d.connected || d.transport !== 'wired' || !d.paired ? d : wakeTunnel(d).catch(() => d))));
}

export async function installApp(id: string, app: string): Promise<void> {
  await devicectl(['device', 'install', 'app', '--device', id, app]);
}

/** Launches (terminating a running instance) and returns the new pid. */
export async function launchApp(id: string, bundleId: string, o: { env?: Record<string, string> } = {}): Promise<number | null> {
  const env = o.env && Object.keys(o.env).length ? ['--environment-variables', JSON.stringify(o.env)] : [];
  const r = await devicectl<{ process?: { processIdentifier?: number } }>(['device', 'process', 'launch', '--device', id, '--terminate-existing', ...env, bundleId]);
  return r.process?.processIdentifier ?? null;
}

/** True while the phone is locked: launches fail until it is unlocked. */
export async function isLocked(id: string): Promise<boolean> {
  return (await devicectl<{ passcodeRequired?: boolean }>(['device', 'info', 'lockState', '--device', id])).passcodeRequired === true;
}
