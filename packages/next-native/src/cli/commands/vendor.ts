// `next-native vendor`: keeps next-native inside the app (vendor/next-native, committed) instead of the registry.
// The copy is exactly the installed package (what `npm pack` put in the tarball; a linked checkout is packed first),
// VENDORED.json records its version, source and the sha256 of every file, and package.json depends on
// "file:./vendor/next-native". next-native's own dependencies still come from the registry, pinned by the lockfile.
// No --with-deps: rolldown and lightningcss ship one native binary package per platform (15 + 11, 8-16 MB each), so
// a vendored dependency tree either pins this Mac's platform (CI and Vercel then fail) or commits ~330 MB.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { pkgDir } from '../project.ts';
import { run } from '../util/exec.ts';
import { log, style, UserError } from '../util/log.ts';
import { declaredPackage, importName, installedPackage, PACKAGE } from '../../compiler/package-name.ts';

export const MANIFEST = 'VENDORED.json';
const DEFAULT_DIR = 'vendor/next-native';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'yarn-berry' | 'bun';
export interface Vendored { version: string; source: string; tarballSha256?: string; vendored: string; files: Record<string, string> }
export interface Diff { added: string[]; removed: string[]; changed: string[] }

/** The app's package manager: package.json `packageManager` (the app's or a folder above), else the nearest lockfile. */
export function detectPackageManager(appDir: string): PackageManager {
  const berry = (dir: string) => fs.existsSync(path.join(dir, '.yarnrc.yml'));
  for (let dir = path.resolve(appDir); ; dir = path.dirname(dir)) {
    const declared = /^(npm|pnpm|yarn|bun)@(\d+)/.exec(readJson(path.join(dir, 'package.json'))?.packageManager ?? '');
    if (declared) return declared[1] === 'yarn' && Number(declared[2]) >= 2 ? 'yarn-berry' : declared[1] as PackageManager;
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml')) || fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return berry(dir) ? 'yarn-berry' : 'yarn';
    if (fs.existsSync(path.join(dir, 'bun.lock')) || fs.existsSync(path.join(dir, 'bun.lockb'))) return 'bun';
    if (fs.existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
    if (path.dirname(dir) === dir) return 'npm';
  }
}

/** The install that makes node_modules/@next-native/core the vendored copy. npm and bun link / re-copy it on every install;
 *  pnpm and yarn 1 keep a copy of a file: folder they installed before (new files missing), so an update forces it. */
export function installCommand(pm: PackageManager, o: { update?: boolean; offline?: boolean } = {}): string[] {
  const offline = o.offline ? ['--offline'] : [];
  switch (pm) {
    case 'npm': return ['npm', 'install', '--no-audit', '--no-fund', ...offline];
    case 'pnpm': return ['pnpm', 'install', ...(o.update ? ['--force'] : []), ...offline];
    case 'yarn': return ['yarn', 'install', ...(o.update ? ['--check-files'] : []), ...offline];
    case 'yarn-berry': return ['yarn', 'install'];
    case 'bun': return ['bun', 'install'];
  }
}

/** Every file of a package folder (relative, sorted), node_modules and the manifest left out. */
export function packageFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && !/(^|\/)node_modules\//.test(`${path.relative(dir, e.parentPath)}/`))
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((f) => f !== MANIFEST).sort();
}

const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const hashFiles = (dir: string): Record<string, string> => Object.fromEntries(packageFiles(dir).map((f) => [f, sha256(path.join(dir, f))]));

export function diffFiles(before: Record<string, string>, after: Record<string, string>): Diff {
  return {
    added: Object.keys(after).filter((f) => !(f in before)),
    removed: Object.keys(before).filter((f) => !(f in after)),
    changed: Object.keys(after).filter((f) => f in before && before[f] !== after[f]),
  };
}
const same = (d: Diff) => !d.added.length && !d.removed.length && !d.changed.length;

/** The vendored folder the app's package.json depends on (`file:` a folder holding VENDORED.json), else null. */
export function vendoredDir(appDir: string): string | null {
  const spec = declaredPackage(readJson(path.join(appDir, 'package.json')))?.spec;
  const local = spec && /^(?:file|link):(.+)$/.exec(spec)?.[1];
  const dir = local && !/\.(tgz|tar\.gz)$/.test(local) ? path.resolve(appDir, local) : null;
  return dir && fs.existsSync(path.join(dir, MANIFEST)) ? dir : null;
}

/** The vendored copy against its VENDORED.json: files added, removed or changed since it was written. */
export function verify(dir: string, against = readManifest(dir)): Diff {
  return diffFiles(against.files, hashFiles(dir));
}

export function readManifest(dir: string): Vendored {
  const m = readJson(path.join(dir, MANIFEST)) as Vendored | undefined;
  if (!m?.files) throw new UserError(`${path.join(dir, MANIFEST)} is missing or unreadable`);
  return m;
}

export function describeDiff(d: Diff, max = 12): string[] {
  const lines = [`${d.changed.length} changed, ${d.added.length} added, ${d.removed.length} removed`];
  const all = [...d.changed.map((f) => `~ ${f}`), ...d.added.map((f) => `+ ${f}`), ...d.removed.map((f) => `- ${f}`)];
  return [...lines, ...all.slice(0, max).map((l) => `  ${l}`), ...(all.length > max ? [`  … ${all.length - max} more`] : [])];
}

/** Writes the package folder `src` to `dest` (replacing it) and its VENDORED.json. */
export function writeCopy(src: string, dest: string, meta: Omit<Vendored, 'files' | 'vendored'>): Vendored {
  fs.rmSync(dest, { recursive: true, force: true });
  for (const f of packageFiles(src)) {
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(dest, f));
    fs.chmodSync(path.join(dest, f), fs.statSync(path.join(src, f)).mode & 0o777);
  }
  const manifest: Vendored = { ...meta, vendored: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), files: hashFiles(dest) };
  fs.writeFileSync(path.join(dest, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Points the app's next-native dependency (dependencies or devDependencies) at the folder, keeping the file's indent. */
export function rewriteDependency(appDir: string, spec: string): string | undefined {
  const file = path.join(appDir, 'package.json');
  const text = fs.readFileSync(file, 'utf8');
  const pkg = JSON.parse(text);
  const dep = declaredPackage(pkg) ?? { field: 'dependencies', name: PACKAGE, spec: undefined };
  pkg[dep.field] = { ...pkg[dep.field], [dep.name]: spec };
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2)}\n`);
  return dep.spec;
}

/** Adds the folder to tsconfig.json's `exclude`: create-next-app's `include` ("**\/*.ts") would make `next build`
 *  type-check next-native's own sources (TS5097 on its `.ts` imports). Returns false when it cannot edit the file. */
export function excludeFromTsconfig(appDir: string, folder: string): boolean {
  const file = path.join(appDir, 'tsconfig.json');
  if (!fs.existsSync(file)) return true;
  const text = fs.readFileSync(file, 'utf8');
  let config: { exclude?: string[] };
  try {
    config = JSON.parse(text);
  } catch {
    return false; // comments (JSONC): the user adds it
  }
  const exclude = config.exclude ?? ['node_modules'];
  if (exclude.includes(folder)) return true;
  fs.writeFileSync(file, `${JSON.stringify({ ...config, exclude: [...exclude, folder] }, null, /^\{\n(\s+)/.exec(text)?.[1] ?? 2)}\n`);
  return true;
}

/** The app's CSS files that import Tailwind v4 (`@import "tailwindcss"`) without `@source not "<the copy>"`. Tailwind
 *  scans the app folder minus node_modules and gitignored files, so it would scan the committed copy (the starter's CSS:
 *  14 KB → 48 KB). It cannot be said in next-native's own tailwind.css: pnpm, yarn 1 and bun install a copy of the
 *  folder in node_modules, and a path there is relative to that copy. */
export function tailwindUnexcluded(appDir: string, folder: string): { file: string; line: string }[] {
  const out: { file: string; line: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.') && p !== folder) walk(p);
      } else if (e.name.endsWith('.css')) {
        const text = fs.readFileSync(p, 'utf8');
        const line = `@source not "${rel(path.dirname(p), folder)}";`;
        if (/^\s*@import\s+(["'])tailwindcss\1/m.test(text) && !text.includes(line)) out.push({ file: p, line });
      }
    }
  };
  walk(path.resolve(appDir));
  return out;
}

/** Adds `@source not "<the copy>";` after the last `@import` of each CSS file that imports Tailwind. */
export function excludeFromTailwind(appDir: string, folder: string): string[] {
  return tailwindUnexcluded(appDir, folder).map(({ file, line }) => {
    const text = fs.readFileSync(file, 'utf8');
    const at = [...text.matchAll(/^\s*@import\b[^\n]*$/gm)].at(-1)!;
    const end = at.index + at[0].length;
    fs.writeFileSync(file, `${text.slice(0, end)}\n${line} /* next-native vendor: Tailwind skips the copy */${text.slice(end)}`);
    return rel(appDir, file);
  });
}

/** A package to vendor, as a folder: a tarball or registry version is unpacked, a checkout packed (as npm would). */
async function fetchPackage(from: string | undefined, appDir: string, tmp: string): Promise<{ dir: string; source: string; tarballSha256?: string }> {
  const unpack = async (tgz: string, source: string) => {
    await exec([process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', '-xzf', tgz, '-C', tmp], tmp);
    return { dir: path.join(tmp, 'package'), source, tarballSha256: sha256(tgz) };
  };
  const pack = async (target: string, cwd: string) => {
    const out = await exec(['npm', 'pack', target, '--pack-destination', tmp, '--json'], cwd);
    // (prepack's own output may come first)
    return path.join(tmp, (JSON.parse(out.slice(out.lastIndexOf('\n[') + 1)) as { filename: string }[])[0].filename);
  };
  if (from && /\.(tgz|tar\.gz)$/.test(from)) {
    const tgz = path.resolve(from);
    if (!fs.existsSync(tgz)) throw new UserError(`${from}: no such file`);
    return unpack(tgz, path.basename(tgz));
  }
  if (from) return unpack(await pack(`${PACKAGE}@${from}`, tmp), `${PACKAGE}@${from} (npm registry)`);
  const installed = realpath(installedPackage(appDir)?.dir ?? pkgDir)!;
  const spec = declaredPackage(readJson(path.join(appDir, 'package.json')))?.spec ?? 'not in package.json';
  // a checkout (its tests are left out of every tarball: .npmignore): pack it, prepack's stamp and docs included
  if (fs.existsSync(path.join(installed, 'src/cli/test'))) return unpack(await pack('.', installed), `npm pack of the checkout ${installed}`);
  const tgz = /\.(tgz|tar\.gz)$/.test(spec) ? path.resolve(appDir, spec.replace(/^file:/, '')) : null;
  return { dir: installed, source: `node_modules/${importName(appDir)} (package.json: "${spec}")`, ...(tgz && fs.existsSync(tgz) ? { tarballSha256: sha256(tgz) } : {}) };
}

async function exec(cmd: string[], cwd: string, o: { echo?: boolean } = {}): Promise<string> {
  const r = await run(cmd[0], cmd.slice(1), { cwd, allowFail: true, onLine: o.echo ? (l) => log.info(style.dim(`  ${l}`)) : undefined })
    .catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
  if (r.code !== 0) throw new UserError(`${cmd.join(' ')} failed (${r.code < 0 ? 'not found' : `exit ${r.code}`})\n${(r.stderr || r.stdout).trim().split('\n').slice(-8).join('\n')}`);
  return r.stdout;
}

export interface VendorOptions { dir?: string; install?: boolean; offline?: boolean; from?: string; yes?: boolean; confirm?: (q: string) => Promise<boolean> }

/** `vendor`: copies the installed package into the app and depends on it there. Returns the vendored folder. */
export async function vendorPackage(appDir: string, o: VendorOptions = {}): Promise<string> {
  const existing = vendoredDir(appDir);
  if (existing) throw new UserError(`next-native is already vendored in ${rel(appDir, existing)}: next-native vendor --verify checks it, --update [version|tgz] replaces it`);
  const dest = path.resolve(appDir, o.dir ?? DEFAULT_DIR);
  if (!path.relative(appDir, dest) || path.relative(appDir, dest).startsWith('..')) throw new UserError(`--dir must be a folder inside the app (${o.dir})`);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new UserError(`${rel(appDir, dest)} exists and is not empty`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vendor-'));
  try {
    const pkg = await fetchPackage(o.from, appDir, tmp);
    const meta = writeCopy(pkg.dir, dest, { version: readJson(path.join(pkg.dir, 'package.json'))?.version, source: pkg.source, ...(pkg.tarballSha256 ? { tarballSha256: pkg.tarballSha256 } : {}) });
    const spec = `file:./${rel(appDir, dest)}`;
    const before = rewriteDependency(appDir, spec);
    log.step(`copied next-native ${meta.version} (${Object.keys(meta.files).length} files) to ${rel(appDir, dest)}, ${MANIFEST} written; package.json: "${importName(appDir)}": "${spec}"${before ? ` (was "${before}")` : ''}`);
    if (!excludeFromTsconfig(appDir, rel(appDir, dest))) log.warn(`add "${rel(appDir, dest)}" to tsconfig.json's "exclude" (next build type-checks it otherwise)`);
    for (const css of excludeFromTailwind(appDir, dest)) log.step(`${css}: @source not "…/${rel(appDir, dest)}" (Tailwind skips the copy)`);
    await reinstall(appDir, o, false);
    printCommit(appDir, dest);
    return dest;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** `vendor --update [version|tgz]`: shows what changes, then replaces the copy and re-installs. False when declined. */
export async function updateVendored(appDir: string, o: VendorOptions = {}): Promise<boolean> {
  const dest = vendoredDir(appDir);
  if (!dest) throw new UserError('next-native is not vendored in this app (npx next-native vendor copies it in)');
  const current = readManifest(dest);
  const edits = verify(dest, current);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vendor-'));
  try {
    const pkg = await fetchPackage(o.from ?? 'latest', appDir, tmp);
    const version = readJson(path.join(pkg.dir, 'package.json'))?.version;
    const diff = diffFiles(current.files, hashFiles(pkg.dir));
    log.info(`next-native ${current.version} → ${version} (${pkg.source}${pkg.tarballSha256 ? `, sha256 ${pkg.tarballSha256}` : ''}):`);
    for (const l of describeDiff(diff)) log.info(l);
    if (!same(edits)) log.warn(`the copy has local changes that this replaces (${describeDiff(edits)[0]}): next-native vendor --verify lists them`);
    if (same(diff) && same(edits)) {
      log.step('the vendored copy is already this package: nothing to do');
      return false;
    }
    const ok = o.yes || (await (o.confirm ?? ask)(`replace ${rel(appDir, dest)}?`));
    if (!ok) return false;
    writeCopy(pkg.dir, dest, { version, source: pkg.source, ...(pkg.tarballSha256 ? { tarballSha256: pkg.tarballSha256 } : {}) });
    await reinstall(appDir, o, true);
    printCommit(appDir, dest);
    return true;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function reinstall(appDir: string, o: VendorOptions, update: boolean): Promise<void> {
  const cmd = installCommand(detectPackageManager(appDir), { update, offline: o.offline });
  if (o.install === false) return log.info(`then install: ${cmd.join(' ')}`);
  log.step(cmd.join(' '));
  await exec(cmd, appDir, { echo: !o.offline });
}

function printCommit(appDir: string, dest: string): void {
  const lock = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].find((f) => fs.existsSync(path.join(appDir, f)));
  log.info(`Commit the copy with the dependency change:\n  git add package.json ${lock ? `${lock} ` : ''}${rel(appDir, dest)}\n` +
    `  (a workspace: also the root lockfile). next-native's own dependencies stay on the registry, pinned by the lockfile.`);
}

async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new UserError(`${question} needs an answer: run it in a terminal or add --yes`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

export async function vendor(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    dir: { type: 'string' }, verify: { type: 'boolean' }, update: { type: 'boolean' }, yes: { type: 'boolean' },
    'no-install': { type: 'boolean' }, verbose: { type: 'boolean' },
  } });
  const appDir = (await import('../project.ts')).loadProject().dir;
  if (values.verify) {
    const dir = vendoredDir(appDir);
    if (!dir) throw new UserError('next-native is not vendored in this app (its package.json does not depend on a folder with VENDORED.json)');
    const m = readManifest(dir);
    const d = verify(dir, m);
    if (!same(d)) throw new UserError([`${rel(appDir, dir)} differs from its ${MANIFEST} (next-native ${m.version}):`, ...describeDiff(d, 50),
      `review: git diff -- ${rel(appDir, dir)}; undo: git checkout -- ${rel(appDir, dir)}; replace deliberately: next-native vendor --update <version|tgz>`].join('\n'));
    log.step(`${rel(appDir, dir)}: next-native ${m.version}, ${Object.keys(m.files).length} files match ${MANIFEST}${m.tarballSha256 ? ` (from tarball sha256 ${m.tarballSha256})` : ''}`);
    return;
  }
  const o = { dir: values.dir, install: !values['no-install'], from: positionals[0], yes: values.yes };
  if (values.update) await updateVendored(appDir, o);
  else if (positionals.length) throw new UserError('next-native vendor copies the installed package; a version or tarball goes with --update');
  else await vendorPackage(appDir, o);
}

const rel = (from: string, to: string) => path.relative(from, to).split(path.sep).join('/');
const realpath = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
function readJson(file: string): Record<string, any> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
