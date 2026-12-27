// `next-native create <dir>`: the official create-next-app writes the app, then it is set up as `init` sets up any
// Next.js app. Only the default TypeScript + Tailwind starter gets our first two screens.
import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pkgDir } from './project.ts';
import { run } from './util/exec.ts';
import { withTempFile } from './util/temp.ts';
import { log, style, UserError } from './util/log.ts';
import { NEXT_INSTALL } from '../compiler/next-version.ts';
import { PACKAGE } from '../compiler/package-name.ts';
import { hello, home, pickPhoto } from './starter.ts';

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

// SHA-256 of test/create-next-app/page.tsx.txt with LF endings. A Git hook can edit even a fresh scaffold.
const DEFAULT_PAGE = '5a51fdb3f4c514f83e3415b8568d481455656afec2167d61167181c6483c62ff';

/** Saved preferences can change the template even with --yes. Only replace the unmodified app-tw page. */
export function installStarter(dir: string, options: string[]): void {
  if (options.some((arg) => /^(?:--(?:empty|js|javascript|no-tailwind|api|example)(?:=|$)|-e)/.test(arg))) return;
  const app = path.join(dir, fs.existsSync(path.join(dir, 'app')) ? 'app' : 'src/app');
  const page = path.join(app, 'page.tsx');
  const route = path.join(app, 'hello');
  const picker = path.join(app, 'pick-photo.tsx');
  const staged = path.join(route, 'home.tmp');
  const undo: (() => void)[] = [];
  try {
    const files = fs.readdirSync(app, { withFileTypes: true });
    const expected = ['favicon.ico', 'globals.css', 'layout.tsx', 'page.tsx'];
    if (files.length !== expected.length || files.some((f) => !f.isFile() || !expected.includes(f.name))) return;
    const source = fs.readFileSync(page, 'utf8').replaceAll('\r\n', '\n');
    if (hash('sha256', source) !== DEFAULT_PAGE ||
        !fs.readFileSync(path.join(app, 'globals.css'), 'utf8').includes('@import "tailwindcss"') ||
        !['next.svg', 'vercel.svg'].every((name) => fs.readFileSync(path.join(dir, 'public', name), 'utf8').includes('<svg'))) return;

    // Keep Next's page in place until the last rename. Track only files we opened exclusively, even on a short write.
    fs.mkdirSync(route);
    undo.push(() => fs.rmdirSync(route));
    for (const [file, text] of [[path.join(route, 'page.tsx'), hello], [picker, pickPhoto], [staged, home]]) {
      const fd = fs.openSync(file, 'wx');
      undo.push(() => fs.unlinkSync(file));
      try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
    }
    fs.renameSync(staged, page);
  } catch {
    for (const remove of undo.reverse()) {
      try { remove(); } catch { /* best effort */ }
    }
  }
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

// Even npx-cli.js runs the downloaded bin through a shell on Windows. Install just the
// scaffolder privately, then give its JS entry the directory and options as literal argv.
async function scaffold(args: string[], pm: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  if (platform !== 'win32') return run('npx', args, { env });
  return withTempFile('package.json', async (file) => {
    const cwd = path.dirname(file);
    fs.writeFileSync(file, JSON.stringify({ private: true, dependencies: { 'create-next-app': NEXT_INSTALL } }));
    const yarn = pm === 'yarn';
    const installEnv = yarn ? { ...env, YARN_NODE_LINKER: 'node-modules', YARN_ENABLE_SCRIPTS: 'false' } : env;
    await run(pm, yarn ? ['install'] : ['install', '--ignore-scripts'], { cwd, env: installEnv }, platform);
    const cli = path.join(cwd, 'node_modules/create-next-app/dist/index.js');
    return run(process.execPath, [cli, ...args.slice(2)], { env }); // omit npx's --yes and package spec
  });
}

export async function create(argv: string[], platform = process.platform, source = process.env): Promise<void> {
  const [dir, ...rest] = argv;
  if (!dir || dir.startsWith('-')) throw new UserError(USAGE);
  const appDir = path.resolve(dir);
  // create-next-app can exit successfully without creating anything (for example, --version).
  if (fs.existsSync(appDir) && (!fs.statSync(appDir).isDirectory() ||
      fs.readdirSync(appDir).some((f) => f !== '.git' && f !== '.DS_Store'))) {
    throw new UserError(`${dir} is not empty: use a new directory or run npx next-native init in an existing Next.js app`);
  }
  // The global --app <workspace> parser consumes the following option. Never silently lose --no-install.
  if (source.NN_APP?.startsWith('-')) throw new UserError('create already uses the App Router. Omit --app and run again.');
  const skip = rest.includes('--no-install') || rest.includes('--skip-install');
  const managers = rest.filter((a) => /^--use-(npm|pnpm|yarn|bun)$/.test(a));
  if (managers.length > 1) throw new UserError('Choose one package manager.');
  const pm = managers[0]?.slice(6) ?? packageManager(source);
  const options = rest.filter((a) => a !== '--no-install' && a !== '--skip-install' && !managers.includes(a));
  // npx's own variables (npm_config_package: the tarball) are not the children's config
  const env = Object.fromEntries(Object.entries(source).filter(([k]) => !/^npm_(config_package|lifecycle_|command$)/.test(k)));
  // Yarn Berry in CI refuses to create the first lockfile, including the scaffolder's.
  if (platform === 'win32' && pm === 'yarn') env.YARN_ENABLE_IMMUTABLE_INSTALLS ??= 'false';
  log.step(`create-next-app@${NEXT_INSTALL} ${dir}`);
  // its closing advice (cd, npm run dev) comes before our own steps: shown only when it fails (CommandError's tail)
  await scaffold(createNextAppArgs(dir, pm, options), pm, env, platform).catch((e: Error) => {
    throw fs.existsSync(path.resolve(dir)) ? e : new UserError(`${e.message}\n\nNo app was created.`);
  });
  if (!fs.existsSync(path.join(appDir, 'package.json'))) throw new UserError('create-next-app did not create an app.');
  addNextNative(dir, source);
  installStarter(appDir, options);
  // Yarn Berry defaults to Plug'n'Play. The native tools and the app-local init below need files on disk.
  if (pm === 'yarn') fs.writeFileSync(path.join(appDir, '.yarnrc.yml'), 'nodeLinker: node-modules\n', { flag: 'wx' });
  const enter = platform === 'win32' ? 'open the new app folder' : `cd ${dir}`;
  if (skip) {
    log.info(style.dim(`then: ${enter}${platform === 'win32' ? ', then run' : ' &&'} ${pm} install && npx next-native init`));
    return;
  }
  log.step(`${pm} install`);
  await run(pm, ['install', ...(pm === 'npm' ? ['--no-audit', '--no-fund'] : [])], { cwd: appDir, env, onLine: (l) => log.child(`[${pm}]`, l) }, platform);
  // the app's own copy, not npx's: init links the skill and the config to the package it runs from
  const cli = path.join(appDir, 'node_modules', PACKAGE, 'bin/next-native.mjs');
  await run(process.execPath, [cli, 'init'], { cwd: appDir, env, onLine: (l) => { console.log(l); } });
  log.info(style.green(`created ${path.basename(appDir)}`) + style.dim(` · first: ${enter} · the website: ${pm} run dev`));
}
