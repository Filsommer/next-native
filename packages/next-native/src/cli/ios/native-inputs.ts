import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Compiler } from '../compiler.ts';
import { appVersion, iosPaths, pkgDir, type Project } from '../project.ts';
import { output } from '../util/exec.ts';
import { hashInputs, listFiles } from '../util/hash.ts';
import { log } from '../util/log.ts';
import { appOrientation, iosOrientations } from '../../compiler/web-manifest.ts';
import { appIconInputs, appLabel, DEV_BADGE_SCRIPT, devBadge, IOS_ICON_PLIST, resolveAppIcons, writeIosAppIcon } from '../app-icon.ts';
import { compileAssetCatalog, resolveSplash, splashInputs, writeIosSplash, type Splash } from '../splash.ts';
import { LOTTIE_SCRIPT, lottieIos, lottiePlayers } from './lottie.ts';
import { lottieUse } from '../lottie.ts';
import { readPlistKey } from './simctl.ts';
import { iosExtraPlist, iosPackageFiles, iosPackageKeys, nativePackages } from '../native-packages.ts';
import { resolveTeam } from './xcodebuild.ts';
import { usesCamera } from '../permissions.ts';
import { privacyManifest } from './store.ts';
import { packageStamp, stampId } from '../version.ts';
import { targetHashInputs } from './extension-targets.ts';

export type BuildConfig = 'debug' | 'release';
export type Platform = 'sim' | 'device';

/** The native build contract script (SPEC §4.7). NN_BUILD_SCRIPT overrides it (tests, spikes). */
export const buildScript = process.env.NN_BUILD_SCRIPT ?? path.join(pkgDir, 'ios/scripts/build-direct.sh');

/** Framework sources compiled into every shell (runtime, Yoga, Info.plist template). */
export const runtimeDirs = ['ios/Runtime', 'ios/Link', 'ios/Vendor', 'ios/Templates'].map((d) => path.join(pkgDir, d));

/** An iOS release build, its bundle made: what it compiles in of the framework's modules and the camera (compiler/native-use.ts). */
export function setNativeUse(p: Project, compiler: Compiler, bundleDir: string): void {
  p.nativeUse = compiler.nativeUse(p.dir, bundleDir);
  if (!usesCamera(p)) log.info('camera: left out (no code of the app opens it); next-native.config.json "permissions": { "camera": "<why>" } keeps it');
}

/**
 * Discovers native modules/overrides and writes NNGenerated.swift (only when its content
 * changed, to keep downstream mtimes stable). Returns every extra Swift file for the build.
 */
export async function generateRegistration(p: Project, compiler: Compiler): Promise<string[]> {
  const d = await compiler.discoverNative(p.dir, p.nativeUse);
  const file = path.join(iosPaths(p).generated, 'NNGenerated.swift');
  writeIfChanged(file, compiler.generateRegistration(d));
  const sources = [...d.swiftFiles, ...d.modules.map((m) => m.file), ...d.overrides.map((o) => o.file)];
  return [file, ...new Set(sources.map((f) => path.resolve(p.dir, f)))];
}

export function writeIfChanged(file: string, content: string): boolean {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

let toolchain: Promise<string> | undefined;

/** Xcode build number ("17E202"): pins swiftc, clang and SDK versions without running them. */
export function toolchainId(): Promise<string> {
  return (toolchain ??= (async () => {
    const dev = process.env.DEVELOPER_DIR ?? (await output('xcode-select', ['-p']));
    return (await readPlistKey(path.join(dev, '../version.plist'), 'ProductBuildVersion')) ?? dev;
  })());
}

export interface HashOptions {
  config: BuildConfig;
  platform: Platform;
  extraSwift: string[];
  /** Release apps embed the bundle, so it is part of their identity; the dev shell ignores it. */
  bundleDir?: string;
  /** The phone a device build is for (it picks the team when ios.teamId is null) */
  deviceUdid?: string;
  /** The app's splash (appSplash), when the caller resolved it already */
  splash?: Splash;
}

/** Hash of everything that ends up in the shell binary/bundle (ios.md §4.5 cache key). */
/** Info.plist's UISupportedInterfaceOrientations (space-separated) from the app's Web App Manifest `orientation`
 *  (app/manifest.ts; portrait by default). */
export function orientationList(p: Project): string {
  return iosOrientations(appOrientation(p.dir, (m) => log.warn(m))).join(' ');
}

/** The app's splash (splash.ts), resolved once per build. */
export function appSplash(p: Project): Splash {
  return resolveSplash(p, (m) => log.warn(m));
}

/**
 * The splash as an iOS build takes it, written under `.next-native/ios/splash`: the Info.plist entries (UILaunchScreen,
 * NNSplash), the asset catalog (compiled to `res/Assets.car` for build-direct.sh; Xcode compiles it for devices), the
 * files the app gets, and a Lottie animation's player and library (lottie.ts).
 */
export async function iosSplash(p: Project, s: Splash, platform: Platform, config: BuildConfig) {
  const dir = path.join(p.out, 'ios', 'splash');
  const w = writeIosSplash(s, dir);
  // the app's icon (app-icon.ts): an AppIcon set in the same catalog (an app compiles one Assets.car); a debug build's
  // with the DEV badge
  const icon = resolveAppIcons(p, (m) => log.warn(m)).ios, badge = devBadge(p, config);
  if ((icon || badge) && writeIosAppIcon(icon, (w.xcassets ??= path.join(dir, 'Splash.xcassets')), badge)) {
    w.plist += IOS_ICON_PLIST;
    log.info(`icon: ${icon?.from ?? 'none'}${badge ? ', DEV badge' : ''}`);
  }
  const res = path.join(dir, 'res');
  if (platform === 'sim' && w.xcassets) compileAssetCatalog(w.xcassets, res, platform, p.config.ios.minIOS);
  if (w.files) fs.cpSync(w.files, res, { recursive: true });
  const use = lottieUse(p.dir, s.animation?.kind === 'lottie'); // the splash's and the components' (lottie.ts)
  const lottie = use ? await lottieIos(platform, iosPaths(p).cache, p.config.ios.minIOS, use) : null;
  return { plist: w.plist, resources: fs.existsSync(res) ? res : null, xcassets: w.xcassets, files: w.files, lottie };
}

/** Files and settings of the splash that the shell's hash takes, with Lottie's library and players (lottie.ts). */
export function splashHashInputs(s: Splash, appDir: string): { files: string[]; flags: string[] } {
  const i = splashInputs(s);
  const use = lottieUse(appDir, s.animation?.kind === 'lottie');
  return { files: [...i.files, ...(use ? [LOTTIE_SCRIPT, ...lottiePlayers(use)] : [])], flags: [i.key] };
}

/** Info.plist NSAllowsLocalNetworking (security-review F9): plain HTTP to IP addresses, `.local` and unqualified hosts in
 *  dev and test-hook builds and when the app's own serverUrl is plain HTTP (preview, a LAN server: shell-build.ts
 *  atsWarning); a release app of an https server refuses it, as Safari blocks an https page's plain-HTTP loads. */
export function localNetworking(serverUrl: string | null | undefined, config: BuildConfig): boolean {
  return config === 'debug' || process.env.NN_TEST_HOOKS === '1' || !!serverUrl?.startsWith('http://');
}

/** Whether the build keeps the bench / trace probes (release-diagnostics-size; build-direct.sh / Xcode's Release config
 *  define NN_STRIP_DIAGNOSTICS otherwise): debug builds, NN_DIAGNOSTICS=1 (bench builds), NN_TEST_HOOKS=1, or an app
 *  whose config has a `bench` block (NNScreenMarks). Android's twin: build-direct.mjs keepsDiagnostics. */
export function keepsDiagnostics(p: Project, config: BuildConfig): boolean {
  return config === 'debug' || process.env.NN_DIAGNOSTICS === '1' || process.env.NN_TEST_HOOKS === '1' || !!p.config.bench;
}

export async function nativeHash(p: Project, o: HashOptions): Promise<string> {
  // The builder is an input too: build-direct.sh for simulators, the Xcode project generator for devices.
  const builder = o.platform === 'sim' ? [buildScript, path.join(pkgDir, 'ios/scripts/build-runtime.sh')] : ['xcodeproj.ts', 'xcodebuild.ts'].map((f) => fileURLToPath(new URL(f, import.meta.url)));
  const splash = splashHashInputs(o.splash ?? appSplash(p), p.dir);
  const icon = appIconInputs({ ios: resolveAppIcons(p, () => {}).ios, android: null });
  const files = [...runtimeDirs.flatMap((d) => listFiles(d)), ...o.extraSwift, ...builder, ...splash.files, fileURLToPath(new URL('../splash.ts', import.meta.url)),
    ...icon.files, fileURLToPath(new URL('../app-icon.ts', import.meta.url)), ...(devBadge(p, o.config) ? [DEV_BADGE_SCRIPT] : [])];
  if (o.bundleDir) files.push(...listFiles(o.bundleDir));
  const { config: c } = p;
  // a device build is signed for a team: another team (config or keychain) needs another build
  const team = o.platform === 'device' ? `team=${await resolveTeam(p, o.deviceUdid)}` : '';
  // the package's stamp (version.ts): an updated next-native always rebuilds the shell
  const flags = [`next-native=${stampId(packageStamp())}`, o.config, o.platform, appLabel(p, o.config), icon.key, devBadge(p, o.config) ? 'dev-badge' : '', c.ios.bundleId, c.ios.minIOS, await toolchainId(), team, orientationList(p), ...splash.flags,
    iosExtraPlist(p), `privacy=${JSON.stringify(privacyManifest(p))}`, `local-networking=${localNetworking(c.serverUrl, o.config)}`,
    ...(c.version !== undefined || c.build !== undefined ? [`version=${appVersion(c).version} (${appVersion(c).build})`] : []),
    ...(process.env.NN_TEST_HOOKS === '1' ? ['test-hooks'] : []), // (build-direct.sh -DNN_TEST_HOOKS)
    ...(keepsDiagnostics(p, o.config) ? [] : ['strip-diagnostics']), ...(usesCamera(p) ? [] : ['no-camera'])];
  // packages with native code: their entitlements (Info.plist keys are in iosExtraPlist)
  const entitlements = iosPackageKeys(p).entitlements;
  if (Object.keys(entitlements).length) flags.push(`entitlements=${JSON.stringify(entitlements)}`);
  // their frameworks (by SHA-256) and resources
  const pkgs = nativePackages(p.dir);
  const frameworks = pkgs.flatMap((k) => k.ios.frameworks.map((a) => a.sha256));
  if (frameworks.length) flags.push(`frameworks=${frameworks.join(',')}`);
  files.push(...iosPackageFiles(pkgs));
  // extension targets (native/ios/targets): their files, the helpers they compile
  const targets = targetHashInputs(p);
  files.push(...targets.files);
  flags.push(...targets.flags);
  // Paths relative to the project keep the hash stable across checkouts of the same tree.
  return hashInputs(files, p.dir, flags);
}
