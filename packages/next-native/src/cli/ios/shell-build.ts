import { nativeBuildOutput, withProgress } from '../util/progress.ts';
import fs from 'node:fs';
import path from 'node:path';
import { appVersion, iosPaths, type Project } from '../project.ts';
import { pruneCache } from '../util/cache.ts';
import { run } from '../util/exec.ts';
import { nativeBuildError } from '../dev/native-watch.ts';
import { log } from '../util/log.ts';
import { appLabel } from '../app-icon.ts';
import type { Splash } from '../splash.ts';
import { appSplash, buildScript, iosSplash, keepsDiagnostics, localNetworking, nativeHash, orientationList, type BuildConfig, type Platform } from './native-inputs.ts';
import { iosEntitlements, iosExtraPlist, iosPackageBuild, iosPackageResourceDir, iosUrlSchemes } from '../native-packages.ts';
import { usesCamera } from '../permissions.ts';
import { missingEmbeds } from './package-binaries.ts';
import { readPlistKey } from './simctl.ts';
import { buildWithXcode } from './xcodebuild.ts';
import { writePrivacyManifest } from './store.ts';
import net from 'node:net';
import { buildSimTargets } from './extension-targets.ts';
import { iosRuntime } from './runtime.ts';

export interface ShellBuildOptions {
  config: BuildConfig;
  platform: Platform;
  /** Copied to `<app>/nn`. The dev shell gets the last release bundle, or none. */
  bundleDir: string | null;
  extraSwift: string[];
  /** Include the bundle in the cache key (release apps). */
  hashBundle: boolean;
  /** Device builds: the phone's hardware UDID (xcodebuild destination); generic iOS otherwise. */
  deviceUdid?: string;
  verbose?: boolean;
}

export interface ShellBuild {
  app: string;
  hash: string;
  cached: boolean;
  /** build-direct.sh's result line (ms, cache hits, step timings), when it ran. */
  result?: { ms: number; cached?: Record<string, boolean>; steps?: Record<string, number> };
}

/**
 * Builds the app unless the .app at the output path already carries the same NNNativeHash:
 * build-direct.sh for the simulator, a generated Xcode project for (signed) device builds. The
 * hash is stamped into Info.plist so installed copies can be compared without rebuilding.
 */
export async function buildShell(p: Project, o: ShellBuildOptions): Promise<ShellBuild> {
  const splash = appSplash(p);
  const hash = await nativeHash(p, { ...o, splash, bundleDir: (o.hashBundle && o.bundleDir) || undefined });
  const app = iosPaths(p).app(o.config, o.platform);
  const builtHash = () => readPlistKey(path.join(app, 'Info.plist'), 'NNNativeHash');
  if (fs.existsSync(app) && (await builtHash()) === hash) return { app, hash, cached: true };

  const warning = atsWarning(p.config.serverUrl, o.config);
  if (warning) log.warn(warning);
  let result: ShellBuild['result'];
  if (o.platform === 'sim') result = await buildDirect(p, o, app, hash, splash);
  else await buildWithXcode(p, { ...o, hash, splash: await iosSplash(p, splash, 'device', o.config) });
  if ((await builtHash()) !== hash) throw new Error(`${app} was built without NNNativeHash=${hash} in Info.plist`);
  return { app, hash, cached: false, result };
}

/**
 * A release build whose serverUrl is plain HTTP (Android's twin: android/build.ts cleartextWarning). The shell's
 * Info.plist allows plain HTTP only through `NSAllowsLocalNetworking` (dev builds on a phone reach the Mac): IP addresses,
 * `.local` and unqualified hosts load, so such a release app sends its cookies, pages, Server Actions and updates (OTA)
 * readable and changeable by anyone on the network; App Transport Security refuses every other host, so every request
 * fails (security-review).
 */
export function atsWarning(serverUrl: string | null | undefined, config: BuildConfig): string | null {
  if (config !== 'release' || !serverUrl?.startsWith('http://')) return null;
  const host = new URL(serverUrl).hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (net.isIP(host) || host.endsWith('.local') || !host.includes('.')) {
    return `serverUrl ${serverUrl} is plain HTTP: a release build reaches it (iOS's local-networking exception), but its cookies, pages, Server Actions and updates travel unencrypted and anyone on the network can read or change them. Serve it over HTTPS.`;
  }
  return `serverUrl ${serverUrl} is plain HTTP: a release build cannot reach it (App Transport Security refuses plain HTTP to ${host}; every page and update fails). Serve it over HTTPS.`;
}

async function buildDirect(p: Project, o: ShellBuildOptions, app: string, hash: string, s: Splash): Promise<ShellBuild['result']> {
  if (!fs.existsSync(buildScript)) throw new Error(`native build script missing: ${buildScript}`);
  const splash = await iosSplash(p, s, o.platform, o.config);
  // packages' frameworks and resources (null without them: MAIN's inputs)
  const pkg = await iosPackageBuild(p, o.platform, iosPaths(p).cache, { lottie: !!splash.lottie, splashFiles: splash.files ? fs.readdirSync(splash.files) : [] });
  const env = {
    ...process.env,
    NN_PLATFORM: o.platform,
    NN_CONFIG: o.config,
    NN_BUILD_PROGRESS: o.config === 'debug' ? '1' : '',
    NN_OUT_APP: app,
    NN_BUNDLE_DIR: o.bundleDir ?? '',
    NN_EXTRA_SWIFT: [...o.extraSwift, ...(splash.lottie?.swift ?? [])].join('\n'),
    NN_LAUNCH_SCREEN: splash.plist,
    NN_RESOURCES_DIR: (pkg && (pkg.copies.length || pkg.catalogs.length) ? iosPackageResourceDir(p, pkg, splash) : splash.resources) ?? '',
    NN_EXTRA_LINK: [...(splash.lottie?.link ?? []), ...(pkg?.link ?? [])].join('\n'),
    NN_EMBED_FRAMEWORKS: (pkg?.embed ?? []).join('\n'),
    NN_BUNDLE_ID: p.config.ios.bundleId,
    NN_APP_NAME: appLabel(p, o.config),
    NN_MIN_IOS: p.config.ios.minIOS,
    NN_VERSION: appVersion(p.config).version,
    NN_BUILD: String(appVersion(p.config).build),
    NN_CACHE_DIR: iosPaths(p).cache,
    NN_NATIVE_HASH: hash,
    NN_ORIENTATIONS: orientationList(p),
    NN_PERMISSIONS: iosExtraPlist(p),
    NN_URL_SCHEMES: iosUrlSchemes(),
    NN_LOCAL_NETWORKING: String(localNetworking(p.config.serverUrl, o.config)),
    NN_ENTITLEMENTS: iosEntitlements(p) ?? '',
    NN_TEAM_ID: p.config.ios.teamId ?? '',
    NN_PRIVACY_MANIFEST: writePrivacyManifest(p),
    NN_DIAGNOSTICS: keepsDiagnostics(p, o.config) ? '1' : '',
    NN_NO_CAMERA: usesCamera(p) ? '' : '1',
    // extension targets (native/ios/targets): their .appex folders, built and signed already, for the app's PlugIns/
    NN_PLUGINS: o.platform === 'sim' ? (await buildSimTargets(p, { config: o.config, verbose: o.verbose })).join('\n') : '',
  };
  const rt = await iosRuntime(p, o.config, o.platform);
  (env as Record<string, string>).NN_RUNTIME_FRAMEWORK = rt.kind === 'prebuilt' ? rt.framework : '';
  const onLine = nativeBuildOutput('iOS simulator', o.config, o.verbose);
  const build = () => run('bash', [buildScript], { env, cwd: p.dir, onLine });
  const { stdout } = await (o.config === 'release'
    ? withProgress('building iOS runtime and app', build, rt.kind === 'source' ? 'first runtime compile can take several minutes' : 'linking prebuilt runtime')
    : build()).catch((e) => { throw nativeBuildError(e, p.dir, 'Swift'); });
  pruneCache(env.NN_CACHE_DIR);
  // a dynamic framework the executable or an embedded framework loads but the .app lacks would stop it at launch
  const missing = pkg?.frameworks.length ? missingEmbeds(app, p.appName) : [];
  if (missing.length) {
    fs.rmSync(app, { recursive: true, force: true });
    throw new Error(`the app loads ${missing.map((m) => `${m.framework} (by ${m.by})`).join(', ')} but does not embed ${missing.length > 1 ? 'them' : 'it'}: list ${missing.length > 1 ? 'each' : 'its'} .xcframework in "ios.frameworks" (dependencies are not resolved)`);
  }
  const line = stdout.split('\n').findLast((l) => l.startsWith('NN_BUILD_RESULT '));
  return line ? JSON.parse(line.slice('NN_BUILD_RESULT '.length)) : undefined;
}
