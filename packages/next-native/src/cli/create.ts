// `next-native create <dir>`: the official create-next-app writes the app, then it is set up as `init` sets up any
// Next.js app. Nothing here copies what the Next team maintains: only the Next minor is ours (the newest supported).
import fs from 'node:fs';
import path from 'node:path';
import { pkgDir } from './project.ts';
import { run } from './util/exec.ts';
import { log, style, UserError } from './util/log.ts';
import { NEXT_INSTALL } from '../compiler/next-version.ts';
import { PACKAGE } from '../compiler/package-name.ts';

const USAGE = 'usage: next-native create <dir> [--no-install] [create-next-app options]';

/**
 * The `@next-native/core` dependency of the new app: the tarball `npx -p <file>.tgz next-native create` ran from, this
 * checkout (`file:`, as `link` declares it), else the registry's release: under the name it was installed from, so the
 * private preview (@next-native/core-preview, run as `npx -p @next-native/core@npm:@next-native/core-preview@…`) gives
 * the alias `npm:@next-native/core-preview@^…` (@next-native/core itself is not on the registry before the launch).
 */
export function nextNativeSpec(appDir: string, env: NodeJS.ProcessEnv = process.env, pkg = pkgDir): string {
  const tarball = env.npm_config_package && path.resolve(env.npm_config_package);
  if (tarball && /\.t(ar\.)?gz$/.test(tarball) && fs.existsSync(tarball)) return `file:${tarball}`;
  if (!fs.realpathSync(pkg).split(path.sep).includes('node_modules')) return `file:${path.relative(appDir, fs.realpathSync(pkg))}`;
  const { name, version } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')) as { name?: string; version: string };
  return name && name !== '@next-native/core' ? `npm:${name}@^${version}` : `^${version}`;
}

/** The app's display name and id from its folder: `my-app` → "My App", `com.example.myapp`. */
export function appIdentity(dir: string): { name: string; id: string } {
  const base = path.basename(path.resolve(dir));
  const name = base.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'My App';
  const slug = base.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '') || 'app';
  return { name, id: `com.example.${slug}` };
}

/** create-next-app's arguments: its recommended defaults with the App Router; the developer's own options come last. */
export function createNextAppArgs(dir: string, pm: string, options: string[]): string[] {
  return ['--yes', `create-next-app@${NEXT_INSTALL}`, dir, '--yes', '--app', `--use-${pm}`, ...options, '--skip-install'];
}

/** Adds next-native to the new app's dependencies (one install then brings everything) and its name and ids. */
export function addNextNative(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  const appDir = path.resolve(dir);
  const file = path.join(appDir, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { dependencies?: Record<string, string> };
  manifest.dependencies = { [PACKAGE]: nextNativeSpec(appDir, env), ...manifest.dependencies };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const { name, id } = appIdentity(appDir);
  fs.writeFileSync(path.join(appDir, 'next-native.config.json'), `${JSON.stringify({ name, ios: { bundleId: id }, android: { applicationId: id } }, null, 2)}\n`);
}

/** The package manager create was started with (`pnpm dlx`, `yarn dlx`, `bunx`), else npm. */
function packageManager(env: NodeJS.ProcessEnv): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  const agent = env.npm_config_user_agent ?? '';
  return agent.startsWith('pnpm') ? 'pnpm' : agent.startsWith('yarn') ? 'yarn' : agent.startsWith('bun') ? 'bun' : 'npm';
}

export async function create(argv: string[]): Promise<void> {
  const [dir, ...rest] = argv;
  if (!dir || dir.startsWith('-')) throw new UserError(USAGE);
  const appDir = path.resolve(dir);
  // create-next-app can exit successfully without creating anything (for example, --version).
  if (fs.existsSync(appDir) && (!fs.statSync(appDir).isDirectory() ||
      fs.readdirSync(appDir).some((f) => f !== '.git' && f !== '.DS_Store'))) {
    throw new UserError(`${dir} is not empty: use a new directory or run npx next-native init in an existing Next.js app`);
  }
  // The global --app <workspace> parser consumes the following option. Never silently lose --no-install.
  if (process.env.NN_APP?.startsWith('-')) throw new UserError('create already uses the App Router. Omit --app and run again.');
  const skip = rest.includes('--no-install') || rest.includes('--skip-install');
  const managers = rest.filter((a) => /^--use-(npm|pnpm|yarn|bun)$/.test(a));
  if (managers.length > 1) throw new UserError('Choose one package manager.');
  const pm = managers[0]?.slice(6) ?? packageManager(process.env);
  const options = rest.filter((a) => a !== '--no-install' && a !== '--skip-install' && !managers.includes(a));
  // npx's own variables (npm_config_package: the tarball) are not the children's config
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_(config_package|lifecycle_|command$)/.test(k)));
  log.step(`create-next-app@${NEXT_INSTALL} ${dir}`);
  // its closing advice (cd, npm run dev) comes before our own steps: shown only when it fails (CommandError's tail)
  await run('npx', createNextAppArgs(dir, pm, options), { env }).catch((e: Error) => {
    throw fs.existsSync(path.resolve(dir)) ? e : new UserError(`${e.message}\n\nNo app was created: check your connection, then run this again.`);
  });
  if (!fs.existsSync(path.join(appDir, 'package.json'))) throw new UserError('create-next-app did not create an app.');
  addNextNative(dir);
  // Yarn Berry defaults to Plug'n'Play. The native tools and the app-local init below need files on disk.
  if (pm === 'yarn') fs.writeFileSync(path.join(appDir, '.yarnrc.yml'), 'nodeLinker: node-modules\n', { flag: 'wx' });
  if (skip) {
    log.info(style.dim(`then: cd ${dir} && ${pm} install && npx next-native init`));
    return;
  }
  log.step(`${pm} install`);
  await run(pm, ['install', ...(pm === 'npm' ? ['--no-audit', '--no-fund'] : [])], { cwd: appDir, env, onLine: (l) => log.child(`[${pm}]`, l) });
  // the app's own copy, not npx's: init links the skill and the config to the package it runs from
  const cli = path.join(appDir, 'node_modules', PACKAGE, 'bin/next-native.mjs');
  await run(process.execPath, [cli, 'init'], { cwd: appDir, env, onLine: (l) => { console.log(l); } });
  log.info(style.green(`created ${path.basename(appDir)}`) + style.dim(` · first: cd ${dir} · the website: ${pm} run dev`));
}
