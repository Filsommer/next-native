// `next-native go` (also `dev --go`): try the app in Next Native Go, the prebuilt app on a phone, without building the
// app. One next dev and one companion per platform, all listening on the LAN; the terminal prints the session's URL
// and its QR code. The Go app scans it (or the URL is typed), asks the companion for `/__nn/go` (the servers, the app's
// runtime config, what needs a dev build) and runs the dev client as a dev build does: pages from next dev, the dev
// bundle (styles, islands, fonts, routing, presentation) and Fast Refresh from the companion. Nothing native is built:
// the app's own native code (native/ios|android, overrides, native packages), entitlements, push and universal links
// need `next-native dev ios|android` (listed in the terminal and on the phone)..
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadCompiler, type Compiler } from '../compiler.ts';
import { watchRoutes } from '../dev/route-watch.ts';
import { startCompanion, type Companion } from '../dev/companion.ts';
import { LogBuffer, plainText } from '../dev/logs.ts';
import { startPrewarm, type RouteTable } from '../dev/prewarm.ts';
import { requireNextApp } from '../link.ts';
import { GO_SCHEME, iosPackageKeys, nativePackages } from '../native-packages.ts';
import { planNextDev, startNextDev } from '../next.ts';
import { devAppKey, iosPaths, loadProject, type Project } from '../project.ts';
import { answersOnLan, lanAddress } from '../util/net.ts';
import { log, style, UserError } from '../util/log.ts';
import { qrTerminal } from '../util/qr.ts';
import { appLabel } from '../app-icon.ts';
import { checkPackage, packageStamp, stampId } from '../version.ts';
import { appFetch, applyDistDir } from '../../compiler/next-config.ts';

type Platform = 'ios' | 'android';

/** What of the app Next Native Go cannot run (it has only the framework's native code): each with the dev build's
 *  command. Shown in the terminal and by the Go app when the project opens. */
export interface GoLimit { what: string; detail: string }

export async function goLimits(p: Project, compiler: Pick<Compiler, 'discoverNative'>): Promise<GoLimit[]> {
  const out: GoLimit[] = [];
  const own = ['ios', 'android'].filter((d) => {
    const dir = path.join(p.dir, 'native', d);
    return fs.existsSync(dir) && fs.readdirSync(dir, { recursive: true }).some((f) => /\.(swift|kt|java|m|mm|h)$/.test(String(f)));
  });
  if (own.length) out.push({ what: 'custom native code', detail: own.map((d) => `native/${d}`).join(', ') });
  const pkgs = nativePackages(p.dir).filter((k) => !k.app).map((k) => k.name);
  if (pkgs.length) out.push({ what: 'native packages', detail: pkgs.join(', ') });
  const overrides = (await compiler.discoverNative(p.dir)).overrides;
  if (overrides.length) out.push({ what: 'native component overrides', detail: `${overrides.length} (the components render as their React code instead)` });
  const ent = Object.keys(iosPackageKeys(p).entitlements);
  const named = (k: string) => ({
    'aps-environment': 'push notifications', 'com.apple.developer.associated-domains': 'universal links / passkeys',
    'com.apple.developer.applesignin': 'Sign in with Apple', 'com.apple.security.application-groups': 'app groups (widgets, share extension)',
  } as Record<string, string>)[k] ?? k;
  if (ent.length) out.push({ what: 'entitlements', detail: [...new Set(ent.map(named))].join(', ') });
  return out;
}

export async function go(argv: string[]): Promise<void> {
  const args = { port: 3000, companionPort: 3101, platforms: ['ios', 'android'] as Platform[], prewarm: true, verbose: false, token: '', host: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = () => { const n = Number(argv[++i]); if (!Number.isInteger(n) || n <= 0) throw new UserError(`${a} needs a port number`); return n; };
    if (a === '--go') continue;
    else if (a === '--port') args.port = num();
    else if (a === '--companion-port') args.companionPort = num();
    else if (a === '--ios' || a === 'ios') args.platforms = ['ios'];
    else if (a === '--android' || a === 'android') args.platforms = ['android'];
    else if (a === '--no-prewarm') args.prewarm = false;
    // a long-running session (Go's Showcase: go/showcase/scripts/host.sh): the same address across restarts
    else if (a === '--token') { args.token = argv[++i] ?? ''; if (!/^[0-9a-f]{16,64}$/.test(args.token)) throw new UserError('--token needs 16 to 64 lowercase hex characters (openssl rand -hex 8)'); }
    else if (a === '--host') { args.host = argv[++i] ?? ''; if (!/^[\w.:-]+$/.test(args.host)) throw new UserError('--host needs the name or address phones reach this computer at'); }
    else if (a === '--verbose') args.verbose = true;
    else throw new UserError(`unknown option ${a} (next-native go [--ios|--android] [--port 3000] [--companion-port 3101] [--no-prewarm] [--token <hex>] [--host <name>])`);
  }
  const p = loadProject();
  await applyDistDir(p.dir, 'dev');
  requireNextApp(p.dir, 'dev', { installed: true });
  const lan = args.host || lanAddress();
  if (!lan) throw new UserError('this computer has no LAN address: join the Wi-Fi network the phone is on');

  const stops: (() => unknown)[] = [];
  let stopping = false;
  const shutdown = async (code: number) => {
    if (stopping) return;
    stopping = true;
    for (const stop of stops.reverse()) await Promise.resolve().then(stop).catch(() => {});
    process.exit(code);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { log.info('\nstopping…'); void shutdown(0); });
  const abort = new AbortController();
  stops.push(() => abort.abort());

  try {
    stops.push(await watchRoutes(p));
    const plan = await planNextDev(p.dir, args.port);
    if (plan.note) log.step(plan.note);
    checkPackage(p, { verbose: args.verbose, nextRunning: plan.reuse ? plan.port : undefined });
    const logs = new LogBuffer();
    const nextDev = startNextDev(p, {
      port: plan.port, reuse: plan.reuse, hostname: '0.0.0.0', devOrigins: [lan], signal: abort.signal,
      onLine: (line, stream) => logs.push({ source: 'next', level: stream === 'stderr' ? 'error' : 'info', msg: line }),
    });
    nextDev.then((n) => stops.push(() => n.stop()), () => {});
    if (plan.reuse && (await answersOnLan(plan.port)) === false) {
      log.warn(`the running next dev on :${plan.port} does not answer on ${lan}: phones cannot reach it (stop it, or start it with -H 0.0.0.0)`);
    }
    const compiler = await loadCompiler();
    const limits = await goLimits(p, compiler);
    // a short token (16 hex): typed on a phone when the camera is not at hand; every LAN request carries it
    const token = args.token || randomBytes(8).toString('hex');
    const app = devAppKey(p.dir, stampId(packageStamp()));
    // the name Go lists: the config's, the Web App Manifest's, else the package's / folder's
    const name = p.named || appLabel(p) !== p.config.name ? appLabel(p) : (readName(p.dir) ?? path.basename(p.dir));
    const urls = {} as Record<Platform, string>;
    const info = () => ({
      v: 1, name, app, initialRoute: p.config.initialRoute, server: `http://${lan}:${plan.port}`,
      companions: urls, needsDevBuild: limits, splash: { backgroundColor: p.config.splash?.backgroundColor ?? null },
    });
    // the session's address in a browser (a camera app that opened it as a web page): the link into Go, and the address
    const page = () => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)} · Next Native Go</title>
<body style="font:17px -apple-system,system-ui,sans-serif;margin:2em;line-height:1.4"><h2>${escape(name)}</h2>
<p><a href="${escape(goLink(urls.ios ?? urls.android))}" style="font-weight:600">Open in Next Native Go</a></p>
<p>Or open <b>Next Native Go</b> on this phone and enter this address:</p>
<p><code style="word-break:break-all">${escape(urls.ios ?? urls.android)}</code></p></body>`;
    const companions: Companion[] = [];
    let port = args.companionPort;
    for (const platform of args.platforms) {
      // Android: the islands as Hermes bytecode for Go's engine (Go's shell is a debugOptimized Hermes build, as `dev
      // android`'s): served as source, Go compiled megabytes on the phone at every open (go-android-open-and-back)
      const islandsBytecode = platform === 'android' ? (await import('../android/dev.ts')).androidIslandsBytecode(p, { platform, hermesVariant: 'debugOptimized' }) : undefined;
      const c = await startCompanion({
        project: p, verbose: args.verbose, nextOrigin: `http://localhost:${plan.port}`, compiler, port, logs, platform, lan: { token, host: lan.toLowerCase() },
        islandsFile: platform === 'android' ? path.join(p.out, 'dev', 'android', 'islands.js') : iosPaths(p).devIslands,
        firstPayload: nextDev.then((n) => n.firstPayload, () => null), go: { info, page }, islandsBytecode,
      });
      stops.push(() => c.close());
      port = Number(new URL(c.origin).port) + 1;
      urls[platform] = `http://${lan}:${new URL(c.origin).port}/?token=${token}`;
      c.hub.on('hello', (d) => log.step(plainText(`Go connected: ${d.device ?? d.id} (${d.os ?? '?'}) ${d.route ?? ''}`)));
      c.hub.on('log', (d, level, msg) => log.child(plainText(`[${d.device ?? d.id}${level === 'info' ? '' : ` ${level}`}]`), plainText(msg)));
      companions.push(c);
    }
    const next = await nextDev;
    const url = urls[args.platforms[0]];
    // the code is Go's link (nngo://): the phone's camera opens Go with it, as Expo Go's exp://; Go's own scanner and
    // its address field take it or the http:// address
    log.info(`\n${qrTerminal(goLink(url))}\n`);
    log.info(`${style.green('Next Native Go')} ${style.dim('·')} ${name}\n  scan the code with the phone's camera, or enter ${style.cyan(url)} in Go`);
    if (args.platforms.length > 1) log.info(style.dim(`  (Android: the same code; its companion is ${urls.android})`));
    for (const l of limits) log.warn(`Go runs this app without its ${l.what} (${l.detail}): that part needs a dev build, npx next-native dev ios|android`);
    log.info(style.dim(`  next ${next.origin} · the phone and this computer on the same Wi-Fi · Ctrl-C to stop`));
    if (args.prewarm) {
      const [routing, base] = await Promise.all([compiler.buildRouting(p.dir, 'dev'), compiler.basePath(p.dir, 'dev')]);
      const pw = startPrewarm({ origin: next.origin, routing: routing as RouteTable, basePath: base?.path ?? '', first: p.config.initialRoute,
        links: [], fetch: appFetch as typeof fetch, log: (line) => log.step(line), warn: (line) => log.warn(line) });
      stops.push(() => pw.stop());
      for (const c of companions) {
        c.hub.on('link', (_d, route) => pw.link(route));
        c.hub.on('route-fetch', (d, route, waiting) => pw.deviceFetch(d.id, route, waiting));
        c.hub.on('gone', (d) => pw.deviceFetch(d.id, '', false));
      }
    }
    await new Promise(() => {}); // until a signal
  } catch (e) {
    if (stopping) return;
    log.error((e as Error).message);
    await shutdown(1);
  }
}

const readName = (dir: string): string | null => {
  try { return (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string }).name ?? null; } catch { return null; }
};

/** A session's companion address as Go's link (`nngo://<computer>:<port>/?token=…`, native-packages.ts GO_SCHEME). */
export const goLink = (url: string) => url.replace(/^https?:/, `${GO_SCHEME}:`);

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
