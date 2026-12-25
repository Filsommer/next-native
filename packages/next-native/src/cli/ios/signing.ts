import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { output, run } from '../util/exec.ts';

export interface SigningIdentity {
  name: string; // "Apple Development: you@example.com (ABCDE12345)"
  teamId: string | null; // certificate OU
}

export async function signingIdentities(): Promise<SigningIdentity[]> {
  const list = await output('security', ['find-identity', '-v', '-p', 'codesigning']);
  const names = [...list.matchAll(/^\s*\d+\) [0-9A-F]{40} "(.+)"$/gm)].map((m) => m[1]);
  return Promise.all(names.map(async (name) => ({ name, teamId: await certificateTeam(name) })));
}

async function certificateTeam(name: string): Promise<string | null> {
  const pem = await run('security', ['find-certificate', '-c', name, '-p'], { allowFail: true });
  if (pem.code !== 0) return null;
  const subject = await output('openssl', ['x509', '-noout', '-subject'], { input: pem.stdout });
  return subject.match(/OU\s*=\s*([A-Z0-9]{10})/)?.[1] ?? null;
}

/** A provisioning profile Xcode downloaded: its team, the devices it registers and when it expires. */
export interface Profile { team: string; devices: string[]; expires: number }

/** Where Xcode keeps downloaded profiles (Xcode 16+, then older Xcodes). */
const profileDirs = [
  path.join(os.homedir(), 'Library/Developer/Xcode/UserData/Provisioning Profiles'),
  path.join(os.homedir(), 'Library/MobileDevice/Provisioning Profiles'),
];

/** The fields `pickTeam` needs from a profile's plist (`security cms -D` output). */
export function parseProfile(xml: string): Profile | null {
  const array = (key: string) => xml.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`))?.[1]
    .match(/<string>[^<]*<\/string>/g)?.map((s) => s.slice(8, -9)) ?? [];
  const team = array('TeamIdentifier')[0];
  const expires = Date.parse(xml.match(/<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/)?.[1] ?? '');
  return team && !Number.isNaN(expires) ? { team, devices: array('ProvisionedDevices'), expires } : null;
}

export async function provisioningProfiles(dirs = profileDirs, batchSize = Infinity): Promise<Profile[]> {
  const files = dirs.flatMap((d) => {
    try {
      return fs.readdirSync(d).filter((f) => f.endsWith('.mobileprovision')).map((f) => path.join(d, f));
    } catch {
      return [];
    }
  });
  // Spawning every security process at once can itself block doctor's progress display.
  const profiles: Profile[] = [];
  batchSize = Math.max(1, batchSize);
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const decoded = await Promise.all(batch.map((f) => run('security', ['cms', '-D', '-i', f], { allowFail: true }).catch(() => null)));
    profiles.push(...decoded.flatMap((r) => (r?.code === 0 ? parseProfile(r.stdout) ?? [] : [])));
  }
  return profiles;
}

/**
 * The team to sign with when `ios.teamId` is null: the one whose unexpired profiles register `udid` (the phone being
 * built for), else the most devices; a team without registered devices cannot get a development profile without a
 * connected phone. Without profiles, the first local signing identity's team (Xcode creates profiles on first use).
 */
export function pickTeam(profiles: Profile[], identityTeams: (string | null)[], now = Date.now(), udid?: string): string | null {
  const score = new Map<string, number>();
  for (const pr of profiles) {
    if (pr.expires <= now || !pr.devices.length) continue;
    const s = pr.devices.length + (udid && pr.devices.includes(udid) ? 1e6 : 0);
    score.set(pr.team, Math.max(score.get(pr.team) ?? 0, s));
  }
  const ranked = [...score].sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]));
  function rank(team: string) {
    const i = identityTeams.indexOf(team);
    return i < 0 ? Infinity : i;
  }
  return ranked[0]?.[0] ?? identityTeams.find((t) => t) ?? null;
}

/** Apple IDs Xcode lists under Settings ▸ Accounts (the session behind them may still be expired). */
export async function xcodeAccounts(): Promise<string[]> {
  const r = await run('defaults', ['read', 'com.apple.dt.Xcode', 'DVTDeveloperAccountManagerAppleIDLists'], { allowFail: true });
  return [...r.stdout.matchAll(/username = "?([^";]+)"?;/g)].map((m) => m[1]);
}

const trustStep = `Personal teams: the first launch fails until you trust the developer on the phone
     (Settings ▸ General ▸ VPN & Device Management ▸ Apple Development: … ▸ Trust).`;

/** Turns an xcodebuild signing failure into the exact fix, or null when the log shows none. */
export function signingFix(log: string, team: string | null, bundleId: string): string | null {
  if (/No Accounts/.test(log)) {
    return `Device signing needs an Apple account in Xcode (xcodebuild: "No Accounts"). One-time fix:
  1. Open Xcode ▸ Settings… (⌘,) ▸ Accounts. Sign in again if your Apple ID shows an error,
     otherwise click + ▸ Apple Account and sign in.
  2. Check the team list shows ${team ?? 'your team'}${team ? '' : ', and set "ios.teamId" in next-native.config.json'}.
  3. Re-run with the iPhone unlocked and connected: next-native run ios --device
  4. ${trustStep}`;
  }
  if (/has no devices from which to generate a provisioning profile/.test(log)) {
    return `Team ${team ?? '?'} has no registered devices, so Xcode cannot create a development profile for ${bundleId}.
  1. Connect and unlock the iPhone (Developer Mode on), then run: next-native run ios --device
     The CLI then builds for that device with -allowProvisioningDeviceRegistration, which registers it.
  2. ${trustStep}`;
  }
  if (/No profiles for .* were found|requires a development team|No signing certificate/.test(log)) {
    return `Xcode could not set up signing for ${bundleId} (team ${team ?? 'none'}). Open Xcode ▸ Settings ▸ Accounts,
  make sure the team is listed, set "ios.teamId" in next-native.config.json, and run: next-native run ios --device`;
  }
  return null;
}
