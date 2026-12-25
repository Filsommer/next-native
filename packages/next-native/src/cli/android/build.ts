// `build android`: next build → buildBundle({platform: 'android'}) → android/scripts/build-direct.mjs (no Gradle;
//). The APK is rebuilt only when its inputs changed: their hash is stamped into the
// versionName ("<version>+<hash8>", what `run android` compares with the installed package) and <apk>.nnhash.
import { createHash } from 'node:crypto';
import { nativeBuildOutput, withProgress } from '../util/progress.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { storeSkewWarning } from '../store-next.ts';
import { buildScript as androidBuildScript, keepsDiagnostics, platformHash, PROFILE_WARNING, shellInputs } from '../../../android/scripts/build-direct.mjs';
import { DEFAULT_JS_ENGINE } from '../../../android/scripts/js-engines.mjs';
import { findToolchain, requireTools } from '../../../android/scripts/toolchain.mjs';
import { loadCompiler, reactCompilerNote } from '../compiler.ts';
import { generateAndroidRegistration } from './native-inputs.ts';
import { androidScreenOrientation, appOrientation } from '../../compiler/web-manifest.ts';
import { requireNextApp } from '../link.ts';
import { nextBuild } from '../next.ts';
import { appVersion, nnHome, type Project } from '../project.ts';
import { pruneCache } from '../util/cache.ts';
import { run } from '../util/exec.ts';
import { nativeBuildError } from '../dev/native-watch.ts';
import { hashInputs, listFiles } from '../util/hash.ts';
import { fetchPrebuilt, lockedAndroid, verifyAndroidDir } from '../prebuilt.ts';
import { packageStamp, stampId } from '../version.ts';
import { log, UserError } from '../util/log.ts';
import { appIconInputs, appLabel, DEV_BADGE_SCRIPT, devBadge, resolveAppIcons, writeAndroidAppIcon } from '../app-icon.ts';
import { resolveSplash, splashInputs, usesSplashRoot, writeAndroidSplash, type Splash } from '../splash.ts';
import { lottieAndroid, lottieFiles } from './lottie.ts';
import { lottieUse } from '../lottie.ts';
import { BARCODE_HASH_FILES, barcodeAndroid, linksBarcode } from './barcode.ts';
import { linksPlayReview, PLAY_REVIEW_KOTLIN, playReviewPackage } from './play-review.ts';

/** Lottie's inputs of the shell's hash: its artifact list and the players (with their rules) the app compiles in. */
const lottieHashFiles = (appDir: string, splash: boolean) => {
  const use = lottieUse(appDir, splash);
  if (!use) return [];
  const f = lottieFiles(use);
  return [fileURLToPath(new URL('lottie.ts', import.meta.url)), ...f.kotlin, ...f.rules];
};
import { androidPermissions } from '../permissions.ts';
import { androidSignIn } from '../sign-in.ts';
import { androidLinks } from '../links.ts';
import { androidPackageFiles, androidPackageInputs, androidPackageManifest, nativePackages, goShell, goShowcase, xmlText, GO_SCHEME } from '../native-packages.ts';
import type { Timeline } from '../util/timeline.ts';
import { embedServerDeployment, serverEnvWarning } from '../server-env.ts';
import { signingEnv, withoutUploadKey } from './signing.ts';
import { androidTargetFiles, androidTargetFragments, androidTargetResDirs, androidTargets } from './extension-targets.ts';

export type AndroidConfig = 'debug' | 'release';

/** The activity every next-native shell launches (the runtime's, or the phase A stub's). */
export const SHELL_ACTIVITY = 'dev.nextnative.runtime.MainActivity';

export interface AndroidApp { applicationId: string; minSdk: number; versionCode: number; versionName: string; cleartextHosts: string[] }

/** next-native.config.json `android` with its defaults (applicationId falls back to ios.bundleId). */
export function androidConfig(p: Project): AndroidApp {
  const a = p.config.android ?? {};
  return { applicationId: a.applicationId ?? p.config.ios.bundleId, minSdk: a.minSdk ?? 29, versionCode: a.versionCode ?? appVersion(p.config).build, versionName: a.versionName ?? appVersion(p.config).version,
    cleartextHosts: a.cleartextHosts ?? [] };
}

/** What the shell's manifest gets from the app: the screen orientation (the Web App Manifest's `orientation`, portrait
 *  by default), the hosts it may reach over plain HTTP (`android.cleartextHosts`) and its permissions (`permissions`). */
export function androidManifestEnv(p: Project, aars: Parameters<typeof androidPackageManifest>[3] = []): Record<string, string> {
  // packages with native code (native-packages.ts) and the app's targets (extension-targets.ts: a widget's receiver, a share alias)
  const pkg = androidPackageManifest(p, androidConfig(p).applicationId, undefined, [...aars, ...androidTargetFragments(p)]);
  // Next Native Go's shell (NN_GO_SHELL, native-packages.ts goShell): its home instead of a dev server (dev/NNGo.kt), and
  // plain HTTP to any computer's `next-native go` session on the LAN
  if (goShell()) {
    // each project opens in its own activity over Go's home (dev/NNGoProject.kt): a pushed screen, the system's predictive back to the list
    const orientation = androidScreenOrientation(appOrientation(p.dir, () => {}));
    pkg.application = `${pkg.application ?? ''}\n    <meta-data android:name="dev.nextnative.go" android:value="true" />` +
      `\n    <activity android:name="dev.nextnative.dev.NNGoProject" android:exported="false"${orientation ? ` android:screenOrientation="${xmlText(orientation)}"` : ''}` +
      ` android:configChanges="keyboard|keyboardHidden|orientation|screenLayout|screenSize|smallestScreenSize|uiMode|density|fontScale|layoutDirection|locale"` +
      ` android:windowSoftInputMode="stateHidden|adjustResize" />` +
      (goShowcase() ? `\n    <meta-data android:name="dev.nextnative.go.showcase" android:value="${xmlText(goShowcase())}" />` : '');
    // the home screen's icon starts NNGoLauncher: a start of Go's home (singleTask) would finish the project's activity
    return { ...androidManifestEnvOf(p, pkg), NN_CLEARTEXT_HOSTS: '*', NN_EXTRA_SCHEMES: GO_SCHEME, NN_LAUNCHER: 'dev.nextnative.dev.NNGoLauncher' };
  }
  return androidManifestEnvOf(p, pkg);
}

function androidManifestEnvOf(p: Project, pkg: ReturnType<typeof androidPackageManifest>): Record<string, string> {
  return { NN_ORIENTATION: androidScreenOrientation(appOrientation(p.dir, (m) => log.warn(m))), NN_CLEARTEXT_HOSTS: androidConfig(p).cleartextHosts.join(','),
    NN_PERMISSIONS: androidPermissions(p), NN_SIGN_IN: androidSignIn(p, androidConfig(p).applicationId), ...(androidLinks(p) ? { NN_LINKS: androidLinks(p) } : {}), ...(pkg.top ? { NN_MANIFEST_TOP: pkg.top } : {}), ...(pkg.application ? { NN_MANIFEST_APPLICATION: pkg.application } : {}) };
}

/** A release build whose serverUrl is plain HTTP can reach it only when its host is in `android.cleartextHosts`
 *  (Android refuses cleartext HTTP by default). */
/** An app whose config has a `bench` block keeps the bench / trace probes in release builds (build-direct.mjs
 *  NN_DIAGNOSTICS, release-diagnostics-size; iOS: native-inputs.ts keepsDiagnostics). */
function diagnosticsEnv(p: Project): Record<string, string> {
  return p.config.bench ? { NN_DIAGNOSTICS: '1' } : {};
}

export function cleartextWarning(p: Project, config: AndroidConfig): string | null {
  const url = p.config.serverUrl;
  if (config !== 'release' || !url?.startsWith('http://')) return null;
  const host = new URL(url).hostname.toLowerCase();
  if (androidConfig(p).cleartextHosts.some((h) => h.toLowerCase() === host)) return null;
  return `serverUrl ${url} is plain HTTP: a release build cannot reach it (Android blocks cleartext). Serve it over HTTPS, or add "${host}" to android.cleartextHosts in next-native.config.json.`;
}

/** Generated output under `.next-native/android/`; runtime caches are app-independent (~/.next-native/cache/android). */
export function androidPaths(p: Project) {
  const dir = path.join(p.out, 'android');
  return {
    generated: path.join(dir, 'generated'),
    bundle: path.join(dir, 'bundle-release'),
    cache: process.env.NN_CACHE_DIR ?? path.join(nnHome, 'cache', 'android'),
    apk: (config: AndroidConfig, abi = 'arm64-v8a') => path.join(dir, 'build', config, `${p.appName}-${abi}.apk`),
    aab: (config: AndroidConfig) => path.join(dir, 'build', config, `${p.appName}.aab`),
  };
}

export interface AndroidBuild {
  apk: string;
  aab: string | null;
  hash: string;
  versionName: string;
  cached: boolean;
  /** build-direct.mjs's result line, when it ran */
  result?: { ms: number; bytes: number; shell: 'stub' | 'runtime'; cached: Record<string, boolean>; steps: Record<string, number> };
}

/** next build → the Android bundle in `.next-native/android/bundle-release`. */
/** Stops with the missing pieces before next dev / next build start, not after (the shell compiles Kotlin and C++). */
export function requireAndroidToolchain(env = process.env): void {
  try {
    requireTools(findToolchain(env), ['sdk', 'platform', 'buildTools', 'ndk', 'javaHome', 'kotlinc', 'stdlib']);
  } catch (e) {
    throw new UserError(`${(e as Error).message}; next-native doctor lists what it finds`);
  }
}

/** `unsignedUpdates`: a debug or preview build, which adopts unsigned deployments too; store builds never do (ota-signing.ts). */
export async function bundleAndroid(p: Project, o: { skipNextBuild: boolean; serverDeployment?: boolean; verbose: boolean; unsignedUpdates?: boolean; aab?: boolean }, tl: Timeline) {
  requireNextApp(p.dir, 'build', { installed: true });
  const compiler = await tl.step('load compiler', loadCompiler);
  // (before next build: the deployment it publishes is signed with the new key)
  const keyNote = o.unsignedUpdates ? null : await (await import('../commands/ota.ts')).ensureSigningKey(p);
  if (keyNote) log.info(keyNote);
  if (!o.skipNextBuild) await tl.stage('next build', () => nextBuild(p, o.verbose));
  const bundleDir = androidPaths(p).bundle;
  const bundle = await tl.stage(
    'bundle (android)',
    () => compiler.buildBundle({ projectDir: p.dir, outDir: bundleDir, mode: 'release', serverUrl: p.config.serverUrl, platform: 'android', unsignedUpdates: o.unsignedUpdates }),
    (r) => `${Object.keys(r.manifest.routes).length} routes, islands ${r.manifest.islands ? `yes (${process.env.NN_JS_ENGINE || DEFAULT_JS_ENGINE})` : 'none'}`,
  );
  for (const w of bundle.warnings) log.warn(w);
  if (o.serverDeployment) await tl.stage("the server's deployment", () => embedServerDeployment({ projectDir: p.dir, dir: bundleDir, serverUrl: p.config.serverUrl,
    initialRoute: p.config.initialRoute, platform: 'android', manifest: bundle.manifest as never }), (r) => `${r.key}: ${r.files} files, ${r.pages} pages (${Math.round(r.bytes / 1024)} KB)`);
  // this build's deployment, deployed, would not reach the store app (a store build replaces it: recorded after)
  const skew = o.aab ? null : storeSkewWarning(p.dir, (bundle.manifest as { next?: string | null }).next ?? null, 'android');
  if (skew) log.warn(skew);
  // the NEXT_PUBLIC_* values embedded against the server's deployment (best effort, a few seconds at most)
  const envWarning = await serverEnvWarning({ projectDir: p.dir, serverUrl: p.config.serverUrl, initialRoute: p.config.initialRoute, platform: 'android',
    embedded: (bundle.manifest as { publicEnv?: Record<string, string> }).publicEnv, deployment: (bundle.manifest as { deployment?: string }).deployment });
  if (envWarning) log.warn(envWarning);
  if (bundle.baked) log.info(compiler.bakeSummary(bundle.baked));
  if (bundle.remoteFonts) log.info(bundle.remoteFonts);
  if (bundle.webApisLeftOut?.length && compiler.webApisNote) log.info(compiler.webApisNote(bundle.webApisLeftOut));
  const note = bundle.reactCompiler?.missing ? null : reactCompilerNote(bundle.reactCompiler, o.verbose);
  if (note) log.info(note);
  return bundleDir;
}

/**
 * Hash of everything that goes into the APK (the shell's sources, toolchain, identity, the app's Kotlin, and the bundle
 * unless `hashBundle: false`: the dev shell, whose embedded bundle is only a first-launch snapshot).
 */
function androidHashes(p: Project, o: { config: AndroidConfig; bundleDir: string | null; aab: boolean; extraKotlin?: string[]; hashBundle?: boolean;
  env?: Record<string, string>; toolchain?: ReturnType<typeof findToolchain>; splash?: Splash; packages?: ReturnType<typeof nativePackages> }) {
  const a = androidConfig(p);
  const env = withoutUploadKey(o.config, { ...process.env, ...androidManifestEnv(p), ...diagnosticsEnv(p), ...o.env });
  const tc = o.toolchain ?? findToolchain(env);
  // whether build-direct.mjs adds the ART baseline profile (release, NN_BASELINE_PROFILE not 0, profgen found)
  const profile = o.config === 'release' && env.NN_SHELL !== 'stub' && env.NN_BASELINE_PROFILE !== '0' && !!tc.profgenJar && !!tc.profgenJavaHome;
  const resolved = o.splash ?? resolveSplash(p, (m) => log.warn(m));
  const splash = splashInputs(resolved);
  const icon = appIconInputs({ ios: null, android: resolveAppIcons(p, () => {}).android });
  const files = [...icon.files, fileURLToPath(new URL('../app-icon.ts', import.meta.url)), ...(devBadge(p, o.config) ? [DEV_BADGE_SCRIPT] : []), ...shellInputs(), ...(o.extraKotlin ?? []), ...lottieHashFiles(p.dir, resolved.animation?.kind === 'lottie'), ...BARCODE_HASH_FILES, ...(o.bundleDir && o.hashBundle !== false ? listFiles(o.bundleDir) : []), ...splash.files,
    fileURLToPath(new URL('../splash.ts', import.meta.url)), ...androidPackageFiles(o.packages ?? nativePackages(p.dir)), ...androidTargetFiles(androidTargets(p.dir))];
  const flags = [`next-native=${stampId(packageStamp())}`, o.config, appLabel(p, o.config), icon.key, devBadge(p, o.config) ? 'dev-badge' : '', a.applicationId, String(a.minSdk), String(a.versionCode), a.versionName, o.aab ? 'aab' : '',
    String(env.NN_TARGET_SDK ?? 36), tc.platform ? platformHash(tc) : '', String(tc.kotlinVersion), String(tc.ndkVersion), path.basename(String(tc.buildTools)), env.NN_SHELL ?? '',
    env.NN_JS_ENGINE || DEFAULT_JS_ENGINE, env.NN_HERMES_VARIANT ?? '', env.NN_JS_BYTECODE ?? '', env.NN_ORIENTATION ?? '', env.NN_CLEARTEXT_HOSTS ?? '', env.NN_PERMISSIONS ?? '', env.NN_SIGN_IN ?? '', ...(env.NN_LINKS ? [`links=${env.NN_LINKS}`] : []),
    splash.key, usesSplashRoot(o.bundleDir) ? 'splash-root' : '', keepsDiagnostics(o.config, env) ? '' : 'strip-diagnostics'];
  // Both keep diagnostics, but one adds the test driver and the other changes the manifest.
  if (env.NN_TEST_HOOKS === '1') flags.push('test-hooks');
  if (env.NN_DEBUGGABLE === '1') flags.push('debuggable');
  // prebuilt runtime artifacts (build-direct.mjs NN_PREBUILT_DIR): built by this NDK and kotlinc they are the bytes a
  // source build makes (the APK is the same, its hash too); built by others they are not, so the set counts
  const prebuilt = env.NN_PREBUILT !== '0' && env.NN_PREBUILT_DIR && path.join(env.NN_PREBUILT_DIR, 'android/manifest.json');
  if (prebuilt && fs.existsSync(prebuilt)) {
    try {
      const text = fs.readFileSync(prebuilt, 'utf8');
      const built = (JSON.parse(text) as { built?: { ndk?: string; kotlin?: string } }).built;
      if (built?.ndk !== tc.ndkVersion || built?.kotlin !== tc.kotlinVersion) flags.push(`prebuilt=${createHash('sha256').update(text).digest('hex')}`);
    } catch { /* buildAndroidShell reports an unusable local manifest */ }
  }
  // the same for the package core pins (src/cli/prebuilt.ts), downloaded when a build runs: by its tarball's hash
  const locked = lockedAndroid(o.config, keepsDiagnostics(o.config, env), env);
  if (locked && (locked.lock.ndk !== tc.ndkVersion || locked.lock.kotlin !== tc.kotlinVersion)) flags.push(`prebuilt=${locked.pkg.sha256}`);
  // packages with native code: the manifest they add and their artifacts (by checksum)
  const pkgs = o.packages ?? nativePackages(p.dir);
  // the upload key (signing.ts; release builds only): another key (also a new one at the same path), another signature
  if (env.NN_KEYSTORE) flags.push(`key=${env.NN_KEYSTORE}:${env.NN_KEY_ALIAS ?? ''}:${fs.existsSync(env.NN_KEYSTORE) ? createHash('sha256').update(fs.readFileSync(env.NN_KEYSTORE)).digest('hex') : ''}`);
  if (pkgs.length || env.NN_MANIFEST_APPLICATION) flags.push(env.NN_MANIFEST_TOP ?? '', env.NN_MANIFEST_APPLICATION ?? '', ...pkgs.flatMap((k) => k.android.maven.map((a) => a.sha256)));
  // Hash the bundle only once. A failed profgen must leave the same stamp as NN_BASELINE_PROFILE=0.
  const unprofiledHash = hashInputs(files, p.dir, flags);
  const hash = profile ? hashInputs([], p.dir, [unprofiledHash, 'baseline-profile']) : unprofiledHash;
  return { hash, unprofiledHash, profile };
}

export function androidHash(p: Project, o: Parameters<typeof androidHashes>[1]): string {
  return androidHashes(p, o).hash;
}

/**
 * Builds the APK (and AAB) unless the one at the output path carries the same hash. `extraKotlin`: the app's Kotlin
 * (native-inputs.ts); `env`: extra build-direct.mjs variables that are part of the shell's identity (the engine variant);
 * `buildEnv`: more, awaited only when a build runs (`dev android`: NN_BUILD_SERVER once the compile JVM listens);
 * `apk`: another output path (the dev shell's).
 */
export async function buildAndroidShell(p: Project, o: { config: AndroidConfig; bundleDir: string | null; aab: boolean; verbose: boolean;
  extraKotlin?: string[]; hashBundle?: boolean; env?: Record<string, string>; buildEnv?: () => Promise<Record<string, string>>; apk?: string }): Promise<AndroidBuild> {
  const paths = androidPaths(p);
  const a = androidConfig(p);
  const apk = o.apk ?? paths.apk(o.config);
  const aab = o.aab ? paths.aab(o.config) : null;
  const splash = resolveSplash(p, (m) => log.warn(m));
  const icon = resolveAppIcons(p, (m) => log.warn(m)).android;
  const badge = devBadge(p, o.config);
  if (icon || badge) log.info(`icon: ${icon?.from ?? 'the placeholder'}${badge ? ', DEV badge' : ''}`);
  const use = lottieUse(p.dir, splash.animation?.kind === 'lottie'); // the splash's and the components' (../lottie.ts)
  const lottie = use ? await lottieAndroid(paths.cache, use) : null;
  if (o.config === 'release' && o.bundleDir) p.nativeUse = (await loadCompiler()).nativeUse(p.dir, o.bundleDir); // (the framework modules its client code calls)
  const review = linksPlayReview(o.config, p.nativeUse); // app-store's requestReview: Play In-App Review (play-review.ts)
  const packages = [...nativePackages(p.dir), ...(review ? [playReviewPackage()] : [])];
  const pkg = packages.length ? await androidPackageInputs(packages, paths.cache, { lottie: !!lottie, app: a }) : null; // packages with native code
  const manifestEnv = androidManifestEnv(p, pkg?.manifests); // with their .aars' manifests
  const barcode = linksBarcode(o.config, p.nativeUse) ? await barcodeAndroid(paths.cache) : null; // BarcodeDetector's ZXing (barcode.ts)
  const extraKotlin = [...(o.extraKotlin ?? (await generateAndroidRegistration(p))), ...(lottie?.kotlin ?? []), ...(barcode?.kotlin ?? []), ...(review ? PLAY_REVIEW_KOTLIN : [])];
  const signing = signingEnv(p, o.config); // release: the upload key of android.signing / NN_KEYSTORE
  const { hash, unprofiledHash, profile } = androidHashes(p, { ...o, env: { ...manifestEnv, ...signing, ...o.env }, extraKotlin, splash, packages });
  const versionName = (h: string) => `${a.versionName}+${h.slice(0, 8)}`;
  const stamp = `${apk}.nnhash`;
  if (fs.existsSync(apk) && (!aab || fs.existsSync(aab)) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === hash) {
    const dm = fs.statSync(apk.replace(/\.apk$/, '.dm'), { throwIfNoEntry: false });
    if (profile ? dm?.isFile() && dm.size > 0 : !dm) return { apk, aab, hash, versionName: versionName(hash), cached: true };
  }
  const warning = cleartextWarning(p, o.config);
  if (warning) log.warn(warning);
  // the runtime's libraries and Kotlin prebuilt (core's prebuilt.json): downloaded on the first build that needs them;
  // without them (offline, a failed download) build-direct.mjs compiles them, as it always did
  const inputs = { ...process.env, ...diagnosticsEnv(p), ...o.env };
  const locked = lockedAndroid(o.config, keepsDiagnostics(o.config, inputs), inputs);
  let dir = inputs.NN_PREBUILT_DIR;
  let reason = 'no matching prebuilt runtime';
  if (inputs.NN_PREBUILT === '0') {
    dir = undefined;
    reason = 'NN_PREBUILT=0';
  } else if (dir) {
    const bad = verifyAndroidDir(dir);
    if (bad) { dir = undefined; reason = bad; }
  } else if (locked) {
    const fetched = await fetchPrebuilt(locked.pkg, { platform: 'android', what: 'Android runtime', verify: verifyAndroidDir });
    if ('dir' in fetched) dir = fetched.dir;
    else reason = fetched.reason;
  }
  if (!dir) log.info(`runtime: from source (${reason})`);
  const env = withoutUploadKey(o.config, {
    ...process.env,
    ...manifestEnv,
    ...diagnosticsEnv(p),
    ...signing,
    ...o.env,
    ...(await o.buildEnv?.()),
    NN_CONFIG: o.config,
    NN_BUILD_PROGRESS: o.config === 'debug' ? '1' : '',
    NN_OUT_APK: apk,
    NN_BUNDLE_DIR: o.bundleDir ?? '',
    NN_APPLICATION_ID: a.applicationId,
    NN_APP_NAME: appLabel(p, o.config),
    NN_MIN_SDK: String(a.minSdk),
    NN_VERSION_CODE: String(a.versionCode),
    NN_VERSION_NAME: a.versionName,
    NN_NATIVE_HASH: hash,
    NN_UNPROFILED_HASH: unprofiledHash,
    NN_CACHE_DIR: paths.cache,
    NN_ACTIVITY: SHELL_ACTIVITY,
    NN_EXTRA_KOTLIN: extraKotlin.join('\n'),
    NN_SPLASH_RES: writeAndroidSplash(splash, path.join(p.out, 'android', 'splash'), usesSplashRoot(o.bundleDir)) ?? '',
    NN_EXTRA_JARS: [...(lottie?.jars ?? []), ...(barcode?.jars ?? []), ...(pkg?.jars ?? [])].join('\n'),
    NN_EXTRA_RULES: [...(lottie?.rules ?? []), ...(barcode?.rules ?? []), ...(pkg?.rules ?? [])].join('\n'),
    // the app's icon (app-icon.ts) over the template's ic_launcher, then the packages' resources
    NN_EXTRA_RES: [writeAndroidAppIcon(icon, path.join(p.out, 'android', 'icon'), devBadge(p, o.config)), ...(pkg?.resDirs ?? []), ...androidTargetResDirs(androidTargets(p.dir))].filter(Boolean).join('\n'),
    // packages' .aars: their library packages' R classes, jni libraries and assets (none: MAIN's inputs)
    ...(pkg?.rPackages.length ? { NN_R_PACKAGES: pkg.rPackages.join(':') } : {}),
    ...(pkg?.jni.length ? { NN_EXTRA_JNI: pkg.jni.map((j) => `${j.dir}\t${j.owner}`).join('\n') } : {}),
    ...(pkg?.assets.length ? { NN_EXTRA_ASSETS: pkg.assets.map((j) => `${j.dir}\t${j.owner}`).join('\n') } : {}),
    ...(aab ? { NN_AAB: '1', NN_OUT_AAB: aab } : {}),
    NN_PREBUILT_DIR: dir ?? '',
  });
  const onLine = nativeBuildOutput('Android', o.config, o.verbose) ?? ((line: string) => {
    if (line.startsWith(PROFILE_WARNING)) log.warn(line);
  });
  const build = () => run(process.execPath, [androidBuildScript], { env, cwd: p.dir, onLine });
  const { stdout } = await (o.config === 'release'
    ? withProgress('building Android runtime and app', build, env.NN_PREBUILT_DIR ? 'using matching prebuilt runtime files' : 'first runtime compile can take several minutes')
    : build()).catch((e) => { throw nativeBuildError(e, p.dir, 'Kotlin'); });
  pruneCache(paths.cache);
  const line = stdout.split('\n').findLast((l) => l.startsWith('NN_BUILD_RESULT '));
  const result = line ? JSON.parse(line.slice('NN_BUILD_RESULT '.length)) : undefined;
  if (dir && result?.prebuilt) {
    log.info(result.prebuilt.length ? `runtime: prebuilt (${result.prebuilt.join(', ')})` : 'runtime: from source (no matching prebuilt artifacts)');
  }
  const actualHash = result?.dm === null ? unprofiledHash : hash;
  return { apk, aab, hash: actualHash, versionName: versionName(actualHash), cached: false, result };
}

export function androidShellNote(b: AndroidBuild): string {
  if (b.cached) return `unchanged (${b.hash})`;
  const r = b.result;
  if (!r) return b.hash;
  const hits = Object.entries(r.cached).filter(([, hit]) => hit).map(([k]) => k);
  return `${b.hash}, ${r.shell === 'stub' ? 'phase A stub shell, ' : ''}${(r.bytes / 1e6).toFixed(2)} MB${hits.length ? `, cache hit: ${hits.join(', ')}` : ''}`;
}
