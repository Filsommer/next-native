// Fixtures the tests read but do not build (a `next build`, `next dev`'s manifests): each with the files it is built
// from and the command that rebuilds it. A test whose fixture is missing, or older than one of its inputs, fails with
// "precondition: …" and that command instead of comparing against stale output.
//   node --experimental-strip-types --no-warnings src/compiler/test/fixtures.ts [check | refresh] [name…]
// `check` prints each fixture's state (exit 1 if one is not current); `refresh` rebuilds the ones that are not
// (scripts/merge-checks.sh runs it before npm test). Staleness is by mtime, then by content: `check`/`refresh` record a
// hash of a current fixture's inputs (its `stamp`), and an input newer than the build whose content is the same (the
// smoke scripts rewrite examples/shop/next-native.config.json and copy it back) leaves the fixture current, so an app
// built against that build keeps its deployment. A file deleted since the build goes unseen.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageCommand } from '../../cli/util/package-command.js';
import { repoGitEnv } from './repo-git.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const PKG = 'packages/next-native';
const DEMO = path.join(REPO, 'apps/demo');
/** next dev's port for the dev manifests: one of the Mac's shared allocator (scripts/ports.py: ~20 tracks start servers
 *  here), NN_FIXTURE_DEV_PORT exactly that one (still held through it: a port another server binds is refused) */
const PORTS = path.join(REPO, 'scripts/ports.py');
const ports = (...args: string[]) => execFileSync('/usr/bin/python3', ['-I', PORTS, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

type Fixture = {
  /** what the tests read: its oldest file's mtime is the fixture's age */
  outputs: () => string[];
  /** repo-relative paths (files or directories, git's view: tracked and untracked, not ignored) it is built from */
  inputs: string[];
  /** the shell command that rebuilds it, as printed in a precondition message */
  command: string;
  /** where `check`/`refresh` record the build's mtime and its inputs' hash (removed with the build) */
  stamp: string;
  refresh: () => Promise<void>;
};

// the framework's files an app's `next build` compiles (transpilePackages: next-native)
const APP_FRAMEWORK = [`${PKG}/modules`, `${PKG}/src/tab-bar`, `${PKG}/src/next.cjs`, `${PKG}/tailwind.css`, `${PKG}/package.json`, 'package-lock.json'];
const devManifests = () => {
  const dir = path.join(DEMO, '.next/dev/server/app');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('_client-reference-manifest.js')).map((f) => path.join(dir, f));
};

export const FIXTURES = {
  /**'s `next build` (bundle.test.ts, islands.test.ts' release builds) */
  'demo-build': {
    // A failed prerender can leave BUILD_ID behind without the manifest read by buildBundle.
    outputs: () => fs.existsSync(path.join(DEMO, '.next/prerender-manifest.json')) ? [path.join(DEMO, '.next/BUILD_ID')] : [],
    inputs: ['apps/demo', ...APP_FRAMEWORK],
    command: '(cd apps/demo && npx next build)',
    stamp: path.join(DEMO, '.next/nn-fixture-demo-build.json'),
    refresh: () => run('npx', ['next', 'build'], DEMO),
  },
  /** next dev's client-reference manifests of the demo after it compiled /base-ui-lab, and only that route: its
   *  server page renders components/ui/button, whose Base UI Button (and a hook) are "use client" modules of
   *  node_modules that a dev build takes from the manifests (islands.test.ts' dev-build list) */
  'demo-dev-manifests': {
    outputs: () => {
      const all = devManifests();
      return all.some((f) => f.endsWith('base-ui-lab/page_client-reference-manifest.js')) ? all : [];
    },
    inputs: ['apps/demo', ...APP_FRAMEWORK],
    command: `node --experimental-strip-types --no-warnings ${PKG}/src/compiler/test/fixtures.ts refresh demo-dev-manifests`,
    stamp: path.join(DEMO, '.next/dev/nn-fixture-demo-dev-manifests.json'),
    refresh: () => devCompile(DEMO, ['/base-ui-lab']),
  },
  /** examples/shop's `next build`, whose withNextNative hook published the OTA deployment (ota.test.ts): the publish
   *  step is the framework's compiler and runtime, so a change to them makes the published files stale */
  'shop-build': {
    outputs: () => {
      const id = path.join(REPO, 'examples/shop/.next/BUILD_ID');
      return fs.existsSync(path.join(REPO, 'examples/shop/.next/static/nn')) ? [id] : [];
    },
    inputs: ['examples/shop', `${PKG}/src/compiler`, `${PKG}/src/runtime`, `${PKG}/src/cli/commands/publish.ts`, ...APP_FRAMEWORK],
    command: '(cd examples/shop && npm run build)',
    stamp: path.join(REPO, 'examples/shop/.next/nn-fixture-shop-build.json'),
    refresh: () => run('npm', ['run', 'build'], path.join(REPO, 'examples/shop')),
  },
} satisfies Record<string, Fixture>;
export type FixtureName = keyof typeof FIXTURES;

const SKIP_INPUT = /(^|\/)(test|test-fixtures|\.next|\.next-native|node_modules)\/|(^|\/)next-env\.d\.ts$/;

function inputFiles(f: Fixture): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', ...f.inputs], { cwd: REPO, env: repoGitEnv, encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0').filter((file) => file && !SKIP_INPUT.test(file)).sort();
}

/** the inputs' paths and contents, hashed */
function inputsHash(f: Fixture): string {
  const h = crypto.createHash('sha256');
  for (const file of inputFiles(f)) {
    const abs = path.join(REPO, file);
    h.update(`${file}\0`).update(fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs) : '').update('\0');
  }
  return h.digest('hex');
}

/** the build's mtime (its oldest output's), null when missing */
function builtAt(f: Fixture): number | null {
  const outputs = f.outputs().filter((o) => fs.existsSync(o));
  return outputs.length ? Math.min(...outputs.map((o) => fs.statSync(o).mtimeMs)) : null;
}

/** records the inputs' hash of a current build (`check`, `refresh`) */
function writeStamp(f: Fixture): void {
  const built = builtAt(f);
  if (built === null) return;
  const old = readStamp(f);
  if (old?.built === built) return; // recorded while current: the inputs' content then is the build's
  fs.mkdirSync(path.dirname(f.stamp), { recursive: true });
  fs.writeFileSync(f.stamp, JSON.stringify({ built, inputs: inputsHash(f) }));
}

function readStamp(f: Fixture): { built: number; inputs: string } | null {
  try {
    return JSON.parse(fs.readFileSync(f.stamp, 'utf8'));
  } catch {
    return null;
  }
}

/** the newest input file and its mtime */
function newestInput(f: Fixture): { file: string; mtimeMs: number } {
  const files = inputFiles(f);
  let newest = { file: '', mtimeMs: 0 };
  for (const file of files) {
    const mtimeMs = fs.statSync(path.join(REPO, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (mtimeMs > newest.mtimeMs) newest = { file, mtimeMs };
  }
  return newest;
}

/** null when the fixture is current, else why not, as a test's precondition message (with the command to run) */
export function fixtureProblem(name: FixtureName): string | null {
  const f: Fixture = FIXTURES[name];
  const built = builtAt(f);
  if (built === null) return `precondition: the ${name} fixture is missing: run \`${f.command}\` at the repo root`;
  const newest = newestInput(f);
  if (newest.mtimeMs <= built) return null;
  // newer files, but the inputs this build was stamped with (rewritten with the same content)
  const stamp = readStamp(f);
  if (stamp?.built === built && stamp.inputs === inputsHash(f)) return null;
  const minutes = ((newest.mtimeMs - built) / 60_000).toFixed(1);
  return `precondition: the ${name} fixture predates ${newest.file} (changed ${minutes} min after it was built): run \`${f.command}\` at the repo root`;
}

function run(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(...packageCommand(cmd, args), { cwd, stdio: 'inherit' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} (in ${cwd}) exited ${code}`))));
  });
}

/** a fresh `.next/dev` holding the manifests of `routes` only: next dev on DEV_PORT, each route requested, stopped */
async function devCompile(app: string, routes: string[]): Promise<void> {
  fs.rmSync(path.join(app, '.next/dev'), { recursive: true, force: true });
  const want = process.env.NN_FIXTURE_DEV_PORT;
  const DEV_PORT = Number(ports('take', '--pid', String(process.pid), '--track', 'fixtures:dev-manifests', ...(want ? [want] : [])));
  const child = spawn(...packageCommand('npx', ['next', 'dev', '-p', String(DEV_PORT)]), { cwd: app, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  const stop = () => { try { process.kill(-child.pid!, 'SIGTERM'); } catch {} };
  // detached (its own process group, so stop() reaches next-server and its workers): a signal to this process or to
  // our group (Ctrl-C, merge-checks' deadline) does not reach it, so pass it on before exiting
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const onSignal = (signal: NodeJS.Signals) => { stop(); process.exit(128 + os.constants.signals[signal]); };
  for (const s of signals) process.once(s, onSignal);
  try {
    for (const route of routes) {
      const deadline = Date.now() + 300_000;
      for (;;) {
        if (child.exitCode !== null) throw new Error(`next dev exited ${child.exitCode} (port ${DEV_PORT})`);
        const status = await fetch(`http://localhost:${DEV_PORT}${route}`, { signal: AbortSignal.timeout(240_000) }).then((r) => r.status, () => 0);
        if (status === 200) break;
        if (status !== 0 || Date.now() > deadline) throw new Error(`next dev: ${route} answered ${status}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  } finally {
    for (const s of signals) process.off(s, onSignal);
    stop();
    await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    ports('release', '--pid', String(process.pid), String(DEV_PORT));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [verb = 'check', ...names] = process.argv.slice(2);
  const which = (names.length ? names : Object.keys(FIXTURES)) as FixtureName[];
  let stale = 0;
  for (const name of which) {
    if (!(name in FIXTURES)) throw new Error(`unknown fixture ${name} (${Object.keys(FIXTURES).join(', ')})`);
    let problem = fixtureProblem(name);
    if (problem && verb === 'refresh') {
      console.log(`${name}: ${problem.replace(/^precondition: /, '')}; refreshing`);
      await FIXTURES[name].refresh();
      problem = fixtureProblem(name);
    }
    if (!problem) writeStamp(FIXTURES[name]);
    console.log(`${name}: ${problem ?? 'current'}`);
    if (problem) stale++;
  }
  process.exit(stale ? 1 : 0);
}
