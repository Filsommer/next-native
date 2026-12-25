// The npm package itself, @next-native/core: what an
// app's `npm install @next-native/core` pulls in and whether it runs from node_modules.
// - Node refuses to strip types under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING): `npm pack` ships the
//   package compiled (bin/pack.mjs prepack), with no TypeScript source, test or internal script (package.json files).
// - The packed CLI follows rolldown. Push follows core. The source workspace has a higher minimum.
// - A regular dependency that declares `os` / `cpu` fails npm's platform check (EBADPLATFORM) on every other machine;
//   platform binaries belong in the dependency's own optionalDependencies (rolldown, lightningcss), never in ours, nor
//   in the workspace root (a contributor on Linux / Windows could not install the repository).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packageCommand } from '../util/package-command.js';
import { checkConfigAliases } from '../../compiler/test/config-aliases.ts';
import { nodeCheck } from '../commands/doctor.ts';

const pkg = fileURLToPath(new URL('../../../', import.meta.url));
const repo = path.resolve(pkg, '../..');
const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const WORKSPACE_MIN = '>=22.13.0';

function supportedNode(): string | null {
  if (nodeCheck(process.version).status === 'ok') return process.execPath;
  const dir = path.join(os.homedir(), '.nvm/versions/node');
  const version = fs.existsSync(dir) && fs.readdirSync(dir).find((v) => nodeCheck(v).status === 'ok');
  return version ? path.join(dir, version, 'bin/node') : null;
}

function installed(name: string): Record<string, unknown> | undefined {
  for (const dir of [path.join(pkg, 'node_modules'), path.join(pkg, '../../node_modules')]) {
    const file = path.join(dir, name, 'package.json');
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return undefined;
}

test('package.json is publishable: @next-native/core, the command next-native, license and links, a files allowlist', () => {
  assert.equal(manifest.name, '@next-native/core');
  assert.notEqual(manifest.private, true);
  assert.deepEqual(manifest.bin, { 'next-native': './bin/next-native.mjs' });
  for (const k of ['description', 'license', 'homepage']) assert.ok(typeof manifest[k] === 'string' && manifest[k], `${k} missing`);
  assert.match(manifest.repository?.url ?? '', /^git\+https:\/\/github\.com\//);
  assert.equal(manifest.repository?.directory, 'packages/next-native');
  assert.ok(manifest.bugs?.url, 'bugs.url missing');
  assert.ok(Array.isArray(manifest.files) && manifest.files.includes('bin/next-native.mjs') && !manifest.files.includes('bin'), 'files lists the bin alone (not pack.mjs / ts-hook.mjs)');
  const push = readJson(path.join(repo, 'packages/push/package.json'));
  assert.equal(push.name, '@next-native/push');
  assert.equal(push.version, manifest.version);
  assert.equal(push.peerDependencies['@next-native/core'], manifest.version.includes('-') ? manifest.version : '^' + manifest.version);
  assert.notEqual(push.private, true);
  assert.equal(push.license, manifest.license, '@next-native/push: the same license');
  assert.equal(push.repository?.directory, 'packages/push');
  assert.ok(push.files?.length && push.homepage && push.bugs?.url, '@next-native/push: files, homepage, bugs');
});

test('the package runs nothing at install (no preinstall / install / postinstall / prepare script)', () => {
  // docs/guides/existing-app.md "npm or in your project": an install of next-native runs no code of ours; keep it so
  const hooks = Object.keys(manifest.scripts ?? {}).filter((s) => ['preinstall', 'install', 'postinstall', 'prepare'].includes(s));
  assert.deepEqual(hooks, [], 'install-time scripts in packages/next-native/package.json');
  assert.ok(!fs.existsSync(path.join(pkg, 'binding.gyp')), 'a binding.gyp makes npm run node-gyp rebuild at install');
});

test('the installed dependency tree accepts both Node floors and only has the scripts the guide names', () => {
  // The installed tree (this platform's bindings): a package gaining preinstall / install / postinstall (which do run
  // for registry installs) fails this, and the guide quotes each script there is (`prepare` does not run for them).
  const found: string[] = [];
  const seen = new Set<string>();
  const semver = createRequire(path.join(repo, 'package.json'))('semver') as { satisfies(v: string, r: string): boolean };
  const visit = (name: string, from: string) => {
    let dir = from;
    while (!fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) {
      if (path.dirname(dir) === dir) return; // an optional dependency for another platform
      dir = path.dirname(dir);
    }
    const real = fs.realpathSync(path.join(dir, 'node_modules', name));
    if (seen.has(real)) return;
    seen.add(real);
    const dep = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
    if (dep.engines?.node) {
      for (const floor of ['20.19.0', '22.12.0']) {
        assert.ok(semver.satisfies(floor, dep.engines.node), `${name}@${dep.version} requires ${dep.engines.node}, excludes Node ${floor}`);
      }
    }
    for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) if (dep.scripts?.[s]) found.push(`${name} \`"${s}": "${dep.scripts[s]}"\``);
    if (fs.existsSync(path.join(real, 'binding.gyp'))) found.push(`${name} binding.gyp`);
    for (const d of Object.keys({ ...dep.dependencies, ...dep.optionalDependencies })) visit(d, real);
  };
  for (const d of Object.keys(manifest.dependencies)) visit(d, pkg);
  assert.ok(seen.size >= 10, `the tree resolved (${seen.size} packages): install the workspace`);
  assert.deepEqual(found.filter((f) => !/ `"prepare": /.test(f)), [], 'scripts npm, pnpm, yarn or bun can run at install');
  const guide = fs.readFileSync(path.join(pkg, '../../docs/guides/existing-app.md'), 'utf8');
  const bullet = /^\* \*\*Nothing of ours runs at install\.\*\*[^]*?\n(?=\* )/m.exec(guide)?.[0] ?? '';
  for (const f of found) assert.ok(bullet.includes(f.split(' ')[0]) && bullet.includes(f.slice(f.indexOf(' ') + 1)), `existing-app.md "Nothing of ours runs at install" names ${f}`);
});

test('the installed CLI and push follow rolldown, independently of workspace tooling', () => {
  assert.equal(manifest.engines?.node, '^20.19.0 || >=22.12.0');
  assert.equal(manifest.engines.node, (installed('rolldown')?.engines as { node: string }).node);
  const lock = readJson(path.join(repo, 'package-lock.json'));
  assert.equal(lock.packages['packages/next-native'].engines.node, manifest.engines.node);
  assert.equal(readJson(path.join(repo, 'packages/push/package.json')).engines?.node, manifest.engines.node);
  assert.equal(lock.packages['packages/push'].engines.node, manifest.engines.node);
  assert.equal(readJson(path.join(repo, 'package.json')).engines?.node, WORKSPACE_MIN);
  // a Node without the flag (Next 16 runs on 20.9+) stopped at "node: bad option" before the bin's own message
  const next = fs.readFileSync(path.join(pkg, 'src/next.cjs'), 'utf8');
  assert.match(next, /spawnSync\(process\.execPath, \[path\.join\(__dirname, '\.\.\/bin\/next-native\.mjs'\), 'publish'/);
  assert.doesNotMatch(next, /--experimental-strip-types/);
});

test('every package in the lockfile accepts the minimum Node (engine-strict: npm ci stops at the first that does not)', () => {
  const semver = createRequire(path.join(repo, 'package.json'))('semver') as { satisfies(v: string, r: string): boolean };
  const lock = readJson(path.join(repo, 'package-lock.json')) as { packages: Record<string, { engines?: { node?: string }; cpu?: string[] }> };
  const min = WORKSPACE_MIN.replace('>=', '');
  // a package npm installs on no arm64 / x64 machine (sharp's win32-ia32 binary) never meets the check
  const refuse = Object.entries(lock.packages)
    .filter(([, p]) => p.engines?.node && !(p.cpu && !p.cpu.some((c) => c === 'x64' || c === 'arm64')))
    .filter(([, p]) => !semver.satisfies(min, p.engines!.node!))
    .map(([k, p]) => `${k.replace(/^.*node_modules\//, '')} ${p.engines!.node}`);
  assert.deepEqual(refuse, [], `npm ci on Node ${min} stops with EBADENGINE: raise the minimum or drop the dependency`);
});

test('the workspace root pins no platform package; engine-strict stops an install on a Node rolldown\'s bindings skip', () => {
  const root = readJson(path.join(repo, 'package.json'));
  const pinned = Object.keys({ ...root.dependencies, ...root.devDependencies, ...root.optionalDependencies }).filter((n) => installed(n)?.os || installed(n)?.cpu);
  assert.deepEqual(pinned, [], 'platform-bound packages in the workspace root (EBADPLATFORM off this Mac)');
  assert.match(fs.readFileSync(path.join(repo, '.npmrc'), 'utf8'), /^engine-strict=true$/m);
  // npm leaves out an optional dependency whose engines the running Node misses, silently: the root's engines must
  // be at least what rolldown's bindings want (^20.19 || >=22.12), so engine-strict refuses before npm drops one
  const binding = Object.keys(installed('rolldown')?.optionalDependencies as object ?? {}).map((n) => installed(n)).find(Boolean);
  if (binding) assert.match(String((binding.engines as { node?: string })?.node), /22\.12/, 'rolldown\'s binding moved its Node floor: update engines');
  assert.ok(!fs.existsSync(path.join(repo, 'pnpm-workspace.yaml')), 'one package manager (npm, package-lock.json)');
});

test('no regular dependency is limited to one os / cpu (npm install must work off an arm64 Mac)', () => {
  const limited = Object.keys(manifest.dependencies ?? {}).filter((name) => {
    const m = installed(name);
    return m && (m.os || m.cpu);
  });
  assert.deepEqual(limited, [], `platform-bound regular dependencies (EBADPLATFORM elsewhere): ${limited.join(', ')}`);
});

test('bin/pack.mjs: .ts paths to .js, exports to .js / .d.ts, README links to GitHub and shipped docs link locally', async () => {
  const { rewriteTsPaths, addJsExtensions, templatedTsPaths, packManifest, relink, REPO_BLOB } = await import('../../../bin/pack.mjs');
  const file = path.join(pkg, 'src/cli/ios/native-inputs.js');
  const compiled = new Set(['src/cli/ios/xcodeproj.ts', 'src/compiler/index.ts', 'src/cli/splash.ts'].map((f) => path.join(pkg, f)));
  assert.equal(rewriteTsPaths(`new URL('xcodeproj.ts', import.meta.url); import('../splash.ts'); path.join(pkgDir, 'src/compiler/index.ts')`, file, compiled),
    `new URL('xcodeproj.js', import.meta.url); import('../splash.js'); path.join(pkgDir, 'src/compiler/index.js')`);
  assert.equal(rewriteTsPaths(`['next.config.ts', 'page.tsx', 'x.d.ts']`, file, compiled), `['next.config.ts', 'page.tsx', 'x.d.ts']`, 'app file names stay');
  // a template the rewrite cannot spell .js (a web island's @next-native/core/platform alias was `../../modules/platform/${p}.ts`)
  assert.deepEqual(templatedTsPaths('new URL(`../../modules/platform/${p}.ts`, import.meta.url); `${route}/page.tsx`; `./${name}.js`'), ['`../../modules/platform/${p}.ts`']);
  const tab = path.join(pkg, 'src/tab-bar/index.js');
  const tabSources = new Set(['src/tab-bar/parts.tsx', 'src/tab-bar/match.ts'].map((f) => path.join(pkg, f)));
  assert.equal(addJsExtensions(`export * as TabBar from './parts';\nexport { tabMatches } from "./match";\nimport x from './other';\nimport y from 'next/link';`, tab, tabSources),
    `export * as TabBar from './parts.js';\nexport { tabMatches } from "./match.js";\nimport x from './other';\nimport y from 'next/link';`);
  const m = packManifest({ name: 'x', scripts: { test: 't' }, devDependencies: { a: '1' }, exports: { './a': { 'next-native': './a.native.ts', types: './types.ts', default: './a.tsx' }, './n': { types: './n.d.ts', default: './n.cjs' } } });
  assert.deepEqual(m.exports, { './a': { 'next-native': './a.native.js', types: './types.d.ts', default: './a.js' }, './n': { types: './n.d.ts', default: './n.cjs' } });
  assert.equal(m.scripts, undefined);
  assert.equal(m.devDependencies, undefined);
  const shipped = (p: string) => (p === 'docs/LIMITS.md' ? 'docs/LIMITS.md' : p === 'packages/next-native/skill/x.md' ? 'skill/x.md' : null);
  assert.equal(relink('[a](LIMITS.md#web)', 'docs/REFERENCE.md', 'docs/REFERENCE.md', shipped), '[a](LIMITS.md#web)');
  assert.equal(relink('[a](../../docs/LIMITS.md#web) [b](skill/x.md) [c](../../docs/PLAN.md) [d](https://x.dev) [e](#here)\n```\n[f](../../docs/PLAN.md)\n```', 'packages/next-native/README.md', 'README.md', shipped),
    `[a](${REPO_BLOB}/docs/LIMITS.md#web) [b](${REPO_BLOB}/packages/next-native/skill/x.md) [c](${REPO_BLOB}/docs/PLAN.md) [d](https://x.dev) [e](#here)\n\`\`\`\n[f](../../docs/PLAN.md)\n\`\`\``);
});

test('push packs a compatible core peer for releases and an exact one for prereleases', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-peer-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'packages/push');
  fs.mkdirSync(cwd, { recursive: true });
  for (const dir of ['docs', 'packages/next-native']) fs.symlinkSync(path.join(repo, dir), path.join(tmp, dir), 'dir');
  for (const file of ['scripts', 'README.md']) fs.cpSync(path.join(repo, 'packages/push', file), path.join(cwd, file), { recursive: true });
  const source = readJson(path.join(repo, 'packages/push/package.json'));
  for (const [version, peer] of [['1.0.0', '^1.0.0'], ['1.0.0-rc.5', '1.0.0-rc.5']]) {
    const file = path.join(cwd, 'package.json');
    const original = JSON.stringify({ ...source, version, peerDependencies: { '@next-native/core': '0.0.0' } });
    fs.writeFileSync(file, original);
    const tar = execFileSync(...packageCommand('npm', ['pack', '--silent']), { cwd, encoding: 'utf8' }).trim();
    const packed = JSON.parse(execFileSync('tar', ['-xOzf', tar, 'package/package.json'], { cwd, encoding: 'utf8' }));
    assert.equal(packed.peerDependencies['@next-native/core'], peer);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
});

test('npm pack: JavaScript, no TypeScript source / test / log; installed, the CLI and every export load from node_modules', { timeout: 600_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-pack-'));
  try {
    // a copy of the package in a repository-shaped folder: prepack writes beside the sources (never this checkout's)
    const copy = path.join(tmp, 'repo/packages/next-native');
    fs.mkdirSync(copy, { recursive: true });
    // APFS clones on macOS (cp -c), a plain copy elsewhere
    const copyInto = (src: string, dir: string) => (process.platform === 'darwin' ? execFileSync('cp', ['-c', '-R', src, dir])
      : fs.cpSync(src, path.join(dir, path.basename(src)), { recursive: true, verbatimSymlinks: true }));
    for (const e of fs.readdirSync(pkg)) if (e !== 'node_modules' && !e.startsWith('.pack')) copyInto(path.join(pkg, e), copy);
    fs.mkdirSync(path.join(tmp, 'repo/docs'));
    for (const e of fs.readdirSync(path.join(repo, 'docs'))) if (/\.md$/.test(e) || e === 'guides' || e === 'pages') copyInto(path.join(repo, 'docs', e), path.join(tmp, 'repo/docs'));
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(tmp, 'repo/node_modules'));
    const pins = { format: 2, nextNative: manifest.version, android: { ndk: 'test', kotlin: 'test', packages: [] } };
    const pinFile = path.join(copy, 'prebuilt.json');
    fs.writeFileSync(pinFile, JSON.stringify({ ...pins, nextNative: manifest.version + '-old' }));
    const stale = spawnSync(process.execPath, ['bin/pack.mjs', 'prepack'], { cwd: copy, encoding: 'utf8' });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /Stale prebuilt.json/);
    fs.writeFileSync(pinFile, JSON.stringify(pins));
    const out = execFileSync(...packageCommand('npm', ['pack', '--json', '--pack-destination', tmp]), { cwd: copy, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const { filename, files: list } = JSON.parse(out)[0] as { filename: string; files: { path: string }[] };
    const files = list.map((f) => f.path);
    assert.equal(filename, 'next-native-core-0.1.0.tgz'.replace('0.1.0', manifest.version));
    assert.ok(!fs.existsSync(path.join(copy, '.pack-state.json')) && !fs.existsSync(path.join(copy, 'src/cli/main.js')), 'postpack left the tree as it was');
    assert.equal(fs.readFileSync(path.join(copy, 'package.json'), 'utf8'), fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'), 'postpack restored package.json');

    assert.deepEqual(files.filter((f) => /(^|\/)(tests?|test-fixtures|Tests|testing)\//.test(f) || /\.test\.(ts|mjs|js)$|test-cache-race/.test(f)), [], 'tests in the package');
    // a JVM crash in a host-dom suite leaves hs_err_pid<n>.log (and replay_pid<n>.log) in the current directory
    assert.deepEqual(files.filter((f) => /\.log$/.test(f)), [], 'logs in the package');
    assert.deepEqual(files.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts')), [], 'TypeScript sources in the package');
    assert.deepEqual(files.filter((f) => /^bin\//.test(f)), ['bin/next-native.mjs']);
    for (const f of ['src/cli/main.js', 'src/cli/android/doctor.mjs', 'src/compiler/index.js', 'src/compiler/index.d.ts', 'src/runtime/islands.js', 'src/next.cjs', 'src/next.d.ts',
      'modules/alert/types.d.ts', 'ios/Runtime/App/NNAppDelegate.swift', 'tailwind.css', 'stamp.json', 'LICENSE', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.txt', 'ios/Vendor/yoga/LICENSE', 'README.md', 'docs/REFERENCE.md', 'docs/pages/quick-start.md', 'docs/guides/existing-app.md', 'docs/LIMITS.md']) {
      assert.ok(files.includes(f), `${f} is missing from the package`);
    }

    // installed: the tarball as node_modules/@next-native/core, its dependencies from this checkout's
    const app = path.join(tmp, 'app');
    const nm = path.join(app, 'node_modules');
    fs.mkdirSync(nm, { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }));
    execFileSync('tar', ['-xzf', path.join(tmp, filename), '-C', nm]);
    fs.mkdirSync(path.join(nm, '@next-native'));
    fs.renameSync(path.join(nm, 'package'), path.join(nm, '@next-native/core'));
    for (const e of fs.readdirSync(path.join(repo, 'node_modules'))) {
      if (!['next-native', '@next-native', '.bin', '.package-lock.json'].includes(e)) fs.symlinkSync(path.join(repo, 'node_modules', e), path.join(nm, e));
    }
    const packed = readJson(path.join(nm, '@next-native/core/package.json'));
    assert.equal(packed.name, '@next-native/core');
    assert.equal(packed.prebuiltBaseUrl, 'https://github.com/Filsommer/next-native/releases/download');
    assert.deepEqual(readJson(path.join(nm, '@next-native/core/prebuilt.json')), pins);
    assert.deepEqual(files.filter(f => /\.(tgz|xcframework|so|jar)(\/|$)/.test(f)), []);
    assert.equal(packed.scripts, undefined, 'no repository scripts in the packed manifest');
    assert.doesNotMatch(JSON.stringify(packed.exports).replaceAll('.d.ts"', ''), /\.tsx?"/, 'exports name a .ts file');

    const env = { PATH: process.env.PATH, HOME: process.env.HOME } as NodeJS.ProcessEnv; // no NODE_OPTIONS: no type stripping
    const node = supportedNode();
    if (node !== process.execPath) {
      // this run's Node is older than the package's minimum: the bin says so
      const old = spawnSync(process.execPath, [path.join(nm, '@next-native/core/bin/next-native.mjs'), '--help'], { cwd: app, env, encoding: 'utf8' });
      assert.equal(old.status, 1);
      assert.match(old.stderr, /next-native: Node 20\.x .*20\.19.*22\.12.*this is v.*nvm install 24.*reinstall/);
    }
    if (!node) return void console.log('# no supported Node here (~/.nvm): the installed package was not loaded');
    const help: SpawnSyncReturns<string> = spawnSync(node, [path.join(nm, '@next-native/core/bin/next-native.mjs'), '--help'], { cwd: app, env, encoding: 'utf8' });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /next-native/);
    // every export resolves to a shipped file and loads, but for the client components' imports of next/link,
    // next/navigation…: Next ships those for bundlers only (no exports map), they load in next build (fresh-app.sh)
    const check = `const pkg = JSON.parse(await (await import('node:fs/promises')).readFile('node_modules/@next-native/core/package.json', 'utf8'));
      const bad = [];
      for (const sub of Object.keys(pkg.exports)) {
        const url = import.meta.resolve('@next-native/core' + sub.slice(1));
        if (/\.(css|json)$/.test(sub)) continue;
        try { await import(url); } catch (e) { if (!/node_modules\\/next\\/[a-z-]+' imported from/.test(String(e.message))) bad.push(sub + ': ' + e.message.split('\\n')[0]); }
      }
      if (bad.length) { console.error(bad.join('\\n')); process.exit(1); }
      console.log('ok');`;
    for (const conditions of [[], ['--conditions=next-native']] as string[][]) {
      const r: SpawnSyncReturns<string> = spawnSync(node, [...conditions, '--input-type=module', '-e', check], { cwd: app, env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${conditions.join(' ') || 'default'}: ${r.stderr}`);
    }

    // The installed runtime's absolute imports under node_modules trigger the lookup of package aliases by file.
    const compiler = createRequire(path.join(app, 'package.json')).resolve('@next-native/core/compiler');
    const { buildIslands } = await import(pathToFileURL(compiler).href) as typeof import('../../compiler/index.ts');
    for (const platform of ['ios', 'android'] as const) await checkConfigAliases(app, buildIslands, platform);

    // Both an unresolved paths import and a missing alias target must still fail.
    for (const specifier of ['@/lib/missing', '@/lib/charts/missing']) {
      fs.writeFileSync(path.join(app, 'app/x.tsx'), `"use client"; import "${specifier}";`);
      const missing = await buildIslands({ projectDir: app, outFile: path.join(app, 'out/dev.js'), mode: 'dev' });
      assert.ok(!missing.ok && missing.error?.includes(specifier), missing.error);
    }

    // every relative link of a shipped markdown file opens a shipped file
    const broken: string[] = [];
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      let fence = false;
      for (const line of fs.readFileSync(path.join(nm, '@next-native/core', f), 'utf8').split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
        if (fence) continue;
        for (const [, t] of line.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
          assert.doesNotMatch(t, /(?:^|\/)(?:SPEC\.md|reports\/)/i, f);
          if (f === 'README.md') assert.ok(t.startsWith('https://github.com/Filsommer/next-native/'), t);
          if (/^([a-z][a-z0-9+.-]*:|#)/i.test(t)) continue;
          const target = path.join(nm, '@next-native/core', path.dirname(f), decodeURI(t.split('#')[0]));
          if (!fs.existsSync(target)) broken.push(`${f}: ${t}`);
        }
      }
    }
    assert.deepEqual(broken, [], 'broken links in the package');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
