// App Store packaging (docs/guides/store-release.md): the app's privacy manifest, the export-compliance key, the
// .ipa's aps-environment check and `build ios --archive`'s archive + export.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { entitlementsPlist } from '../../compiler/native-packages.ts';
import { assertNoEscapingLinks } from '../../compiler/safe-path.ts';
import type { Project } from '../project.ts';
import { UserError } from '../util/log.ts';

/**
 * The required-reason APIs the runtime (ios/Runtime) and the optional packages call (audit 2026-11-20,
 *): UserDefaults (30 runtime files, @next-native/push), file timestamps
 * (NNWebFileSystem's stat / lstat for the Origin Private File System in the app's container; NNFileControl's
 * File.lastModified of a picked file's copy), system boot time (ProcessInfo.systemUptime: event timestamps, fetch timing).
 * No disk-space or active-keyboard APIs. A runtime change that calls another category adds it here.
 */
export const RUNTIME_PRIVACY_APIS: Record<string, string[]> = {
  NSPrivacyAccessedAPICategoryUserDefaults: ['CA92.1'],
  NSPrivacyAccessedAPICategoryFileTimestamp: ['C617.1', '3B52.1'],
  NSPrivacyAccessedAPICategorySystemBootTime: ['35F9.1'],
};

const PRIVACY_KEYS = ['NSPrivacyTracking', 'NSPrivacyTrackingDomains', 'NSPrivacyCollectedDataTypes', 'NSPrivacyAccessedAPITypes'];

/**
 * PrivacyInfo.xcprivacy's dictionary: next-native.config.json `ios.privacy` (Apple's own keys) with the runtime's
 * accessed-API reasons merged in (one entry per category, reasons in order, no repeats). Tracking defaults to false.
 */
export function privacyManifest(p: Project): Record<string, unknown> {
  const own = (p.config.ios.privacy ?? {}) as Record<string, unknown>;
  const fail = (m: string): never => { throw new UserError(`next-native.config.json "ios.privacy": ${m} (docs/guides/store-release.md)`); };
  if (typeof own !== 'object' || Array.isArray(own)) fail('expected an object with Apple\'s PrivacyInfo.xcprivacy keys');
  for (const k of Object.keys(own)) if (!PRIVACY_KEYS.includes(k)) fail(`unknown key "${k}" (one of ${PRIVACY_KEYS.join(', ')})`);
  if (own.NSPrivacyTracking !== undefined && typeof own.NSPrivacyTracking !== 'boolean') fail('NSPrivacyTracking must be true or false');
  const strings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === 'string');
  if (own.NSPrivacyTrackingDomains !== undefined && !strings(own.NSPrivacyTrackingDomains)) fail('NSPrivacyTrackingDomains must be an array of domains');
  const collected = own.NSPrivacyCollectedDataTypes ?? [];
  if (!Array.isArray(collected) || !collected.every((d) => d && typeof d === 'object' && typeof d.NSPrivacyCollectedDataType === 'string'
    && typeof d.NSPrivacyCollectedDataTypeLinked === 'boolean' && typeof d.NSPrivacyCollectedDataTypeTracking === 'boolean' && strings(d.NSPrivacyCollectedDataTypePurposes))) {
    fail('each NSPrivacyCollectedDataTypes entry needs NSPrivacyCollectedDataType, NSPrivacyCollectedDataTypeLinked, NSPrivacyCollectedDataTypeTracking and NSPrivacyCollectedDataTypePurposes');
  }
  const apis = new Map(Object.entries(RUNTIME_PRIVACY_APIS).map(([k, v]) => [k, [...v]]));
  const accessed = own.NSPrivacyAccessedAPITypes ?? [];
  if (!Array.isArray(accessed)) fail('NSPrivacyAccessedAPITypes must be an array');
  for (const a of accessed as Record<string, unknown>[]) {
    if (!a || typeof a.NSPrivacyAccessedAPIType !== 'string' || !strings(a.NSPrivacyAccessedAPITypeReasons)) {
      fail('each NSPrivacyAccessedAPITypes entry needs NSPrivacyAccessedAPIType and NSPrivacyAccessedAPITypeReasons (an array of reason codes)');
    }
    const list = apis.get(a.NSPrivacyAccessedAPIType as string) ?? [];
    for (const r of a.NSPrivacyAccessedAPITypeReasons as string[]) if (!list.includes(r)) list.push(r);
    apis.set(a.NSPrivacyAccessedAPIType as string, list);
  }
  return {
    NSPrivacyTracking: own.NSPrivacyTracking ?? false,
    NSPrivacyTrackingDomains: own.NSPrivacyTrackingDomains ?? [],
    NSPrivacyCollectedDataTypes: collected,
    NSPrivacyAccessedAPITypes: [...apis].map(([type, reasons]) => ({ NSPrivacyAccessedAPIType: type, NSPrivacyAccessedAPITypeReasons: reasons })),
  };
}

/** `.next-native/ios/PrivacyInfo.xcprivacy` (written when it changed); both builds copy it to the app's root. */
export function writePrivacyManifest(p: Project): string {
  const file = path.join(p.out, 'ios', 'PrivacyInfo.xcprivacy');
  const text = entitlementsPlist(privacyManifest(p));
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return file;
}

/** Info.plist's export-compliance answer: `ios.usesNonExemptEncryption` (default false: HTTPS / the system's TLS only). */
export function encryptionPlist(p: Project): string {
  const v = p.config.ios.usesNonExemptEncryption ?? false;
  if (typeof v !== 'boolean') throw new UserError('next-native.config.json "ios.usesNonExemptEncryption" must be true or false');
  return `<key>ITSAppUsesNonExemptEncryption</key>${v ? '<true/>' : '<false/>'}`;
}

/**
 * The exported .ipa's app entitlements (`codesign -d --entitlements` of `Payload/<App>.app`, the .ipa unzipped into a
 * temporary folder). The archive is signed with the team's development profile, whose aps-environment (development)
 * Xcode writes over the entitlements file's; only the export's App Store profile makes it production.
 */
export function ipaEntitlements(ipa: string): Record<string, unknown> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ipa-'));
  try {
    execFileSync('ditto', ['-x', '-k', ipa, dir]);
    assertNoEscapingLinks(dir);
    const app = fs.readdirSync(path.join(dir, 'Payload')).find((f) => f.endsWith('.app'));
    if (!app) throw new Error(`${ipa} has no Payload/*.app`);
    const xml = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', path.join(dir, 'Payload', app)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return xml.trim() ? JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml, encoding: 'utf8' })) : {};
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The App Store .ipa of an app with push must say aps-environment production (a development token never reaches a
 *  store install: APNs answers BadDeviceToken); null when it does or the app has no push. */
export function apsEnvironmentProblem(e: Record<string, unknown>, ipa: string): string | null {
  const v = e['aps-environment'];
  return v === undefined || v === 'production' ? null
    : `${ipa} is signed with aps-environment "${String(v)}", not production: push would not reach store installs. Do not upload it; ` +
      'check that the export used an App Store distribution profile with Push Notifications (docs/guides/store-release.md).';
}

/** xcodebuild -exportArchive's options: an App Store Connect export signed automatically for `team`, kept local. */
export function exportOptionsPlist(team: string | null): string {
  return entitlementsPlist({
    method: 'app-store-connect',
    destination: 'export', // writes the .ipa; never uploads
    signingStyle: 'automatic',
    ...(team ? { teamID: team } : {}),
    uploadSymbols: true,
    manageAppVersionAndBuildNumber: false, // the config's version / build stay what the binary says
  });
}

/**
 * Turns a signing failure of the archive (`stage` archive: the CLI then made an unsigned archive for inspection) or of
 * its export into what the user must do, or null when the log shows no signing cause.
 */
export function storeSigningFix(log: string, team: string | null, archive: string, stage: 'archive' | 'export' = 'export'): string | null {
  const keep = stage === 'export'
    ? `The archive is ready: ${archive}
  (Xcode ▸ Window ▸ Organizer lists it too: Distribute App ▸ App Store Connect does the same export by hand.)`
    : `An UNSIGNED archive, for inspection only (it cannot be exported or uploaded): ${archive}`;
  const what = stage === 'export' ? 'the App Store export' : 'the App Store archive';
  const lines = log.split('\n').filter((l) => /error:|No Accounts|No signing certificate|No profiles|provisioning profile|Cloud signing/i.test(l))
    .map((l) => `  ${l.replace(/^.*?error: /, 'error: ').trim()}`).filter((l, i, a) => a.indexOf(l) === i).slice(0, 6).join('\n');
  const rerun = '  Re-run: next-native build ios --archive';
  if (/No Accounts|No Account for Team|account.*(expired|not signed in)|Unable to log in/i.test(log)) {
    return `Signing ${what} needs an Apple account in Xcode (xcodebuild:\n${lines})
  1. Open Xcode ▸ Settings… (⌘,) ▸ Accounts; sign in again (or + ▸ Apple Account) with an account of team ${team ?? '(set "ios.teamId")'}
     that is an Admin or App Manager there (Xcode then creates the App ID's profiles and the Apple Distribution certificate).
  2. An app with @next-native/push: the App ID needs the Push Notifications capability (Xcode adds it on automatic signing).
${rerun}
${keep}`;
  }
  if (/No signing certificate|Apple Distribution|iOS Distribution|No profiles for|provisioning profile|Cloud signing/i.test(log)) {
    return `Xcode could not sign ${what} for team ${team ?? '(none: set "ios.teamId")'} (xcodebuild:\n${lines})
  1. Xcode ▸ Settings ▸ Accounts ▸ the team ▸ Manage Certificates…: + ▸ Apple Distribution (needs the Admin or
     Account Holder role, or a certificate an admin shares with you).
  2. The App ID (developer.apple.com ▸ Identifiers) needs the Push Notifications capability when the app uses
     @next-native/push.
${rerun}
${keep}`;
  }
  return null;
}
