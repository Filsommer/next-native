import fs from 'node:fs';
import path from 'node:path';
import { devAppKey, nnHome } from '../project.ts';

/** `~/.next-native/devices.json`: which simulators the CLI created (and may slim) and last used. */
export interface DeviceState {
  lastUsed: { default?: string; headless?: string };
  /** `slimProfile`: the simslim flags it was slimmed with (simslim.ts); none recorded = an older profile */
  owned: Record<string, { headless: boolean; slim: boolean; slimProfile?: string; createdAt: string }>;
  /** The Android emulator (AVD) last used, the one `dev android` boots when no device is online. */
  lastAvd?: string;
  /** Physical devices: hash of the shell last installed per device + bundle id. */
  installed: Record<string, string>;
  /** Every shell the CLI installed (or found installed), per `<platform>:<device>:<bundle id>`: the next-native it was
   *  built with (version.ts stampId) and the device's label; `doctor` compares it with the package. */
  shells?: Record<string, { nextNative: string; device: string; at: string; project?: string }>;
}

const file = path.join(nnHome, 'devices.json');

export function readState(): DeviceState {
  const empty: DeviceState = { lastUsed: {}, owned: {}, installed: {} };
  try {
    return { ...empty, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DeviceState>) };
  } catch {
    return empty;
  }
}

export function updateState(fn: (s: DeviceState) => void): DeviceState {
  const s = readState();
  fn(s);
  fs.mkdirSync(nnHome, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
  return s;
}

/** Private device set for `--headless`: never shown by Simulator.app. */
export const headlessSet = path.join(nnHome, 'devices');

/** Records the shell on a device (`installed`: an install or the same shell found installed); never throws. */
export function recordShell(platform: 'ios' | 'android', device: string, label: string, appId: string, nextNative: string, projectDir: string): void {
  try {
    updateState((s) => void ((s.shells ??= {})[`${platform}:${device}:${appId}`] = { nextNative, project: devAppKey(projectDir), device: label, at: new Date().toISOString() }));
  } catch {}
}
