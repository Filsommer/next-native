// The moving window of two Next minors (compiler/next-version.ts): the range check
// against npm's own semver, build's stop and its way around, and that package.json, the docs and the 16.4-only code's
// markers say the same as the one source. A new minor's track edits the source and follows what fails here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NEXT_INSTALL, NEXT_MINORS, NEXT_NEWEST_MINOR, NEXT_RANGE, NEXT_VERIFIED, nextSupport } from '../../compiler/next-version.ts';
import { requireSupportedNext } from '../link.ts';
import { installStarter } from '../create.ts';
import { recordedStarter } from './recorded-starter.ts';
import { repoGitEnv } from '../../compiler/test/repo-git.ts';

const pkg = fileURLToPath(new URL('../../../', import.meta.url));
const repo = path.join(pkg, '../..');
// Tests of the working repository's planning docs, reports and private apps skip where those are absent (the public
// export: scripts/public-export).
const WORKING_REPO = !fs.existsSync(path.join(repo, 'examples/landing')) && 'the working repository\'s apps are not here';
const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8');

function app(next: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-window-'));
  for (const [name, version] of [['next', next], ['react', '19.3.1']]) {
    fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  }
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { next, react: '19.3.1' } }));
  return dir;
}

test('the range check: inside, below, above, prereleases, as npm reads the peer range', () => {
  const semver = createRequire(import.meta.url)('semver') as { satisfies(v: string, r: string): boolean };
  const want: Record<string, ReturnType<typeof nextSupport>> = {
    '16.4.5': 'ok', '16.4.6': 'ok', '16.4.12': 'ok', '16.5.0': 'ok', '16.5.31': 'ok', '16.5.0+patched-1': 'ok',
    '15.5.9': 'below', '16.3.6': 'below', '16.4.4': 'below', '16.4.0-canary.12': 'below',
    '16.6.0': 'above', '16.10.0': 'above', '17.0.0': 'above', '16.6.0-canary.1': 'above',
    '16.4.5-canary.0': 'prerelease', '16.5.0-rc.6': 'prerelease', '16.5.1-canary.3': 'prerelease',
  };
  for (const [v, s] of Object.entries(want)) {
    assert.equal(nextSupport(v), s, v);
    assert.equal(semver.satisfies(v, NEXT_RANGE), s === 'ok', `${v} in "${NEXT_RANGE}" (semver)`);
  }
  // what Next's codemod is given: it installs the highest match, so later patches of the newest minor and nothing after
  assert.deepEqual(['16.4.6', '16.5.0', '16.5.31', '16.5.1-canary.3', '16.6.0'].filter((v) => semver.satisfies(v, NEXT_NEWEST_MINOR)), ['16.5.0', '16.5.31']);
});

test('build, run, preview and bench stop on a Next outside the range, unless told to go on; supported patches pass', () => {
  for (const v of ['16.4.5', '16.5.0', '16.5.31']) {
    const dir = app(v);
    requireSupportedNext(dir, 'build', {});
    fs.rmSync(dir, { recursive: true });
  }
  for (const [v, fix] of [['16.4.4', /upgrade with npm install next@~16\.5\.0\n/], ['15.5.9', /codemod@latest upgrade 16\.5 --/], ['16.5.1-canary.3', /install a supported Next/],
    ['16.6.0', /update next-native \(npm install @next-native\/core@latest\) or install a supported Next \(npm install next@~16\.5\.0\)\n/]] as const) {
    const dir = app(v);
    assert.throws(() => requireSupportedNext(dir, 'build', {}), (e: Error) => {
      assert.ok(e.message.startsWith(`build: next ${v} (next-native supports ${NEXT_RANGE}): `), e.message);
      assert.match(e.message, fix);
      assert.match(e.message, /--allow-unsupported-next/);
      return true;
    });
    requireSupportedNext(dir, 'build', { NN_ALLOW_UNSUPPORTED_NEXT: '1' });
    fs.rmSync(dir, { recursive: true });
  }
  // the command itself: stops first; with the flag it goes past (and fails later: the fake next cannot build)
  const dir = app('16.6.0');
  const { NN_ALLOW_UNSUPPORTED_NEXT: _, NN_APP: __, ...env } = process.env;
  const run = (...a: string[]) => { const r = spawnSync(process.execPath, [path.join(pkg, 'bin/next-native.mjs'), ...a], { cwd: dir, env, encoding: 'utf8' }); return r.stdout + r.stderr + r.status; };
  for (const c of ['build', 'run', 'preview', 'bench']) assert.match(run(c, 'android'), new RegExp(`${c}: next 16\\.6\\.0 \\(next-native supports [\\s\\S]*1$`));
  const past = run('build', 'nothing', '--allow-unsupported-next');
  assert.doesNotMatch(past, /next 16\.6\.0|unknown option/);
  assert.match(past, /nothing/);
  fs.rmSync(dir, { recursive: true });
});

test('create recognises the recorded default page for NEXT_INSTALL', (t) => {
  assert.equal(NEXT_INSTALL, '~16.5.0',
    `Refresh cli/test/create-next-app from create-next-app@${NEXT_INSTALL} --yes --app --use-npm --skip-install, then update this pin`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-starter-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = recordedStarter(dir);
  installStarter(dir, []);
  assert.ok(fs.existsSync(path.join(app, 'hello/page.tsx')), 'create no longer recognises the default TypeScript + Tailwind starter');
});

test('the public and package quick starts use the newest verified create-next-app', () => {
  const expected = NEXT_VERIFIED.at(-1);
  const overlay = 'scripts/public-export/overlay/framework/README.md';
  const publicGuide = fs.existsSync(path.join(repo, overlay)) ? overlay : 'README.md';
  for (const file of [publicGuide, 'packages/next-native/README.md']) {
    const versions = [...read(file).matchAll(/\bnpx create-next-app(?:@([^\s`]+))?/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(versions)], [expected], file);
  }
});

test('one source: package.json\'s peer range, the docs\' numbers, the workspace apps', { skip: WORKING_REPO }, () => {
  assert.equal(JSON.parse(read('packages/next-native/package.json')).peerDependencies.next, NEXT_RANGE);
  assert.equal(JSON.parse(read('package-lock.json')).packages['packages/next-native'].peerDependencies.next, NEXT_RANGE);
  const verified = NEXT_VERIFIED.join(' and ');
  for (const [file, ...texts] of [
    ['packages/next-native/README.md', verified, NEXT_RANGE, `next@${NEXT_INSTALL}`, `upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`],
    ['docs/LIMITS.md', verified, NEXT_RANGE, `next@${NEXT_INSTALL}`, `upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`],
    ['docs/guides/existing-app.md', verified, NEXT_RANGE, `next@${NEXT_INSTALL}`, `upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`],
    ['docs/REFERENCE.md', `next@${NEXT_INSTALL}`, NEXT_RANGE, `upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`],
    ['packages/next-native/skill/next-native/SKILL.md', verified, NEXT_RANGE, `next@${NEXT_INSTALL}`],
    ['packages/next-native/skill/next-native/references/cli-and-config.md', NEXT_RANGE, `next@${NEXT_INSTALL}`, `upgrade ${NEXT_NEWEST_MINOR} --skip-adoption`],
    ['packages/next-native/skill/next-native/references/debugging.md', NEXT_RANGE],
    ['examples/landing/lib/content.ts', verified],
  ]) for (const t of texts) assert.ok(read(file).replace(/\s+/g, ' ').includes(t), `${file} does not say "${t}"`);
  // the guide's table: this release's line; other releases' lines keep their own numbers
  const guide = 'docs/guides/existing-app.md', release = JSON.parse(read('packages/next-native/package.json')).version.split('.').slice(0, 2).join('.');
  const rows = read(guide).split('\n').filter((l) => /^\| \d+\.\d+ \| `>=/.test(l));
  assert.deepEqual(rows.filter((l) => l.startsWith(`| ${release} |`)), [`| ${release} | \`${NEXT_RANGE}\` | ${verified} |`], `${guide}: the table's line of ${release}`);
  const docs = ['packages/next-native/README.md', 'README.md', 'docs/LIMITS.md', 'docs/REFERENCE.md', 'docs/SPEC.md',
    ...fs.readdirSync(path.join(repo, 'docs/guides')).filter((f) => f.endsWith('.md')).map((f) => `docs/guides/${f}`),
    ...['SKILL.md', ...fs.readdirSync(path.join(pkg, 'skill/next-native/references')).map((f) => `references/${f}`)].map((f) => `packages/next-native/skill/next-native/${f}`)];
  for (const f of docs) {
    const text = (f === guide ? read(f).split('\n').filter((l) => !rows.includes(l)).join('\n') : read(f)).replace(/\s+/g, ' ');
    // every one of them, not one per file
    for (const [literal, want] of [
      [/>= ?\d+\.\d+\.\d+ < ?\d+\.\d+(?:\.\d+)?/g, NEXT_RANGE],
      [/(?<=next@)~\d[\w.]*\w/g, NEXT_INSTALL],
      [/(?<=codemod(?:@latest)? upgrade )[^\s`)]+/g, NEXT_NEWEST_MINOR],
      [/\d+\.\d+\.\d+ and \d+\.\d+\.\d+(?= verified)/g, verified],
    ] as const) assert.deepEqual([...new Set(text.match(literal))].filter((m) => m !== want), [], `${f} says another number than "${want}"`);
    // no advice that a later minor would answer
    assert.doesNotMatch(text, /next@\^16|next@latest/, f);
  }
  for (const a of ['apps/demo', 'examples/shop', 'examples/demo-app', 'examples/landing', 'examples/client-only']) {
    const { next } = JSON.parse(read(`${a}/package.json`)).dependencies;
    assert.equal(nextSupport(next), 'ok', `${a}: next ${next}`);
  }
});

test(`the code only the oldest minor needs is marked, and no marker is left of a minor outside ${NEXT_MINORS}`, () => {
  const oldest = NEXT_VERIFIED[0].split('.').slice(0, 2).join('.');
  const { stdout, status } = spawnSync('git', ['grep', '-hoE', 'NEXT-[0-9]+\\.[0-9]+-ONLY', '--', 'packages', ':!packages/next-native/src/compiler/next-version.ts'], { cwd: repo, env: repoGitEnv, encoding: 'utf8' });
  assert.ok(status === 0 || status === 1, 'git grep completed');
  assert.deepEqual([...new Set(stdout.split('\n'))].filter((m) => m && m !== `NEXT-${oldest}-ONLY`), [], 'delete that code (the window moved): git grep NEXT-');
});
