// `preview ios|android`: the production build on a simulator, emulator or phone, served from this Mac. next build, then
// next start on a free port and a release app whose server is that port for this build only (LAN address for an
// iPhone, adb reverse for Android), installed beside the dev build as `<id>.preview` "<name> (preview)". Its logs
// stream here; Ctrl-C stops the server, the app stays installed. next-native.config.json is not touched.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { androidConfig, buildAndroidShell, bundleAndroid, SHELL_ACTIVITY } from '../android/build.ts';
import { adbPath, pickDevice } from '../android/adb.ts';
import { plainText } from '../dev/logs.ts';
import { appTarget } from '../ios/targets.ts';
import { cliCommand, linkStatus } from '../link.ts';
import { nextBuild, startNextStart } from '../next.ts';
import { loadProject, type Project } from '../project.ts';
import { allowBare, background } from '../util/args.ts';
import { log, style, UserError } from '../util/log.ts';
import { freePort, lanAddress } from '../util/net.ts';
import { ms, Timeline } from '../util/timeline.ts';
import { buildIOS, shellNote } from './build.ts';
import { applyDistDir } from '../../compiler/next-config.ts';

/** The default port and where the search for a free one starts (next dev's is 3000). */
const PORT = 3030;

/** The preview's identity and server: its own ids, name, `.next-native/preview/` outputs and serverUrl. */
export function previewProject(p: Project, serverUrl: string): Project {
  const android = androidConfig(p);
  const host = new URL(serverUrl).hostname;
  return {
    dir: p.dir,
    config: {
      ...p.config,
      name: `${p.config.name} (preview)`,
      ios: { ...p.config.ios, bundleId: `${p.config.ios.bundleId}.preview` },
      android: { ...p.config.android, applicationId: `${android.applicationId}.preview`,
        cleartextHosts: [...new Set([...android.cleartextHosts, host])] },
      serverUrl,
    },
    appName: `${p.appName}Preview`,
    out: path.join(p.out, 'preview'),
  };
}

/** Null when next.config is wrapped in withNextNative (it publishes the deployment a release app adopts), else the fix. */
export function withNextNativeProblem(appDir: string): string | null {
  const { configFile, needed } = linkStatus(appDir);
  if (configFile && /withNextNative/.test(fs.readFileSync(configFile, 'utf8'))) return null;
  const file = configFile ? path.basename(configFile) : 'next.config.ts';
  // (`link` wraps next.config only for an app that links the package from outside it)
  return `${file} is not wrapped in withNextNative, which publishes the deployment a release app adopts (SPEC §15).\n` +
    `  Fix: in ${file}, import { withNextNative } from "@next-native/core/next" and export default withNextNative(<your config>)` +
    (needed ? `\n  or run ${cliCommand(appDir)} link, which does it for you.` : '');
}

export async function preview(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: allowBare(argv, '--device'),
    allowPositionals: true,
    options: {
      device: { type: 'string' },
      sim: { type: 'string' },
      serial: { type: 'string' },
      port: { type: 'string' },
      headless: { type: 'boolean' },
      'skip-next-build': { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  });
  const platform = positionals[0];
  if (platform !== 'ios' && platform !== 'android') throw new UserError(`expected "ios" or "android" (got ${platform ?? 'nothing'})`);
  const p = loadProject();
  await applyDistDir(p.dir, 'release');
  const problem = withNextNativeProblem(p.dir);
  if (problem) throw new UserError(problem);
  const verbose = !!values.verbose;
  const port = values.port ? Number(values.port) : await freePort(PORT);
  const phone = platform === 'ios' && values.device !== undefined;
  const lan = phone ? lanAddress() : null;
  if (phone && !lan) throw new UserError('no LAN address: the iPhone reaches this Mac over Wi-Fi or Ethernet (connect one)');
  const pp = previewProject(p, `http://${lan ?? 'localhost'}:${port}`);
  const tl = new Timeline({ progress: true });

  const stops: (() => unknown)[] = [];
  let stopping = false;
  const shutdown = async (code: number) => {
    stopping = true;
    for (const stop of stops.reverse()) await Promise.resolve().then(stop).catch(() => {});
    process.exit(code);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      if (!stopping) log.info('\nstopping the server (the app stays installed)…');
      void shutdown(0);
    });
  }

  try {
    const android = platform === 'android' ? background(tl.step('device', () => pickDevice(values.serial ?? values.device), (d) => d.label)) : null;
    const ios = platform === 'ios' ? background(tl.step(phone ? 'device' : 'simulator', () => appTarget(values, pp), (t) => t.label)) : null;
    if (!values['skip-next-build']) await tl.stage('next build', () => nextBuild(p, verbose));
    const server = await tl.step('next start', () => startNextStart(p, {
      port, hostname: phone ? '0.0.0.0' : undefined,
      onLine: (line, stream) => (stream === 'stderr' ? log.child('[next]', style.red(line)) : verbose && log.child('[next]', line)),
    }), () => pp.config.serverUrl!);
    stops.push(() => server.stop());
    server.child.once('exit', (code, sig) => !stopping && (log.error(`next start exited (${sig ?? code})`), void shutdown(1)));

    let logs: () => void;
    if (android) {
      const bundleDir = await bundleAndroid(pp, { skipNextBuild: true, verbose, unsignedUpdates: true }, tl);
      const b = await tl.step('native build (build-direct.mjs)', () => buildAndroidShell(pp, { config: 'release', bundleDir, aab: false, verbose }),
        (r) => (r.cached ? `unchanged (${r.hash})` : r.hash));
      const adb = await android;
      const pkg = androidConfig(pp).applicationId;
      await tl.step('adb reverse', () => adb.reverse(port), () => `device localhost:${port} → this Mac`);
      stops.push(() => adb.run(['reverse', '--remove', `tcp:${port}`]));
      await tl.step('install', () => adb.install(b.apk, pkg, b.versionName, p.dir), (did) => (did ? 'installed' : 'unchanged, skipped'));
      // a release APK logs the islands' console.log / info only when this property is set (NNIslands.log: only adb can)
      await adb.exec(['setprop', 'log.tag.next-native-js', 'DEBUG']).catch(() => {});
      await tl.step('launch', () => adb.launch(pkg, SHELL_ACTIVITY));
      logs = () => stops.push(androidLogs(adb.serial, pkg, (argv) => adb.exec(argv)));
    } else {
      const target = ios!;
      const shell = await buildIOS(pp, { config: 'release', platform: phone ? 'device' : 'sim', skipNextBuild: true, verbose, unsignedUpdates: true,
        deviceUdid: phone ? (await target).udid : undefined }, tl);
      const app = await target;
      // the stream attaches before the launch (a launch's own lines come first) and holds its lines until the table
      const held: string[] = [];
      let hold: string[] | null = held;
      const stream = app.sim ? iosSimLogs(app.sim.simctl.set, app.id, pp.appName, (l) => (hold ? hold.push(l) : log.child('[ios]', l))) : null;
      if (stream) stops.push(stream.stop);
      await tl.step('install', () => app.install(shell), (did) => (did ? 'installed' : 'unchanged, skipped'));
      await stream?.ready;
      await tl.step('launch', () => app.launch());
      logs = stream
        ? () => { hold = null; for (const l of held) log.child('[ios]', l); }
        : () => log.info(style.dim(`app logs: Console.app → ${app.label}, filter "subsystem:dev.nextnative"`));
      log.info(style.dim(shellNote(shell)));
    }
    console.log(tl.format(`next-native preview ${platform}`));
    logs();
    log.info(style.green(`\n${pp.config.name} is running the production build`) +
      style.dim(` · next start ${pp.config.serverUrl} · ready in ${ms(tl.elapsed())} · Ctrl-C stops the server`));
  } catch (e) {
    if (stopping) return;
    log.error(verbose ? String((e as Error).stack) : (e as Error).message);
    await shutdown(1);
  }
}

/** One logcat line (`-v tag`) of the app worth printing: the runtime's and the app's console (next-native-js), and crashes
 *  (AndroidRuntime). Other tags of the process (the emulator's MESA, ActivityThread…) are noise. */
export function logcatLine(line: string): string | null {
  const m = /^([VDIWEF])\/([^:]+?)\s*:\s?(.*)$/.exec(line);
  if (!m) return null;
  const [, level, tag, msg] = m;
  if (!/^(next-native|NN)/.test(tag) && !(tag === 'AndroidRuntime' && 'EF'.includes(level))) return null;
  return plainText(`[${tag}${'WEF'.includes(level) ? ` ${level}` : ''}] ${msg}`); // (device text: no terminal escapes)
}

/** The app process's logcat lines while it runs; follows it across relaunches (a new pid). Returns the stop. */
function androidLogs(serial: string, pkg: string, exec: (argv: string[]) => Promise<string>): () => void {
  let child: ChildProcess | null = null;
  let pid = '';
  const attach = async () => {
    const now = (await exec(['pidof', pkg]).catch(() => '')).split(/\s+/)[0] ?? '';
    if (!now || now === pid) return;
    pid = now;
    child?.kill();
    child = spawn(adbPath(), ['-s', serial, 'logcat', '-v', 'tag', `--pid=${pid}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      for (const l of chunk.split('\n')) {
        const out = logcatLine(l.trimEnd());
        if (out) log.child('[android]', out);
      }
    });
  };
  void attach();
  const timer = setInterval(() => void attach(), 2000);
  return () => {
    clearInterval(timer);
    child?.kill();
  };
}

/** One `log stream --style compact` line of the app's dev.nextnative* subsystems, as printed (null: not one). */
export function osLogLine(line: string): string | null {
  // 2026-11-07 12:00:00.123 Df NNTryPreview[123:456] [dev.nextnative:js] message
  const m = /^\S+ \S+\s+(\w+)\s+\S+\s+\[(dev\.nextnative[^\]]*)\]\s?(.*)$/.exec(line.trimEnd());
  return m ? plainText(`[${m[2].replace(/^dev\.nextnative[.:]?/, '') || 'app'}${/^[EF]/.test(m[1]) ? ' error' : ''}] ${m[3]}`) : null;
}

/** The simulator app's os_log lines (subsystem dev.nextnative*: the app's console, the runtime's errors); `ready` once
 *  `log stream` prints its header (at most 5 s). */
function iosSimLogs(set: string | undefined, udid: string, processName: string, print: (line: string) => void) {
  const predicate = `process == "${processName}" AND subsystem BEGINSWITH "dev.nextnative"`;
  const child = spawn('xcrun', ['simctl', ...(set ? ['--set', set] : []), 'spawn', udid, 'log', 'stream', '--style', 'compact', '--level', 'debug',
    '--predicate', predicate], { stdio: ['ignore', 'pipe', 'ignore'] });
  let started: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
    setTimeout(resolve, 5000);
  });
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    started();
    for (const l of chunk.split('\n')) {
      const out = osLogLine(l);
      if (out) print(out);
    }
  });
  return { ready, stop: () => child.kill() };
}
