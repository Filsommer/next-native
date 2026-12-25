import { nativeBuildOutput, withProgress } from '../util/progress.ts';
import fs from 'node:fs';
import path from 'node:path';
import { appVersion, iosPaths, pkgDir, type Project } from '../project.ts';
import { CommandError, run } from '../util/exec.ts';
import { nativeBuildError } from '../dev/native-watch.ts';
import { log, UserError } from '../util/log.ts';
import { appLabel } from '../app-icon.ts';
import { keepsDiagnostics, localNetworking, type BuildConfig } from './native-inputs.ts';
import { pickTeam, provisioningProfiles, signingFix, signingIdentities } from './signing.ts';
import { writeXcodeProject } from './xcodeproj.ts';
import { apsEnvironmentProblem, exportOptionsPlist, ipaEntitlements, storeSigningFix, writePrivacyManifest } from './store.ts';
import { appOrientation, iosOrientations } from '../../compiler/web-manifest.ts';
import { usesCamera } from '../permissions.ts';
import { iosEntitlements, iosExtraPlist, iosPackageBuild, iosUrlSchemes } from '../native-packages.ts';
import { targetBundleId, targetMinIOS, targetSources, writeTargetFiles } from './extension-targets.ts';
import { fixedRuntimeRoot, iosRuntime } from './runtime.ts';

export interface XcodeBuildOptions {
  config: BuildConfig;
  bundleDir: string | null;
  extraSwift: string[];
  hash: string;
  /** Hardware UDID of the phone to build for; lets Xcode register it with the team. */
  deviceUdid?: string;
  verbose?: boolean;
  /** native-inputs.ts iosSplash: the launch screen's plist entries, asset catalog, files and Lottie */
  splash?: Awaited<ReturnType<typeof import('./native-inputs.ts').iosSplash>>;
  /** `build ios --archive`: `xcodebuild archive` (Release, generic iOS) into this .xcarchive */
  archivePath?: string;
}

/** Info.plist.in with `__KEY__` replaced by XML-escaped values (as build-direct.sh's `esc` does: "Tom & Jerry"). */
export function fillPlist(template: string, vars: Record<string, string>): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return template.replace(/__([A-Z_]+)__/g, (m, k: string) => (k in vars ? esc(vars[k]) : m));
}

/** Team for automatic signing: next-native.config.json, else the first local Apple Development certificate. */
/** `ios.teamId`, else the team that has registered devices (signing.ts `pickTeam`). */
export async function resolveTeam(p: Project, udid?: string): Promise<string | null> {
  if (p.config.ios.teamId) return p.config.ios.teamId;
  const [profiles, identities] = await Promise.all([provisioningProfiles(), signingIdentities()]);
  return pickTeam(profiles, identities.map((i) => i.teamId), Date.now(), udid);
}

/**
 * Signed device build: generates `.next-native/ios/xcode/<Name>.xcodeproj` over the same runtime
 * sources, Yoga and bundle, runs xcodebuild with automatic signing (DerivedData in ~/.next-native,
 * iosPaths), and copies the product to `.next-native/ios/build/<config>-device/<Name>.app`.
 */
export async function buildWithXcode(p: Project, o: XcodeBuildOptions): Promise<string> {
  const dir = iosPaths(p).xcode;
  const team = await resolveTeam(p, o.deviceUdid);
  fs.mkdirSync(dir, { recursive: true });

  const infoPlist = path.join(dir, 'Info.plist');
  const vars: Record<string, string> = {
    EXEC: p.appName, BUNDLE_ID: p.config.ios.bundleId, APP_NAME: appLabel(p, o.config),
    PLATFORM: 'iPhoneOS', MIN_IOS: p.config.ios.minIOS, VERSION: appVersion(p.config).version, BUILD: String(appVersion(p.config).build), NATIVE_HASH: o.hash,
    LOCAL_NETWORKING: String(localNetworking(p.config.serverUrl, o.config)),
  };
  const template = fs.readFileSync(path.join(pkgDir, 'ios/Templates/Info.plist.in'), 'utf8')
    // (replacer functions: a string replacement would expand `$&` / `$'` in a usage text)
    .replace('__ORIENTATIONS__', () => iosOrientations(appOrientation(p.dir)).map((o) => `<string>${o}</string>`).join(''))
    .replace('__LAUNCH_SCREEN__', () => o.splash?.plist ?? '<key>UILaunchScreen</key><dict/>')
    .replace('__PERMISSIONS__', () => iosExtraPlist(p))
    .replace('<string>nn-__BUNDLE_ID__</string>', (m) => m + iosUrlSchemes()); // more schemes after the deep links' (Go's nngo)
  fs.writeFileSync(infoPlist, fillPlist(template, vars));
  // Linked into the executable so that its UUID differs per app (as build-direct.sh does); named by the bundle id
  // so that another id changes the link flags and Xcode links again.
  const appIdentity = path.join(dir, `app-identity-${p.config.ios.bundleId}`);
  fs.writeFileSync(appIdentity, `${p.config.ios.bundleId}\n`);

  // A folder reference keeps its on-disk name inside the app, so stage the bundle as `nn`.
  const nn = path.join(dir, 'nn');
  fs.rmSync(nn, { recursive: true, force: true });
  if (o.bundleDir) fs.cpSync(o.bundleDir, nn, { recursive: true });

  // packages' frameworks (Xcode picks each slice, links, embeds and signs the dynamic ones) and resources (its catalogs
  // compiled with the splash's into one Assets.car)
  const pkg = await iosPackageBuild(p, 'device', iosPaths(p).cache, { lottie: !!o.splash?.lottie, splashFiles: o.splash?.files ? fs.readdirSync(o.splash.files) : [] });
  const rt = await iosRuntime(p, o.config, 'device');
  // a Release runtime from source compiles from a fixed path (fixedRuntimeRoot): the prebuilt runtime's objects
  let ios = path.join(pkgDir, 'ios');
  if (rt.kind === 'source' && o.config === 'release') {
    const fixed = fixedRuntimeRoot(ios);
    if (fixed) ios = fixed;
    else log.info(`runtime: compiling from ${ios} (its /private/tmp/nn-runtime-… link is another user's: the objects hold this path's length)`);
  }
  const project = writeXcodeProject(dir, {
    name: p.appName,
    bundleId: p.config.ios.bundleId,
    teamId: team,
    minIOS: p.config.ios.minIOS,
    runtimeDir: path.join(ios, 'Runtime'),
    yogaRoot: path.join(ios, 'Vendor/yoga'),
    runtime: rt.kind === 'prebuilt' ? { xcframework: rt.xcframework } : { linkFile: path.join(ios, 'Link/NNAppLink.swift') },
    extraSwift: [...o.extraSwift, ...(o.splash?.lottie?.swift ?? [])],
    bundleDir: o.bundleDir ? nn : null,
    resources: [...(o.splash?.xcassets ? [o.splash.xcassets] : []), ...(o.splash?.files ? fs.readdirSync(o.splash.files).map((f) => path.join(o.splash!.files!, f)) : []),
      ...(pkg ? [...pkg.catalogs, ...pkg.copies] : []), writePrivacyManifest(p)],
    frameworks: pkg?.frameworks.map((f) => ({ path: f.xcframework, embed: f.linkage === 'dynamic' })),
    ldflags: o.splash?.lottie ? [o.splash.lottie.lib] : undefined,
    swiftIncludes: o.splash?.lottie?.includes,
    infoPlist,
    appIdentity,
    diagnostics: keepsDiagnostics(p, o.config),
    noCamera: !usesCamera(p),
    entitlements: iosEntitlements(p),
    // extension targets (native/ios/targets): Xcode builds, embeds and signs each with the app's team
    extensions: writeTargetFiles(p, 'device').map(({ target: t, infoPlist, entitlements }) => ({
      name: t.module, bundleId: targetBundleId(p, t), dir: t.dir, extraSwift: targetSources(t).filter((f) => !t.swift.includes(f)),
      infoPlist, entitlements, minIOS: targetMinIOS(p, t),
    })),
  });

  const configuration = o.config === 'release' ? 'Release' : 'Debug';
  const derived = iosPaths(p).derivedData;
  const destination = o.deviceUdid
    ? ['-destination', `platform=iOS,id=${o.deviceUdid}`, '-allowProvisioningDeviceRegistration']
    : ['-destination', 'generic/platform=iOS'];
  const args = ['-project', project, '-scheme', p.appName, '-configuration', configuration, ...destination,
    '-derivedDataPath', derived, '-allowProvisioningUpdates', ...(team ? [`DEVELOPMENT_TEAM=${team}`] : []),
    ...(o.archivePath ? ['archive', '-archivePath', o.archivePath] : ['build'])];
  if (o.archivePath) fs.rmSync(o.archivePath, { recursive: true, force: true });
  const onLine = nativeBuildOutput('iOS device', o.config, o.verbose);
  try {
    const build = () => run('xcodebuild', args, { onLine });
    if (o.config === 'release') await withProgress(o.archivePath ? 'archiving iOS app' : 'building iOS runtime and app', build,
      rt.kind === 'source' ? 'first runtime compile can take several minutes' : 'linking prebuilt runtime');
    else await build();
  } catch (e) {
    const text = e instanceof CommandError ? e.result.stdout + e.result.stderr : '';
    if (o.archivePath && storeSigningFix(text, team, o.archivePath, 'archive')) {
      // the archive cannot be signed (no account in Xcode, no profile): build it unsigned, so that the user can inspect it
      // and only signing is left (the export needs a signed archive)
      await withProgress('signing unavailable, archiving iOS app unsigned', () =>
        run('xcodebuild', [...args, 'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO'], { onLine }))
        .catch((u) => { throw nativeBuildError(u, p.dir, 'Swift'); });
      throw new UserError(storeSigningFix(text, team, o.archivePath, 'archive')!);
    }
    const fix = text && signingFix(text, team, p.config.ios.bundleId);
    throw fix ? new UserError(fix) : nativeBuildError(e, p.dir, 'Swift');
  }
  if (o.archivePath) return path.join(o.archivePath, 'Products/Applications', `${p.appName}.app`);

  const product = path.join(derived, 'Build/Products', `${configuration}-iphoneos`, `${p.appName}.app`);
  const app = iosPaths(p).app(o.config, 'device');
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(app), { recursive: true });
  fs.cpSync(product, app, { recursive: true, verbatimSymlinks: true });
  return app;
}

/**
 * `build ios --archive`'s second half: `xcodebuild -exportArchive` with an App Store Connect export options plist
 * (store.ts) into `<archive>/../export`, the .ipa's path. Never uploads. A signing failure (no account in Xcode, no
 * distribution certificate) keeps the archive and says what the user does.
 */
export async function exportArchive(p: Project, archive: string, o: { verbose?: boolean } = {}): Promise<string> {
  const team = await resolveTeam(p);
  const out = path.join(path.dirname(archive), 'export');
  const options = path.join(iosPaths(p).xcode, 'ExportOptions.plist');
  fs.mkdirSync(path.dirname(options), { recursive: true });
  fs.writeFileSync(options, exportOptionsPlist(team));
  fs.rmSync(out, { recursive: true, force: true });
  try {
    await run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportPath', out, '-exportOptionsPlist', options, '-allowProvisioningUpdates'],
      { onLine: o.verbose ? (l) => log.child('[xcodebuild]', l) : undefined });
  } catch (e) {
    const text = e instanceof CommandError ? e.result.stdout + e.result.stderr : String(e);
    throw new UserError(storeSigningFix(text, team, archive, 'export') ?? `xcodebuild -exportArchive failed (the archive is ready: ${archive}):\n${text.split('\n').filter((l) => /error/i.test(l)).slice(0, 8).join('\n')}`);
  }
  const ipa = fs.readdirSync(out).find((f) => f.endsWith('.ipa'));
  if (!ipa) throw new Error(`xcodebuild -exportArchive wrote no .ipa to ${out}`);
  const problem = apsEnvironmentProblem(ipaEntitlements(path.join(out, ipa)), path.join(out, ipa));
  if (problem) throw new UserError(problem);
  return path.join(out, ipa);
}
