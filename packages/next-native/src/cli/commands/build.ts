import { parseArgs } from 'node:util';
import { loadCompiler, reactCompilerNote } from '../compiler.ts';
import { resolveDevice } from '../ios/devicectl.ts';
import { requireXcode } from '../ios/simctl.ts';
import { requireNextApp } from '../link.ts';
import { generateRegistration, setNativeUse, type BuildConfig, type Platform } from '../ios/native-inputs.ts';
import { appSplash, iosSplash, nativeHash } from '../ios/native-inputs.ts';
import { buildShell, type ShellBuild } from '../ios/shell-build.ts';
import { buildWithXcode, exportArchive } from '../ios/xcodebuild.ts';
import { nextBuild } from '../next.ts';
import { iosPaths, loadProject, type Project } from '../project.ts';
import { allowBare } from '../util/args.ts';
import { log, UserError } from '../util/log.ts';
import { ms, Timeline } from '../util/timeline.ts';
import { applyDistDir } from '../../compiler/next-config.ts';
import { embedServerDeployment, serverEnvWarning } from '../server-env.ts';
import { recordStoreNext, storeSkewWarning } from '../store-next.ts';
import { requireStoreServer } from '../store-server.ts';
import { releaseServerCheck } from '../ota-server.ts';
import { ensureSigningKey } from './ota.ts';

export interface BuildOptions {
  config: BuildConfig;
  platform: Platform;
  skipNextBuild: boolean;
  /** `--server-deployment`: embed the deployment the server runs (server-env.ts embedServerDeployment) */
  serverDeployment?: boolean;
  verbose: boolean;
  /** Device builds for a connected phone (registers it with the team); generic iOS otherwise. */
  deviceUdid?: string;
  /** a preview build: adopts unsigned deployments too (as a debug build does); store builds never do (ota-signing.ts) */
  unsignedUpdates?: boolean;
}

/**
 * next build → buildBundle into `.next-native/ios/bundle-release`, the one release bundle every
 * build (and the dev shell) embeds.
 */
export async function bundleIOS(p: Project, o: Pick<BuildOptions, 'skipNextBuild' | 'serverDeployment' | 'verbose' | 'unsignedUpdates'> & { store?: boolean }, tl: Timeline) {
  requireNextApp(p.dir, 'build', { installed: true });
  const compiler = await tl.step('load compiler', loadCompiler);
  // (before next build: the deployment it publishes is signed with the new key)
  const keyNote = o.unsignedUpdates ? null : await ensureSigningKey(p);
  if (keyNote) log.info(keyNote);
  if (!o.skipNextBuild) await tl.stage('next build', () => nextBuild(p, o.verbose));
  const bundleDir = iosPaths(p).bundle;
  const bundle = await tl.stage(
    'bundle',
    () => compiler.buildBundle({ projectDir: p.dir, outDir: bundleDir, mode: 'release', serverUrl: p.config.serverUrl, unsignedUpdates: o.unsignedUpdates }),
    (r) => `${Object.keys(r.manifest.routes).length} routes, islands ${r.manifest.islands ? 'yes' : 'none'}`,
  );
  for (const w of bundle.warnings) log.warn(w);
  if (o.serverDeployment) await tl.stage("the server's deployment", () => embedServerDeployment({ projectDir: p.dir, dir: bundleDir, serverUrl: p.config.serverUrl,
    initialRoute: p.config.initialRoute, platform: 'ios', manifest: bundle.manifest as never }), (r) => `${r.key}: ${r.files} files, ${r.pages} pages (${Math.round(r.bytes / 1024)} KB)`);
  // this build's deployment, deployed, would not reach the store app (a store build replaces it: recorded after)
  const skew = o.store ? null : storeSkewWarning(p.dir, (bundle.manifest as { next?: string | null }).next ?? null, 'ios');
  if (skew) log.warn(skew);
  // the NEXT_PUBLIC_* values embedded against the server's deployment (best effort, a few seconds at most)
  const envWarning = await serverEnvWarning({ projectDir: p.dir, serverUrl: p.config.serverUrl, initialRoute: p.config.initialRoute, platform: 'ios',
    embedded: (bundle.manifest as { publicEnv?: Record<string, string> }).publicEnv, deployment: (bundle.manifest as { deployment?: string }).deployment });
  if (envWarning) log.warn(envWarning);
  if (bundle.baked) log.info(compiler.bakeSummary(bundle.baked));
  if (bundle.remoteFonts) log.info(bundle.remoteFonts);
  if (bundle.webApisLeftOut?.length && compiler.webApisNote) log.info(compiler.webApisNote(bundle.webApisLeftOut));
  const note = bundle.reactCompiler?.missing ? null : reactCompilerNote(bundle.reactCompiler, o.verbose);
  if (note) log.info(note);
  return { compiler, bundleDir };
}

/**
 * `build ios|android` (release, store builds included): the signing key (generated on the first one), then the production
 * server's deployment signed with it (ota-server.ts): an unsigned one stops here, before next build, with the fix, unless
 * `--allow-unsigned-server`. Debug builds, `run`, `preview` and `bench` adopt what their server serves or are not shipped.
 */
export async function checkReleaseServer(p: Project, platform: 'ios' | 'android', allowUnsigned: boolean): Promise<void> {
  if (!p.config.serverUrl) return log.info('No serverUrl configured. This build uses embedded pages and skips OTA updates.');
  const note = await ensureSigningKey(p);
  if (note) log.info(note);
  const { readConfig } = await import('../../compiler/config.ts');
  const r = await releaseServerCheck({ projectDir: p.dir, serverUrl: p.config.serverUrl, initialRoute: p.config.initialRoute, platform,
    publicKeys: readConfig(p.dir).updates.publicKeys ?? [], allow: allowUnsigned });
  if (r) log[r.level](r.text);
}

/** bundleIOS → native registration → build-direct.sh / xcodebuild. */
export async function buildIOS(p: Project, o: BuildOptions, tl: Timeline): Promise<ShellBuild> {
  await requireXcode();
  const { compiler, bundleDir } = await bundleIOS(p, { ...o, unsignedUpdates: o.unsignedUpdates || o.config === 'debug' }, tl);
  if (o.config === 'release') setNativeUse(p, compiler, bundleDir);
  const extraSwift = await tl.step('native registration', () => generateRegistration(p, compiler), (f) => `${f.length} extra Swift files`);
  const tool = o.platform === 'sim' ? 'build-direct.sh' : 'xcodebuild';
  return tl.step(`native build (${tool})`, () => buildShell(p, { ...o, bundleDir, extraSwift, hashBundle: true }), shellNote);
}

/**
 * `build ios --archive`: the release bundle → `xcodebuild archive` (Release, generic iOS; development-signed)
 * → `xcodebuild -exportArchive` (App Store Connect, automatic signing) → `.ipa`. Nothing is uploaded. `--no-export`
 * stops at the archive.
 */
export async function archiveIOS(p: Project, o: { skipNextBuild: boolean; serverDeployment?: boolean; verbose: boolean; export: boolean }, tl: Timeline) {
  requireStoreServer(p, 'ios'); // https only, no test hooks (store-server.ts)
  await requireXcode();
  const { compiler, bundleDir } = await bundleIOS(p, { ...o, store: true }, tl); // (the App Store build: signed deployments only)
  setNativeUse(p, compiler, bundleDir);
  const extraSwift = await tl.step('native registration', () => generateRegistration(p, compiler), (f) => `${f.length} extra Swift files`);
  const splash = appSplash(p);
  const hash = await nativeHash(p, { config: 'release', platform: 'device', extraSwift, splash, bundleDir });
  const archive = iosPaths(p).archive;
  await tl.step('archive (xcodebuild)', async () => buildWithXcode(p, { config: 'release', bundleDir, extraSwift, hash, verbose: o.verbose,
    splash: await iosSplash(p, splash, 'device', 'release'), archivePath: archive }), () => archive);
  const ipa = o.export ? await tl.stage('export (xcodebuild -exportArchive)', () => exportArchive(p, archive, o), (f) => f) : null;
  const recorded = recordStoreNext(p.dir, 'ios', bundleDir); // (what deploys are compared with: store-next.ts)
  if (recorded) log.info(recorded);
  return { archive, ipa };
}

export function shellNote(b: ShellBuild): string {
  if (b.cached) return `unchanged (${b.hash})`;
  const cached = Object.entries(b.result?.cached ?? {}).filter(([, hit]) => hit).map(([k]) => k);
  return `${b.hash}${b.result ? `, script ${ms(b.result.ms)}` : ''}${cached.length ? `, cache hit: ${cached.join(', ')}` : ''}`;
}

export function platformArg(positionals: string[]): void {
  if (positionals[0] !== 'ios') throw new UserError(`expected "ios" or "android" (got ${positionals[0] ?? 'nothing'})`);
}

/** `<command> android …` goes to the Android implementation (src/cli/android), which has its own options. */
export const isAndroid = (argv: string[]) => argv[0] === 'android';

export async function build(argv: string[]): Promise<void> {
  if (isAndroid(argv)) return (await import('../android/commands.ts')).buildAndroidCommand(argv.slice(1));
  const { values, positionals } = parseArgs({
    args: allowBare(allowBare(argv, '--sim'), '--device'),
    allowPositionals: true,
    options: {
      release: { type: 'boolean' },
      debug: { type: 'boolean' },
      // Values are optional: a simulator build fits every simulator; a named phone gets registered for signing.
      sim: { type: 'string' },
      device: { type: 'string' },
      'skip-next-build': { type: 'boolean' },
      'server-deployment': { type: 'boolean' },
      'bundle-only': { type: 'boolean' },
      archive: { type: 'boolean' },
      'no-export': { type: 'boolean' },
      'allow-unsigned-server': { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  });
  platformArg(positionals);
  const p = loadProject();
  await applyDistDir(p.dir, 'release'); // next.config distDir: where next build writes (the bundle reads it)
  if (!values.debug) await checkReleaseServer(p, 'ios', !!values['allow-unsigned-server']); // (an http serverUrl: not checked)
  const tl = new Timeline({ progress: !values.debug });
  if (values['bundle-only']) {
    const { bundleDir } = await bundleIOS(p, { skipNextBuild: !!values['skip-next-build'], serverDeployment: !!values['server-deployment'], verbose: !!values.verbose }, tl);
    console.log(tl.format('next-native build ios --bundle-only'));
    return log.info(bundleDir);
  }
  if (values.archive) {
    if (values.debug || values.sim !== undefined || values.device !== undefined) throw new UserError('--archive builds the App Store release for every iPhone: drop --debug / --sim / --device');
    const r = await archiveIOS(p, { skipNextBuild: !!values['skip-next-build'], serverDeployment: !!values['server-deployment'], verbose: !!values.verbose, export: !values['no-export'] }, tl);
    console.log(tl.format('next-native build ios --archive'));
    log.info(r.ipa ? `${r.ipa}\n  Upload it with Transporter or Xcode ▸ Organizer (docs/guides/store-release.md); the CLI never uploads.` : r.archive);
    return;
  }
  const onDevice = values.device !== undefined;
  const app = await buildIOS(p, {
    config: values.debug ? 'debug' : 'release',
    platform: onDevice ? 'device' : 'sim',
    skipNextBuild: !!values['skip-next-build'], serverDeployment: !!values['server-deployment'],
    verbose: !!values.verbose,
    deviceUdid: values.device ? (await resolveDevice(values.device)).udid : undefined,
  }, tl);
  console.log(tl.format('next-native build ios'));
  log.info(app.app);
}
