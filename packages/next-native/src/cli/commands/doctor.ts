import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isLocked, listDevicesWoken } from '../ios/devicectl.ts';
import { buildScript } from '../ios/native-inputs.ts';
import { iosHostProblem, pickRuntime, Simctl } from '../ios/simctl.ts';
import { ownedDeviceTypes } from '../ios/simulators.ts';
import { simslimAvailable } from '../ios/simslim.ts';
import { pickTeam, provisioningProfiles, signingFix, signingIdentities, xcodeAccounts } from '../ios/signing.ts';
import { writeXcodeProject } from '../ios/xcodeproj.ts';
import { cliCommand, inferredRoot, linkProblems, nextAppProblem, linkStatus, oldNameNotice, SKILL_LINKS, skillLinkTarget, versionAdvice } from '../link.ts';
import { appVersion, devAppKey, pkgDir, loadProject, type Project } from '../project.ts';
import { withNextNativeProblem } from './preview.ts';
import { nativeCode, nativeCodeLines } from '../native-code.ts';
import { signInCheck } from '../sign-in.ts';
import { linksCheck } from '../links.ts';
import { indirectNativeDependencies, nativeDevDependencies } from '../../compiler/native-packages.ts';
import { iosEntitlements } from '../native-packages.ts';
import { progressSpinner } from '../util/progress.ts';
import { output, run, withCommandTimeout } from '../util/exec.ts';
import { nodeRange, supportsNode } from '../util/node-version.js';
import { guide } from '../util/guide.ts';
import { log, style } from '../util/log.ts';
import { readState } from '../ios/state.ts';
import { nativeClassUses, tailwindEntries, utilitiesImport } from '../tailwind.ts';
import { describeDiff, detectPackageManager, installCommand, readManifest, tailwindUnexcluded, vendoredDir, verify } from './vendor.ts';
import { idLabel, packageStamp, staleInstall, stampId, stampLabel } from '../version.ts';
import { declaredPackage, importName, installedPackage, PACKAGE } from '../../compiler/package-name.ts';

type Status = 'ok' | 'warn' | 'fail' | 'info';
interface Check { name: string; status: Status; detail: string; fix?: string }
type ServerSigning = import('../ota-server.ts').ServerSigning;
type SigningFetch = typeof import('../ota-server.ts').serverSigning;

const check = (name: string, status: Status, detail: string, fix?: string): Check => ({ name, status, detail, fix });
const icon = { ok: style.green('✓'), warn: style.yellow('!'), fail: style.red('✗'), info: style.dim('·') };

function print(c: Check) {
  log.info(`${icon[c.status]} ${c.name.padEnd(20)} ${c.detail}`);
  if (c.fix && c.status !== 'ok') log.info(style.dim(c.fix.replace(/^/gm, '    ')));
  if (c.status === 'fail') process.exitCode = 1;
}

// Start immediately, including when a previous row is still pending. Catch errors here so a
// fast rejection cannot become unhandled while we wait to print the rows in their usual order.
function probe<T>(work: () => Promise<T>, ms = 10_000): Promise<T | Error> {
  return withCommandTimeout(ms, work).catch((e) => e instanceof Error ? e : new Error(String(e)));
}

function problem(name: string, error: unknown, status: Status = 'warn'): Check {
  return check(name, status, error instanceof Error ? error.message.split('\n')[0] : String(error));
}

function tool(name: string, work: () => Promise<Check>, status: Status = 'warn'): Promise<Check> {
  return probe(work).then((c) => c instanceof Error ? problem(name, c, status) : c);
}

type Row = [name: string, result: Check | null | Promise<Check | null>];

async function report(rows: Row[]) {
  // Attach handlers to all the project checks now, even the ones near the end of the report.
  const ready = rows.map(([name, result]) => Promise.resolve(result).catch((e) => problem(name, e, 'fail')));
  for (const [i, [name]] of rows.entries()) {
    // Don't flash a spinner (or add lines to a pipe) for results that are already available.
    let spinner: ReturnType<typeof progressSpinner<string>>;
    const timer = setTimeout(() => {
      const message = `Checking ${name}…`;
      spinner = progressSpinner<string>();
      if (spinner) spinner.update(name, message);
      else log.step(message);
    }, 250);
    const c = await ready[i];
    clearTimeout(timer);
    spinner?.stop();
    if (c) print(c);
  }
}

/** `doctor`: toolchain, simulator, project and device-signing checks, each with the fix when it fails. */
export async function doctor(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { 'signing-probe': { type: 'boolean' }, 'no-signing-probe': { type: 'boolean' }, verbose: { type: 'boolean' } } });
  print(nodeCheck(process.version));
  const p = loadProject();
  const apple = process.platform === 'darwin';
  const ios = apple ? appleChecks(p, values['signing-probe'], values['no-signing-probe']) : null;
  const host: Row[] = ios?.tools ?? [['iOS', check('iOS', 'info', iosHostProblem()!)]];
  const toolchain = tool('Android toolchain', android);
  const adb = tool('Android devices', androidDevices);
  const manager = tool('Package manager', () => packageManager(p.dir));
  // the production server's deployment, asked once per platform (signing and its Next come from the same manifest)
  const asked = new Map<string, Promise<ServerSigning>>();
  const serverSigning: SigningFetch = async (o) => {
    if (!asked.has(o.platform)) asked.set(o.platform, import('../ota-server.ts').then((m) => m.serverSigning(o)));
    return asked.get(o.platform)!;
  };
  await report([
    ...host,
    ['Project', project(p)], ['next-native', nextNativePackage(p)], ['Install', vendored(p.dir)],
    ['Installed shells', installedShells(p)], ['Package manager', manager],
    ...(ios ? [ios.devices] : []), ['Android toolchain', toolchain], ['Android devices', adb],
    ['next-native link', link(p)], ['Preview', previewCheck(p.dir)], ['Tailwind', tailwindCheck(p.dir)],
    ['Native overrides', overridesCheck(p.dir)], ['Agent skill', agentSkill(p)], ['Native code', nativeCodeCheck(p.dir)], ['Sign-in', signIn(p)],
    ['Universal links', tool('Universal links', () => universalLinks(p), 'fail')], ['Taps', taps(p.dir)],
    ['Updates over the air', otaUpdatesCheck(p, { serverSigning })], ['Next vs store build', storeNextCheck(p, { serverSigning })],
    ['Production secrets', productionSecretsCheck(p)], ...(ios?.signing ?? []),
  ]);
  if (!values.verbose) {
    log.info('\nStart a dev session');
    if (apple) log.info('  npx next-native dev ios');
    log.info('  npx next-native dev android');
    log.info(style.dim('Run doctor --verbose for device examples and upgrade steps.'));
    return;
  }
  log.info(upgradeAdvice(p.dir));
  log.info(style.dim((apple ? [
    '\nStart a dev session (one process, one log; flags after a platform are its own):',
    '  npx next-native dev ios                            a simulator',
    '  npx next-native dev ios android                    + an emulator (boots one if no devices are online)',
    '  npx next-native dev ios --device android --device  the iPhone and the Android phone (docs/REFERENCE.md: Physical iPhone / Android)',
    '  npx next-native logs --follow --device android     one target\'s log in another terminal',
  ] : [
    '\nStart a dev session:',
    '  npx next-native dev android                        the running emulator (--device <serial> to choose one)',
    '  npx next-native dev android --device               the one online physical phone (docs/REFERENCE.md: Physical Android)',
    '  npx next-native logs --follow --device android     its log in another terminal',
  ]).join('\n')));
}

/** Actionable even before the first Next build. The graph-based checks belong to `check`. */
export async function overridesCheck(dir: string): Promise<Check> {
  const name = 'Native overrides';
  try {
    const { browserServer, readConfig, routePresentations } = await import('../../compiler/config.ts');
    const config = readConfig(dir);
    const routes = routePresentations(config.routes, () => {}) ?? [];
    const browser = routes.some((p) => p.presentation === 'browser');
    if (browser && !browserServer(process.env.NEXT_NATIVE_SERVER_URL || config.serverUrl)) return check(name, 'fail',
      'browser routes need an HTTP(S) serverUrl for release', 'Set serverUrl or use "use web" on a bundled component.');
    return check(name, 'info', 'Run next-native check --all to review web islands, browser bindings and aliases.',
      'For a frozen control try "use web". For a first-render exception try dom.webOnError on the client entry. Restart dev after config edits.');
  } catch (e) { return problem(name, e, 'fail'); }
}

/** `preview` (the production build on a simulator or phone, before you ship) needs next.config wrapped in withNextNative. */
export function previewCheck(appDir: string): Check {
  const problem = withNextNativeProblem(appDir);
  return problem
    ? check('Preview', 'info', 'next-native preview ios|android needs next.config wrapped in withNextNative', problem.split('\n').slice(1).map((l) => l.trim()).join('\n'))
    : check('Preview', 'ok', 'before you ship: next-native preview ios|android (next build + next start, a release app beside the dev build)');
}

/** The native-* utilities need `@import "@next-native/core/tailwind.css"` in each Tailwind v4 stylesheet (init adds it):
 *  without it they are unknown classes, an overlay keeps the app's markup and nothing else says so. */
export function tailwindCheck(appDir: string): Check {
  const { entries, missing } = tailwindEntries(appDir);
  const rel = (files: string[]) => files.map((f) => path.relative(appDir, f).split(path.sep).join('/')).join(', ');
  if (!entries.length) return check('Tailwind', 'info', 'no Tailwind v4 stylesheet: the native-* utilities are Tailwind v4 classes (plain CSS: --native-presentation & co., README)');
  if (!missing.length) return check('Tailwind', 'ok', `${rel(entries)} import${entries.length > 1 ? '' : 's'} ${importName(appDir)}/tailwind.css (native-* utilities, ios: / android: variants)`);
  const uses = nativeClassUses(appDir);
  return check('Tailwind', uses.length ? 'fail' : 'warn',
    `${rel(missing)} do${missing.length > 1 ? '' : 'es'} not import ${importName(appDir)}/tailwind.css: native-* classes have no rule`
      + (uses.length ? ` (used in ${uses.map((u) => `${u.file}: ${u.token}`).join(', ')}: they do nothing)` : ''),
    `npx next-native init adds it, or add after @import "tailwindcss": ${utilitiesImport(appDir)}`);
}

export function nodeCheck(version: string): Check {
  if (!supportsNode(version)) {
    return check('Node', 'fail', `${version} · next-native needs Node ${nodeRange}`,
      `Fix: nvm install 24, then reinstall the app's packages. An older Node can skip rolldown's native binding and fail to require() ES modules in next dev.\n` +
      `Turbopack caches that failure: next-native dev clears .next/dev/cache/turbopack when the Node version changed; for plain next dev: rm -rf .next/dev/cache/turbopack\n${guide('node')}`);
  }
  return check('Node', 'ok', version);
}

async function xcode(): Promise<Check> {
  const version = await run('xcodebuild', ['-version'], { allowFail: true }).catch(() => null);
  if (!version || version.code !== 0) {
    // macOS ships an xcodebuild shim: with only the Command Line Tools selected it says "requires Xcode"
    const dir = await output('xcode-select', ['-p']).catch(() => '');
    const clt = !version || dir.includes('CommandLineTools') || /requires Xcode/.test(version.stderr);
    return check('Xcode', 'fail', clt ? `not installed or not selected (xcode-select -p: ${dir || 'none'})` : `xcodebuild -version failed: ${version.stderr.trim().split('\n')[0]}`,
      `Install Xcode ${xcodeVerified.join(' or ')} from the App Store, open it once, then: sudo xcode-select -s /Applications/Xcode.app\n${guide('prerequisites')}`);
  }
  const [firstLaunch, dir, swift, sdk] = await Promise.all([
    run('xcodebuild', ['-checkFirstLaunchStatus'], { allowFail: true }),
    process.env.DEVELOPER_DIR || output('xcode-select', ['-p']),
    run('xcrun', ['swiftc', '--version'], { allowFail: true }).then((r) => r.stdout + r.stderr, () => ''),
    run('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version'], { allowFail: true }).then((r) => r.stdout.trim(), () => ''),
  ]);
  const c = xcodeCheck(version.stdout, swift, sdk, dir);
  return c.status === 'ok' && firstLaunch.code !== 0 ? { ...c, status: 'fail', fix: 'Finish Xcode setup: sudo xcodebuild -runFirstLaunch' } : c;
}

/** Xcode versions next-native is built and verified with: the runtime needs the iOS 26 SDK. */
export const xcodeVerified = [26, 27];

/** The Xcode check from `xcodebuild -version`, `swiftc --version` and the iOS SDK version. */
export function xcodeCheck(versionOut: string, swiftOut: string, sdk: string, dir: string): Check {
  const version = versionOut.match(/Xcode (\d+)(\.[\d.]+)?/);
  const build = versionOut.match(/Build version (\S+)/)?.[1];
  const swift = swiftOut.match(/Swift version ([\d.]+)/)?.[1];
  const detail = `Xcode ${version ? version[1] + (version[2] ?? '') : '?'}${build ? ` (${build})` : ''}, Swift ${swift ?? '?'}, iOS SDK ${sdk || '?'} (${dir})`;
  const major = Number(version?.[1]);
  const select = 'sudo xcode-select -s /Applications/Xcode.app (or DEVELOPER_DIR=…/Contents/Developer for one command)';
  if (!version || major < xcodeVerified[0]) {
    return check('Xcode', 'fail', detail, `next-native needs Xcode ${xcodeVerified.join(' or ')} (the runtime uses the iOS 26 SDK). Install one, then: ${select}`);
  }
  if (major > xcodeVerified.at(-1)!) {
    return check('Xcode', 'warn', `${detail} · next-native is verified with Xcode ${xcodeVerified.join(' and ')}`,
      `If a build fails, select a verified Xcode: ${select}`);
  }
  return check('Xcode', 'ok', detail);
}

async function simulators(): Promise<Check> {
  try {
    const simctl = new Simctl();
    const [runtimes, devices] = await Promise.all([simctl.runtimes(), simctl.list()]);
    const ios = runtimes.filter((r) => r.platform === 'iOS' && r.isAvailable).map((r) => r.version)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const { runtime, deviceType } = pickRuntime(runtimes, ownedDeviceTypes);
    const booted = devices.filter((d) => d.state === 'Booted').map((d) => d.name);
    return check('iOS Simulator', 'ok', `iOS ${ios.join(', ')}; a new simulator: ${deviceType} on iOS ${runtime.version}; booted: ${booted.join(', ') || 'none'}`);
  } catch (e) {
    return check('iOS Simulator', 'fail', (e as Error).message.split('\n')[0], `Xcode ▸ Settings ▸ Components ▸ install an iOS simulator runtime\n${guide('prerequisites')}`);
  }
}

async function simslim(): Promise<Check> {
  return (await simslimAvailable())
    ? check('simslim', 'ok', 'available for --slim')
    : check('simslim', 'warn', 'not installed (optional, for --slim)', 'brew install mobai-app/tap/simslim');
}

async function project(p: Project): Promise<Check> {
  const configFile = path.join(p.dir, 'next-native.config.json');
  let version: string | null = null;
  try {
    version = (createRequire(path.join(p.dir, 'package.json'))('next/package.json') as { version: string }).version;
  } catch {}
  const missing = [
    [buildScript, 'build-direct.sh'],
    [path.join(pkgDir, 'src/compiler/index.ts'), 'compiler'],
    [path.join(pkgDir, 'ios/Runtime'), 'ios/Runtime'],
  ].filter(([f]) => !fs.existsSync(f)).map(([, name]) => name);
  const next = version ? `next ${version}` : 'next not installed';
  const v = appVersion(p.config), a = { versionName: p.config.android?.versionName ?? v.version, versionCode: p.config.android?.versionCode ?? v.build };
  // the version the builds stamp (next-native.config.json `version` / `build`; Android's own when android.* differ)
  const app = `app ${v.version} (${v.build})${a.versionName !== v.version || a.versionCode !== v.build ? `, Android ${a.versionName} (${a.versionCode})` : ''}`;
  const detail = `${p.dir} · ${next} · ${fs.existsSync(configFile) ? p.config.ios.bundleId : 'no next-native.config.json (defaults)'} · ${app}`;
  if (missing.length) return check('Project', 'fail', `${detail} · missing: ${missing.join(', ')}`);
  const problem = nextAppProblem(p.dir, { installed: true });
  if (problem || !version) return check('Project', 'fail', detail, `${problem ?? `next does not resolve from ${p.dir}`}\n${guide('install')}`);
  // the same line init, build and dev print: the command for the app's package manager
  const advice = versionAdvice(p.dir);
  return advice ? check('Project', Number(version.split('.')[0]) < 16 ? 'fail' : 'warn', detail, `${advice}\n${guide('upgrade-to-next-16')}`) : check('Project', 'ok', detail);
}

/** package.json `packageManager` (the app's or its workspace root's: `pnpm@9.15.9`) and the version the PATH runs.
 *  vela-trial-gaps: pnpm 7 on the PATH in a pnpm@9 workspace (Turborepo); the lockfile and `workspace:*` need the
 *  declared one. */
export function declaredPackageManager(appDir: string): { name: string; version: string; file: string } | null {
  for (let dir = path.resolve(appDir); ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    try {
      const m = /^(npm|pnpm|yarn|bun)@(\d[^+\s]*)/.exec((JSON.parse(fs.readFileSync(file, 'utf8')) as { packageManager?: string }).packageManager ?? '');
      if (m) return { name: m[1], version: m[2], file };
    } catch {}
    if (path.dirname(dir) === dir) return null;
  }
}

export function packageManagerCheck(declared: { name: string; version: string; file: string } | null, onPath: string | null,
  node = process.versions.node, first: string | null = null, pnpmHome = process.env.PNPM_HOME): Check {
  if (!declared) return check('Package manager', 'info', 'no "packageManager" in package.json');
  const want = `${declared.name}@${declared.version}`;
  // corepack beside a Node installed in /usr/local (root's) fails with EACCES: the npm -g fallback (onboarding-guide-existing-app).
  // Node 25 and later (26 is the LTS `nvm install --lts` gives since 2026-10) no longer ship corepack (vela-readme-replay)
  const enable = Number(node.split('.')[0]) >= 25 ? `npm i -g corepack && corepack enable (Node ${node.split('.')[0]} does not ship corepack)` : 'corepack enable';
  const fix = `${path.relative(process.cwd(), declared.file) || 'package.json'} asks for ${want}: ${enable} (then \`${declared.name}\` runs that version; ` +
    `EACCES on /usr/local/bin: \`which corepack\` is another Node's), or npm i -g ${declared.name}@${declared.version.split('.')[0]} (per nvm Node version)\n${guide('package-manager')}`;
  if (!onPath) return check('Package manager', 'warn', `${want} · no ${declared.name} on the PATH`, fix);
  // pnpm's own installer (PNPM_HOME, ~/Library/pnpm) puts its copy before nvm's in ~/.zshrc: corepack's shim and npm -g's
  // pnpm come after it and never run; that copy updates itself (pnpm 7 has no self-update) (vela-readme-replay)
  const own = declared.name === 'pnpm' && first && pnpmHome && path.resolve(path.dirname(first)) === path.resolve(pnpmHome);
  if (onPath.split('.')[0] !== declared.version.split('.')[0]) return check('Package manager', 'warn', `${want} · the PATH's ${declared.name} is ${onPath}`,
    own ? `${path.relative(process.cwd(), declared.file) || 'package.json'} asks for ${want}; the PATH's first pnpm is pnpm's own install (${first}), before ` +
      `nvm's and corepack's: pnpm add -g pnpm@${declared.version.split('.')[0]} updates it\n${guide('package-manager')}` : fix);
  return check('Package manager', 'ok', `${declared.name} ${onPath}${onPath === declared.version ? '' : ` (package.json: ${declared.version})`}`);
}

/**
 * A Yarn Plug'n'Play install (Yarn 2+'s default: `.pnp.cjs`, no node_modules): Turbopack does not support it ("Not
 * planned", Next's Turbopack docs), so next dev / next build stop with "Could not find the Next.js package" whatever
 * next-native does (init-matrix: init and doctor were all green, the first build failed). The fix, or null.
 */
export function yarnPnpProblem(appDir: string): string | null {
  const root = inferredRoot(appDir);
  const pnp = [appDir, root].map((d) => path.join(d, '.pnp.cjs')).find((f) => fs.existsSync(f));
  if (!pnp) return null;
  const rc = path.relative(process.cwd(), path.join(path.dirname(pnp), '.yarnrc.yml')) || '.yarnrc.yml';
  return `Yarn Plug'n'Play install (${path.relative(process.cwd(), pnp) || '.pnp.cjs'}): Turbopack (next dev, next build) does not support it, ` +
    `so both stop with "Could not find the Next.js package". Add \`nodeLinker: node-modules\` to ${rc}, then run yarn install\n${guide('package-manager')}`;
}

async function packageManager(appDir: string): Promise<Check> {
  const pnp = yarnPnpProblem(appDir);
  if (pnp) return check('Package manager', 'fail', 'yarn with Plug\'n\'Play (no node_modules)', pnp);
  const declared = declaredPackageManager(appDir);
  // (corepack's shim may print a download notice first: the version is the last line)
  const onPath = declared ? await output(declared.name, ['--version'], { cwd: appDir, env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } })
    .then((v) => v.split('\n').at(-1)!.trim() || null, () => null) : null;
  const first = declared && (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, declared.name))
    .find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
  return packageManagerCheck(declared, onPath, process.versions.node, first ?? null);
}

/** The app's own Swift and Kotlin (SPEC §4.9): the modules and overrides each build registers. */
export async function nativeCodeCheck(dir: string): Promise<Check> {
  try {
    const n = await nativeCode(dir);
    const lines = nativeCodeLines(n);
    const dev = nativeDevDependencies(dir); // packages with native code are built in from `dependencies` only
    const devFix = dev.length ? `devDependencies with native code are not built in: move ${dev.join(', ')} to "dependencies"` : '';
    const fix = [
      n.unregistered.length ? `compiled in, replaces nothing:\n${n.unregistered.join('\n')}` : '',
      devFix,
      ...indirectNativeDependencies(dir, dev),
    ].filter(Boolean).join('\n');
    const detail = lines?.join(' · ') ?? 'none (optional: native/ios, native/android, <name>.ios.swift / .android.kt overrides, packages with native code, extension targets in native/*/targets)';
    return check('Native code', fix ? 'warn' : lines ? 'ok' : 'info', detail, fix || undefined);
  } catch (e) {
    // a package's field that is wrong or conflicts: the builds stop with the same message
    return check('Native code', 'fail', (e as Error).message, /targets/.test((e as Error).message) ? 'fix the target named above; docs/REFERENCE.md "Native extension targets"' : 'fix the package (or its version) named above; docs/REFERENCE.md "Packages with native code"');
  }
}

/** The routes a tap waits on (compiler/tap-waits.ts; V0 item 2): a hint after a `next build`, nothing before one. */
async function taps(dir: string): Promise<Check> {
  const { tapWaitRoutes, tapWaitLines, instantTapsDoc } = await import('../../compiler/tap-waits.ts');
  const waits = await tapWaitRoutes(dir).catch(() => null);
  const lines = tapWaitLines(waits);
  if (lines) return check('Taps', 'info', lines[0], lines.slice(1).join('\n'));
  return waits ? check('Taps', 'ok', `no route without a loading.tsx needs a full server render for every path (${instantTapsDoc()})`)
    : check('Taps', 'info', `taps wait like the web; after a \`next build\`, doctor lists the routes a tap waits on (${instantTapsDoc()})`);
}

/** Sign-in through the system browser (Google, Facebook): the scheme and the server helper (src/cli/sign-in.ts). */
async function signIn(p: Project): Promise<Check> {
  try {
    const c = signInCheck(p);
    return check('Sign-in', c.status, c.detail, c.fix);
  } catch (e) {
    return check('Sign-in', 'fail', (e as Error).message, 'fix next-native.config.json "signIn" (docs/REFERENCE.md "Sign-in", its Google / Facebook part)');
  }
}

/** Universal links / App Links (`links`, src/cli/links.ts): each domain's two files, fetched, against the app. */
async function universalLinks(p: Project): Promise<Check> {
  const c = await linksCheck(p);
  return check('Universal links', c.status, c.detail, c.fix);
}

/**
 * Updates over the air (ota-signing-no-surprises): `updates.publicKeys`, the private key on this machine, and (an https
 * `serverUrl`: the production server) whether the deployment it runs is signed with one of the keys, for iOS and Android
 * (cli/ota-server.ts: what `ota verify` checks, over the network). An unsigned production fails with the fix; the key is
 * never printed. `production` / `env`: tests.
 */
export async function otaUpdatesCheck(p: Pick<Project, 'dir' | 'config'>, o: { production?: (url: string) => boolean; timeoutMs?: number; env?: NodeJS.ProcessEnv; serverSigning?: SigningFetch } = {}): Promise<Check> {
  const name = 'Updates over the air';
  const env = o.env ?? process.env;
  const [{ readConfig }, { keyId }, ota] = await Promise.all([import('../../compiler/config.ts'), import('../../compiler/ota-signing.ts'), import('../ota-server.ts')]);
  const url = p.config.serverUrl;
  const production = url && (o.production ?? ota.isProductionServer)(url) ? url : null;
  let publicKeys: string[];
  try { publicKeys = readConfig(p.dir).updates.publicKeys ?? []; } catch (e) { return check(name, 'fail', (e as Error).message.split('\n')[0]); }
  if (!publicKeys.length) {
    if (!url) return check(name, 'info', 'no serverUrl: the app updates through the stores only');
    const declared = p.config.updates?.publicKeys;
    const detail = declared !== undefined
      ? `updates.publicKeys ${Array.isArray(declared) && !declared.length ? 'is empty' : 'has no valid keys'}: release builds skip automatic key setup and adopt nothing over the air`
      : env.NN_OTA_NO_KEYGEN ? 'no updates.publicKeys: release builds (NN_OTA_NO_KEYGEN) adopt nothing over the air'
      : env.CI ? 'no updates.publicKeys: CI release builds require a valid NN_OTA_SIGNING_KEY and never generate a key'
      : env.NN_OTA_SIGNING_KEY ? 'no updates.publicKeys: the first release build uses valid keys from NN_OTA_SIGNING_KEY or generates a key if none are valid'
      : 'no updates.publicKeys: release apps adopt only signed deployments, so the first release build generates a key, and the server needs it before store apps can update';
    return check(name, 'warn', detail,
      'Fix now: npx next-native ota keygen (commit next-native.config.json, back up the private key), then npx next-native doctor shows the steps that put it on the host (docs/guides/ota-signing.md)');
  }
  const ids = publicKeys.map(keyId).join(', ');
  const local = ota.localPrivateKeys(publicKeys, env);
  if (local.envProblem) return check(name, 'fail', local.envProblem, 'Unset NN_OTA_SIGNING_KEY or set it to the key file\'s one line (next build cannot sign with it)');
  const where = [...local.found.values()].map((f) => (f === 'NN_OTA_SIGNING_KEY' ? f : f.replace(os.homedir(), '~')));
  const keys = `key ${ids}, private key ${where.length ? `here (${where.join(', ')})` : `not on this machine (its builds publish unsigned deployments)`}`;
  const lostFix = `Put it back at ${path.join(env.NN_OTA_KEYS_DIR || '~/.next-native/keys', `${local.missing[0]}.key`)} from your backup (fine if only CI / the host has it). `
    + 'Lost: `next-native ota keygen` makes a new one; apps already in the stores trust only the old key and need a store update (docs/guides/ota-signing.md)';
  if (!production) {
    const server = url ? `${url} is not https: the production server is checked when serverUrl (or NEXT_NATIVE_SERVER_URL) is its https URL` : 'no serverUrl: nothing to check';
    return local.missing.length === publicKeys.length ? check(name, 'warn', `${keys}; ${server}`, lostFix) : check(name, 'ok', `${keys}; ${server}`);
  }
  const results = await Promise.all((['ios', 'android'] as const).map(async (platform) => ({ platform,
    ...ota.describeSigning(production, await (o.serverSigning ?? ota.serverSigning)({ projectDir: p.dir, serverUrl: production, initialRoute: p.config.initialRoute, platform, publicKeys, timeoutMs: o.timeoutMs ?? 5000 }), publicKeys, platform) })));
  const failed = results.find((r) => r.status === 'fail');
  if (failed) return check(name, 'fail', failed.text, failed.text.includes('withNextNative') ? undefined : ota.signingFix(publicKeys, { env }));
  const unsure = results.find((r) => r.status === 'warn');
  if (unsure) return check(name, 'warn', `${unsure.text}; ${keys}`, 'Run npx next-native doctor again when the server answers, or: npx next-native ota verify in the deployed build\'s directory');
  return check(name, 'ok', `${results[0].text.replace(/: ios signed by/, ': signed by')} (iOS and Android); ${keys}`);
}

/**
 * The Next of the production server's deployment, what the last store builds read (next-native.config.json `storeNext`,
 * cli/store-next.ts) and whether they match: a store app never adopts a deployment of a Next its binary does not read
 * (it keeps its content and shows the update path).
 */
export async function storeNextCheck(p: Pick<Project, 'dir' | 'config'>, o: { production?: (url: string) => boolean; timeoutMs?: number; serverSigning?: SigningFetch } = {}): Promise<Check> {
  const name = 'Next vs store build';
  const [{ readConfig }, ota, { storeNextOf }, { nextList, readsNext }] = await Promise.all([import('../../compiler/config.ts'), import('../ota-server.ts'),
    import('../store-next.ts'), import('../../compiler/next-version.ts')]);
  const store = storeNextOf(p.dir);
  const builds = (['ios', 'android'] as const).filter((k) => store[k]);
  const reads = builds.map((k) => `${k === 'ios' ? 'iOS' : 'Android'} store build reads Next ${nextList(store[k]!)}`).join(', ')
    || 'no store build recorded (build ios --archive / build android --aab record what it reads in next-native.config.json storeNext)';
  const url = p.config.serverUrl;
  if (!url || !(o.production ?? ota.isProductionServer)(url)) return check(name, 'info', `${reads}; ${url ? `${url} is not https: the production server is not asked` : 'no serverUrl'}`);
  let publicKeys: string[] = [];
  try { publicKeys = readConfig(p.dir).updates.publicKeys ?? []; } catch { /* (the updates check says why) */ }
  let next: string | null | undefined, why = '';
  for (const platform of ['ios', 'android'] as const) {
    const r = await (o.serverSigning ?? ota.serverSigning)({ projectDir: p.dir, serverUrl: url, initialRoute: p.config.initialRoute, platform, publicKeys, timeoutMs: o.timeoutMs ?? 5000 });
    if (r.state === 'signed' || r.state === 'unsigned') { next = r.next; break; }
    why ||= r.state === 'unknown' ? r.why : r.state === 'unpublished' ? `${r.key} publishes no manifest` : 'it runs next dev';
  }
  if (next === undefined) return check(name, builds.length ? 'warn' : 'info', `${reads}; the Next of ${url}'s deployment is not known (${why})`);
  const server = `${url} runs Next ${next ?? '(not recorded)'}`;
  const off = builds.filter((k) => !readsNext(store[k], next));
  if (!builds.length) return check(name, 'info', `${server}; ${reads}`);
  if (!off.length) return check(name, 'ok', `${server}; ${reads}: they match`);
  return check(name, 'warn', `${server}; ${reads}: installed ${off.map((k) => (k === 'ios' ? 'iOS' : 'Android')).join(' and ')} apps do not adopt it (they keep their content and show the update prompt)`,
    'Ship a store build made with this next-native (build ios --archive / build android --aab), or deploy a Next the store build reads (docs/guides/existing-app.md#which-next-native-for-which-next)');
}

/**
 * With a serverUrl, installed apps call the deployment's Server Actions by id. Next hashes each id with the encryption
 * key; without NEXT_SERVER_ACTIONS_ENCRYPTION_KEY it generates one, keeps it in .next/cache and rotates it every 14 days
 * (and on a build without that cache), so such a deploy changes every id and installed apps' actions fail
 * (x-nextjs-action-not-found) until they update. withNextNative derives that key from NN_OTA_SIGNING_KEY (next.cjs
 * serverActionsKey; one-production-secret), so the signing key is the one production secret; a NEXT_SERVER_ACTIONS_
 * ENCRYPTION_KEY set here wins. Host-neutral: doctor cannot see the host's environment, only this machine's (process
 * env, the .env files next build reads, the key store). null without a serverUrl.
 */
export function productionSecretsCheck(p: Pick<Project, 'dir' | 'config'>, env: NodeJS.ProcessEnv = process.env): Check | null {
  if (!p.config.serverUrl) return null;
  const name = 'Production secrets';
  const files = ['.env', '.env.production', '.env.local', '.env.production.local'];
  const inFile = (v: string) => files.find((f) => new RegExp(`^[ \\t]*(?:export[ \\t]+)?${v}[ \\t]*=[ \\t]*['"]?[^\\s'"#]`, 'm').test(readText(path.join(p.dir, f))));
  const actionsFile = inFile('NEXT_SERVER_ACTIONS_ENCRYPTION_KEY');
  if (env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY || actionsFile) {
    return check(name, 'ok', `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY is set for builds here (${actionsFile ?? 'environment'}): it wins over the key next-native derives from NN_OTA_SIGNING_KEY; the same value belongs in your host's environment`);
  }
  const derived = (createRequire(import.meta.url)('../../next.cjs') as { serverActionsKey: (dir: string, env: NodeJS.ProcessEnv) => { key: string | null; source: string } | null }).serverActionsKey(p.dir, env);
  const signingFile = inFile('NN_OTA_SIGNING_KEY');
  if (derived && !derived.key) {
    return check(name, 'warn', `${derived.source} is not an Ed25519 private key: next build neither signs with it nor derives the Server Actions key from it`,
      `Put the line of ~/.next-native/keys/<key id>.key there (what npx next-native ota keygen writes)\n${guide('server-actions-across-deploys')}`);
  }
  if (derived || signingFile) {
    return check(name, 'ok', `NN_OTA_SIGNING_KEY covers both (here: ${signingFile ?? derived!.source}): it signs every deploy, and next-native derives the Server Actions key from it, `
      + 'so installed apps\' forms and actions keep working across deploys. On the host: the same NN_OTA_SIGNING_KEY, backed up');
  }
  return check(name, 'warn', 'no NN_OTA_SIGNING_KEY here (environment, .env files, key store) and no NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: without them on the host, Next rotates its generated Server Actions key every 14 days and on a build without .next/cache, changing every Server Action id, and installed apps\' actions fail until they update',
    "npx next-native ota keygen, then NN_OTA_SIGNING_KEY in your host's environment: it signs every deploy, and next-native derives the Server Actions key from it (docs/guides/ota-signing.md).\n" +
    "A NEXT_SERVER_ACTIONS_ENCRYPTION_KEY you set on the host (any 32-byte base64: openssl rand -base64 32) works too and wins; store builds with --server-deployment take the deployment's ids.\n" +
    `An action renamed, moved or reading other arguments still gets a new id: deployment (skew) protection on the host covers that window\n${guide('server-actions-across-deploys')}`);
}

const readText = (f: string) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};

/** The agent skill (skill/next-native/SKILL.md) linked in the app's .claude/skills/ and .agents/skills/ (link.ts SKILL_LINKS). */
export function agentSkillCheck(appDir: string, target?: string): Check {
  const there = SKILL_LINKS.filter((l) => fs.existsSync(path.join(appDir, l.dir, 'next-native', 'SKILL.md')));
  const missing = SKILL_LINKS.filter((l) => !there.includes(l));
  const by = (ls: readonly (typeof SKILL_LINKS)[number][]) => ls.map((l) => `${l.dir}/next-native (${l.agents})`).join(', ');
  const fix = `npx next-native init   # AGENTS.md + ${SKILL_LINKS.map((l) => `${l.dir}/next-native`).join(' + ')}; by hand: ` +
    missing.map((l) => `mkdir -p ${l.dir} && ln -s ${target ?? skillLinkTarget(appDir, l.dir)} ${l.dir}/next-native`).join('; ');
  if (!missing.length) return check('Agent skill', 'ok', by(there));
  if (there.length) return check('Agent skill', 'info', `${by(there)}; not linked: ${missing.map((l) => `${l.dir}/next-native`).join(', ')}`, fix);
  return check('Agent skill', 'info', 'not installed (optional: tells AI agents how to work with next-native)', fix);
}

/** The installed package (version.ts stamp) and, for a tarball dependency, whether node_modules has that tarball's. */
export async function nextNativePackage(p: Project, installed = packageStamp()): Promise<Check> {
  const stale = staleInstall(p.dir, installed);
  const old = oldNameNotice(p.dir);
  const record = path.join(p.out, 'package-stamp');
  const built = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim() : null;
  const outputs = built && built !== stampId(installed) ? ` · this app's outputs: ${idLabel(built)} (the next dev, build or run clears them)` : '';
  return stale
    ? check('next-native', 'fail', stale.problem, `${stale.fix}\nthen run npx next-native doctor and restart dev`)
    : old ? check('next-native', 'warn', `${stampLabel(installed)}${outputs}`, old)
    : check('next-native', 'ok', `${stampLabel(installed)}${outputs}`);
}

/** Keep source labels and upgrade steps in sync. A remote URL can contain credentials. */
function installSource(appDir: string): { from: string; registryTarget?: string } {
  let dependency;
  try { dependency = declaredPackage(JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))); } catch {}
  const spec = dependency?.spec ?? '';
  if (/^https?:\/\//i.test(spec)) return { from: 'from a remote URL' };
  if (/\.(tgz|tar\.gz)$/.test(spec)) return { from: 'from a tarball' };
  if (/^(?:file:|link:|\.{0,2}\/)/.test(spec)) return { from: 'from a local directory' };
  if (/^workspace:/.test(spec)) return { from: 'from a workspace' };
  const alias = /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@[^:/]*)?$/.exec(spec);
  if (alias && dependency) return { from: 'from the registry (npm)', registryTarget: `${dependency.name}@npm:${alias[1]}` };
  if (spec && !/[:/]/.test(spec)) return { from: 'from the registry (npm)', registryTarget: PACKAGE };
  return { from: 'source unknown' };
}

export function upgradeAdvice(appDir: string): string {
  const pm = detectPackageManager(appDir);
  const add = pm === 'npm' ? 'npm install' : (pm === 'yarn-berry' ? 'yarn' : pm) + ' add';
  const { from, registryTarget } = installSource(appDir);
  const step = vendoredDir(appDir) ? 'run npx next-native vendor --update ./path/to/new-core.tgz'
    : from === 'from a local directory' || from === 'from a workspace' ? 'update the linked source and reinstall dependencies'
    : from === 'from a tarball' ? `run ${add} ./path/to/new-core.tgz`
    : registryTarget ? `run ${add} ${registryTarget}@<version>`
    : from === 'from a remote URL' ? 'replace the package URL in package.json and reinstall dependencies'
    : 'update the @next-native/core dependency and reinstall';
  return `To upgrade next-native, stop dev and ${step}. Run npx next-native doctor and restart dev on each target.`;
}

/** The declared dependency source, or the app's own vendored copy, checked against VENDORED.json and
 *  against the installed package (pnpm and yarn 1 install a copy of the folder, which a `git pull` does not update). */
export function vendored(appDir: string, installed: string | null = installedPackage(appDir)?.dir ?? null): Check {
  const dir = vendoredDir(appDir);
  if (!dir) {
    const { from } = installSource(appDir);
    return check('Install', 'info', `next-native ${from}; to keep it in the project: npx next-native vendor`);
  }
  const rel = path.relative(appDir, dir);
  const m = readManifest(dir);
  const edits = verify(dir, m);
  const fix = `review: git diff -- ${rel}; undo: git checkout -- ${rel}; replace deliberately: npx next-native vendor --update <version|tgz>`;
  if (edits.added.length + edits.removed.length + edits.changed.length) return check('Install', 'fail', `${rel} differs from its VENDORED.json: ${describeDiff(edits)[0]}`, `npx next-native vendor --verify lists the files\n${fix}`);
  if (!installed) return check('Install', 'fail', `${rel} is not installed (no node_modules/${importName(appDir)})`, installCommand(detectPackageManager(appDir)).join(' '));
  const real = fs.realpathSync(installed);
  const stale = real !== fs.realpathSync(dir) && verify(real, m);
  if (stale && stale.added.length + stale.removed.length + stale.changed.length) {
    return check('Install', 'fail', `node_modules/${importName(appDir)} is not the vendored copy (${describeDiff(stale)[0]})`, `${installCommand(detectPackageManager(appDir), { update: true }).join(' ')}`);
  }
  const ok = `vendored: ${rel}, next-native ${m.version}, ${Object.keys(m.files).length} files match VENDORED.json`;
  const scanned = tailwindUnexcluded(appDir, dir);
  if (scanned.length) {
    return check('Install', 'warn', `${ok}; Tailwind scans the copy (larger CSS): ${scanned.map((s) => path.relative(appDir, s.file)).join(', ')}`,
      scanned.map((s) => `add after the @import lines of ${path.relative(appDir, s.file)}: ${s.line}`).join('\n'));
  }
  return check('Install', 'ok', ok);
}

/** The shells the CLI installed for this app (devices.json `shells`) against the package: an older one is rebuilt and
 *  reinstalled by the next dev / run. */
export async function installedShells(p: Project, current = stampId(packageStamp()), shells = readState().shells ?? {}): Promise<Check> {
  // The default id is shared by unrelated projects. Legacy records without a directory stamp have no known owner.
  const owner = devAppKey(p.dir);
  const mine = Object.entries(shells).filter(([key, s]) => {
    const id = key.startsWith('ios:') ? p.config.ios.bundleId : p.config.android?.applicationId ?? p.config.ios.bundleId;
    return s.project === owner && key.endsWith(':' + id); // an adb serial can itself contain a colon
  });
  if (!mine.length) return check('Installed shells', 'info', 'none recorded for this project (dev and run record installs)');
  const stale = mine.filter(([, s]) => s.nextNative !== current);
  const platforms = [...new Set(stale.map(([key]) => key.split(':')[0]))];
  const line = mine.map(([key, s]) => `${s.device} [${key.split(':')[0]}]: ${s.nextNative === current ? 'this package' : 'stale, built with ' + idLabel(s.nextNative)}`).join(' · ');
  return check('Installed shells', stale.length ? 'warn' : 'ok', 'last recorded here · ' + line,
    stale.length ? `Stop dev and rerun ${platforms.map((os) => 'npx next-native dev ' + os).join(' or ')} with the same device flags to rebuild and reinstall.` : undefined);
}

async function agentSkill(p: Project): Promise<Check> {
  return agentSkillCheck(p.dir);
}

async function devices(list: Awaited<ReturnType<typeof listDevicesWoken>>): Promise<Check> {
  if (!list.length) return check('iOS devices', 'info', 'none paired (only needed for --device)');
  const locked = await Promise.all(list.map((d) => (d.connected ? isLocked(d.id).catch(() => false) : false)));
  const connected = list.some((d) => d.connected);
  return check('iOS devices', !connected ? 'info' : list.some((d, i) => d.connected && !locked[i]) ? 'ok' : 'warn',
    list.map((d, i) => `${d.name} (${d.model}, iOS ${d.os}${d.connected ? '' : d.paired ? ', not connected' : ', not trusted: tap Trust on the phone'}${locked[i] ? ', locked' : ''}${d.developerMode ? '' : ', Developer Mode off'})`).join('; '),
    'Connect and unlock the iPhone to install and launch apps (--device).');
}

/** An app outside the checkout links it (link.ts): the declared dependency, the symlink, withNextNative. */
async function link(p: Project): Promise<Check> {
  const s = linkStatus(p.dir);
  if (!s.needed) return check('next-native link', 'ok', `resolves inside the app's root (${path.relative(p.dir, fs.realpathSync(pkgDir)) || '.'})`);
  const problems = linkProblems(p.dir, s);
  return problems.length
    ? check('next-native link', 'fail', problems.join('; '), `${cliCommand(p.dir)} link   (declares "${importName(p.dir)}": "file:…", wraps next.config in withNextNative, clears Turbopack's cache)`)
    : check('next-native link', 'ok', `file: dependency on ${path.relative(p.dir, fs.realpathSync(pkgDir))}, linked, withNextNative`);
}

/** The Gradle-free Android toolchain (android/scripts/toolchain.mjs); optional, so gaps are warnings. */
async function android(): Promise<Check> {
  const { tc, KOTLINC_HINT } = JSON.parse(await output(process.execPath, [path.join(pkgDir, 'src/cli/android/doctor.mjs')])) as {
    tc: ReturnType<typeof import('../../../android/scripts/toolchain.mjs').findToolchain>; KOTLINC_HINT: string;
  };
  const parts: [string, unknown][] = [['build-tools', tc.buildTools && path.basename(tc.buildTools)], [`android-${tc.compileSdk}`, tc.platform],
    ['NDK', tc.ndkVersion], ['JDK', tc.javaHome], ['kotlinc', tc.kotlinVersion], ['kotlin-stdlib', tc.stdlib], ['bundletool', tc.bundletool]];
  const missing = parts.filter(([, v]) => !v).map(([k]) => k);
  const found = parts.filter(([, v]) => v).map(([k, v]) => (typeof v === 'string' && !/[\\/]/.test(v) ? `${k} ${v}` : k));
  if (missing.length) return androidGapsCheck(missing, found, KOTLINC_HINT);
  const x86 = await x86ToolsProblem(tc.aapt2);
  return x86 ? check('Android toolchain', 'fail', `${found.join(', ')}; ${x86}`,
    `Google ships the SDK's build-tools, NDK and platform-tools for x86_64 Linux only. In a Mac VM turn on Rosetta for Linux (Lima: vmOpts.vz.rosetta, Parallels: prlctl set <vm> --rosetta-linux on); elsewhere: sudo apt install qemu-user-binfmt. Both need the amd64 C library: sudo dpkg --add-architecture amd64 && sudo apt install libc6:amd64 libstdc++6:amd64 zlib1g:amd64\n${guide(process.platform === 'win32' ? 'android-on-windows' : 'android-on-linux')}`)
    : check('Android toolchain', 'ok', found.join(', '));
}

/** The Android toolchain's gaps. bundletool alone (no Android Studio's Gradle cache: the command-line SDK on Windows
 *  and Linux) is needed by `build android --aab` only. */
export function androidGapsCheck(missing: string[], found: string[], kotlincHint: string, platform = process.platform): Check {
  const bundletool = 'bundletool comes from Google Maven via Gradle, or NN_BUNDLETOOL_CP=<bundletool-all.jar> (github.com/google/bundletool/releases)';
  if (missing.length === 1 && missing[0] === 'bundletool') return check('Android toolchain', 'info', `${found.join(', ')}; no bundletool (only for build android --aab)`, bundletool);
  return check('Android toolchain', 'warn', `missing ${missing.join(', ')} (only for … android)`,
    `SDK manager: build-tools 36, platforms;android-36, ndk;27.1.12297006 (command-line tools 24+: android sdk install build-tools/36.0.0 platforms/android-36 ndk/27.1.12297006); a JDK 17; kotlinc (${kotlincHint}); ${bundletool}\n${guide(platform === 'win32' ? 'android-on-windows' : 'android-on-linux')}`);
}

/** arm64 Linux: the SDK's x86_64 tools (aapt2 first) run only through Rosetta or qemu-user; null when they run (or other hosts). */
export async function x86ToolsProblem(aapt2: string | null, host = { platform: process.platform, arch: process.arch }): Promise<string | null> {
  if (host.platform !== 'linux' || host.arch === 'x64' || !aapt2 || !fs.existsSync(aapt2)) return null;
  const r = await run(aapt2, ['version'], { allowFail: true }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
  return r.code === 0 ? null : `aapt2 (x86_64) does not run on this ${host.arch} host (${(r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`})`;
}

async function androidDevices(): Promise<Check> {
  const { listDevices } = await import('../android/adb.ts');
  const list = await listDevices().catch(() => []);
  const unauthorized = list.filter((d) => d.state === 'unauthorized');
  return list.length
    ? check('Android devices', list.some((d) => d.state === 'device') && !unauthorized.length ? 'ok' : 'warn', list.map((d) => `${d.serial} (${d.state}${d.model ? `, ${d.model}` : ''})`).join('; '),
      unauthorized.length ? `${unauthorized.map((d) => d.serial).join(', ')}: answer "Allow USB debugging?" on the phone (tick "Always allow from this computer"); docs/REFERENCE.md, Physical Android` : undefined)
    : check('Android devices', 'info', process.platform === 'darwin' ? 'none online (dev android boots the last used emulator; phones: docs/REFERENCE.md, Physical Android)'
      : `none online (a phone over USB, adb connect <ip>:<port>, or another machine's emulator: ADB_SERVER_SOCKET=tcp:<host>:5037)`, process.platform === 'darwin' ? undefined : guide(process.platform === 'win32' ? 'android-on-windows' : 'android-on-linux'));
}

/** Run the signing build for a connected iPhone or an explicit request, unless disabled. */
export function probeSigning(o: { phoneConnected: boolean; signingProbe?: boolean; noSigningProbe?: boolean }): boolean {
  return !o.noSigningProbe && (!!o.signingProbe || o.phoneConnected);
}

function appleChecks(p: Project, signingProbeFlag?: boolean, noSigningProbe?: boolean): { tools: Row[]; devices: Row; signing: Row[] } {
  const xc = tool('Xcode', xcode, 'fail');
  const sim = tool('iOS Simulator', simulators, 'fail');
  const slim = tool('simslim', simslim);
  // Signing depends on discovery alone. Start both deadlines now so a slow lockState
  // query can time out the device row without losing a known connection.
  const phones = probe(() => listDevicesWoken().catch(() => []));
  const deviceRow = tool('iOS devices', async () => {
    const list = await phones;
    return list instanceof Error ? problem('iOS devices', list) : devices(list);
  });
  const identities = probe(signingIdentities);
  const accounts = probe(xcodeAccounts);
  const profiles = probe(async () => {
    if (p.config.ios.teamId) return [];
    // With no signing build or skip message, only the missing-account fix uses the team.
    if (noSigningProbe) {
      const names = await accounts;
      if (names instanceof Error || names.length) return [];
    }
    return provisioningProfiles(undefined, 8);
  });
  // Share the certificate lookup with team selection. A signing build needs the team and
  // phone status, but needn't wait for simulator discovery or any project/network checks.
  const team = Promise.all([profiles, identities]).then(([ps, ids]) => {
    if (p.config.ios.teamId) return p.config.ios.teamId;
    if (ps instanceof Error) return ps;
    if (ids instanceof Error) return null;
    return pickTeam(ps, ids.map((i) => i.teamId));
  });
  const connected = phones.then((list) => list instanceof Error ? undefined : list.some((d) => d.connected));
  const forPhone = (c: Check, online?: boolean) => online ? c : onlyForPhones(c);
  const identity = Promise.all([identities, connected]).then(([ids, online]) => {
    if (ids instanceof Error) return forPhone(problem('Signing identity', ids), online);
    const detail = ids.map((i) => `${i.name} [team ${i.teamId ?? '?'}]`).join('; ') || 'none (Xcode creates one after sign-in)';
    return forPhone(check('Signing identity', ids.length ? 'ok' : 'warn', detail), online);
  });
  const account = Promise.all([accounts, connected]).then(async ([names, online]) => {
    if (names instanceof Error) return forPhone(problem('Xcode accounts', names, 'fail'), online);
    if (names.length) return check('Xcode accounts', 'ok', names.join(', '));
    const id = await team;
    const fix = signingFix('No Accounts', id instanceof Error ? null : id, p.config.ios.bundleId)!;
    return forPhone(check('Xcode accounts', 'fail', 'none', fix), online);
  });
  const signing = Promise.all([team, connected, identities]).then(async ([id, phoneConnected, ids]) => {
    if (id instanceof Error) return forPhone(problem('Provisioning profiles', id), phoneConnected);
    if (!id || noSigningProbe) return null;
    if (!probeSigning({ phoneConnected: !!phoneConnected, signingProbe: signingProbeFlag, noSigningProbe })) {
      const why = phoneConnected === undefined ? 'iPhone status unknown' : 'no iPhone connected';
      return check('Device signing', 'info', `not built (${why}): --signing-probe checks team ${id} can sign ${p.config.ios.bundleId}`);
    }
    const result = await probe(() => signingProbe(p, id), 60_000);
    if (result instanceof Error) return forPhone(problem('Device signing', result), phoneConnected);
    const others = ids instanceof Error ? [] : [...new Set(ids.map((i) => i.teamId).filter((t) => t && t !== id))];
    if (result.status === 'fail' && others.length) {
      result.fix += `\nOther teams with a local certificate: ${others.join(', ')}; to use one, set "ios.teamId" in next-native.config.json.`;
    }
    return forPhone(result, phoneConnected);
  });
  return {
    tools: [['Xcode', xc], ['iOS Simulator', Promise.all([xc, sim]).then(([x, s]) =>
      x.detail.startsWith('not installed') ? check('iOS Simulator', 'fail', 'needs Xcode (above)') : s)], ['simslim', slim]],
    devices: ['iOS devices', deviceRow],
    signing: [['Signing identity', identity], ['Xcode accounts', account], ['Device signing', signing]],
  };
}

/** Without a connected iPhone, signing problems are not failures: simulators need no signing. */
export function onlyForPhones(c: Check): Check {
  return c.status === 'fail' || c.status === 'warn' ? { ...c, status: 'info', detail: `${c.detail} · only needed for a real iPhone` } : c;
}

/** The signing probe's Xcode project in `dir`: a one-file app with the app's bundle id, team and entitlements. */
export function signingProbeProject(dir: string, p: Project, team: string): string {
  const sources = path.join(dir, 'Sources');
  fs.mkdirSync(sources, { recursive: true });
  fs.writeFileSync(path.join(sources, 'main.swift'), 'import UIKit\nUIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, nil)\n');
  const infoPlist = path.join(dir, 'Info.plist');
  fs.writeFileSync(infoPlist, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Probe</string><key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n');
  return writeXcodeProject(dir, {
    name: 'Probe', bundleId: p.config.ios.bundleId, teamId: team, minIOS: p.config.ios.minIOS,
    runtimeDir: sources, yogaRoot: path.join(pkgDir, 'ios/Vendor/yoga'), runtime: 'none', extraSwift: [path.join(sources, 'main.swift')], bundleDir: null, infoPlist,
    // the app's own entitlements (push): without them the team's cached wildcard profile signs the probe even when
    // Xcode has no account session, while the app's build fails "No Accounts" (ios-on-mac-and-vision)
    entitlements: iosEntitlements(p),
  });
}

/**
 * Asks xcodebuild to set up automatic signing for the project's bundle id. Only xcodebuild knows
 * whether the account session is valid and the team can get a profile; Xcode's preferences keep
 * listing accounts whose session expired. A tiny probe app keeps a successful run short.
 */
async function signingProbe(p: Project, team: string): Promise<Check> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-signing-'));
  try {
    const project = signingProbeProject(dir, p, team);
    const r = await run('xcodebuild', ['-project', project, '-scheme', 'Probe', '-destination', 'generic/platform=iOS',
      '-derivedDataPath', path.join(dir, 'dd'), '-allowProvisioningUpdates', `DEVELOPMENT_TEAM=${team}`, 'build'], { allowFail: true });
    const fix = signingFix(r.stdout + r.stderr, team, p.config.ios.bundleId);
    if (fix) return check('Device signing', 'fail', `team ${team}: ${fix.split('\n')[0]}`, fix.split('\n').slice(1).join('\n'));
    return r.code === 0
      ? check('Device signing', 'ok', `team ${team}${p.config.ios.teamId ? '' : ' (automatic: the team with registered devices; "ios.teamId" sets one)'} can sign ${p.config.ios.bundleId}`)
      : check('Device signing', 'warn', `probe build failed for another reason: ${r.stdout.split('\n').find((l) => l.includes('error:')) ?? r.code}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
