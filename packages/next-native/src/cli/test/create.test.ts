// `next-native create`: create-next-app's app plus our dependency and config.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addNextNative, appIdentity, create, createNextAppArgs, installStarter, nextNativeSpec } from '../create.ts';
import { recordedStarter } from './recorded-starter.ts';
import { NEXT_INSTALL } from '../../compiler/next-version.ts';
import { pkgDir } from '../project.ts';
import { run } from '../util/exec.ts';
import { packageCommand } from '../util/package-command.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nn-create-'));

function checkScreens(app: string) {
  const page = fs.readFileSync(path.join(app, 'page.tsx'), 'utf8');
  assert.match(page, /from ["']next\/link["']/);
  assert.match(page, /<Link\b[^>]*href=["']\/hello["']/);
  assert.ok(fs.statSync(path.join(app, 'hello/page.tsx')).isFile());
  assert.match(fs.readFileSync(path.join(app, 'pick-photo.tsx'), 'utf8'), /<input\b[^>]*type=["']file["']/);
}

test('create recognises the default page in src/app with CRLF', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = recordedStarter(dir, true);
  const page = path.join(app, 'page.tsx');
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/\r?\n/g, '\r\n'));
  installStarter(dir, ['--import-alias', '~/*']);
  checkScreens(app);
});

for (const [change, edit] of Object.entries({
  metadata: (page: string) => page + 'export const metadata = { title: "Keep me" };\n',
  section: (page: string) => page.replace('</main>', '<section>Keep me</section></main>'),
  wording: (page: string) => page.replace('Deploy Now', 'Launch'),
  classes: (page: string) => page.replace('bg-zinc-50', 'bg-red-50'),
})) {
  test(`create preserves a custom page with Next's logos and links: ${change}`, (t) => {
    const dir = tmp();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const app = recordedStarter(dir);
    const page = path.join(app, 'page.tsx');
    const custom = edit(fs.readFileSync(page, 'utf8'));
    fs.writeFileSync(page, custom);
    const files = fs.readdirSync(app);
    installStarter(dir, []);
    assert.equal(fs.readFileSync(page, 'utf8'), custom);
    assert.deepEqual(fs.readdirSync(app), files);
  });
}

for (const options of [['--empty'], ['--js'], ['--javascript'], ['--no-tailwind'], ['--api'],
  ['--example', 'hello-world'], ['-e', 'hello-world'], ['--example=hello-world'], ['-ehello-world']]) {
  test(`create keeps even a matching page with ${options.join(' ')}`, (t) => {
    const dir = tmp();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const app = recordedStarter(dir);
    const page = fs.readFileSync(path.join(app, 'page.tsx'));
    const files = fs.readdirSync(app);
    installStarter(dir, options);
    assert.deepEqual(fs.readdirSync(app), files);
    assert.deepEqual(fs.readFileSync(path.join(app, 'page.tsx')), page);
  });
}

for (const change of ['other page', 'missing logo', 'no Tailwind', 'existing hello', 'existing picker', 'read failed', 'rename failed']) {
  test(`create leaves no partial starter: ${change}`, (t) => {
    const dir = tmp();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const app = recordedStarter(dir);
    if (change === 'other page') fs.writeFileSync(path.join(app, 'page.tsx'), 'export default function Home() { return null; }');
    if (change === 'missing logo') fs.unlinkSync(path.join(dir, 'public/next.svg'));
    if (change === 'no Tailwind') fs.writeFileSync(path.join(app, 'globals.css'), '');
    if (change === 'existing hello') fs.mkdirSync(path.join(app, 'hello'));
    if (change === 'existing picker') fs.writeFileSync(path.join(app, 'pick-photo.tsx'), 'mine');
    const snapshot = () => fs.readdirSync(app, { recursive: true, encoding: 'utf8' }).sort().map((name) => {
      const file = path.join(app, name);
      return [name, fs.statSync(file).isFile() && fs.readFileSync(file)];
    });
    const before = snapshot();
    if (change === 'read failed') t.mock.method(fs, 'readFileSync', () => { throw new Error('unreadable'); }, { times: 1 });
    if (change === 'rename failed') t.mock.method(fs, 'renameSync', () => { throw new Error('read only'); });
    installStarter(dir, []);
    assert.deepEqual(snapshot(), before);
  });
}

test('create runs the official create-next-app at the newest supported Next, never latest', () => {
  assert.deepEqual(createNextAppArgs('my-app', 'pnpm', ['--src-dir']),
    ['--yes', `create-next-app@${NEXT_INSTALL}`, 'my-app', '--yes', '--app', '--use-pnpm', '--src-dir', '--skip-install']);
  assert.match(NEXT_INSTALL, /^~\d+\.\d+\.\d+$/);
  assert.ok(!fs.existsSync(path.join(pkgDir, 'template')), 'no copy of an app for us to maintain');
});

test('create keeps what create-next-app wrote and adds the dependency, the name and the ids', () => {
  const dir = path.join(tmp(), 'Trip Planner');
  fs.mkdirSync(dir);
  const theirs = { name: 'trip-planner', scripts: { dev: 'next dev' }, dependencies: { next: '16.5.3', react: '19.3.1' }, devDependencies: { typescript: '^5' } };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(theirs));
  addNextNative(dir, {});
  const { dependencies, ...rest } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  // from this checkout: a declared local dependency, as `link` writes it
  assert.deepEqual(dependencies, { '@next-native/core': `file:${path.relative(dir, fs.realpathSync(pkgDir))}`, ...theirs.dependencies });
  assert.deepEqual({ ...rest, dependencies: theirs.dependencies }, theirs);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8')),
    { name: 'Trip Planner', ios: { bundleId: 'com.example.tripplanner' }, android: { applicationId: 'com.example.tripplanner' } });
});

test('create needs the folder first', async () => {
  await assert.rejects(create([]), /usage: next-native create <dir>/);
  await assert.rejects(create(['--src-dir', 'my-app']), /usage: next-native create <dir>/);
});

test('create protects existing files even when create-next-app would exit successfully without scaffolding', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of ['package.json', 'next-native.config.json', 'README.md']) {
    const target = path.join(dir, file);
    fs.writeFileSync(target, '{}');
    await assert.rejects(create([dir, '--version', '--no-install']), /not empty/);
    assert.equal(fs.readFileSync(target, 'utf8'), '{}');
    fs.unlinkSync(target);
  }
});

test('create rejects conflicting manager selections before starting a download', async () => {
  await assert.rejects(create(['my-app', '--use-yarn', '--use-npm']), /one package manager/);
});

test('the next-native dependency: the npx -p tarball, else this checkout, else the registry package', () => {
  const dir = tmp();
  const tgz = path.join(dir, 'next-native-0.1.0.tgz');
  fs.writeFileSync(tgz, '');
  assert.equal(nextNativeSpec(path.join(dir, 'app'), { npm_config_package: tgz }), `file:${tgz}`);
  assert.equal(nextNativeSpec(path.join(dir, 'app'), { npm_config_package: path.join(dir, 'missing.tgz') }), `file:${path.relative(path.join(dir, 'app'), fs.realpathSync(pkgDir))}`);
  const installed = path.join(dir, 'node_modules/@next-native/core');
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(installed, 'package.json'), '{"version":"0.2.1"}');
  assert.equal(nextNativeSpec(path.join(dir, 'app'), {}, installed), '^0.2.1');
  // the private preview (`npx -p @next-native/core@npm:@next-native/core-preview@… next-native create`): installed
  // under its own name, so the app's dependency is an alias of it, not @next-native/core (404 on the registry)
  fs.writeFileSync(path.join(installed, 'package.json'), '{"name":"@next-native/core-preview","version":"0.1.0-alpha.2"}');
  assert.equal(nextNativeSpec(path.join(dir, 'app'), {}, installed), 'npm:@next-native/core-preview@^0.1.0-alpha.2');
});

test('app identity from the folder name', () => {
  assert.deepEqual(appIdentity('/x/my-app'), { name: 'My App', id: 'com.example.myapp' });
  assert.deepEqual(appIdentity('/x/2048_game'), { name: '2048 Game', id: 'com.example.game' });
  assert.deepEqual(appIdentity('/x/___'), { name: 'My App', id: 'com.example.app' });
});

test('Windows create passes the directory and options literally through scaffold, install and init', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = path.join(root, 'argv');
  const fixture = path.join(root, 'fixture');
  recordedStarter(fixture);
  const npm = path.join(root, 'tools & helpers', 'npm-cli.js');
  fs.mkdirSync(path.dirname(npm));
  fs.writeFileSync(npm, `
    const fs = process.getBuiltinModule('fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(process.env.RECORD, JSON.stringify(args) + '\\n');
    if (args[0] === 'install') {
      const deps = require(process.cwd() + '/package.json').dependencies;
      const cli = deps['create-next-app'] === '${NEXT_INSTALL}' ? 'create-next-app/dist/index.js' : '@next-native/core/bin/next-native.mjs';
      fs.mkdirSync('node_modules/' + cli.slice(0, cli.lastIndexOf('/')), {recursive: true});
      fs.copyFileSync(process.argv[1], 'node_modules/' + cli);
    } else if (args[0] !== 'init') {
      fs.cpSync(process.env.FIXTURE, args[0], {recursive: true});
      fs.writeFileSync(args[0] + '/package.json', '{}');
    }
  `);
  const folder = process.platform === 'win32' ? "it's here" : 'a "quoted" folder';
  const dir = path.join(root, `spaces & echo surprise & %PATH% ^ (${folder})`, 'app');
  const options = ['--import-alias', '"quoted" & %TEMP% ^ (x)/*'];
  await create([dir, ...options], 'win32', { npm_execpath: npm, RECORD: record, FIXTURE: fixture });
  checkScreens(path.join(dir, 'app'));
  assert.deepEqual(fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [
    ['install', '--ignore-scripts'], createNextAppArgs(dir, 'npm', options).slice(2),
    ['install', '--no-audit', '--no-fund'], ['init'],
  ]);
});

test('Windows uses only a matching caller, else the installed manager, without a shell', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = (name: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'console.log(JSON.stringify(process.argv.slice(1)))');
    return file;
  };
  const npm = stub('node_modules/npm/bin/npm-cli.js');
  const pnpm = stub('dlx/pnpm.cjs');
  const yarn = stub('node_modules/corepack/dist/yarn.js');
  stub('yarn.cmd');
  const bun = stub('bun.exe');
  const env = { Path: root, npm_execpath: pnpm };
  const arg = 'a "quoted" & %PATH% ^ (folder)\\';
  for (const [pm, file] of [['npm', npm], ['pnpm', pnpm], ['yarn', yarn]]) {
    const { stdout } = await run(pm, ['install', arg], { env }, 'win32');
    assert.deepEqual(JSON.parse(stdout), [file, 'install', arg]);
  }
  assert.deepEqual(packageCommand('bun', [arg], env, 'win32'), [bun, [arg]]);
  for (const platform of ['darwin', 'linux'] as const) {
    for (const cmd of ['npx', 'npm', 'pnpm', 'yarn', 'bun']) assert.deepEqual(packageCommand(cmd, [arg], env, platform), [cmd, [arg]]);
  }
});

for (const pm of ['pnpm', 'yarn']) test(`Windows runs Corepack's ${pm} without enabled shims`, async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist', pm + '.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  const env = { COREPACK_ROOT: root, PATH: '', npm_execpath: path.join(root, 'dist/corepack.js') };
  const args = ['install', 'a & %PATH%'];
  const { stdout } = await run(pm, args, { env }, 'win32');
  assert.deepEqual(JSON.parse(stdout), args);
});

test('missing scaffolder reports the launch error without guessing a network failure', async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await assert.rejects(create([path.join(root, 'app')], 'linux', { PATH: root }), /spawn npx ENOENT\n\nNo app was created\.$/);
});
