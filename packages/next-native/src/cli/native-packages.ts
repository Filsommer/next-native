// Packages with native code (SPEC §4.9.1) as the builds take them: the field is read and checked by
// src/compiler/native-packages.ts (the compiler's discovery adds the packages' Swift / Kotlin modules); this file turns
// the rest into each shell's inputs. Nothing here runs for an app without such packages: its shells are MAIN's.
//   iOS:     Info.plist keys (after the usage texts of `permissions`), an entitlements file (build-direct.sh signs the
//            simulator app with it, the Xcode project sets CODE_SIGN_ENTITLEMENTS), frameworks and resources
//            (ios/package-binaries.ts)
//   Android: the manifest fragments (permissions etc. beside the shell's, <application> children), res folders, R8
//            rules and pinned Maven artifacts (artifacts.ts), for build-direct.mjs
import fs from 'node:fs';
import path from 'node:path';
import { aarManifestFragment, entitlementsPlist, manifestFragment, mergeArtifacts, mergeKeys, mergeManifests, nativePackages, plistEntries, type ManifestElement, type NativePackage } from '../compiler/native-packages.ts';
import { pkgDir, type Project } from './project.ts';
import { appPermissions, iosCameraPlist, iosPermissionsPlist, iosSavePhotoPlist } from './permissions.ts';
import { iosSignInEntitlements, iosSignInPlist, signInConfig } from './sign-in.ts';
import { appLinks, iosLinksPlist } from './links.ts';
import { encryptionPlist } from './ios/store.ts';
import { fetchAar, fetchArtifacts } from './android/artifacts.ts';
import { LOTTIE_ARTIFACTS } from './android/lottie.ts';
import { compileAssetCatalog } from './splash.ts';
import { appTargetEntitlements, appTargetPlist } from './ios/extension-targets.ts';
import { embeddableFrameworks, frameworkLinkArgs, packageFrameworks, packageResources, type FrameworkSlice } from './ios/package-binaries.ts';

export { nativePackages, type NativePackage };

/** Info.plist keys the shell sets itself (Info.plist.in, the splash) or the app's config does (`permissions`). */
function takenPlistKeys(p: Project): Record<string, string> {
  const taken: Record<string, string> = {};
  const template = fs.readFileSync(path.join(pkgDir, 'ios/Templates/Info.plist.in'), 'utf8');
  for (const m of template.matchAll(/<key>([^<]+)<\/key>/g)) taken[m[1]] = 'next-native (the shell\'s Info.plist)';
  taken.UILaunchScreen = taken.NNSplash = 'next-native (the splash)';
  taken.NNAccentColor = 'next-native (the Web App Manifest\'s theme_color)';
  // every usage text `permissions` writes (location, motion, microphone), read from what it writes
  for (const m of iosPermissionsPlist(p).matchAll(/<key>([^<]+)<\/key>/g)) taken[m[1]] = 'next-native.config.json "permissions"';
  if (appPermissions(p).camera) taken.NSCameraUsageDescription = 'next-native.config.json "permissions"';
  if (signInConfig(p).configured) taken.NNSignIn = 'next-native.config.json "signIn"';
  if (appLinks(p)) taken.NNLinks = 'next-native.config.json "links"';
  taken.ITSAppUsesNonExemptEncryption = 'next-native.config.json "ios.usesNonExemptEncryption"';
  taken.NNAppGroup = 'next-native (native/ios/targets: the App Group)';
  return taken;
}

/** The packages' Info.plist keys and entitlements, merged and checked. */
export function iosPackageKeys(p: Project, pkgs = nativePackages(p.dir)) {
  return {
    infoPlist: mergeKeys('Info.plist', pkgs.map((k) => ({ name: k.name, values: k.ios.infoPlist })), takenPlistKeys(p)),
    entitlements: mergeKeys('entitlements', [{ name: 'next-native.config.json "signIn" / "passkeys" / "links"', values: iosSignInEntitlements(p) },
      { name: 'native/ios/targets (the App Group)', values: appTargetEntitlements(p) }, ...pkgs.map((k) => ({ name: k.name, values: k.ios.entitlements }))]),
  };
}

/** Info.plist entries beyond the template (build-direct.sh NN_PERMISSIONS, xcodebuild.ts): the usage texts of
 *  `permissions`, the camera's and Save Image's, `signIn` (NNSignIn), `links` (NNLinks), the export-compliance answer (ios/store.ts), then the packages' keys. */
export function iosExtraPlist(p: Project): string {
  const { infoPlist } = iosPackageKeys(p);
  return iosPermissionsPlist(p) + iosCameraPlist(p, infoPlist) + iosSavePhotoPlist(infoPlist) + iosSignInPlist(p) + iosLinksPlist(p) + encryptionPlist(p) + plistEntries(infoPlist) + appTargetPlist(p) + goShellPlist();
}

/** Next Native Go's shell (`NN_GO_SHELL=1`, go/shell): its debug build starts on Go's
 *  home (ios/Runtime/Dev/NNGo.swift) instead of a dev server. */
export const goShell = () => process.env.NN_GO_SHELL === '1';
/** The Showcase tab's session (`NN_GO_SHOWCASE`: the address `go/showcase/scripts/host.sh` prints), in Go's shell only. */
export const goShowcase = () => (goShell() && /^https?:\/\/[^\s<>"]+$/.test(process.env.NN_GO_SHOWCASE ?? '') ? process.env.NN_GO_SHOWCASE! : '');
export const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function goShellPlist(): string {
  if (!goShell()) return '';
  return '<key>NNGo</key><true/>' + (goShowcase() ? `<key>NNGoShowcase</key><string>${xmlText(goShowcase())}</string>` : '');
}
/** The app's URL schemes besides nn-<bundle id> (after it in Info.plist.in's CFBundleURLSchemes): Go's `nngo://`, the QR code
 *  `next-native go` prints (the Camera app opens Go with it, as Expo Go's `exp://`). */
export const GO_SCHEME = 'nngo';
export function iosUrlSchemes(): string {
  return goShell() ? `<string>${GO_SCHEME}</string>` : '';
}

/** `.next-native/ios/entitlements.plist` with the packages' entitlements (written when it changed), or null (none).
 *  Every build, the App Store archive too, signs with a development profile, whose aps-environment Xcode writes over
 *  the file's; the App Store export re-signs with the distribution profile's (production; checked: ios/store.ts). */
export function iosEntitlements(p: Project): string | null {
  const e = iosPackageKeys(p).entitlements;
  const file = path.join(p.out, 'ios', 'entitlements.plist');
  if (!Object.keys(e).length) return null;
  const text = entitlementsPlist(e);
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return file;
}

/** The files of the packages' iOS resources and local frameworks (for the shell's hash; remote ones by SHA-256). */
export function iosPackageFiles(pkgs: NativePackage[]): string[] {
  const list = (p: string) => (fs.statSync(p).isDirectory()
    ? (fs.readdirSync(p, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort()
    : [p]);
  return pkgs.flatMap((k) => k.ios.resources.flatMap(list));
}

export interface IosPackageBuild {
  frameworks: FrameworkSlice[];
  /** swiftc arguments (NN_EXTRA_LINK) */
  link: string[];
  /** .framework folders for the .app's Frameworks/ (NN_EMBED_FRAMEWORKS) */
  embed: string[];
  /** files, folders and bundles for the .app (Xcode: resources) and the packages' asset catalogs */
  copies: string[];
  catalogs: string[];
}

/** The packages' iOS frameworks and resources for one build (null: none, the shell is MAIN's). */
export async function iosPackageBuild(p: Project, platform: 'sim' | 'device', cacheDir: string, o: { lottie?: boolean; splashFiles?: string[] } = {}, pkgs = nativePackages(p.dir)): Promise<IosPackageBuild | null> {
  if (!pkgs.some((k) => k.ios.frameworks.length || k.ios.resources.length)) return null;
  const frameworks = await packageFrameworks(pkgs, platform, cacheDir);
  const lottie = frameworks.find((f) => o.lottie && f.name === 'Lottie');
  if (lottie) throw new Error(`${lottie.owner}: framework Lottie: the app's Lottie (its splash, a Lottie engine it depends on) links next-native's own Lottie (one module named Lottie per app): drop the framework (lottie-web / dotlottie-web draw on it), or use a still splash`);
  const res = packageResources(pkgs, frameworks, p.appName, o.splashFiles);
  return { frameworks, link: frameworkLinkArgs(frameworks), embed: platform === 'sim' ? embeddableFrameworks(frameworks) : [],
    copies: res.copies.map((c) => c.path), catalogs: res.catalogs.map((c) => c.path) };
}

/** The simulator .app's resource folder (NN_RESOURCES_DIR) with the packages' parts: the splash's files, the packages'
 *  files / bundles and ONE Assets.car compiled from the splash's catalog and the packages' (an app has one). */
export function iosPackageResourceDir(p: Project, b: IosPackageBuild, splash: { resources: string | null; xcassets: string | null }): string {
  const dir = path.join(p.out, 'ios', 'package-res');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  if (splash.resources) fs.cpSync(splash.resources, dir, { recursive: true, verbatimSymlinks: true });
  const catalogs = [...(splash.xcassets ? [splash.xcassets] : []), ...b.catalogs];
  if (b.catalogs.length) {
    fs.rmSync(path.join(dir, 'Assets.car'), { force: true });
    compileAssetCatalog(catalogs, dir, 'sim', p.config.ios.minIOS);
  }
  for (const c of b.copies) fs.cpSync(c, path.join(dir, path.basename(c)), { recursive: true, verbatimSymlinks: true });
  return dir;
}

/** What build-direct.mjs adds to the shell's manifest (`<uses-permission>`s the template has already are dropped). */
export function androidPackageManifest(p: Project, applicationId: string, pkgs = nativePackages(p.dir),
  aars: { pkg: string; top: ManifestElement[]; application: ManifestElement[] }[] = []): { top: string; application: string } {
  const template = fs.readFileSync(path.join(pkgDir, 'android/templates/AndroidManifest.xml'), 'utf8');
  const shell = [...template.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]);
  if (appPermissions(p).location) shell.push('android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION');
  if (appPermissions(p).microphone) shell.push('android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS');
  return mergeManifests([...pkgs.filter((k) => k.android.manifest).map((k) => ({ pkg: k.name, ...manifestFragment(k.name, k.android.manifest!, applicationId) })), ...aars], shell);
}

/** The Android files the packages add (for the shell's hash): resources, R8 rules, manifest fragments, local jars. */
export function androidPackageFiles(pkgs: NativePackage[]): string[] {
  const list = (d: string) => (fs.readdirSync(d, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
  return pkgs.flatMap((k) => [
    ...(k.android.resources ? list(k.android.resources) : []),
    ...[k.android.proguard, k.android.manifest].filter((f): f is string => !!f),
    ...k.android.maven.flatMap((a) => (a.file ? [a.file] : [])),
  ]);
}

/** The packages' Maven artifacts, each once (mergeArtifacts): without the ones the Lottie splash links already when
 *  `lottie`, and one file name pinned at two SHA-256 values (also against the splash's) an error. */
export function androidPackageArtifacts(pkgs: NativePackage[], lottie = false) {
  const splash = 'next-native (Lottie)';
  const owners = [
    ...(lottie ? [{ name: splash, artifacts: Object.entries(LOTTIE_ARTIFACTS).map(([name, [url, sha256]]) => ({ name, url, sha256 })) }] : []),
    ...pkgs.map((k) => ({ name: k.name, artifacts: k.android.maven })),
  ];
  return mergeArtifacts(owners).filter((o) => o.owner !== splash);
}

/** The packages' Android build inputs: res folders, R8 rule files and the artifacts' jars (fetched into the shared
 *  cache, by SHA-256; each artifact once, androidPackageArtifacts). A package's `.aar` brings all of it: its classes.jar
 *  and libs/, res/ (its library package's R class generated: NN_R_PACKAGES), its manifest (aarManifestFragment), its
 *  proguard.txt, jni/<abi>/*.so and assets/. `app`: the applicationId and minSdk its manifest is checked against. */
export async function androidPackageInputs(pkgs: NativePackage[], cacheDir: string, o: { lottie?: boolean; app?: { applicationId: string; minSdk: number } } = {}) {
  const jars: string[] = [], resDirs: string[] = [], rules: string[] = [], rPackages: string[] = [];
  const jni: { dir: string; owner: string }[] = [], assets: { dir: string; owner: string }[] = [];
  const manifests: { pkg: string; top: ManifestElement[]; application: ManifestElement[] }[] = [];
  for (const { owner, artifact: a } of androidPackageArtifacts(pkgs, o.lottie)) {
    const dir = path.join(cacheDir, 'maven', a.sha256.slice(0, 16));
    if (!a.name.endsWith('.aar')) { jars.push(...(await fetchArtifacts([a], dir, owner))); continue; }
    const aar = await fetchAar(a, dir, owner);
    const label = `${owner} (${a.name})`;
    jars.push(...aar.jars);
    if (aar.proguard) rules.push(aar.proguard);
    if (aar.jni) jni.push({ dir: aar.jni, owner: label });
    if (aar.assets) assets.push({ dir: aar.assets, owner: label });
    const m = aar.manifest ? aarManifestFragment(owner, a.name, fs.readFileSync(aar.manifest, 'utf8'), o.app?.applicationId ?? '${applicationId}', o.app?.minSdk ?? 1) : null;
    if (m && (m.top.length || m.application.length)) manifests.push({ pkg: label, top: m.top, application: m.application });
    if (aar.res) {
      resDirs.push(aar.res);
      if (m?.package && !rPackages.includes(m.package)) rPackages.push(m.package);
    }
  }
  return {
    resDirs: [...pkgs.flatMap((k) => (k.android.resources ? [k.android.resources] : [])), ...resDirs],
    rules: [...pkgs.flatMap((k) => (k.android.proguard ? [k.android.proguard] : [])), ...rules],
    jars, jni, assets, rPackages, manifests,
  };
}

/** One line per package for `doctor` / `check`: what it brings on each platform. */
export function nativePackageLines(pkgs: NativePackage[], modules: { ios: Record<string, string[]>; android: Record<string, string[]> }): string[] {
  return pkgs.map((k) => {
    const ios = [
      modules.ios[k.name]?.length ? `modules ${modules.ios[k.name].join(', ')}` : '',
      k.ios.frameworks.length ? `framework${k.ios.frameworks.length > 1 ? 's' : ''} ${k.ios.frameworks.map((a) => a.name).join(', ')}` : '',
      k.ios.resources.length ? `resources ${k.ios.resources.map((r) => path.basename(r)).join(', ')}` : '',
      Object.keys(k.ios.infoPlist).length ? `Info.plist ${Object.keys(k.ios.infoPlist).join(', ')}` : '',
      Object.keys(k.ios.entitlements).length ? `entitlements ${Object.keys(k.ios.entitlements).join(', ')}` : '',
    ].filter(Boolean);
    const android = [
      modules.android[k.name]?.length ? `modules ${modules.android[k.name].join(', ')}` : '',
      k.android.manifest ? 'manifest fragment' : '',
      k.android.resources ? 'resources' : '',
      k.android.proguard ? 'R8 rules' : '',
      k.android.maven.length ? `${k.android.maven.length} Maven artifact${k.android.maven.length > 1 ? 's' : ''} (${k.android.maven.map((a) => a.name).join(', ')}${k.android.maven.some((a) => a.name.endsWith('.aar')) ? '; .aar: classes, res, manifest, R8 rules, jni, assets' : ''})` : '',
    ].filter(Boolean);
    return `${k.name}${k.version ? `@${k.version}` : ''}: iOS ${ios.join('; ') || 'nothing'} · Android ${android.join('; ') || 'nothing'}`;
  });
}
