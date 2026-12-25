// onboarding-guide-existing-app: docs/guides/existing-app.md and the CLI lines that point into it. Every
// `guide('<anchor>')` in the CLI (and `existing-app.md#<anchor>` in bin/) names a heading of the guide; the guide's
// relative links resolve; doctor's Node / package manager / version rows, dev's Node hint and the "not a Next app"
// error end with the anchor.
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/existing-app-guide.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nodeCheck, packageManagerCheck } from '../commands/doctor.ts';
import { nextErrorHint } from '../dev/next-errors.ts';
import { requireNextApp } from '../link.ts';
import { guide } from '../util/guide.ts';

const PKG = fileURLToPath(new URL('../../../', import.meta.url));
const GUIDE = path.resolve(PKG, '../../docs/guides/existing-app.md');
const text = fs.readFileSync(GUIDE, 'utf8');

/** GitHub's heading ids: lower case, punctuation dropped, spaces to hyphens. */
const slugs = new Set(text.split('\n').filter((l) => /^#{1,4} /.test(l))
  .map((l) => l.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')));

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? (e.name === 'test' ? [] : files(path.join(dir, e.name))) : [path.join(dir, e.name)]));

test('every anchor the CLI prints is a heading of the guide', () => {
  const used = new Set<string>();
  for (const f of [...files(path.join(PKG, 'src/cli')), ...files(path.join(PKG, 'bin'))]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/guide\('([a-z0-9-]+)'\)|existing-app\.md#([a-z0-9-]+)/g)) used.add(m[1] ?? m[2]);
  }
  for (const a of ['node', 'package-manager', 'install', 'upgrade-to-next-16', 'unstyled', 'prerequisites']) assert.ok(used.has(a), `the CLI uses #${a}`);
  for (const a of used) assert.ok(slugs.has(a), `docs/guides/existing-app.md has no heading for #${a} (headings: ${[...slugs].join(', ')})`);
});

test("the guide's relative links and own anchors resolve", () => {
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    const [file, anchor] = target.split('#');
    if (!file) { assert.ok(slugs.has(anchor), `#${anchor}`); continue; }
    assert.ok(fs.existsSync(path.resolve(path.dirname(GUIDE), file)), target);
  }
});

test('the package ships the guide (bin/pack.mjs) and guide() points at the copy the user can open', async () => {
  const { SHIPPED_DOCS } = await import('../../../bin/pack.mjs');
  assert.ok(SHIPPED_DOCS.includes('docs/guides/existing-app.md'), 'packed at docs/guides/existing-app.md');
  assert.equal(guide('node', PKG), 'guide: ../../docs/guides/existing-app.md#node', 'a checkout: relative to the working directory');
  const store = '/w/node_modules/.pnpm/@next-native+core@file+next-native-core-0.1.0.tgz/node_modules/@next-native/core/';
  assert.equal(guide('unstyled', '/w/apps/web', store), 'guide: node_modules/@next-native/core/docs/guides/existing-app.md#unstyled', 'an installed package');
});

test('doctor and dev failures end with their section', () => {
  assert.match(nodeCheck('v22.9.0').fix!, /existing-app\.md#node$/);
  assert.match(nodeCheck('v22.5.0').fix!, /existing-app\.md#node$/);
  assert.equal(nodeCheck('v24.18.0').fix, undefined);
  const pm = packageManagerCheck({ name: 'pnpm', version: '9.15.9', file: '/w/package.json' }, '7.26.1').fix!;
  assert.match(pm, /EACCES on \/usr\/local\/bin/);
  assert.match(pm, /npm i -g pnpm@9/);
  assert.match(pm, /existing-app\.md#package-manager$/);
  // Node 26 (the LTS since 2026-10) ships no corepack: the fix installs it first (vela-readme-replay)
  assert.match(packageManagerCheck({ name: 'pnpm', version: '9.15.9', file: '/w/package.json' }, '7.26.1', '26.13.1').fix!, /npm i -g corepack && corepack enable/);
  assert.doesNotMatch(packageManagerCheck({ name: 'pnpm', version: '9.15.9', file: '/w/package.json' }, '7.26.1', '24.18.0').fix!, /npm i -g corepack/);
  // the user's Mac: pnpm's standalone 7.26.1 in PNPM_HOME, first on the PATH (before nvm's bin and corepack's shim)
  const home = packageManagerCheck({ name: 'pnpm', version: '9.15.9', file: '/w/package.json' }, '7.26.1', '26.13.1', '/Users/u/Library/pnpm/pnpm', '/Users/u/Library/pnpm').fix!;
  assert.match(home, /pnpm's own install \(\/Users\/u\/Library\/pnpm\/pnpm\)[\s\S]*pnpm add -g pnpm@9 updates it/);
  assert.match(home, /existing-app\.md#package-manager$/);
  assert.match(packageManagerCheck({ name: 'pnpm', version: '9.15.9', file: '/w/package.json' }, '7.26.1', '26.13.1', '/opt/homebrew/bin/pnpm', '/Users/u/Library/pnpm').fix!, /corepack enable/);
  assert.match(nextErrorHint('Error: require() of ES Module x not supported', 'v22.9.0')!, /existing-app\.md#node$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-guide-'));
  try {
    assert.throws(() => requireNextApp(dir, 'dev'), /has no package\.json[\s\S]*existing-app\.md#install$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// onboarding-guide-existing-app (fix): the pnpm upgrade path on pnpm >= 11 (codemod 16.4.6 writes its overrides to a
// new apps/web/pnpm-workspace.yaml, and pnpm 11+ ignores package.json's "pnpm" field), and a `pnpm why` check that
// reads both output formats (scripts:).
test('the pnpm workspace upgrade covers pnpm 9-10 and pnpm >= 11, and its why check reads both formats', () => {
  const start = text.indexOf('### A pnpm workspace (Turborepo)');
  const section = text.slice(start, text.indexOf('\n## ', start));
  assert.match(section, /pnpm 9 and 10/, 'names the pnpm versions of the package.json path');
  assert.match(section, /pnpm 11 and later/, 'has a pnpm >= 11 path');
  assert.match(section, /rm apps\/web\/pnpm-workspace\.yaml/, "removes the codemod's nested workspace file");
  assert.match(section, /# pnpm-workspace\.yaml at the workspace root\noverrides:\n {2}react: 19\.3\.1/, 'overrides in the root pnpm-workspace.yaml');
  assert.match(section, /ERR_PNPM_IGNORED_BUILDS[\s\S]*pnpm approve-builds sharp/, "pnpm 11+'s first install stop");
  assert.match(section, /@next\/codemod@latest middleware-to-proxy \. --force/, 'runs the transforms the failed codemod skipped');
  // The guide's command, run on what pnpm 9 and pnpm 12 (and 10) print (pnpm why -r @types/react in the scratch workspace).
  const cmd = /pnpm why -r @types\/react \| grep -oE "([^"]+)"/.exec(section);
  assert.ok(cmd, 'the section has the pnpm why check');
  const re = new RegExp(cmd[1].replace(/\[0-9\.\]/g, '[0-9.]'), 'g');
  const pnpm9 = 'Legend: production dependency, optional only, dev only\n\nweb@0.1.0 /w/apps/web (PRIVATE)\n\ndevDependencies:\n@types/react 19.3.0\n@types/react-dom 19.3.0\n└── @types/react 19.3.0 peer\n\n@mono/ui@0.0.0 /w/packages/ui (PRIVATE)\n\ndevDependencies:\n@types/react 19.3.0\n';
  const pnpm12 = '@types/react@19.3.0\n├── @mono/ui@0.0.0 (devDependencies)\n├─┬ @types/react-dom@19.3.0\n│ └── web@0.1.0 (devDependencies)\n└── web@0.1.0 (devDependencies)\n\nFound 1 version of @types/react\n';
  for (const [name, out] of [['pnpm 9', pnpm9], ['pnpm 12', pnpm12]] as const) {
    const found = [...new Set(out.match(re) ?? [])];
    assert.equal(found.length, 1, `${name}: one line from ${cmd[1]} (got ${JSON.stringify(found)})`);
    assert.match(found[0], /^@types\/react[ @]19\.3\.0$/, name);
  }
});
