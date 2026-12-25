import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Simctl } from '../ios/simctl.ts';
import { appTarget, type AppTarget } from '../ios/targets.ts';
import { loadProject, type Project } from '../project.ts';
import { allowBare, background } from '../util/args.ts';
import { run } from '../util/exec.ts';
import { log, UserError } from '../util/log.ts';
import { Timeline } from '../util/timeline.ts';
import { withTempFile } from '../util/temp.ts';
import { buildIOS, isAndroid, platformArg } from './build.ts';

const benchSimName = 'NN Bench Expo'; //: stock sim with the Expo Release app installed
const expoBundle = 'dev.nextnative.bench.expobaseline';

/** SPEC §1 targets: ≥ 10 % better than the Expo baseline. */
const targets = { launchMs: 428, sizeMB: 17.96, zippedMB: 7.15, memoryMiB: 28.5 };

interface Stats { n: number; median: number; p90: number; min: number; max: number }
interface LaunchStats { processStartToContentMs: Stats | null; processStartToIslandsMs?: Stats | null; footprintMB: Stats | null }
interface SizeView { apparentMB: number; zippedMB: number; withoutIcon?: { apparentMB: number; zippedMB: number } }
interface SizeReport { deviceLike: SizeView }
interface LaunchReport { byBundle: Record<string, LaunchStats>; host?: { loadavgStart: number[]; loadavgEnd: number[] } }

/**
 * `bench ios [--device]`: release build of this app for the bench simulator or a phone, sizes of
 * both apps (deviceLike view) and alternating cold launches against
 * the Expo baseline (measure-launch-sim.mjs / measure-launch-device.mjs). Writes
 * <UTC time>[-device].json + .md. bench/ is the repository's (benchDir).
 */
export async function bench(argv: string[]): Promise<void> {
  if (isAndroid(argv)) return (await import('../android/commands.ts')).benchAndroidCommand(argv.slice(1));
  const { values, positionals } = parseArgs({
    args: allowBare(argv, '--device'),
    allowPositionals: true,
    options: {
      runs: { type: 'string', default: '20' },
      sim: { type: 'string' },
      device: { type: 'string' },
      'expo-bundle': { type: 'string', default: expoBundle },
      'expo-app': { type: 'string' },
      'skip-next-build': { type: 'boolean' },
      label: { type: 'string' },
      verbose: { type: 'boolean' },
    },
  });
  platformArg(positionals);
  const p = loadProject();
  const tl = new Timeline();
  const runs = Number(values.runs);
  const expo = values['expo-bundle'];
  const onDevice = values.device !== undefined;
  const sim = onDevice ? undefined : (values.sim ?? (await findBenchSim()));
  const benchRoot = benchDir(p);
  const scripts = path.join(benchRoot, 'scripts');

  process.env.NN_BENCH = '1'; // the app is "<name> (bench)" (app-icon.ts appLabel)
  // remember: false — the bench sim must not become the default for `dev ios`.
  const pending = background(tl.step('target', () => appTarget({ sim, device: values.device, remember: false }, p), (t) => t.label));
  const shell = await buildIOS(p, {
    config: 'release',
    platform: onDevice ? 'device' : 'sim',
    skipNextBuild: !!values['skip-next-build'],
    verbose: !!values.verbose,
    deviceUdid: onDevice ? (await pending).udid : undefined,
  }, tl);
  const target = await pending;
  await tl.step('install', () => target.install(shell), (did) => (did ? 'installed' : 'unchanged'));

  const size = await tl.step('size (next-native)', () => appSize(scripts, shell.app));
  const expoApp = onDevice ? expoDeviceApp(values['expo-app']) : await new Simctl().container(sim!, expo);
  if (!onDevice && !expoApp) throw new UserError(`${expo} is not installed on ${sim}`);
  if (!expoApp) log.warn(`no Expo Release-iphoneos build found for its size; pass --expo-app <ExpoBaseline.app>`);
  const expoSize = expoApp ? await tl.step('size (expo)', () => appSize(scripts, expoApp)) : null;

  const launch = await tl.step(`${runs}×2 alternating launches`, () => launches(scripts, target, [expo, p.config.ios.bundleId], runs, values.label));
  console.log(tl.format(`next-native bench ios${onDevice ? ' --device' : ''}`));

  const date = new Date().toISOString();
  const result = { date, label: values.label ?? null, platform: target.platform, target: target.label, app: shell.app, expoApp, size, expoSize, launch, targets };
  const stem = path.join(benchRoot, 'results', date.slice(0, 19).replace(/:/g, '-') + (onDevice ? '-device' : ''));
  fs.mkdirSync(path.dirname(stem), { recursive: true });
  fs.writeFileSync(`${stem}.json`, JSON.stringify(result, null, 2) + '\n');
  fs.writeFileSync(`${stem}.md`, report(p, result, runs, expo));
  log.info(fs.readFileSync(`${stem}.md`, 'utf8'));
  log.info(`${stem}.json`);
}

/** The next-native repository's bench/ (scripts, the Expo baseline, results): the project's or one above it. */
function benchDir(p: Project): string {
  for (let dir = p.dir; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ''))) return path.join(dir, 'bench');
    if (dir === path.dirname(dir)) throw new UserError(`no in ${p.dir} or above it: \`bench ios\` runs in the next-native repository`);
  }
}

async function findBenchSim(): Promise<string> {
  const sim = (await new Simctl().list()).find((d) => d.name === benchSimName && d.isAvailable);
  if (!sim) throw new UserError(`no simulator named "${benchSimName}"; pass --sim <udid>`);
  return sim.udid;
}

/** `--expo-app`, else Xcode's Release-iphoneos product of the baseline (`expo run:ios --device --configuration Release`). */
function expoDeviceApp(given?: string): string | null {
  if (given) return path.resolve(given);
  const derived = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData');
  const dirs = fs.existsSync(derived) ? fs.readdirSync(derived).filter((d) => d.startsWith('ExpoBaseline-')) : [];
  const apps = dirs.map((d) => path.join(derived, d, 'Build/Products/Release-iphoneos/ExpoBaseline.app')).filter((a) => fs.existsSync(a));
  return apps.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? null;
}

async function appSize(scripts: string, app: string): Promise<SizeReport> {
  return withTempFile('size.json', async (out) => {
    await run(process.execPath, [path.join(scripts, 'app-size.mjs'), '--app', app, '--out', out]);
    return JSON.parse(fs.readFileSync(out, 'utf8')) as SizeReport;
  });
}

/** Alternating cold launches (A,B,A,B…) with the simulator or device script; progress goes to the terminal. */
async function launches(scripts: string, target: AppTarget, bundles: string[], runs: number, label?: string): Promise<LaunchReport> {
  const [script, flag] = target.platform === 'sim' ? ['measure-launch-sim.mjs', '--udid'] : ['measure-launch-device.mjs', '--device'];
  return withTempFile('launch.json', async (out) => {
    await run(process.execPath, [path.join(scripts, script), flag, target.id, '--bundle', bundles.join(','), '--runs', String(runs),
      '--out', out, ...(label ? ['--label', label] : []), '--islands-file', 'nn-islands.json'],
    { onLine: (l, s) => s === 'stderr' && log.child('[bench]', l) });
    return JSON.parse(fs.readFileSync(out, 'utf8')) as LaunchReport;
  });
}

export interface Result { date: string; platform: 'sim' | 'device'; target: string; launch: LaunchReport; size: SizeReport; expoSize: SizeReport | null }

export function report(p: Project, r: Result, runs: number, expo: string): string {
  const nn = r.launch.byBundle[p.config.ios.bundleId];
  const ex = r.launch.byBundle[expo];
  const fmt = (v: number | null | undefined, unit: string) => (v == null ? '–' : `${v} ${unit}`);
  const delta = (a?: number, b?: number) => (a !== undefined && b ? `${(((a - b) / b) * 100).toFixed(1)} %` : '–');
  // SPEC §1 states the simulator targets; on a phone the same rule (≥ 10 % better) applies to Expo's numbers there.
  const target = (spec: number, expoValue?: number) =>
    r.platform === 'sim' ? spec : expoValue === undefined ? null : +(expoValue * 0.9).toFixed(1);
  // Expo's content is its whole screen, JS-rendered. next-native's content-ready comes before any JS: its comparable
  // milestone is the launch screen's islands on screen (the same when it has none).
  const ready = nn?.processStartToIslandsMs ?? nn?.processStartToContentMs;
  const rows: [string, number | undefined, number | undefined, string, number | null][] = [
    ['Cold launch, process start → content with JS (median)¹', ex?.processStartToContentMs?.median, ready?.median, 'ms',
      target(targets.launchMs, ex?.processStartToContentMs?.median)],
    ['Cold launch p90¹', ex?.processStartToContentMs?.p90, ready?.p90, 'ms', null],
    ['Cold launch, process start → server content, before JS (median)', ex?.processStartToContentMs?.median, nn?.processStartToContentMs?.median, 'ms', null],
    ['App size, deviceLike unzipped', r.expoSize?.deviceLike.apparentMB, r.size.deviceLike.apparentMB, 'MB', target(targets.sizeMB, r.expoSize?.deviceLike.apparentMB)],
    ['App size, deviceLike zipped', r.expoSize?.deviceLike.zippedMB, r.size.deviceLike.zippedMB, 'MB', target(targets.zippedMB, r.expoSize?.deviceLike.zippedMB)],
    ['App size without icon, zipped', r.expoSize?.deviceLike.withoutIcon?.zippedMB, r.size.deviceLike.withoutIcon?.zippedMB, 'MB', null],
    ...(r.platform === 'sim'
      ? [['Memory after launch (median)', ex?.footprintMB?.median, nn?.footprintMB?.median, 'MiB', targets.memoryMiB] as [string, number | undefined, number | undefined, string, number]]
      : []),
  ];
  const n = (s?: LaunchStats) => s?.processStartToContentMs?.n ?? 0;
  const load = r.launch.host ? ` · host load ${r.launch.host.loadavgStart[0]} → ${r.launch.host.loadavgEnd[0]}` : '';
  return [
    `# next-native vs Expo — ${r.date.slice(0, 10)}`,
    '',
    `${r.target} · ${runs} alternating runs per app (n = ${n(ex)} / ${n(nn)} completed)${load}`,
    '',
    '| Metric | Expo | next-native | Δ | Target |',
    '|---|---|---|---|---|',
    ...rows.map(([name, e, v, unit, t]) => `| ${name} | ${fmt(e, unit)} | ${fmt(v, unit)} | ${delta(v, e)} | ${t === null ? '' : `≤ ${t} ${unit}`} |`),
    '',
    r.platform === 'sim'
      ? 'Targets: SPEC §1. Memory is the app\'s phys_footprint 2 s after content.'
      : 'Targets: 10 % better than Expo on this phone (SPEC §1 rule). Memory is not measured on phones (host `footprint` cannot see them).',
    `¹ Expo: its first layout, JS-rendered. next-native: ${nn?.processStartToIslandsMs
      ? 'the launch screen\'s client components on screen (`nn-islands.json`).'
      : 'content-ready (the launch screen has no client components).'}`,
    '',
  ].join('\n');
}
