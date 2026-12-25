// islands-dev-restart: a dev session starts from the last session's bundle when nothing it was built from changed
// (islands-dev.ts `<outFile>.inputs.json`): the shells get it at once instead of after the whole build
// (dev-launch-latency). A client module edited, or a file added beside one (a .native variant), while no session ran:
// built as before.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/islands-dev-restart.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { clientEnv } from '../next-config.ts';
import { watchSequence, within } from './within.ts';

watchSequence();
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-idr-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('dev restart: the last bundle while nothing changed; a client edit or a new variant file builds again', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'project-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  };
  write('package.json', '{ "name": "idr", "private": true }\n');
  write('app/a.tsx', '"use client";\nimport { Label } from "../lib/label";\nexport default function A() { return <b><Label /></b>; }\n');
  write('lib/label.tsx', 'export function Label() { return <i>label-first</i>; }\n');
  write('app/page.tsx', 'export default function Page() { return <p>server</p>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  const session = async () => {
    const rebuilds: { ok: boolean; error?: string }[] = [];
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => rebuilds.push(r) });
    const served = w.read?.();
    await w.close!(); // (waits for the engine's first build)
    return { w, served, rebuilds, bundle: fs.readFileSync(outFile) };
  };

  const first = await session();
  assert.ok(first.w.ok, first.w.error);
  assert.equal(first.served, undefined, 'a first session builds');
  assert.ok(first.bundle.includes('label-first'));
  assert.ok(fs.existsSync(outFile + '.inputs.json'), 'the build is recorded');

  // nothing changed: the last bundle at once, the engine's build is the same bytes (no rebuild told to the shells)
  const again = await session();
  assert.ok(again.served, 'the restart starts from the last bundle');
  assert.ok(again.served.equals(first.bundle));
  assert.ok(again.bundle.equals(first.bundle));
  assert.deepEqual(again.rebuilds, []);

  // from the last bundle, the engine waits for `startAfter` (the companion: the first bundle check); closed before it
  // settles, it never starts
  {
    const recorded = () => fs.statSync(outFile + '.inputs.json').mtimeMs; // (the engine's first build records itself)
    const before = recorded();
    let open: () => void = () => {};
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, startAfter: new Promise<void>((r) => (open = r)) });
    assert.ok(w.read?.().equals(first.bundle));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(recorded(), before, 'no build before startAfter');
    open();
    await new Promise((r) => setTimeout(r, 50));
    await w.close!(); // (the engine's build, now started, is awaited)
    assert.ok(recorded() > before, 'built after startAfter');
    const never = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, startAfter: new Promise<void>(() => {}) });
    await never.close!(); // returns: nothing started
  }

  // a server component edited (no module of the islands): still the last bundle
  write('app/page.tsx', 'export default function Page() { return <p>server edited</p>; }\n');
  assert.ok((await session()).served, 'a server-only edit keeps the last bundle');

  // a module of a client component edited while no session ran: built again
  await new Promise((r) => setTimeout(r, 20));
  write('lib/label.tsx', 'export function Label() { return <i>label-edited</i>; }\n');
  const edited = await session();
  assert.equal(edited.served, undefined, 'an edited module builds again');
  assert.ok(edited.bundle.includes('label-edited'));

  // a variant beside a module (it resolves instead): built again
  assert.ok((await session()).served, 'recorded again after the edit');
  write('lib/label.native.tsx', 'export function Label() { return <i>label-native</i>; }\n');
  const variant = await session();
  assert.equal(variant.served, undefined, 'a new file beside a module builds again');
  assert.ok(variant.bundle.includes('label-native'));

  // a client module added during a session comes as a patch (as next dev's route manifests name a package's): the next
  // session's set has it, and so does the record, written again with the bundle that has it
  {
    let patched: () => void = () => {};
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onPatched: () => patched() });
    try {
      // A cached session can return while its engine is still starting. Wait for the
      // existing entry before testing the patch that grows it.
      assert.ok((await within(w.ensure!('[project]/app/a.tsx'), 180, 'engine did not start')).present);
      const at = fs.statSync(outFile + '.inputs.json').mtimeMs;
      const added = new Promise<void>((resolve) => (patched = resolve));
      write('app/c.tsx', '"use client";\nexport default function C() { return <u>c-added</u>; }\n');
      await within(added, 180, 'no patch for app/c.tsx');
      for (let i = 0; i < 600 && !(fs.existsSync(outFile + '.inputs.json') && fs.statSync(outFile + '.inputs.json').mtimeMs > at); i++) await new Promise((r) => setTimeout(r, 100));
    } finally {
      await w.close!();
    }
  }
  const grown = await session();
  assert.ok(grown.served?.includes('c-added'), 'the session after a patched-in module starts from the bundle that has it');
  assert.deepEqual(grown.rebuilds, [], 'its build is the same bundle');
});

// a web island's module is in the bundle twice, its native copy named `<file>?nn-native.tsx` in the source map: that is
// its file; a CSS module's class map is a file the build writes (.next-native/dev/css-modules/), newer than the build:
// not an input. A client env value next.config computes anew at each load (a build time: two loads give two values)
// keeps the recorded value: such a build is recorded and the next session starts from it (Edge built 70 MB again at
// each launch; edge-cold-dev-build). A value next.config reads from a file (or a shell variable) that changed is no
// match: the session builds with it (the record kept the first session's value for good: edge-cold-dev-build skeptic)
test('dev restart: an app with a web island, a CSS module and a computed env value is recorded too; a changed env value builds', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'web-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "idr-web", "private": true }\n');
  fs.writeFileSync(path.join(dir, 'site.json'), '{ "site": "site-one" }\n');
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), 'import fs from "node:fs";\nexport default { env: {\n'
    + '  NEXT_PUBLIC_BUILT_AT: new Date().toISOString() + Math.random(),\n'
    + '  SITE: JSON.parse(fs.readFileSync(new URL("./site.json", import.meta.url), "utf8")).site,\n} };\n');
  fs.writeFileSync(path.join(dir, 'app/w.tsx'), '"use client";\n"use web";\nexport default function W() { return <b>w</b>; }\n');
  fs.writeFileSync(path.join(dir, 'app/n.module.css'), '.box { color: red; }\n');
  fs.writeFileSync(path.join(dir, 'app/n.tsx'), '"use client";\nimport s from "./n.module.css";\nexport default function N() { return <b className={s.box}>{process.env.NEXT_PUBLIC_BUILT_AT} {process.env.SITE}</b>; }\n');
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page() { return <p>server</p>; }\n');
  const outFile = path.join(dir, '.next-native', 'dev', 'islands.js');
  // each session's client env as a new process loads it (this one has next.config cached: its two values set anew)
  const base = await clientEnv(dir, 'dev');
  const session = async () => {
    const site = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8')).site as string;
    const env = { ...base, 'process.env.NEXT_PUBLIC_BUILT_AT': JSON.stringify(new Date().toISOString() + Math.random()), 'process.env.SITE': JSON.stringify(site) };
    const rebuilds: unknown[] = [];
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, env, onRebuild: (r) => rebuilds.push(r) });
    const served = w.read?.();
    await w.close!();
    return { w, served, rebuilds, bundle: fs.readFileSync(outFile, 'utf8') };
  };
  const first = await session();
  assert.ok(first.w.ok, first.w.error);
  assert.deepEqual(first.w.web?.map((m) => m.key), ['[project]/app/w.tsx'], 'app/w.tsx is a web island');
  assert.ok(fs.readFileSync(outFile + '.map', 'utf8').includes('w.tsx?nn-native.tsx'), 'its native copy is in the map');
  assert.ok(fs.readdirSync(path.join(dir, '.next-native', 'dev', 'css-modules')).length, 'the build wrote a class map');
  assert.ok(fs.existsSync(outFile + '.inputs.json'), 'the build is recorded');
  assert.deepEqual(JSON.parse(fs.readFileSync(outFile + '.inputs.json', 'utf8')).volatile, ['process.env.NEXT_PUBLIC_BUILT_AT'], 'the computed key, from a second load');
  const again = await session();
  assert.ok(again.served, 'the next session starts from the last bundle');
  // (built with the recorded build time: the same bundle, no second islands load)
  assert.deepEqual(again.rebuilds, [], 'its build is the same bundle');
  // a file next.config reads changed (no recorded file did): this session's value, not the record's
  fs.writeFileSync(path.join(dir, 'site.json'), '{ "site": "site-two" }\n');
  const changed = await session();
  assert.equal(changed.served, undefined, 'a changed env value builds');
  assert.ok(changed.bundle.includes('site-two') && !changed.bundle.includes('site-one'), 'with the new value');
  const after = await session();
  assert.ok(after.served?.includes('site-two'), 'recorded again with it');
  assert.deepEqual(after.rebuilds, []);
});

test('dev restart rejects equal-size replacements and rewrites with restored mtime', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'preserved-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  // At project root, no parent directory stamp can mask an inadequate file check.
  const file = path.join(dir, 'counter.tsx');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  const session = async (n: number) => {
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
    try {
      assert.ok(w.ok, w.error);
      assert.equal(w.read?.(), undefined, 'the previous bundle must not be served');
    } finally { await w.close!(); }
    assert.ok(fs.readFileSync(outFile, 'utf8').includes('counter-' + n));
    assert.ok(fs.existsSync(outFile + '.inputs.json'));
  };
  for (const n of [0, 1, 2]) {
    const dest = n === 1 ? file + '.tmp' : file;
    fs.writeFileSync(dest, `"use client";\nexport default function Counter() { return <b>counter-${n}</b>; }\n`);
    fs.utimesSync(dest, 1700000000, 1700000000);
    if (dest !== file) fs.renameSync(dest, file);
    await session(n);
  }
});
