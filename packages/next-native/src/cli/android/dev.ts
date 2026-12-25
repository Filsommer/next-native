// `next-native dev android`, the twin of `dev ios` (commands/dev.ts):
//   1. (the session, commands/dev.ts) start (or reuse) `next dev`, the companion (3101 or the next free port) with the
//      Android islands watch build;
//   2. `--device [serial|name]`, else the one online emulator, else boot the last used emulator;
//   3. build the dev shell only if its native inputs changed (the hash is stamped into the versionName), install it only
//      if the installed package's versionName differs;
//   4. `adb reverse` both ports, so the shell reaches `localhost` on the emulator and on a USB phone alike;
//   5. `am start -S … -e NN_DEV_SERVER … -e NN_COMPANION …`;
//   6. page, CSS and client edits never touch the APK (the shell refetches, restyles, applies Fast Refresh patches); the
//      app's Kotlin (`*.android.kt`, native/android, modules) rebuilds through the persistent compile JVM, then the
//      shell is reinstalled and relaunched.
// The dev shell: debug, Hermes from the debugOptimized AAR (its CDP debugger; `--hermes-variant release` for the
// release AAR) with the islands as source, the last release bundle embedded when there is one (a first-launch snapshot;
// the dev cache and the live payloads supersede it).
import fs from 'node:fs';
import path from 'node:path';
import { startBuildServer } from '../../../android/scripts/buildserver.mjs';
import { run as runTool } from '../../../android/scripts/build-direct.mjs';
import { ensureHermes, HERMES } from '../../../android/scripts/js-engines.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import type { StartedTarget } from '../commands/dev.ts';
import { islandsBytecode, type IslandsBytecode } from '../dev/islands-bytecode.ts';
import { plainText } from '../dev/logs.ts';
import { compileFailure, compileFixed, isAndroidNativeInput, watchNative } from '../dev/native-watch.ts';
import { coalesce, nativeRoots, waitForHello, type DevContext, type DevTarget } from '../dev/session.ts';
import { devAppKey, loadProject, type Project } from '../project.ts';
import { background } from '../util/args.ts';
import { log, style } from '../util/log.ts';
import { freePort } from '../util/net.ts';
import { Timeline } from '../util/timeline.ts';
import { remoteAdbServer, selectDevice } from './adb.ts';
import { androidConfig, androidPaths, androidShellNote, buildAndroidShell, SHELL_ACTIVITY, type AndroidBuild } from './build.ts';
import { generateAndroidRegistration } from './native-inputs.ts';
import { packageStamp, stampId } from '../version.ts';

/** How long `dev android` waits for the shell's hello before printing the table. */
const HELLO_TIMEOUT_MS = 20_000;

/** A cold shell selects the route for its first CSS request before it reads the manifest. */
export function androidLaunchExtras(p: Project, t: DevTarget, env: { NN_DEV_SERVER: string; NN_COMPANION: string }, inspector: boolean): string[] {
  return [
    '-e', 'NN_DEV_SERVER', env.NN_DEV_SERVER,
    '-e', 'NN_COMPANION', env.NN_COMPANION,
    '-e', 'NN_DEV_APP', devAppKey(p.dir, stampId(packageStamp())),
    '-e', 'NN_INITIAL_ROUTE', t.route ?? p.config.initialRoute,
    ...(inspector ? ['--ez', 'NNInspector', 'true'] : []),
  ];
}

/** An Android target of a `next-native dev` session: an explicit device or an emulator. */
export async function startAndroidTarget(ctx: DevContext, t: DevTarget): Promise<StartedTarget> {
  const { p, tl, verbose, prefix, progress } = ctx;
  const a = androidConfig(p);
  const connect = await selectDevice(t.device, { boot: true });
  const device = background(tl.step(`${prefix}device`, connect, (d) => d.label));
  void device.then((d) => progress.deviceReady(d.label), () => {});
  // the persistent compile JVM (one per session): a dev shell that must be built compiles in it (one JVM start for
  // kotlinc and every d8), and app-Kotlin edits later compile in it warm
  const buildServer = t.noBuildServer ? null : ctx.once('compile JVM', () => {
    const tc = findToolchain();
    const cacheDir = androidPaths(p).cache;
    const s = background(tl.step(`${prefix}compile JVM listening`, async () => {
      fs.mkdirSync(cacheDir, { recursive: true });
      return startBuildServer(tc, { cacheDir, run: runTool, warm: false });
    }, (s) => `port ${s.port}`));
    s.then((s) => ctx.stops.push(() => s.stop()), (e) => log.warn(`compile JVM: ${(e as Error).message} (Kotlin compiles with kotlinc)`));
    return s;
  });
  const serverEnv = async (): Promise<Record<string, string>> => {
    const s = await buildServer?.catch(() => null);
    return s ? { NN_BUILD_SERVER: s.address } : {};
  };

  const shellEnv = devShellEnv(t);
  const shell = await tl.step(`${prefix}dev shell`, () => devShell(p, shellEnv, verbose, serverEnv), androidShellNote);
  progress.buildReady();
  // a cached shell compiled nothing: warm the compile JVM up for the first edit, off the critical path
  if (shell.cached) buildServer?.then((s) => s.warm()).catch((e) => log.warn(`compile JVM warm-up: ${(e as Error).message}`));
  const adb = await device;
  const companion = await ctx.companion('android');
  const companionPort = Number(new URL(companion.origin).port);
  // the islands debugger: Hermes from the debugOptimized AAR serves CDP on the device's 127.0.0.1:3852, forwarded to
  // this Mac's port the companion bridges (one device per session: the first Android target)
  const inspector = ctx.androidDebugger && ctx.once('inspector', () => adb.serial) === adb.serial ? ctx.androidDebugger : undefined;
  if (inspector && !inspector.port) {
    // an earlier session's forward to this device holds its port: reuse it; the session removes its own on stop
    inspector.port = (await adb.forwarded(3852)) ?? (await freePort(companionPort + 1));
    const local = inspector.port;
    ctx.stops.push(() => adb.unforward(local));
  }
  const port = ctx.next.port;
  const remote = remoteAdbServer();
  if (remote) {
    log.warn(`ADB_SERVER_SOCKET: ${remote}'s adb server runs adb reverse, so the app reaches ${remote}'s ports ${port} and ${companionPort}: `
      + `forward them to this machine's 127.0.0.1 (Lima does it; the companion only answers loopback), or attach the device to this machine's adb (USB, adb connect <ip>:<port>)`);
  }
  progress.install(!adb.serial.startsWith('emulator-'));
  await tl.step(`${prefix}install`, () => adb.install(shell.apk, a.applicationId, shell.versionName, p.dir), (did) => (did ? 'installed' : 'unchanged, skipped'));
  await tl.step(`${prefix}adb reverse`, async () => {
    await adb.reverse(port);
    await adb.reverse(companionPort);
    if (inspector) await adb.forward(inspector.port, 3852);
  }, `tcp:${port}, tcp:${companionPort}${inspector ? `; forward tcp:${inspector.port} → the islands debugger` : ''}`);
  const env = { NN_DEV_SERVER: `http://localhost:${port}`, NN_COMPANION: `http://localhost:${companionPort}` };
  const launchExtras = androidLaunchExtras(p, t, env, !!inspector);
  progress.launch();
  const connected = await waitForHello(companion.hub, HELLO_TIMEOUT_MS, a.applicationId, async () => {
    await tl.step(`${prefix}launch`, () => adb.launch(a.applicationId, SHELL_ACTIVITY, launchExtras), `${adb.serial} -e NN_DEV_SERVER ${env.NN_DEV_SERVER}`);
    companion.hub.launchers.push(() => adb.launch(a.applicationId, SHELL_ACTIVITY, launchExtras, false)); // `reload` with no shell connected
    progress.connecting();
  });
  if (connected) tl.mark(`${prefix}shell connected`, plainText(`${connected.device ?? connected.id} ${connected.route ?? ''}`));
  else tl.mark(`${prefix}connection pending`, `no response within ${HELLO_TIMEOUT_MS / 1000} s`);
  if (inspector) {
    log.info(style.dim(`islands debugger: chrome://inspect → Configure… → localhost:${companionPort} (or devtools://devtools/bundled/js_app.html?ws=127.0.0.1:${companionPort}/devtools/js)`));
  }

  return {
    connected: !!connected,
    session: { platform: 'android', target: adb.serial, label: adb.label, name: adb.name, companion: companion.origin, bundleId: a.applicationId, env },
    // the app's Kotlin and the framework's Android sources: rebuild (through the compile JVM), reinstall, relaunch
    watch: () => { const failed = { last: false }; return watchNative(nativeRoots(p), coalesce(async (files) => {
      const rtl = new Timeline();
      const proj = loadProject(p.dir); // the config may be what changed
      const rebuilt = await rtl.step('dev shell', () => devShell(proj, shellEnv, verbose, serverEnv), androidShellNote).catch((e: Error) => {
        // a Kotlin compile error: its file:line lines on the device's dev overlay too (the shell keeps running the last build)
        throw compileFailure(e, p.dir, 'Kotlin', companion.hub, failed);
      });
      if (compileFixed(rebuilt.cached, failed, companion.hub, `${prefix}${files.map((f) => path.relative(p.dir, f)).join(', ')}`)) return;
      const connected = waitForHello(companion.hub, HELLO_TIMEOUT_MS, a.applicationId);
      await rtl.step('install', () => adb.install(rebuilt.apk, a.applicationId, rebuilt.versionName, p.dir));
      await rtl.step('relaunch', () => adb.launch(a.applicationId, SHELL_ACTIVITY, launchExtras, false, false));
      await rtl.step('shell connected', () => connected, (d) => (d ? `native ${d.native ?? '?'}` : 'no hello'));
      console.log(rtl.format(`${prefix}native change: ${files.map((f) => path.relative(p.dir, f)).join(', ')}`));
    }), 80, isAndroidNativeInput); },
  };
}

/** The Android islands as Hermes bytecode (dev/islands-bytecode.ts): Hermes shells; NN_DEV_BYTECODE=0 serves source. */
export function androidIslandsBytecode(p: Project, t: DevTarget): IslandsBytecode | undefined {
  if ((t.engine || process.env.NN_JS_ENGINE || 'hermes') !== 'hermes' || process.env.NN_DEV_BYTECODE === '0') return undefined;
  return islandsBytecode({
    engine: `hermes ${HERMES.version}`,
    hermesc: async () => (await ensureHermes(androidPaths(p).cache, runTool, t.hermesVariant ?? 'debugOptimized')).hermesc, // (the shell's download)
    run: runTool,
    dir: path.join(p.out, 'dev', 'android', 'bytecode'),
    warn: log.warn,
    note: log.step,
  });
}

/** build-direct.mjs variables of the dev shell. */
function devShellEnv(t: DevTarget): Record<string, string> {
  return {
    ...(t.engine ? { NN_JS_ENGINE: t.engine } : {}),
    NN_HERMES_VARIANT: t.hermesVariant ?? 'debugOptimized',
    NN_JS_BYTECODE: '0', // dev islands come as source from the companion; the embedded snapshot's too (debugger)
  };
}

/** The debug shell: rebuilt only when its native inputs changed; embeds the last release bundle if there is one. */
async function devShell(p: Project, env: Record<string, string>, verbose: boolean, buildEnv?: () => Promise<Record<string, string>>): Promise<AndroidBuild> {
  const bundle = androidPaths(p).bundle;
  const extraKotlin = await generateAndroidRegistration(p);
  return buildAndroidShell(p, {
    config: 'debug',
    bundleDir: fs.existsSync(path.join(bundle, 'manifest.json')) ? bundle : null,
    hashBundle: false,
    aab: false,
    verbose,
    extraKotlin,
    env,
    buildEnv,
    apk: path.join(p.out, 'android', 'build', 'dev', `${p.appName}-arm64-v8a.apk`),
  });
}

