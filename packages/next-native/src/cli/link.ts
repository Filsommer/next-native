// An app outside the next-native checkout (a fresh create-next-app) uses the framework through a declared local
// dependency, `"@next-native/core": "file:<path>"`: npm (install-links false, its default) installs it as a symlink and keeps
// it through bare installs, `npm install <pkg>` (`npx shadcn init`) and uninstalls, and writes nothing into the
// framework's folder. Turbopack follows that symlink only into an additional root, which `withNextNative` adds
// (src/next.cjs). `next-native link` sets up both; `doctor` checks them; `dev` puts a missing symlink back.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pkgDir } from './project.ts';
import { run } from './util/exec.ts';
import { guide } from './util/guide.ts';
import { log, style, UserError } from './util/log.ts';
import { addUtilitiesImport, utilitiesImport } from './tailwind.ts';
import { ALIAS, declaredPackage, importName, installedPackage, PACKAGE } from '../compiler/package-name.ts';
import { NEXT_INSTALL, NEXT_MINORS, NEXT_NEWEST_MINOR, NEXT_RANGE, nextSupport } from '../compiler/next-version.ts';
import type { CheckFinding } from '../compiler/check.ts';

const inside = (dir: string, root: string) => !path.relative(root, dir).startsWith('..');
const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const NEXT_CONFIGS = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs'];

/** Turbopack's root as Next infers it: the nearest folder up with a lockfile, never the home folder. */
export function inferredRoot(appDir: string, home = os.homedir()): string {
  for (let dir = path.resolve(appDir); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (dir !== home && LOCKFILES.some((f) => fs.existsSync(path.join(dir, f)))) return dir;
  }
  return path.resolve(appDir);
}

export interface LinkStatus {
  /** next-native lies outside the app's Turbopack root (neither installed in it nor a workspace of the checkout) */
  needed: boolean;
  /** the app's package.json declares next-native as a local dependency on this checkout */
  declared: boolean;
  /** node_modules/@next-native/core (the name the app declares) is this checkout's package */
  linked: boolean;
  /** next.config lets Turbopack follow the link (withNextNative or its own turbopackAdditionalRoots) */
  configured: boolean;
  configFile: string | null;
}

export function linkStatus(appDir: string, pkg = pkgDir): LinkStatus {
  const pkgReal = real(pkg)!;
  const needed = !inside(pkgReal, real(inferredRoot(appDir)) ?? appDir);
  const manifest = readJson(path.join(appDir, 'package.json'));
  const spec = declaredPackage(manifest)?.spec;
  const local = spec?.match(/^(?:file|link):(.+)$/)?.[1];
  const declared = !!local && real(path.resolve(appDir, local)) === pkgReal;
  const linked = real(path.join(appDir, 'node_modules', importName(appDir))) === pkgReal;
  const configFile = NEXT_CONFIGS.map((f) => path.join(appDir, f)).find((f) => fs.existsSync(f)) ?? null;
  const configured = !!configFile && /withNextNative|turbopackAdditionalRoots/.test(fs.readFileSync(configFile, 'utf8'));
  return { needed, declared, linked, configured, configFile };
}

/** How to run this CLI from the app's folder when `npx next-native` may not resolve yet. */
export function cliCommand(appDir: string): string {
  return linkStatus(appDir).linked ? 'npx next-native' : `node ${path.relative(appDir, path.join(real(pkgDir)!, 'bin/next-native.mjs'))}`;
}

/** Problems with the app's link, each with its fix (empty when fine): doctor and dev print them. */
export function linkProblems(appDir: string, s = linkStatus(appDir)): string[] {
  if (!s.needed || (s.declared && s.linked && s.configured)) return [];
  const problems: string[] = [];
  if (!s.declared) problems.push('package.json does not declare next-native ("file:" dependency on this checkout)');
  else if (!s.linked) problems.push(`node_modules/${importName(appDir)} is missing or points elsewhere`);
  if (!s.configured) problems.push(`${s.configFile ? path.basename(s.configFile) : 'next.config'} is not wrapped in withNextNative: Turbopack cannot follow the link`);
  return problems;
}

/** An app that has the framework under its earlier name (`"next-native": "npm:@next-native/core"`, `file:…`): what to change
 *  (`dev` warns once, `doctor` too), or null. It works the same until the alias goes. */
export function oldNameNotice(appDir: string): string | null {
  const d = declaredPackage(readJson(path.join(appDir, 'package.json')));
  if (d?.name !== ALIAS) return null;
  const add = addCommand(appDir), remove = add.startsWith('npm') ? 'npm uninstall' : add.replace(/ add$/, ' remove');
  const spec = d.spec.replace(/^npm:@next-native\/core@?/, '');
  return `package.json has the framework under its old name, "next-native" (deprecated): ${remove} ${ALIAS} && ${add} ${PACKAGE}${spec && spec !== '*' ? `@${spec}` : ''}, then change the imports next-native/… to ${PACKAGE}/… (the command stays npx next-native)`;
}

/** Turbopack's persistent caches (dev and build): a failed resolution of @next-native/core/… stays cached until cleared. */
export function clearTurbopackCache(appDir: string): boolean {
  const dirs = ['.next/dev/cache/turbopack', '.next/cache/turbopack'].map((d) => path.join(appDir, d)).filter((d) => fs.existsSync(d));
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  return dirs.length > 0;
}

/**
 * Turbopack's dev cache keeps a failed evaluation across restarts, also one that was Node's own: Tailwind v4's
 * `require()` of an ES module on Node 22.9 still fails `app/globals.css` on 22.23 until the cache is gone. So
 * `next dev` (ours) starting on another Node than last time, or with a cache of unknown origin, clears it first.
 * Returns the Node the cache was made with ('unknown') when it cleared, else null. Stamp: `.next-native/dev/node-version`.
 */
export function clearDevCacheOnNodeChange(appDir: string, nodeVersion = process.version, which: 'dev' | 'build' = 'dev'): string | null {
  // next build keeps the same failure in .next/cache/turbopack (error-dx-audit: a Node 22.9 build, then 24: still failed)
  const stamp = path.join(appDir, `.next-native/${which}/node-version`);
  const before = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : 'unknown';
  if (before === nodeVersion) return null;
  const cache = path.join(appDir, which === 'dev' ? '.next/dev/cache/turbopack' : '.next/cache/turbopack');
  const cleared = fs.existsSync(cache);
  if (cleared) fs.rmSync(cache, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, `${nodeVersion}\n`);
  return cleared ? before : null;
}

/**
 * `dev`: puts back a declared link that is gone (a package manager without the declaration, a deleted node_modules),
 * clearing Turbopack's cache with it, and ignores .next-native/ (an app linked before link did); warns about the rest.
 * True when it relinked.
 */
export function ensureLink(appDir: string): boolean {
  const s = linkStatus(appDir);
  if (!s.needed) return false;
  let relinked = false;
  if (s.declared && !s.linked) {
    symlinkPackage(appDir);
    clearTurbopackCache(appDir);
    log.step(`relinked node_modules/${importName(appDir)} → ${real(pkgDir)} and cleared Turbopack's cache`);
    relinked = true;
  }
  if (ignoreGeneratedFiles(appDir)) log.step('added .next-native/ to .gitignore (built apps and bundles)');
  const problems = linkProblems(appDir);
  if (problems.length) log.warn(`next-native is not linked into this app: ${problems.join('; ')}.\n  Fix: ${cliCommand(appDir)} link`);
  return relinked;
}

function symlinkPackage(appDir: string): void {
  const link = path.join(appDir, 'node_modules', importName(appDir));
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.rmSync(link, { recursive: true, force: true });
  // relative, as npm's; a junction on Windows (absolute; a symlink needs Developer Mode there)
  if (process.platform === 'win32') fs.symlinkSync(real(pkgDir)!, link, 'junction');
  else fs.symlinkSync(path.relative(real(path.dirname(link))!, real(pkgDir)!), link, 'dir');
}

/**
 * `next-native link` (alias `init`). A checkout outside the app's root: declares the dependency (npm installs the
 * symlink). Then, linked or installed from npm: wraps next.config in withNextNative, ignores .next-native/ and clears
 * Turbopack's cache.
 */
export async function link(appDir: string, o: { agents?: boolean; command?: string; verbose?: boolean } = {}): Promise<void> {
  requireNextApp(appDir, o.command ?? 'init');
  const before = linkStatus(appDir);
  const rel = path.relative(appDir, real(pkgDir)!);
  if (before.needed && (!before.declared || !before.linked)) {
    const manager = LOCKFILES.slice(1).find((f) => fs.existsSync(path.join(inferredRoot(appDir), f)));
    if (manager) {
      throw new UserError(`${manager} found: add "${importName(appDir)}": "${manager.startsWith('pnpm') ? 'link' : 'file'}:${rel}" to package.json dependencies and install, then run this again`);
    }
    const target = `${importName(appDir)}@file:${rel}`;
    log.step(`npm install ${target}`);
    // install-links=false (npm's default; set in case a user config differs): a symlink, not a copy with its own deps.
    await run('npm', ['install', '--save', '--install-links=false', '--no-audit', '--no-fund', target], { cwd: appDir, onLine: (l) => log.child('[npm]', l) });
    if (!linkStatus(appDir).linked) symlinkPackage(appDir);
  }
  const advice = versionAdvice(appDir);
  if (advice) log.warn(`${advice}\n${guide('upgrade-to-next-16')}`);
  const compact = o.command === 'init' && !o.verbose;
  const steps = setUpApp(appDir, { agents: o.agents, compact });
  for (const step of steps) log.step(step);
  if (before.needed && clearTurbopackCache(appDir)) log.step("cleared Turbopack's cache (.next/…/cache/turbopack)");
  const problems = linkProblems(appDir);
  if (problems.length) throw new UserError(`still not linked: ${problems.join('; ')}`);
  // an app installed on Node 22.9 lacks rolldown's binding: doctor / dev / build would stop on it (util/native-binding.ts)
  const binding = await (await import('./util/native-binding.ts')).bindingProblem(appDir);
  if (binding) throw new UserError(`${binding}\n  The app is set up; only the install is incomplete.`);
  if (compact) {
    log.info(style.green(before.needed ? `Linked next-native from ${rel}` : steps.length ? 'Next Native is set up' : 'Next Native is already set up'));
    log.info('  npx next-native doctor');
    if (process.platform === 'darwin') log.info('  npx next-native dev ios');
    log.info('  npx next-native dev android');
    log.info(style.dim('More setup details with init --verbose'));
  } else if (before.needed) {
    log.info(style.green(`linked next-native from ${rel}`) + style.dim(` · survives npm install / npm install <pkg>; ${importName(appDir)}/* imports resolve in next dev and next build`));
  } else {
    log.info(style.green('next-native is set up in this app') + style.dim(` · next: npx next-native doctor, then npx next-native ${process.platform === 'darwin' ? 'dev ios (or android)' : 'dev android (iOS builds need a Mac)'}`));
    // what init leaves to the developer (skill-eval-real-apps: agents asked for both)
    if (!fs.existsSync(path.join(appDir, 'next-native.config.json'))) {
      log.info(style.dim('before a release build: next-native.config.json with "name", "ios": { "bundleId" }, "android": { "applicationId" } and "serverUrl" (README, Install)'));
    }
    if (o.agents !== false) log.info(style.dim(`commit AGENTS.md, ${SKILL_LINKS.map((l) => `${l.dir}/next-native`).join(' and ')}: they point coding agents at the next-native skill`));
  }
}

const AGENT_RULES = ['<!-- BEGIN:next-native-agent-rules -->', '<!-- END:next-native-agent-rules -->'];

/** Where the app reaches the installed package without its real path (pnpm's store path changes with every version). */
function packageInApp(appDir: string): string {
  const p = installedPackage(appDir)?.dir;
  return p && fs.existsSync(path.join(p, 'skill/next-native/SKILL.md')) ? p : pkgDir;
}

/**
 * Where init links the installed skill, and who reads each (their docs, 2026-12):
 * `.agents/skills` is the cross-agent folder (Codex, GitHub Copilot, Cursor, Gemini CLI — its `.gemini/skills` alias
 * loses to it —, Amp, OpenCode); Claude Code reads only `.claude/skills`. AGENTS.md stays the fallback for the rest.
 */
export const SKILL_LINKS = [
  { dir: '.claude/skills', agents: 'Claude Code' },
  { dir: '.agents/skills', agents: 'Codex, GitHub Copilot, Cursor, Gemini CLI, Amp, OpenCode' },
] as const;

/** The skill folder as a link in `<app>/<dir>/` names it: relative through node_modules/@next-native/core, so it follows upgrades. */
export function skillLinkTarget(appDir: string, dir: string = SKILL_LINKS[0].dir): string {
  return path.relative(path.join(appDir, dir), path.join(packageInApp(appDir), 'skill/next-native'));
}

/**
 * Points the project's coding agents at the skill: a block in AGENTS.md (create-next-app writes one for Next; agents
 * without project skills read it) and `<dir>/next-native` linked to the installed skill for each of SKILL_LINKS.
 * Keeps existing entries except dangling links. Returns what it did (empty when all are there).
 */
export function setUpAgents(appDir: string, compact = false): string[] {
  const steps: string[] = [];
  const agentsMd = path.join(appDir, 'AGENTS.md');
  const src = fs.existsSync(agentsMd) ? fs.readFileSync(agentsMd, 'utf8') : '';
  if (!src.includes(AGENT_RULES[0])) {
    const skill = path.relative(appDir, path.join(packageInApp(appDir), 'skill/next-native/SKILL.md')).split(path.sep).join('/');
    const block = [AGENT_RULES[0], '', '## This app also ships as a native iOS and Android app (next-native)', '',
      `Before writing UI code, or running, building or debugging the app, read \`${skill}\` (and the reference files it`,
      'links). Write normal Next.js code. `npx next-native check` flags potential differences and can miss web islands.', '', AGENT_RULES[1]].join('\n');
    fs.writeFileSync(agentsMd, sameEol(src, `${src}${src && !src.endsWith('\n') ? '\n' : ''}${src ? '\n' : ''}${block}\n`));
    steps.push(compact ? 'updated AGENTS.md' : `${src ? 'added' : 'wrote'} the next-native block to AGENTS.md (agents without project skills read it)`);
  }
  for (const { dir, agents } of SKILL_LINKS) {
    const skillDir = path.join(appDir, dir, 'next-native');
    const entry = fs.lstatSync(skillDir, { throwIfNoEntry: false });
    if (entry) {
      if (!entry.isSymbolicLink() || fs.statSync(skillDir, { throwIfNoEntry: false })) continue;
      fs.unlinkSync(skillDir);
    } else {
      fs.mkdirSync(path.dirname(skillDir), { recursive: true });
    }
    if (process.platform === 'win32') fs.symlinkSync(path.resolve(path.dirname(skillDir), skillLinkTarget(appDir, dir)), skillDir, 'junction');
    else fs.symlinkSync(skillLinkTarget(appDir, dir), skillDir, 'dir');
    steps.push(`linked ${dir}/next-native` + (compact ? '' : ` → the installed skill (${agents})`));
  }
  return steps;
}

/**
 * The app's side of `link` / `init`, linked or installed: next.config wrapped in withNextNative (OTA publishing,
 * preview, and Turbopack following a link), `.next-native/` in .gitignore, Turbopack's cache cleared after a change,
 * the utilities' import in each Tailwind v4 stylesheet. Returns what it did (empty the second time).
 */
export function setUpApp(appDir: string, o: { agents?: boolean; compact?: boolean } = {}): string[] {
  const steps: string[] = [];
  const s = linkStatus(appDir);
  let unwrapped: string | null = null;
  if (!s.configured) {
    if (!s.configFile) {
      fs.writeFileSync(path.join(appDir, 'next.config.ts'), `import { withNextNative } from "${importName(appDir)}/next";\n\nexport default withNextNative({});\n`);
      steps.push('wrote next.config.ts with withNextNative');
    } else {
      const src = fs.readFileSync(s.configFile, 'utf8');
      const wrapped = wrapNextConfig(src, /\.(c?js)$/.test(s.configFile) && !/^\s*(import|export)\s/m.test(src), importName(appDir));
      if (wrapped) {
        fs.writeFileSync(s.configFile, sameEol(src, wrapped));
        steps.push(`wrapped ${path.basename(s.configFile)} in withNextNative`);
      } else {
        unwrapped = s.configFile;
      }
    }
  }
  if (ignoreGeneratedFiles(appDir)) steps.push('added .next-native/ to .gitignore');
  if (steps.length && clearTurbopackCache(appDir)) steps.push("cleared Turbopack's cache (.next/…/cache/turbopack)");
  // without it native-sheet & co. are unknown classes: no rule, nothing says so (tailwind.ts)
  for (const css of addUtilitiesImport(appDir)) {
    steps.push(o.compact ? `added native utilities to ${css}` : `added ${utilitiesImport(appDir)} to ${css} (the native-* utilities, ios: / android: variants)`);
  }
  if (o.agents !== false) steps.push(...setUpAgents(appDir, o.compact));
  if (unwrapped) {
    // the rest is done: only the wrap is left to the developer
    const src = fs.readFileSync(unwrapped, 'utf8');
    const commonjs = /\.(c?js)$/.test(unwrapped) && !/^\s*(import|export)\s/m.test(src);
    throw new UserError(`could not wrap ${path.basename(unwrapped)} (did the rest: ${steps.join('; ') || 'nothing else to do'}). `
      + 'Wrap the config object itself, inside any other plugins: ' + (commonjs
        ? `const { withNextNative } = require("${importName(appDir)}/next"); module.exports = withNextNative(nextConfig), or withOtherPlugin(withNextNative(nextConfig), options)`
        : `import { withNextNative } from "${importName(appDir)}/next"; export default withNextNative(nextConfig), or withOtherPlugin(withNextNative(nextConfig))`)
      + '; then run init again');
  }
  return steps;
}

/**
 * Why `dir` is not a Next.js app this command can work on, with the fix, or null: no package.json, no "next"
 * dependency (the wrong folder: a monorepo's root, a parent folder, another kind of app) unless it has an app/ and
 * "next" resolves from it (a workspace app whose root declares next), or (`installed`) a declared "next" not resolving
 * from it. `init`, `dev`, `build`, `check` and `doctor` say the same.
 */
export function nextAppProblem(dir: string, o: { installed?: boolean } = {}): string | null {
  const file = path.join(dir, 'package.json');
  const where = 'run it in the Next.js app\'s folder (beside next.config and its package.json); a new app: npx create-next-app@latest';
  if (!fs.existsSync(file)) return `${dir} has no package.json: ${where}`;
  const pkg = readJson(file);
  if (!pkg) return `${file} is not valid JSON`;
  const resolves = () => { try { createRequire(file).resolve('next/package.json'); return true; } catch { return false; } };
  const hasApp = ['app', 'src/app'].some((d) => fs.existsSync(path.join(dir, d)));
  // a workspace package may leave "next" to the workspace / repo root's package.json: an app/ whose next resolves
  const declared = 'next' in { ...pkg.dependencies, ...pkg.devDependencies };
  if (!declared && !(hasApp && resolves())) return `${dir} is not a Next.js app (its package.json has no "next" dependency): ${where}`;
  if (o.installed && declared && !resolves()) {
    return `${dir} has no installed dependencies ("next" does not resolve from it): run ${addCommand(dir).replace(/ add$/, ' install')} first`;
  }
  // a Pages Router app: wrapped in withNextNative, its own next build would fail in the publish step (ENOENT …/src/app)
  if (!hasApp) {
    return `${dir} has no app/ folder: next-native renders App Router apps (app/ or src/app/); the Pages Router (pages/) is not supported (docs/LIMITS.md)`;
  }
  return null;
}

/** nextAppProblem as an error: `<command>: <why>`. */
export function requireNextApp(dir: string, command: string, o: { installed?: boolean } = {}): void {
  const problem = nextAppProblem(dir, o);
  if (problem) throw new UserError(`${command}: ${problem}\n${guide('install')}`);
}

/** The command that adds packages with the app's package manager (its lockfile; npm without one). */
export function addCommand(appDir: string): string {
  const lock = LOCKFILES.find((f) => fs.existsSync(path.join(inferredRoot(appDir), f)) || fs.existsSync(path.join(appDir, f)));
  return lock?.startsWith('pnpm') ? 'pnpm add' : lock === 'yarn.lock' ? 'yarn add' : lock?.startsWith('bun') ? 'bun add' : 'npm install';
}

/**
 * The app's installed next / react against what next-native needs (compiler/next-version.ts's window, React ≥ 19.3): one
 * line with the upgrade command, or null. An existing app often has an older 16 and React 19.2.
 */
export function versionAdvice(appDir: string): string | null {
  const n = versionNeeds(appDir);
  return n && `${n.found.join(', ')}: ${n.codemod ? `upgrade with ${fixFor(appDir, n)} (it upgrades react and react-dom too; README: An existing app)` : fixFor(appDir, n)}`;
}

function fixFor(appDir: string, n: VersionNeeds): string {
  if (n.codemod) return `Next's codemod, ${codemodCommand(appDir)}`;
  const add = `${addCommand(appDir)} ${n.add.join(' ')}`;
  // a newer Next: a newer next-native may support it
  return n.newer ? `update next-native (${addCommand(appDir)} ${PACKAGE}@latest) or install a supported Next (${add})` : `upgrade with ${add}`;
}

/** `build`, `run`, `preview` and `bench` stop on a Next outside the window (its build output or payloads may have changed:
 *  next-16-5-check's blank release app), unless `--allow-unsupported-next` / NN_ALLOW_UNSUPPORTED_NEXT=1; dev and doctor warn. */
export function requireSupportedNext(appDir: string, command: string, env: NodeJS.ProcessEnv = process.env): void {
  const next = installedVersion(appDir, 'next');
  if (!next || nextSupport(next) === 'ok' || env.NN_ALLOW_UNSUPPORTED_NEXT === '1') return;
  throw new UserError(`${command}: ${versionAdvice(appDir)}\n${guide('which-next-native-for-which-next')}\nTo go on with a Next that next-native is not tested with: --allow-unsupported-next (or NN_ALLOW_UNSUPPORTED_NEXT=1)`);
}

function installedVersion(appDir: string, name: string): string | null {
  try { return (JSON.parse(fs.readFileSync(createRequire(path.join(appDir, 'package.json')).resolve(`${name}/package.json`), 'utf8')) as { version: string }).version; } catch { return null; }
}

interface VersionNeeds {
  /** `next 15.5.9 (next-native supports >=16.4.5 <16.6)`, … */
  found: string[];
  /** what to add (`next@~16.5.0`, `react@^19.3`, …), or a major upgrade through Next's codemod */
  add: string[]; codemod: boolean;
  /** the installed Next is newer than the window, or a prerelease */
  newer: boolean;
  /** an override at the workspace root that pins React below 19.3 (Vela: `pnpm.overrides` react 19.2.0, kept by the
   *  codemod's bump of the app's package.json) */
  pinned: { file: string; line: number; value: string } | null;
}

function versionNeeds(appDir: string): VersionNeeds | null {
  const below = (v: string, ...min: number[]) => {
    const p = v.split('.').map((x) => parseInt(x, 10) || 0);
    const i = min.findIndex((m, k) => (p[k] ?? 0) !== m);
    return i >= 0 && (p[i] ?? 0) < min[i];
  };
  const next = installedVersion(appDir, 'next'), react = installedVersion(appDir, 'react');
  const found: string[] = [], add: string[] = [];
  const oldReact = !!react && below(react, 19, 3);
  const pinned = oldReact ? reactOverride(appDir, (v) => below(v, 19, 3)) : null;
  const support = next ? nextSupport(next) : 'ok';
  if (support !== 'ok') { found.push(`next ${next} (next-native supports ${NEXT_RANGE})`); add.push(`next@${NEXT_INSTALL}`); }
  if (oldReact) { found.push(`react ${react} (next-native needs ≥ 19.3)`); add.push('react@^19.3', 'react-dom@^19.3'); }
  if (!add.length) return null;
  // a major upgrade: Next's codemod moves the config and APIs Next 16 changed (a bare `add next@^16.4` left Next 15
  // canary's `experimental.ppr` to stop next build); without --skip-adoption it also adds `export const instant =
  // false` to every page, which stops next build unless Cache Components is on (cold-dropin-oss-apps)
  const codemod = support === 'below' && below(next!, 16);
  return { found, add: codemod ? [] : add, codemod, newer: support === 'above' || support === 'prerelease', pinned };
}

/** The workspace root's override of `react` (pnpm.overrides, npm / bun overrides, yarn resolutions in package.json;
 *  pnpm-workspace.yaml `overrides:`) when `old(version)`: an app-level bump does not move it. */
function reactOverride(appDir: string, old: (v: string) => boolean): VersionNeeds['pinned'] {
  const root = inferredRoot(appDir);
  if (root === path.resolve(appDir)) return null;
  for (const name of ['package.json', 'pnpm-workspace.yaml']) {
    const file = path.join(root, name);
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    let value: string | undefined;
    if (name === 'package.json') {
      const pkg = readJson(file) as { pnpm?: { overrides?: Record<string, unknown> }; overrides?: Record<string, unknown>; resolutions?: Record<string, unknown> } | null;
      const v = pkg?.pnpm?.overrides?.react ?? pkg?.overrides?.react ?? pkg?.resolutions?.react;
      value = typeof v === 'string' ? v : undefined;
    } else {
      const block = /^overrides:\s*\n((?:[ \t]+\S.*\n?)*)/m.exec(text)?.[1] ?? '';
      value = /^[ \t]+["']?react["']?\s*:\s*["']?([^"'\s#]+)/m.exec(block)?.[1];
    }
    const bare = value?.replace(/^[\^~=v]+/, '');
    if (!value || !bare || !/^\d/.test(bare) || !old(bare)) continue;
    const at = new RegExp(`["']?react["']?\\s*:\\s*["']?${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(text);
    return { file, line: at ? text.slice(0, at.index).split('\n').length : 1, value };
  }
  return null;
}

/**
 * versionAdvice as `next-native check` findings: at the package.json line that sets the version (the workspace root's
 * override when one pins React), with the same upgrade. `check` reads the source only, so without this an app on
 * Next 15 or React 19.2 got a clean report and failed at its first `dev` (Vela: Next 15.5.9, React pinned to 19.2.0).
 */
export function versionFindings(appDir: string): CheckFinding[] {
  const n = versionNeeds(appDir);
  if (!n) return [];
  const file = path.join(appDir, 'package.json');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const line = (name: string) => { const i = text.search(new RegExp(`"${name}"\\s*:`)); return i < 0 ? 1 : text.slice(0, i).split('\n').length; };
  const where = n.pinned ?? { file, line: line(n.found[0].startsWith('next ') ? 'next' : 'react') };
  const fix = n.pinned
    ? `${path.relative(appDir, n.pinned.file)} pins react to ${n.pinned.value} for the whole workspace, so the app's own version does not install: set react, react-dom (and @types/react, @types/react-dom) there to 19.3 or later, then install at the root${n.codemod ? `; then Next's codemod, ${codemodCommand(appDir)}` : n.add.some((a) => a.startsWith('next@')) ? `; and ${addCommand(appDir)} next@${NEXT_INSTALL}` : ''}`
    : n.codemod ? `${fixFor(appDir, n)} (it upgrades react and react-dom too)` : n.newer ? fixFor(appDir, n) : `${addCommand(appDir)} ${n.add.join(' ')}`;
  // (as doctor's Project row: only a Next before 16 is ✗; dev warns and runs, build stops on a Next outside the window)
  const why = n.found.map((f) => f.startsWith('react ') ? 'React below 19.3 is below next-native\'s peer dependency (npm stops installing it: ERESOLVE; pnpm warns)'
    : `next-native reads Next's build output and payloads, which change between minors: verified with ${NEXT_MINORS}, build stops on another (dev warns)`);
  return [{ file: posixRel(appDir, where.file), line: where.line, area: 'project', what: n.found.join(', '), status: n.codemod ? 'unsupported' : 'partial',
    consequence: why.join('; '),
    fix: `${fix} (guide: existing-app.md#upgrade-to-next-16)`, source: 'README Requirements (cli/link.ts versionAdvice)' }];
}
const posixRel = (from: string, to: string) => path.relative(from, to).split(path.sep).join('/');

/** Next's upgrade codemod run with the app's package manager, from the app's folder (README: Monorepos). */
export function codemodCommand(appDir: string): string {
  const add = addCommand(appDir);
  const berry = ['', inferredRoot(appDir)].some((d) => fs.existsSync(path.join(d ? d : appDir, '.yarnrc.yml'))); // yarn 1 has no dlx
  const runner = add.startsWith('pnpm') ? 'pnpm dlx' : add.startsWith('yarn') && berry ? 'yarn dlx' : add.startsWith('bun') ? 'bunx' : 'npx';
  return `${runner} @next/codemod@latest upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`;
}

/**
 * Appends `.next-native/` (built apps, APKs, bundles) to the app's .gitignore unless a line already ignores it:
 * create-next-app's .gitignore does not, and an app outside the checkout has no other. True when it wrote.
 */
/** `next` in the line endings of `before` (a file Windows' git checked out with CRLF keeps them). */
const sameEol = (before: string, next: string) => (before.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next);

export function ignoreGeneratedFiles(appDir: string): boolean {
  const file = path.join(appDir, '.gitignore');
  const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?\.next-native\/?(\*\*)?[ \t\r]*$/m.test(src)) return false;
  fs.writeFileSync(file, sameEol(src, `${src}${src && !src.endsWith('\n') ? '\n' : ''}${src ? '\n' : ''}# next-native build output\n/.next-native/\n`));
  return true;
}

/**
 * A config object inside other plugins (`export default withNextIntl(nextConfig)`, `withA(withB(nextConfig))`,
 * `createNextIntlPlugin()(nextConfig)`): withNextNative wraps the config object itself, the innermost call, so the
 * outer plugins see its keys and may return a function or a Promise (content-collections must stay outermost). The
 * config is the one top-level `const <name> = {` the export names, once.
 */
function wrapInPlugins(src: string, exp: string): string | null {
  const objects = [...src.matchAll(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>]+\s*)?=\s*\{/gm)].map((m) => m[1]);
  const at = src.search(new RegExp(`^(${exp})\\s`, 'm'));
  if (at < 0 || !objects.length) return null;
  const stmt = src.slice(at).match(new RegExp(`^(${exp})([^;]*)`))!;
  const used = objects.filter((n) => new RegExp(`(?<![\\w$.])${n}(?![\\w$])`).test(stmt[2]));
  if (used.length !== 1 || !/\(/.test(stmt[2])) return null;
  const ref = new RegExp(`(?<![\\w$.])${used[0]}(?![\\w$])`, 'g');
  if (stmt[2].match(ref)!.length !== 1) return null;
  // the first argument of a call only: `headers: [securityHeaders]` or withSentryConfig({…}, sentryOptions) name another object
  if (!new RegExp(`\\(\\s*${used[0]}\\s*[,)]`).test(stmt[2])) return null;
  return src.slice(0, at) + stmt[1] + stmt[2].replace(ref, `withNextNative(${used[0]})`) + src.slice(at + stmt[0].length);
}

/**
 * A config exported as a function that ends the file (`module.exports = () => { const plugins = [withContentlayer,
 * withBundleAnalyzer]; return plugins.reduce(…) }`: tailwind-nextjs-starter-blog, `export default async (phase) => …`):
 * withNextNative takes the function itself (it calls it with Next's phase and context), so the whole expression is
 * wrapped. Null unless only whitespace or `;` follows the function's body.
 */
function wrapFunctionExport(src: string, exp: string): string | null {
  const head = new RegExp(`^(${exp})\\s*((?:async\\s+)?(?:function\\b[^({]*\\([^)]*\\)\\s*|(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>\\s*))`, 'm').exec(src);
  if (!head) return null;
  const open = head.index + head[0].length;
  if (src[open] !== '{' && src[open] !== '(') return null;
  const i = closingBracket(src, open);
  if (i < 0 || !/^\s*;?\s*$/.test(src.slice(i + 1))) return null;
  return `${src.slice(0, head.index)}${head[1].trim()} withNextNative(${src.slice(head.index + head[1].length, i + 1).trim()});\n`;
}

/** The index of the bracket closing the one at `open` (`{` or `(`), skipping strings and comments; -1 when unbalanced. */
function closingBracket(src: string, open: number): number {
  let depth = 0, quote = '';
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 1;
    else if (c === '{' || c === '(') depth++;
    else if ((c === '}' || c === ')') && --depth === 0) return i;
  }
  return -1;
}

/**
 * The config written inline as the first argument of the plugins the export calls (`export default
 * withNextIntl({ … })`, `module.exports = withA(withB({ … }), options)`: racketshop-trial): the object literal itself is
 * wrapped, innermost, as wrapInPlugins does for a named one. Null unless the export is such a call chain, or when a
 * call of the chain is itself called (the literal is then a plugin's options).
 */
function wrapLiteralInPlugins(src: string, exp: string): string | null {
  const head = new RegExp(`^(${exp})\\s*((?:[A-Za-z_$][\\w$.]*(?:\\(\\s*\\))*\\(\\s*)+)\\{`, 'm').exec(src);
  if (!head) return null;
  const open = head.index + head[0].length - 1;
  const close = closingBracket(src, open);
  if (close < 0 || !/^\s*[,)]/.test(src.slice(close + 1))) return null;
  // a curried plugin's OPTIONS (`bundleAnalyzer({ enabled })(config)`, `createMDX({ … })({ … })`): a call of the
  // chain followed by `(` returns the plugin, so its literal is not the config (racketshop-trial skeptic)
  for (let i = head.index; i < open; i++) {
    if (src[i] !== '(') continue;
    const end = closingBracket(src, i);
    if (end < 0 || /^\s*\(/.test(src.slice(end + 1))) return null;
  }
  return `${src.slice(0, open)}withNextNative(${src.slice(open, close + 1)})${src.slice(close + 1)}`;
}

/**
 * Wraps the default export of a next.config in withNextNative: `export default <name>;` / `module.exports = <name>;`
 * (create-next-app's shape), an object literal ending the file, or the config object inside other plugins
 * (wrapInPlugins). Null when the shape is not recognised.
 */
export function wrapNextConfig(src: string, commonjs: boolean, pkgName = PACKAGE): string | null {
  const exp = commonjs ? 'module\\.exports\\s*=' : 'export\\s+default';
  let out: string | null = null;
  const name = src.match(new RegExp(`^(${exp})\\s*([A-Za-z_$][\\w$]*)[ \\t]*;?[ \\t]*$`, 'm'));
  const literal = new RegExp(`^(${exp})\\s*\\{`, 'm').exec(src);
  if (name) {
    out = src.replace(name[0], `${name[1].trim()} withNextNative(${name[2]});`);
  } else if (literal) {
    // Stop at the exported object's own brace. A later declaration can also end in } or call a plugin.
    const open = literal.index + literal[0].length - 1;
    const close = closingBracket(src, open);
    const tail = src.slice(close + 1).match(/^(\s+(?:satisfies|as)\s+[\w.]+)?\s*;?\s*$/);
    if (close < 0 || !tail) return null;
    out = `${src.slice(0, literal.index)}${literal[1].trim()} withNextNative(${src.slice(open, close + 1)}${tail[1] ?? ''});\n`;
  } else {
    out = wrapInPlugins(src, exp) ?? wrapLiteralInPlugins(src, exp) ?? wrapFunctionExport(src, exp);
    if (!out) return null;
  }
  const importLine = commonjs ? `const { withNextNative } = require("${pkgName}/next");` : `import { withNextNative } from "${pkgName}/next";`;
  // a require that ends its line (not `require('@next/bundle-analyzer')({` opening a multi-line call)
  // of a top-level statement before the export (`module.exports = (phase) => { const { PHASE_… } = require(…)`: not the
  // one in the function's body, which would leave withNextNative undefined where the export calls it)
  const call = out.indexOf('withNextNative(');
  const top = topLevelLines(out, call);
  const imports = [...out.matchAll(commonjs ? /^.*\brequire\([^)]*\)(?:\.[\w$]+)*[ \t]*;?[ \t]*$/gm : /^import\s[^;]*;?[ \t]*$/gm)]
    .filter((m) => m.index! < call && top.has(m.index!));
  const last = imports.at(-1);
  if (!last) return `${importLine}\n${out}`;
  const end = last.index! + last[0].length;
  return `${out.slice(0, end)}\n${importLine}${out.slice(end)}`;
}

/** The starts of the lines of `src` before `end` that are outside every bracket, string and comment. */
function topLevelLines(src: string, end: number): Set<number> {
  const starts = new Set<number>([0]);
  let depth = 0, quote = '';
  for (let i = 0; i < end; i++) {
    const c = src[i];
    if (c === '\n' && depth === 0 && !quote) starts.add(i + 1);
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && src[i + 1] === '/') i = (src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i)) - 1;
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 1;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
  }
  return starts;
}

function readJson(file: string): Record<string, Record<string, string> | undefined> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
