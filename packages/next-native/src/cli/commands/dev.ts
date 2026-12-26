// `next-native dev <targets>`: one next dev, one companion per platform, every target (simulators, emulators, phones)
// in one process, one log (device lines tagged with the device), Ctrl-C stops all. dev/session.ts: the target syntax
// and shared helpers; android/dev.ts: the Android target; the iOS target is below.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadCompiler, type Compiler } from '../compiler.ts';
import { watchRoutes } from '../dev/route-watch.ts';
import { startCompanion, type Companion } from '../dev/companion.ts';
import type { DeviceHub } from '../dev/hub.ts';
import { LogBuffer, plainText } from '../dev/logs.ts';
import { compileFailure, compileFixed, watchNative } from '../dev/native-watch.ts';
import { startPrewarm, type Prewarm, type RouteTable } from '../dev/prewarm.ts';
import {
  coalesce, linkedCheckout, nativeRoots, parseDevArgs, RESTART_CODE, startupProgress, startupSpinner, superviseDev, removeSession, waitForHello, watchFramework, writeSession,
  type DevContext, type DevTarget, type Platform, type SessionTarget,
} from '../dev/session.ts';
import { generateRegistration } from '../ios/native-inputs.ts';
import { buildShell } from '../ios/shell-build.ts';
import { requireXcode } from '../ios/simctl.ts';
import { requireNextApp } from '../link.ts';
import { appTarget } from '../ios/targets.ts';
import { planNextDev, startNextDev } from '../next.ts';
import { devAppKey, iosPaths, loadProject, type Project } from '../project.ts';
import { background } from '../util/args.ts';
import { answersOnLan, iphoneHost } from '../util/net.ts';
import { log, style } from '../util/log.ts';
import { ms, Timeline } from '../util/timeline.ts';
import { shellNote } from './build.ts';
import { checkPackage, packageStamp, stampId } from '../version.ts';
import { appFetch, applyDistDir } from '../../compiler/next-config.ts';
import { tapWaitHint } from '../../compiler/tap-waits.ts';

/** How long `dev` waits for the shell's hello before printing the table (a phone may show the Local Network prompt). */
const helloTimeoutMs = { sim: 10_000, device: 30_000 };

export async function dev(argv: string[]): Promise<void> {
  if (argv.includes('--go')) return (await import('./go.ts')).go(argv); // Next Native Go (commands/go.ts)
  const args = parseDevArgs(argv);
  // a linked checkout (file: dependency, this repository) restarts the session when its JavaScript changes
  if (linkedCheckout() && !process.env.NN_DEV_SUPERVISED && process.env.NN_DEV_RESTART !== '0') return superviseDev();
  const p = loadProject();
  await applyDistDir(p.dir, 'dev'); // next.config distDir: next dev writes <distDir>/dev (rules, manifests, its lock)
  const { targets, verbose } = args;
  const multi = targets.length > 1;
  const tl = new Timeline();
  const title = `next-native dev ${targets.map((t) => `${t.platform}${t.device !== undefined ? ` --device${t.device ? ` ${t.device}` : ''}` : ''}`).join(' ')}`;

  // One shutdown path for signals during startup and afterwards, and for startup failures: stops whatever was started
  // so far (next dev never outlives the CLI).
  const stops: (() => unknown)[] = [];
  const spinner = verbose ? undefined : startupSpinner();
  let stopping: Promise<never> | undefined;
  const shutdown = (code: number) => (stopping ??= (async () => {
    spinner?.stop();
    for (const stop of stops.reverse()) await Promise.resolve().then(stop).catch(() => {});
    process.exit(code);
  })());
  // `on`, not `once`: a repeated signal (Ctrl-C also reaches the bin wrapper and the supervisor, which forward it)
  // must not kill the process halfway through cleanup.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      if (!stopping) log.info(`\nstopping (${targets.every((t) => t.platform === 'ios' && t.device === undefined) ? 'the simulator keeps' : multi ? 'the apps keep' : 'the app keeps'} running)…`);
      void shutdown(0);
    });
  }
  const abort = new AbortController();
  stops.push(() => abort.abort());

  try {
    const phoneHost = iphoneHost(targets.some((t) => t.platform === 'ios' && t.device !== undefined), args.host);
    // next dev's first compile (and a simulator's boot) are a cold start's long poles: next dev starts before the
    // compiler loads (~0.6 s), and its first lines reach the session's log right away. Phones reach it over the LAN
    // (Android phones through adb reverse), so with an iPhone it listens on all interfaces.
    // before next dev starts: the missing toolchain's fix at once, not after next dev's first compile
    requireNextApp(p.dir, 'dev', { installed: true });
    if (targets.some((t) => t.platform === 'ios')) await requireXcode();
    if (targets.some((t) => t.platform === 'android')) (await import('../android/build.ts')).requireAndroidToolchain();
    stops.push(await watchRoutes(p));
    const plan = await planNextDev(p.dir, args.port);
    if (plan.note) log.step(plan.note);
    checkPackage(p, { verbose, nextRunning: plan.reuse ? plan.port : undefined }); // an updated package: drop the old one's outputs
    const logs = new LogBuffer();
    const companions = new Map<Platform, Promise<Companion>>();
    // next dev stopped after crashing (a broken next.config): said in the devices' dev overlays (also to a device that
    // connects later), cleared and the route reloaded once it runs again
    let nextStopped: string | null = null;
    const tell = (hub: DeviceHub) => (nextStopped ? hub.broadcast({ type: 'islands-error', message: nextStopped }) : (hub.broadcast({ type: 'islands' }), hub.broadcast({ type: 'reload' })));
    const toDevices = (why: string | null) => {
      nextStopped = why;
      for (const c of companions.values()) void c.then(({ hub }) => tell(hub), () => {});
    };
    let prewarm: Prewarm | undefined;
    const earlyLinks: string[] = [];
    const nextDev = background(tl.step('next dev listening', () => startNextDev(p, {
      port: plan.port,
      reuse: plan.reuse,
      hostname: phoneHost ? '0.0.0.0' : undefined,
      devOrigins: phoneHost ? [phoneHost] : undefined,
      signal: abort.signal,
      onLine: (line, stream) => logs.push({ source: 'next', level: stream === 'stderr' ? 'error' : 'info', msg: line }),
      onStopped: toDevices,
      quiet: (line) => prewarm?.quiet(line) ?? false,
    }), (n) => (n.reused ? `reused ${n.origin}` : n.origin)));
    nextDev.then((n) => stops.push(() => n.stop()), () => {});
    // native-* classes in the sources and a Tailwind stylesheet without the utilities' import: unknown classes, said once
    void import('../tailwind.ts').then((m) => { const w = m.utilitiesWarning(p.dir); if (w) log.warn(w); }, () => {});
    // The device also checks computed values, including settings that change after startup.
    void import('../../compiler/check.ts').then(({ menuSetting }) => {
      const menu = menuSetting(p.dir);
      if (menu) {
        log.warn(menu.consequence);
        logs.push({ source: 'next', level: 'warn', msg: menu.consequence });
      }
    }).catch(() => {}); // an unreadable source must not prevent startup
    if (phoneHost && plan.reuse && (await answersOnLan(plan.port, phoneHost)) === false) {
      log.warn(`the running next dev on :${plan.port} does not answer on ${phoneHost}: the iPhone cannot reach it (stop it, or start it with -H 0.0.0.0)`);
    }

    const compiler = await tl.step('load compiler', loadCompiler);
    const phone = phoneHost ? { host: phoneHost, token: randomBytes(16).toString('hex') } : undefined;
    // one companion per platform (its islands resolve that platform's conditions), on the requested port or the next
    // free ones: a second session (another app, another terminal) gets its own
    let nextCompanionPort = args.companionPort ?? 3101;
    const hinted = new Set<string>(); // (the routes the terminal named a tap's wait for, this session)
    const companionStarts: Platform[] = [...new Set(targets.map((t) => t.platform))];
    const android = targets.find((t) => t.platform === 'android');
    const androidDebugger = android && jsDebuggerOf(p, android);
    const startOne = async (platform: Platform) => {
      for (const earlier of companionStarts.slice(0, companionStarts.indexOf(platform))) await companions.get(earlier)?.catch(() => null);
      const islandsBytecode = platform === 'android' && android ? (await import('../android/dev.ts')).androidIslandsBytecode(p, android) : undefined;
      const c = await tl.step(`${multi ? `${platform}: ` : ''}companion listening`, () => startCompanion({
        project: p, verbose, nextOrigin: `http://localhost:${plan.port}`, compiler, port: nextCompanionPort, logs, platform,
        islandsFile: platform === 'android' ? path.join(p.out, 'dev', 'android', 'islands.js') : iosPaths(p).devIslands,
        lan: platform === 'ios' ? phone : undefined,
        jsDebugger: platform === 'android' ? androidDebugger : undefined,
        islandsBytecode,
        firstPayload: nextDev.then((n) => n.firstPayload, () => null),
      }), (c) => c.origin);
      stops.push(() => c.close());
      c.hub.on('hello', () => nextStopped && tell(c.hub));
      c.hub.on('link', (_d, route) => (prewarm ? prewarm.link(route) : earlyLinks.push(route))); // (the first screen's)
      // a tap that waited > 300 ms with nothing to show on a route no loading.tsx wraps: a hint on the device's dev
      // button and, once per route, in the terminal (V0 item 2: taps wait like the web; docs/REFERENCE.md#instant-taps)
      c.hub.on('tap-wait', (d, r) => {
        const hint = tapWaitHint(p.dir, r);
        if (!hint) return;
        c.hub.send(d.id, { type: 'hint', key: 'tap-wait', ...hint });
        if (!hinted.has(r.page!)) { hinted.add(r.page!); log.info(`${style.cyan('›')} ${hint.title}\n${style.dim(`  ${hint.message}`)}`); }
      });
      nextCompanionPort = Number(new URL(c.origin).port) + 1;
      if (args.companionPort && platform === companionStarts[0] && !c.origin.endsWith(`:${args.companionPort}`)) {
        log.step(`companion port ${args.companionPort} is in use: ${c.origin}`);
      }
      return c;
    };
    const firstRsc = background(nextDev.then(async (n) => tl.mark('first RSC (route warmed)', p.config.initialRoute, await n.firstRsc)));

    const shared = new Map<string, unknown>();
    const ctx: Omit<DevContext, 'progress'> = {
      p, compiler, tl, verbose, logs, stops, phone, androidDebugger,
      next: { port: plan.port, server: nextDev },
      companion: (platform) => companions.get(platform)!,
      prefix: '',
      once: <T>(key: string, make: () => T) => (shared.has(key) ? shared.get(key) : shared.set(key, make()).get(key)) as T,
    };
    for (const platform of companionStarts) companions.set(platform, background(startOne(platform)));
    const started = await Promise.allSettled(targets.map((t, i) => {
      const prefix = multi ? `${targetName(t, targets)}: ` : '';
      const progress = startupProgress(t, prefix, spinner);
      const tctx = { ...ctx, prefix, progress };
      const startup = t.platform === 'ios' ? startIosTarget(tctx, t) : import('../android/dev.ts').then((m) => m.startAndroidTarget(tctx, t));
      return startup.finally(progress.stop);
    }));
    const next = await nextDev;
    const islands = [...companions.entries()].map(([platform, c]) => background(c.then((c) => tl.step(`${multi ? `${platform}: ` : ''}islands built`, () => c.islands, (r) =>
      (r.ok ? (r.modules?.length === 0 ? 'no client components' : `${(r.bytes / 1024).toFixed(1)} KB`) : `failed: ${r.error}`)))));
    await Promise.allSettled([firstRsc, ...islands]);
    console.log(tl.format(title));

    const ok = started.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    started.forEach((r, i) => {
      if (r.status === 'rejected') log.error(`${multi ? `${targetName(targets[i], targets)}: ` : ''}${(r.reason as Error).message}`);
    });
    if (!ok.length) return void (await shutdown(1));

    writeSession(p, next.origin, ok.map((t) => t.session));
    stops.push(() => removeSession(p));
    // device-supplied text: no terminal escapes (window titles, OSC 52 clipboard writes…)
    for (const c of companions.values()) {
      const companion = await c.catch(() => null);
      companion?.hub.on('hello', (d) => log.step(plainText(`shell connected: ${d.device ?? d.id} (${d.os ?? '?'}) ${d.route ?? ''}`)));
      companion?.hub.on('log', (d, level, msg) => log.child(plainText(`[${d.device ?? d.id}${level === 'info' ? '' : ` ${level}`}]`), plainText(msg)));
    }
    for (const t of ok) stops.push(t.watch());

    if (process.env.NN_DEV_SUPERVISED) {
      stops.push(watchFramework((files) => {
        if (stopping) return;
        log.warn(`next-native changed (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` +${files.length - 3}` : ''}): restarting the session`);
        void shutdown(RESTART_CODE);
      }));
    }
    const where = ok.map((t) => t.session.label).join(' · ');
    const companionList = [...new Set(ok.map((t) => t.session.companion))].join(', ');
    const status = ok.every((t) => t.connected) ? style.green(`ready in ${ms(tl.elapsed())}`) : style.yellow('dev server running · waiting for app connection');
    log.info('\n' + status + style.dim(` · next ${next.origin} · companion ${companionList} · ${where} · Ctrl-C to stop`));
    if (multi) log.info(style.dim('one target\'s log in another terminal: npx next-native logs --follow --device ios|android|web|<device name>'));
    if (args.prewarm) {
      // the other pages compile in the background (dev/prewarm.ts), behind every tap the devices wait on
      const [routing, base] = await Promise.all([compiler.buildRouting(p.dir, 'dev'), compiler.basePath(p.dir, 'dev')]);
      const pw = startPrewarm({ origin: next.origin, routing: routing as RouteTable, basePath: base?.path ?? '', first: p.config.initialRoute,
        links: earlyLinks, fetch: appFetch as typeof fetch, log: (line) => log.step(line), warn: (line) => log.warn(line) });
      prewarm = pw;
      stops.push(() => pw.stop());
      for (const c of companions.values()) {
        const hub = (await c.catch(() => null))?.hub;
        hub?.on('route-fetch', (d, route, waiting) => pw.deviceFetch(d.id, route, waiting));
        hub?.on('gone', (d) => pw.deviceFetch(d.id, '', false));
      }
    }
  } catch (e) {
    if (stopping) return; // a signal interrupted startup; shutdown is already running
    log.error((e as Error).message);
    await shutdown(1);
  }
}

/** A running target: what dev.json records, and its native watch (started once the session is up). */
export interface StartedTarget {
  connected: boolean;
  session: SessionTarget;
  watch(): () => void;
}

/** `ios`, `android`, or `ios phone` / `android emulator`… when the session has two targets of the platform. */
function targetName(t: DevTarget, all: DevTarget[]): string {
  if (all.filter((x) => x.platform === t.platform).length === 1) return t.platform;
  return `${t.platform} ${t.device !== undefined ? t.device || 'phone' : t.sim ?? (t.platform === 'ios' ? 'sim' : 'emulator')}`;
}

/** The Android islands debugger the companion bridges (Hermes debugOptimized): its port on this Mac is set by the
 *  Android target once the companion's port is known (`--inspector-port`, else the next free one after it). */
function jsDebuggerOf(p: Project, t: DevTarget): { port: number; title: string } | undefined {
  const debuggable = (t.engine || process.env.NN_JS_ENGINE || 'hermes') === 'hermes' && (t.hermesVariant ?? 'debugOptimized') === 'debugOptimized';
  return debuggable ? { port: t.inspectorPort ? Number(t.inspectorPort) : 0, title: `${p.config.name} islands (Hermes)` } : undefined;
}

/** An iOS target: a simulator (booted when needed) or the iPhone (`--device`). */
async function startIosTarget(ctx: DevContext, t: DevTarget): Promise<StartedTarget> {
  const { p, compiler, tl, verbose, prefix, progress } = ctx;
  const platform = t.device !== undefined ? 'device' : 'sim';
  // A device build needs the phone's UDID; a simulator shell builds while the sim boots.
  const target = background(tl.step(`${prefix}${platform === 'sim' ? 'simulator' : 'device'}`,
    () => appTarget({ sim: t.sim, device: t.device, headless: t.headless, slim: t.slim, app: { name: p.named ? p.config.name : path.basename(p.dir), dir: p.dir, out: p.out } }, p), (a) => a.label));
  void target.then((a) => {
    progress.deviceReady();
    if (a.sim?.release) ctx.stops.push(a.sim.release);
  }, () => {});
  const shellBuild = tl.step(`${prefix}dev shell`, async () => devShell(p, compiler, platform === 'device' ? (await target).udid : undefined, verbose), shellNote);
  void shellBuild.then(progress.buildReady, () => {});
  const [app, shell] = await Promise.all([target, shellBuild]);
  const companion = await ctx.companion('ios');
  const companionPort = new URL(companion.origin).port;
  const phone = platform === 'device' ? ctx.phone : undefined;
  const host = phone?.host ?? 'localhost';
  const env = {
    NN_DEV_SERVER: `http://${host}:${ctx.next.port}`,
    NN_COMPANION: `http://${host}:${companionPort}${phone ? `/?token=${phone.token}` : ''}`,
    NN_INITIAL_ROUTE: t.route ?? p.config.initialRoute,
    NN_DEV_APP: devAppKey(p.dir, stampId(packageStamp())),
  };
  progress.install();
  await tl.step(`${prefix}install`, () => app.install(shell), (did) => (did ? 'installed' : 'unchanged, skipped'));
  progress.launch();
  const connected = await waitForHello(companion.hub, helloTimeoutMs[platform], p.config.ios.bundleId, async () => {
    await tl.step(`${prefix}launch`, () => app.launch(env), env.NN_DEV_SERVER);
    companion.hub.launchers.push(() => app.launch(env)); // `reload` with no shell connected
    progress.connecting();
  }, app.sim?.device.name);
  if (connected) tl.mark(`${prefix}shell connected`, plainText(`${connected.device ?? connected.id} ${connected.route ?? ''}`));
  else tl.mark(`${prefix}connection pending`, `no response within ${helloTimeoutMs[platform] / 1000} s. Check the app and Local Network access.`);
  progress.stop();
  await app.sim?.show?.();
  return {
    connected: !!connected,
    session: { platform, target: app.id, label: app.sim?.device.name ?? app.label, companion: companion.origin, bundleId: p.config.ios.bundleId, set: app.sim?.simctl.set, env },
    watch: () => { const failed = { last: false }; return watchNative(nativeRoots(p), coalesce(async (files) => {
      const rtl = new Timeline();
      const proj = loadProject(p.dir); // the config may be what changed
      const rebuilt = await rtl.step('dev shell', () => devShell(proj, compiler, platform === 'device' ? app.udid : undefined, verbose), shellNote)
        .catch((e: Error) => { throw compileFailure(e, p.dir, 'Swift', companion.hub, failed); });
      if (compileFixed(rebuilt.cached, failed, companion.hub, `${prefix}${files.map((f) => path.relative(p.dir, f)).join(', ')}`)) return;
      await rtl.step('install', () => app.install(rebuilt));
      await rtl.step('relaunch', () => app.launch(env));
      console.log(rtl.format(`${prefix}native change: ${files.map((f) => path.relative(p.dir, f)).join(', ')}`));
    })); },
  };
}

/**
 * The debug shell for a simulator, or for the phone with `deviceUdid`: rebuilt only when native
 * inputs changed; embeds the last release bundle if there is one.
 */
async function devShell(p: Project, compiler: Compiler, deviceUdid: string | undefined, verbose: boolean) {
  const { bundle } = iosPaths(p);
  const extraSwift = await generateRegistration(p, compiler);
  return buildShell(p, {
    config: 'debug',
    platform: deviceUdid ? 'device' : 'sim',
    deviceUdid,
    bundleDir: fs.existsSync(bundle) ? bundle : null,
    extraSwift,
    hashBundle: false,
    verbose,
  });
}
