// The app's iOS extension targets (native/ios/targets/<name>/, src/compiler/extension-targets.ts) as builds take them:
// each one an .appex in the app's PlugIns/ with its own executable (the folder's Swift files and ios/Targets helpers),
// Info.plist, bundle id `<app id>.<suffix>` and entitlements (the App Group it shares with the app).
//   simulator: compiled here with swiftc (cached by inputs, as build-direct.sh caches the app's binary), ad-hoc signed,
//              handed to build-direct.sh (NN_PLUGINS) which copies them into the app before signing it
//   device:    targets of the generated Xcode project (xcodeproj.ts), signed by Xcode with the app's team
// An app without targets builds as before (no PlugIns/, no App Group, no SharedData module).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IOS_KINDS, iosAppGroup, iosTargets, type IosTarget } from '../../compiler/extension-targets.ts';
import { entitlementsPlist, plistEntries } from '../../compiler/native-packages.ts';
import { appVersion, iosPaths, pkgDir, type Project } from '../project.ts';
import { appLabel } from '../app-icon.ts';
import { output, run } from '../util/exec.ts';
import { nativeBuildError } from '../dev/native-watch.ts';
import type { BuildConfig, Platform } from './native-inputs.ts';

export { iosTargets, type IosTarget };

/** ios/Targets: Swift compiled into targets (NNSharedData into every one, NNShareViewController into a built-in share). */
export const TARGET_HELPERS = path.join(pkgDir, 'ios/Targets');

/** The App Group the app shares with its targets, or null (no targets, or none shares one). */
export function appGroup(p: Project, targets = iosTargets(p.dir)): string | null {
  return iosAppGroup(targets, p.config.ios.bundleId);
}

/** The Swift a target compiles: its own files and the helpers. */
export function targetSources(t: IosTarget): string[] {
  const builtInShare = t.kind === 'share' && t.principalClass === `${t.module}.NNShareViewController`;
  return [...t.swift, path.join(TARGET_HELPERS, 'NNSharedData.swift'), ...(builtInShare ? [path.join(TARGET_HELPERS, 'NNShareViewController.swift')] : [])];
}

export const targetBundleId = (p: Project, t: IosTarget) => `${p.config.ios.bundleId}.${t.bundleIdSuffix}`;
export const targetMinIOS = (p: Project, t: IosTarget) => t.deploymentTarget ?? p.config.ios.minIOS;

/** The target's NSExtension dictionary: its point, principal class, a share's activation rule (text and one web URL,
 *  unless target.json's `extension` says otherwise), then target.json's keys over them. */
function nsExtension(t: IosTarget): Record<string, unknown> {
  const ext: Record<string, unknown> = { NSExtensionPointIdentifier: IOS_KINDS[t.kind].point };
  if (t.principalClass) ext.NSExtensionPrincipalClass = t.principalClass;
  if (t.kind === 'share') ext.NSExtensionAttributes = { NSExtensionActivationRule: { NSExtensionActivationSupportsText: true, NSExtensionActivationSupportsWebURLWithMaxCount: 1 } };
  for (const [k, v] of Object.entries(t.extension)) {
    ext[k] = k === 'NSExtensionAttributes' && typeof v === 'object' && v && !Array.isArray(v) ? { ...(ext[k] as object), ...v } : v;
  }
  return ext;
}

/** The target's Info.plist (XML). */
export function targetInfoPlist(p: Project, t: IosTarget, platform: Platform, group = appGroup(p)): string {
  const v = appVersion(p.config);
  const keys: Record<string, unknown> = {
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: t.displayName ?? appLabel(p),
    CFBundleExecutable: t.module,
    CFBundleIdentifier: targetBundleId(p, t),
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: t.module,
    CFBundlePackageType: 'XPC!',
    CFBundleShortVersionString: v.version, // the app's: App Store Connect refuses an extension whose versions differ
    CFBundleVersion: String(v.build),
    CFBundleSupportedPlatforms: [platform === 'sim' ? 'iPhoneSimulator' : 'iPhoneOS'],
    MinimumOSVersion: targetMinIOS(p, t),
    UIDeviceFamily: [1, 2],
    NSExtension: nsExtension(t),
    NNAppScheme: `nn-${p.config.ios.bundleId}`,
    ...(group && t.appGroup !== false ? { NNAppGroup: group } : {}),
    ...(t.route ? { NNShareRoute: t.route } : {}),
  };
  for (const [k, val] of Object.entries(t.infoPlist)) {
    if (k in keys && k !== 'CFBundleDisplayName') throw new Error(`native/ios/targets/${t.name}/target.json: "infoPlist" cannot set ${k} (next-native sets it)`);
    keys[k] = val;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>${plistEntries(keys)}</dict>\n</plist>\n`;
}

/** The target's entitlements: the App Group, then target.json's. */
export function targetEntitlements(t: IosTarget, group: string | null): Record<string, unknown> {
  return { ...(group && t.appGroup !== false ? { 'com.apple.security.application-groups': [group] } : {}), ...t.entitlements };
}

/** The app's own entitlement for its targets (merged with the packages' in native-packages.ts iosPackageKeys). */
export function appTargetEntitlements(p: Project): Record<string, unknown> {
  const group = appGroup(p);
  return group ? { 'com.apple.security.application-groups': [group] } : {};
}

/** Info.plist entries of the app for its targets: NNAppGroup (SharedDataModule's suite). */
export function appTargetPlist(p: Project): string {
  const group = appGroup(p);
  return group ? plistEntries({ NNAppGroup: group }) : '';
}

/** What the shell's hash takes: every target's files and the helpers (none without targets). */
export function targetHashInputs(p: Project): { files: string[]; flags: string[] } {
  const targets = iosTargets(p.dir);
  if (!targets.length) return { files: [], flags: [] };
  const files = targets.flatMap((t) => (fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort());
  return { files: [...files, ...fs.readdirSync(TARGET_HELPERS).map((f) => path.join(TARGET_HELPERS, f)).sort(), fileURLToPath(import.meta.url)], flags: [`targets=${targets.map((t) => t.name).join(',')}`] };
}

/** Writes each target's Info.plist and entitlements under `.next-native/ios/targets/<name>/` (for the Xcode project and
 *  the simulator build alike). */
export function writeTargetFiles(p: Project, platform: Platform, targets = iosTargets(p.dir)): { target: IosTarget; dir: string; infoPlist: string; entitlements: string | null }[] {
  const group = appGroup(p, targets);
  return targets.map((t) => {
    const dir = path.join(p.out, 'ios', 'targets', t.name);
    fs.mkdirSync(dir, { recursive: true });
    const infoPlist = path.join(dir, `Info-${platform}.plist`);
    writeIfChanged(infoPlist, targetInfoPlist(p, t, platform, group));
    const e = targetEntitlements(t, group);
    const entitlements = Object.keys(e).length ? path.join(dir, 'target.entitlements') : null;
    if (entitlements) writeIfChanged(entitlements, entitlementsPlist(e));
    return { target: t, dir, infoPlist, entitlements };
  });
}

function writeIfChanged(file: string, text: string) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
}

/**
 * Simulator builds: each target compiled (swiftc, `-application-extension`, starting at NSExtensionMain as Xcode links
 * app extensions) and assembled into `.next-native/ios/targets/<name>/<Module>.appex`, ad-hoc signed. The binary is
 * cached by its inputs in the shared cache, as build-direct.sh's. Returns the .appex folders (NN_PLUGINS).
 */
export async function buildSimTargets(p: Project, o: { config: BuildConfig; verbose?: boolean }): Promise<string[]> {
  const files = writeTargetFiles(p, 'sim');
  if (!files.length) return [];
  const sdk = await output('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path']);
  const swiftc = await output('xcrun', ['swiftc', '--version']).catch(() => '');
  const cache = iosPaths(p).cache;
  fs.mkdirSync(cache, { recursive: true });
  const out: string[] = [];
  for (const { target: t, dir, infoPlist, entitlements } of files) {
    const sources = targetSources(t);
    // the simulator reads entitlements from the executable's __TEXT,__entitlements section (build-direct.sh), with an
    // application-identifier, as Xcode links them; the ad-hoc signature carries none
    const ent = { 'application-identifier': targetBundleId(p, t), ...(entitlements ? targetEntitlements(t, appGroup(p)) : {}) };
    const entFile = path.join(dir, 'sim.entitlements');
    writeIfChanged(entFile, entitlementsPlist(ent));
    const flags = ['-target', `arm64-apple-ios${targetMinIOS(p, t)}-simulator`, '-sdk', sdk, '-swift-version', '5', '-module-name', t.module,
      '-parse-as-library', '-application-extension', ...(o.config === 'release' ? ['-O', '-wmo'] : ['-Onone', '-g']),
      '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', // every kind (Xcode's LD_ENTRY_POINT for app extensions)
      '-Xlinker', '-rpath', '-Xlinker', '@executable_path/../../Frameworks', '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__entitlements', '-Xlinker', entFile];
    const h = createHash('sha256');
    for (const f of sources) h.update(path.basename(f)).update('\0').update(fs.readFileSync(f)).update('\0');
    h.update(flags.join(' ').replaceAll(sdk, '<sdk>').replaceAll(entFile, '<ent>')).update(fs.readFileSync(entFile)).update(swiftc);
    const bin = path.join(cache, `appex-${t.module}-${o.config}-${h.digest('hex').slice(0, 16)}`);
    if (!fs.existsSync(bin)) {
      const stage = fs.mkdtempSync(path.join(cache, 'appex.'));
      try {
        await run('xcrun', ['--sdk', 'iphonesimulator', 'swiftc', ...flags, ...sources, '-o', path.join(stage, t.module)],
          { onLine: o.verbose ? (l) => console.error(`[${t.name}] ${l}`) : undefined })
          .catch((e) => { throw nativeBuildError(e, p.dir, 'Swift'); });
        if (o.config === 'release') await run('xcrun', ['strip', '-S', '-T', '-x', path.join(stage, t.module)]);
        fs.renameSync(path.join(stage, t.module), bin);
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    }
    const appex = path.join(dir, `${t.module}.appex`);
    fs.rmSync(appex, { recursive: true, force: true });
    fs.mkdirSync(appex, { recursive: true });
    fs.copyFileSync(bin, path.join(appex, t.module));
    fs.copyFileSync(infoPlist, path.join(appex, 'Info.plist'));
    await run('plutil', ['-convert', 'binary1', path.join(appex, 'Info.plist')]);
    await run('codesign', ['-s', '-', '--force', '--timestamp=none', appex]);
    out.push(appex);
  }
  return out;
}
