// `build android`, `run android`, `bench android` (§4). Device numbers from an emulator
// are labelled EMULATOR in every report.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadProject, type Project } from '../project.ts';
import { allowBare, background } from '../util/args.ts';
import { run } from '../util/exec.ts';
import { log, UserError } from '../util/log.ts';
import { Timeline } from '../util/timeline.ts';
import { shellSources } from '../../../android/scripts/build-direct.mjs';
import { packageName, pickDevice, type Adb } from './adb.ts';
import { unsignedWarning } from './signing.ts';
import { recordStoreNext } from '../store-next.ts';
import { requireStoreServer } from '../store-server.ts';
import { androidConfig, androidPaths, androidShellNote, bundleAndroid, requireAndroidToolchain, buildAndroidShell, SHELL_ACTIVITY, type AndroidBuild, type AndroidConfig } from './build.ts';

interface BuildArgs { config: AndroidConfig; skipNextBuild: boolean; serverDeployment?: boolean; verbose: boolean; aab: boolean }

async function buildAndroid(p: Project, o: BuildArgs, tl: Timeline): Promise<AndroidBuild> {
  requireAndroidToolchain();
  const bundleDir = await bundleAndroid(p, { ...o, unsignedUpdates: o.config === 'debug' }, tl);
  return tl.step('native build (build-direct.mjs)', () => buildAndroidShell(p, { ...o, bundleDir }), androidShellNote);
}

/** `build android [--release|--debug] [--aab] [--skip-next-build] [--server-deployment] [--bundle-only]` */
export async function buildAndroidCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv, allowPositionals: true,
    options: { release: { type: 'boolean' }, debug: { type: 'boolean' }, aab: { type: 'boolean' }, 'skip-next-build': { type: 'boolean' }, 'server-deployment': { type: 'boolean' },
      'bundle-only': { type: 'boolean' }, 'allow-unsigned-server': { type: 'boolean' }, verbose: { type: 'boolean' } },
  });
  const p = loadProject();
  const tl = new Timeline({ progress: !values.debug });
  const o = { config: (values.debug ? 'debug' : 'release') as AndroidConfig, skipNextBuild: !!values['skip-next-build'], serverDeployment: !!values['server-deployment'], verbose: !!values.verbose, aab: !!values.aab };
  // (release: the production server's deployment signed for this app, before next build: commands/build.ts)
  if (o.config === 'release') await (await import('../commands/build.ts')).checkReleaseServer(p, 'android', !!values['allow-unsigned-server']);
  if (values['bundle-only']) {
    const dir = await bundleAndroid(p, { ...o, unsignedUpdates: o.config === 'debug' }, tl);
    console.log(tl.format('next-native build android --bundle-only'));
    return log.info(dir);
  }
  if (o.aab) requireStoreServer(p, 'android'); // https only, no cleartext exceptions (store-server.ts)
  const unsigned = unsignedWarning(p, o.config, o.aab);
  if (unsigned) log.warn(unsigned);
  const b = await buildAndroid(p, o, tl);
  console.log(tl.format(`next-native build android${o.config === 'release' ? '' : ' --debug'}`));
  log.info(b.apk);
  if (b.aab) log.info(b.aab);
  // the Play build: what its binary reads, for the deploys after it (store-next.ts)
  const recorded = b.aab ? recordStoreNext(p.dir, 'android', androidPaths(p).bundle) : null;
  if (recorded) log.info(recorded);
}

/** A debug app reconnects to the servers of its last `dev android` session (NNDevConfig.remembered: "next dev at
 *  http://localhost:3000 is not running"); `run` shows the app it built, as iOS's simulator build does. */
export async function forgetDevSession(adb: Pick<Adb, 'exec'>, pkg: string): Promise<void> {
  try {
    await adb.exec(['am', 'force-stop', packageName(pkg)]);
    await adb.exec(['run-as', pkg, 'rm', '-f', 'shared_prefs/next-native-dev.xml']);
  } catch { /* not installed, not debuggable */ }
}

/** `run android [--release] [--device [serial|name]] [--skip-next-build]`: build, install if changed, launch. */
export async function runAndroidCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: allowBare(argv, '--device'), allowPositionals: true,
    options: { release: { type: 'boolean' }, serial: { type: 'string' }, device: { type: 'string' }, 'skip-next-build': { type: 'boolean' }, verbose: { type: 'boolean' } },
  });
  const p = loadProject();
  const tl = new Timeline({ progress: values.release });
  const device = background(tl.step('device', () => pickDevice(values.device ?? values.serial), (d) => d.label));
  const b = await buildAndroid(p, { config: values.release ? 'release' : 'debug', skipNextBuild: !!values['skip-next-build'], verbose: !!values.verbose, aab: false }, tl);
  const adb = await device;
  const pkg = androidConfig(p).applicationId;
  await tl.step('install', () => adb.install(b.apk, pkg, b.versionName, p.dir), (did) => (did ? 'installed' : 'unchanged, skipped'));
  if (!values.release) await forgetDevSession(adb, pkg);
  await tl.step('launch', () => adb.launch(pkg, SHELL_ACTIVITY));
  console.log(tl.format(`next-native run android${values.release ? ' --release' : ''}`));
  log.info(b.apk);
}

// ---- bench -------------------------------------------------------------------------------------------------------

const FLOOR = 'dev.nextnative.bench.floor';
const EXPO = 'dev.nextnative.bench.expobaseline';
/** A.4 (the R8 bars of §4.3), EMULATOR */
const targets = { ttfdMs: 141, pssMiB: 56, apkMB: 20.5, downloadMB: 9.5, floorGapMs: 20, floorGapMiB: 10 };

interface Stats { n: number; median: number; p90: number; stdev: number }
interface PkgLaunch { art: { after: string | null }; fullyDrawnMs: Stats | null; totalTime: Stats | null; requestedToContentMs: Stats | null; totalPssMiB: Stats | null; islandsReadyMs: Stats | null }
interface Launch { byPkg: Record<string, PkgLaunch>; host: { loadavgStart: number[]; loadavgEnd: number[] }; device: { model: string; sdk: string; emulator: boolean }; config: { compile: string } }
interface Size { fileMB: number; allDeflated9MB: number; bundle?: { downloadMB?: number; error?: string }; without?: { inApkMB: number } }

function benchDir(p: Project): string {
  for (let dir = p.dir; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'bench/scripts/android/measure-launch-android.mjs'))) return path.join(dir, 'bench');
    if (dir === path.dirname(dir)) throw new UserError(`no bench/scripts/android in ${p.dir} or above it: \`bench android\` runs in the next-native repository`);
  }
}

async function installed(adb: Adb, pkg: string): Promise<boolean> {
  return (await adb.exec(['pm', 'path', packageName(pkg)]).catch(() => '')).startsWith('package:');
}

async function sizeOf(scripts: string, apk: string, aab: string | null, exclude: string[]): Promise<Size> {
  const out = path.join(os.tmpdir(), `nn-size-${process.pid}-${path.basename(apk)}.json`);
  try {
    await run(process.execPath, [path.join(scripts, 'apk-size.mjs'), apk, '--abi', 'arm64-v8a', ...(aab ? ['--aab', aab] : []),
      ...exclude.flatMap((x) => ['--exclude', x]), '--json', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8')) as Size;
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/**
 * `bench android [--runs 30] [--serial <id>] [--compile speed-profile|verify] [--expo <pkg,…>] [--expo-apk <apk,…>]
 * [--expo-aab <aab,…>] [--exclude <apk path prefix>…] [--no-floor] [--skip-next-build] [--label <text>]`: release APK +
 * AAB, sizes (APK, bundletool download), interleaved cold launches with the floor and the installed Expo apps
 * (measure-launch-android.mjs). Writes <UTC time>-android.json + .md.
 */
export async function benchAndroidCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: allowBare(argv, '--device'), allowPositionals: true,
    options: {
      runs: { type: 'string', default: '30' }, serial: { type: 'string' }, device: { type: 'string' }, compile: { type: 'string', default: 'speed-profile' },
      expo: { type: 'string', default: EXPO }, 'expo-apk': { type: 'string' }, 'expo-aab': { type: 'string' },
      exclude: { type: 'string', multiple: true }, 'no-floor': { type: 'boolean' }, 'skip-next-build': { type: 'boolean' },
      label: { type: 'string' }, verbose: { type: 'boolean' },
    },
  });
  const p = loadProject();
  const tl = new Timeline();
  const bench = benchDir(p);
  const scripts = path.join(bench, 'scripts/android');
  const device = background(tl.step('device', () => pickDevice(values.device ?? values.serial), (d) => d.label));
  const b = await buildAndroid(p, { config: 'release', skipNextBuild: !!values['skip-next-build'], verbose: !!values.verbose, aab: true }, tl);
  const adb = await device;
  const pkg = androidConfig(p).applicationId;
  await tl.step('install', () => adb.install(b.apk, pkg, b.versionName, p.dir), (did) => (did ? 'installed' : 'unchanged'));

  const exclude = values.exclude ?? [];
  const size = await tl.step('size (next-native)', () => sizeOf(scripts, b.apk, b.aab, exclude));
  const expoApks = values['expo-apk']?.split(',') ?? [];
  const expoAabs = values['expo-aab']?.split(',') ?? [];
  const expoSizes: Record<string, Size> = {};
  for (const [i, apk] of expoApks.entries()) expoSizes[path.basename(apk)] = await tl.step(`size (${path.basename(apk)})`, () => sizeOf(scripts, apk, expoAabs[i] ?? null, []));

  const others = [...(values['no-floor'] ? [] : [FLOOR]), ...values.expo.split(',').filter(Boolean)];
  const present = (await Promise.all(others.map(async (o) => ((await installed(adb, o)) ? o : null)))).filter((o): o is string => !!o);
  for (const o of others.filter((x) => !present.includes(x))) log.warn(`${o} is not installed on ${adb.label}: left out of the launches`);
  const pkgs = [...present, pkg];
  const runs = Number(values.runs);
  const out = path.join(os.tmpdir(), `nn-launch-android-${process.pid}.json`);
  const launch = await tl.step(`${runs}×${pkgs.length} interleaved launches`, async () => {
    // the script takes NN_ADB_LOCK_DIR itself, for the whole run
    await run(process.execPath, [path.join(scripts, 'measure-launch-android.mjs'), '--serial', adb.serial, '--pkg', pkgs.join(','),
      '--runs', String(runs), '--compile', values.compile, '--out', out, ...(values.label ? ['--label', values.label] : [])],
    { onLine: (l, s) => s === 'stderr' && log.child('[bench]', l) });
    try { return JSON.parse(fs.readFileSync(out, 'utf8')) as Launch; } finally { fs.rmSync(out, { force: true }); }
  });
  console.log(tl.format('next-native bench android'));

  const date = new Date().toISOString();
  const shell = shellSources(SHELL_ACTIVITY).shell as 'stub' | 'runtime';
  const result = { date, label: values.label ?? null, device: launch.device, app: b.apk, aab: b.aab, shell, pkg, size, expoSizes, launch, targets };
  const stem = path.join(bench, 'results', `${date.slice(0, 19).replace(/:/g, '-')}-android`);
  fs.mkdirSync(path.dirname(stem), { recursive: true });
  fs.writeFileSync(`${stem}.json`, JSON.stringify(result, null, 2) + '\n');
  fs.writeFileSync(`${stem}.md`, report(result));
  log.info(fs.readFileSync(`${stem}.md`, 'utf8'));
  log.info(`${stem}.json`);
}

export function report(r: { date: string; device: Launch['device']; shell?: 'stub' | 'runtime'; pkg: string; size: Size; expoSizes: Record<string, Size>; launch: Launch }): string {
  const where = `${r.device.model} SDK ${r.device.sdk}${r.device.emulator ? ' — EMULATOR' : ''}`;
  const L = r.launch.byPkg;
  const floor = L[FLOOR];
  const nn = L[r.pkg];
  const v = (s: Stats | null | undefined) => (s ? `${s.median} (p90 ${s.p90}, n ${s.n})` : '–');
  const rows = Object.entries(L).map(([k, x]) => `| ${k}${k === r.pkg ? ' (next-native)' : ''} | ${x.art.after ?? '?'} | ${v(x.fullyDrawnMs)} | ${v(x.totalTime)} | ${v(x.requestedToContentMs)} | ${x.totalPssMiB?.median ?? '–'} |`);
  const gap = (a?: number, b?: number) => (a !== undefined && b !== undefined ? +(a - b).toFixed(1) : null);
  const sizes = [[`${r.pkg} (next-native)`, r.size], ...Object.entries(r.expoSizes)] as [string, Size][];
  return [
    `# next-native Android bench — ${r.date.slice(0, 10)} (${where})`,
    '',
    `Compilation: ${r.launch.config.compile} for every app · host load ${r.launch.host.loadavgStart[0]} → ${r.launch.host.loadavgEnd[0]}` +
      (r.shell === 'stub' ? '\n\n**Shell: the phase A pipeline stub** (payload shown as text, no renderer): not next-native\'s result yet.' : ''),
    '',
    '| App | ART | TTFD ms (reportFullyDrawn) | TTID ms (am start TotalTime) | requested → content ms | PSS MiB (2 s after content) |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
    `Gap to the floor (next-native − floor): TTFD ${gap(nn?.fullyDrawnMs?.median, floor?.fullyDrawnMs?.median) ?? '–'} ms (bar ≤ ${targets.floorGapMs}), ` +
      `PSS ${gap(nn?.totalPssMiB?.median, floor?.totalPssMiB?.median) ?? '–'} MiB (bar ≤ ${targets.floorGapMiB}).`,
    `Bars (design §5 A.4, R8): TTFD ≤ ${targets.ttfdMs} ms, PSS ≤ ${targets.pssMiB} MiB, arm64 APK ≤ ${targets.apkMB} MB, download ≤ ${targets.downloadMB} MB.`,
    '',
    '| App | arm64 APK MB | all deflated MB | download MB (bundletool, Pixel 9 spec) |',
    '|---|---|---|---|',
    ...sizes.map(([k, s]) => `| ${k} | ${s.fileMB}${s.without ? ` (${s.without.inApkMB} without excluded)` : ''} | ${s.allDeflated9MB} | ${s.bundle?.downloadMB ?? s.bundle?.error ?? '–'} |`),
    '',
  ].join('\n');
}

