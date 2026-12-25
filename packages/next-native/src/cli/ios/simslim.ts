import { run } from '../util/exec.ts';

// Keep the photo library daemons: PHPicker is the Camera module's simulator fallback (devloop.md §1.4). Keep
// assistantd: without it Spotlight on a slimmed device loops on dictation availability and grows by ~20–115 MB/s
// (github.com/MobAI-App/simslim/pull/59, merged after 0.11.0). Releases with it keep the daemon themselves; `--keep` of a
// daemon it already keeps changes nothing, so the flag stays.
const profile = ['--except', 'photos', '--keep', 'com.apple.assistantd'];

/** Recorded with a slimmed device (state.ts): a device slimmed with another profile is slimmed again. */
export const slimProfile = profile.join(' ');

export async function simslimAvailable(): Promise<boolean> {
  return (await run('simslim', ['--version'], { allowFail: true }).catch(() => ({ code: 1 }))).code === 0;
}

const globals = (set?: string) => (set ? ['--set', set] : []);

/** True when a booted device's disable overrides match our profile. */
export async function isSlim(udid: string, set?: string): Promise<boolean> {
  return (await run('simslim', [...globals(set), 'verify', udid, ...profile], { allowFail: true })).code === 0;
}

/**
 * Persists the slim profile and (re)boots the device slim. On a shut-down device the store is
 * written offline, so the first boot already comes up slim.
 */
export async function slim(udid: string, set?: string): Promise<void> {
  await run('simslim', [...globals(set), 'on', udid, ...profile]);
}
