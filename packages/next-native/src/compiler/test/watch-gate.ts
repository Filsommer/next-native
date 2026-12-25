// npm test runs these before the parallel compiler suite. Its concurrent builds and temp
// trees can swamp macOS file events. Require a patch, discovery and env reload, one write each.
// The polling arm must work even when fs.watch is unavailable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter, once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { watchWebIslands } from '../web-islands.ts';
import { within } from './within.ts';

function watchProject(t: TestContext, polling: boolean) {
  const before = process.env.NN_WATCH_POLLING;
  if (polling) process.env.NN_WATCH_POLLING = '1';
  else delete process.env.NN_WATCH_POLLING;
  t.after(() => {
    if (before === undefined) delete process.env.NN_WATCH_POLLING;
    else process.env.NN_WATCH_POLLING = before;
  });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-watch-gate-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  return dir;
}

for (const mode of ['default', 'polling', 'dropped events']) test(`watch mode: add a "use client" file, edit an island and reload env (${mode})`, {
  skip: mode === 'dropped events' && process.platform !== 'darwin',
}, async (t) => {
  const polling = mode === 'polling';
  const dir = watchProject(t, polling);
  const watch = fs.watch;
  const events = t.mock.method(fs, 'watch');
  if (polling) events.mock.mockImplementation(() => { throw new Error('fs.watch unavailable'); });
  if (mode === 'dropped events') {
    // Successful registrations, no callbacks from the tree or per-file handles.
    events.mock.mockImplementation(((...args: Parameters<typeof watch>) =>
      String(args[0]).startsWith(dir) ? Object.assign(new EventEmitter(), { close() {} }) : watch(...args)) as typeof watch);
    fs.symlinkSync('loop.tsx', path.join(dir, 'app/loop.tsx'));
  }
  const env = path.join(dir, '.env.local');
  fs.writeFileSync(env, 'NEXT_PUBLIC_WATCH_GATE=gate-one\n');
  fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nexport default function A() { return <b>a</b>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  // a patch to the running islands (islands-dev-module-patch), or a bundle
  let resolveRebuild: (r: { ok: boolean; ms: number }) => void;
  const rebuilt = new Promise<{ ok: boolean; ms: number }>((r) => (resolveRebuild = r));
  let patched: (code: string) => void = () => {};
  const edit = new Promise<string>((resolve) => (patched = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => resolveRebuild(r),
    onPatch: (p) => { if (p.modules.some((id) => id.endsWith('app/a.tsx'))) patched(p.code); },
    onPatched: (r) => resolveRebuild({ ok: true, ms: r.ms }) });
  try {
    assert.equal(events.mock.calls.some((call) => call.arguments[0] === dir), !polling, 'only default mode should use fs.watch on the project');
    assert.deepEqual(w.modules, ['[project]/app/a.tsx']);
    // First wait for the watcher's discovery and the engine's completed bundle.
    // The following edit is to an existing module, outside the initial creation batch.
    const t0 = performance.now();
    fs.writeFileSync(path.join(dir, 'app', 'b.tsx'), '"use client";\nexport default function B() { return <i>{process.env.NEXT_PUBLIC_WATCH_GATE}</i>; }\n');
    const r = await within(rebuilt, 180, 'no rebuild after app/b.tsx was saved');
    console.log(`watch: save -> rebuilt in ${(performance.now() - t0).toFixed(0)} ms (build ${r.ms.toFixed(0)} ms)`);
    assert.ok(r.ok);
    await within(w.latest!(), 180, 'no bundle'); // the bundle file once asked for (/__nn/islands.js)
    const bundle = () => fs.readFileSync(outFile, 'utf8');
    assert.ok(bundle().includes('"[project]/app/b.tsx"'));
    assert.match(bundle(), /gate-one/);
    fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nexport default function A() { return <b>edited-marker</b>; }\n');
    assert.match(await within(edit, 30, 'no patch after saving app/a.tsx'), /edited-marker/);
    const reloaded = new Promise<{ ok: boolean }>((resolve) => (resolveRebuild = resolve));
    fs.writeFileSync(env, 'NEXT_PUBLIC_WATCH_GATE=gate-two\n');
    assert.ok((await within(reloaded, 60, 'no rebuild after saving .env.local')).ok);
    assert.match(bundle(), /gate-two/);
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});

for (const mode of ['default', 'polling']) test(`watch mode: edit an existing native variant (${mode})`, async (t) => {
  const dir = watchProject(t, mode === 'polling');
  const file = path.join(dir, 'app/label.native.ts');
  const outFile = path.join(dir, '.next-native/islands.js');
  fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nimport { label } from "./label";\nexport default function A() { return <b>{label}</b>; }\n');
  fs.writeFileSync(path.join(dir, 'app/label.ts'), 'export const label = "label-base";\n');
  fs.writeFileSync(file, 'export const label = "label-native-0";\n');
  const events = new EventEmitter();
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
    onPatch: (p) => events.emit('patch', p.code), onRebuild: (r) => events.emit('rebuild', r) });
  try {
    assert.ok(w.ok, w.error);
    const bundle = () => fs.readFileSync(outFile, 'utf8');
    assert.match(bundle(), /label-native-0/);
    // Variants never register as separate client entries, even with "use client".
    for (const n of [1, 2]) {
      const patch = once(events, 'patch');
      const start = performance.now();
      fs.writeFileSync(file, `${n === 2 ? '"use client";\n' : ''}export const label = "label-native-${n}";\n`);
      const [code] = await within(patch, 12, `no patch for label.native.ts edit ${n}`);
      assert.ok(code.includes(`label-native-${n}`));
      console.log(`${mode} label-native-${n} in ${Math.round(performance.now() - start)} ms`);
      await w.latest!();
      assert.ok(bundle().includes(`label-native-${n}`));
    }
    // Removing and restoring the variant must still resolve the import afresh.
    for (const marker of ['label-base', 'label-restored']) {
      const rebuild = once(events, 'rebuild');
      if (marker === 'label-base') fs.unlinkSync(file);
      else fs.writeFileSync(file, 'export const label = "label-restored";\n');
      const [r] = await within(rebuild, 30, `no rebuild for ${marker}`);
      assert.ok(r.ok, r.error);
      assert.ok(bundle().includes(marker));
    }
  } finally {
    await w.close!();
  }
});

const brokenImports = [['default', 'not-installed-xyz'], ['polling', 'not-installed-xyz'], ['polling', '@/missing'], ['default', './missing']];
for (const [mode, spec] of brokenImports) for (const phase of ['startup', 'patch']) {
  test(`watch mode: parent drops a broken child after a ${phase} error (${mode}, ${spec})`, async (t) => {
    const dir = watchProject(t, mode === 'polling');
    const parent = path.join(dir, 'app/a.tsx');
    const child = path.join(dir, 'app/child.ts');
    const broken = `import { label } from "${spec}"; export const text = label;`;
    const alias = spec.startsWith('@/');
    if (alias) {
      fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }));
      fs.writeFileSync(path.join(dir, 'app/middle.ts'), 'export { text } from "./child";');
    }
    fs.writeFileSync(parent, `"use client";\nimport { text } from "${alias ? './middle' : './child'}";\nexport default function A() { return <b>{text}</b>; }`);
    const other = path.join(dir, 'app/other.tsx');
    if (alias) fs.copyFileSync(parent, other);
    fs.writeFileSync(child, phase === 'startup' ? broken : 'export const text = "working";');
    const outFile = path.join(dir, '.next-native/islands.js');
    const events = new EventEmitter();
    const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
      onRebuild: r => events.emit('result', r), onPatch: () => events.emit('result', { ok: false, error: 'unexpected patch' }) });
    try {
      let failure = w.error;
      if (phase === 'patch') {
        assert.ok(w.ok, w.error);
        const first = once(events, 'result');
        fs.writeFileSync(child, broken);
        const [r] = await within(first, 15, 'no error after breaking the child');
        failure = r.error;
      } else assert.equal(w.ok, false);
      assert.match(failure!, /UNRESOLVED_IMPORT/);
      assert.ok(failure!.includes(spec));
      const next = once(events, 'result');
      const start = performance.now();
      fs.writeFileSync(parent, '"use client";\nexport default function A() { return <b>fixed-parent</b>; }');
      let [r] = await within(next, 15, 'no rebuild after dropping the child');
      if (alias) {
        // The second route still reaches the broken child through a re-export.
        assert.equal(r.ok, false);
        assert.ok(r.error.includes(spec));
        const last = once(events, 'result');
        fs.copyFileSync(parent, other);
        [r] = await within(last, 15, 'no rebuild after dropping the last import');
      }
      assert.ok(r.ok, r.error);
      console.log(`${mode} ${phase} ${spec} parent recovery in ${Math.round(performance.now() - start)} ms`);
      const bundle = fs.readFileSync(outFile, 'utf8');
      assert.match(bundle, /fixed-parent/);
      assert.ok(!bundle.includes(spec));
    } finally {
      await w.close!();
    }
  });
}

// An editor can replace the file without advancing its timestamp. Exercise the
// actual graph watchers, including the second save after a successful patch.
for (const kind of ['native', 'web']) test(`watch mode: same-mtime atomic replacement of a ${kind} island`, async (t) => {
  const dir = watchProject(t, process.platform !== 'darwin');
  const file = path.join(dir, 'app/a.tsx');
  const web = kind === 'web';
  const save = (n: number) => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, `"use client";\n${web ? '"use web";\n' : ''}export default function A() { return <b>mark-${n}</b>; }\n`);
    fs.utimesSync(tmp, 1700000000, n ? 1700000100 : 1700000000);
    fs.renameSync(tmp, file);
  };
  const outDir = path.join(dir, '.next-native');
  const outFile = path.join(outDir, web ? 'web/islands.js' : 'islands.js');
  const events = new EventEmitter();
  let close: (() => Promise<void>) | undefined;
  let latest: (() => Promise<void>) | undefined;
  try {
    save(0);
    if (web) {
      const first = once(events, 'build');
      const page = watchWebIslands({ projectDir: dir, outDir, mode: 'dev', css: '',
        modules: [{ key: '[project]/app/a.tsx', file, reason: 'use web', why: 'use web' }] },
        (r) => events.emit('build', r));
      close = () => page.close();
      const [r] = await within(first, 60, 'no first web build');
      assert.ok(r.ok, r.error);
    } else {
      const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onPatch: (p) => events.emit('build', p) });
      close = w.close;
      assert.ok(w.ok, w.error);
      latest = w.latest;
    }
    const bundle = () => fs.readFileSync(outFile, 'utf8');
    assert.ok(bundle().includes('mark-0'));
    for (const n of [1, 2]) {
      const next = once(events, 'build');
      const start = performance.now();
      save(n);
      const [result] = await within(next, 12, `no ${kind} update for mark-${n}`);
      if (web) assert.deepEqual(result.changed, ['[project]/app/a.tsx']);
      else assert.ok(result.code.includes(`mark-${n}`));
      console.log(`${kind} mark-${n} in ${Math.round(performance.now() - start)} ms`);
      await latest?.();
      assert.ok(bundle().includes(`mark-${n}`));
    }
  } finally {
    await close?.();
  }
});

test('watch mode: close immediately after a new client module is patched', async (t) => {
  const dir = watchProject(t, true);
  const outFile = path.join(dir, '.next-native/islands.js');
  const source = '"use client";\nexport default function A() { return <b>a</b>; }\n';
  fs.writeFileSync(path.join(dir, 'app/a.tsx'), source);
  let patched = () => {};
  const added = new Promise<void>((resolve) => (patched = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onPatched: () => patched() });
  try {
    assert.ok(w.ok, w.error);
    fs.writeFileSync(path.join(dir, 'app/b.tsx'), source);
    await within(added, 30, 'no patch after app/b.tsx');
  } finally {
    await w.close!();
  }
  // The session record requested a fresh bundle. Its queued output callback
  // must not reopen that bundle once close() has returned.
  fs.rmSync(path.dirname(outFile), { recursive: true, force: true });
  await new Promise((resolve) => setImmediate(resolve));
});

test('watch mode: closing a web watch during startup suppresses its build callback', async (t) => {
  const dir = watchProject(t, true);
  const file = path.join(dir, 'app/page.tsx');
  fs.writeFileSync(file, '"use client";\n"use web";\nexport default function Page() { return <b>page</b>; }');
  const callback = t.mock.fn();
  const page = watchWebIslands({ projectDir: dir, outDir: path.join(dir, '.next-native'), mode: 'dev', css: '',
    modules: [{ key: '[project]/app/page.tsx', file, reason: 'use web', why: 'use web' }] }, callback);
  await page.close();
  assert.equal(callback.mock.callCount(), 0);
});

for (const mode of ['polling', 'dropped events']) test(`web rebuild retains a save during the first transform of a dependency (${mode})`, {
  skip: mode === 'dropped events' && process.platform !== 'darwin',
}, async (t) => {
  const dir = watchProject(t, mode === 'polling');
  if (mode === 'dropped events') t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() {} }));
  const file = path.join(dir, 'app/a.tsx');
  const dep = path.join(dir, 'app/dep.ts');
  const outDir = path.join(dir, '.next-native');
  const key = '[project]/app/a.tsx';
  fs.writeFileSync(file, 'export default function A() { return <b>initial</b>; }');
  fs.writeFileSync(dep, 'export const label = "before-save";');
  // Save after Rolldown has read the dependency but before the new graph is published.
  fs.writeFileSync(path.join(dir, 'babel.config.cjs'), `
    module.exports = { plugins: [() => ({ visitor: {
      Program(_, state) {
        if (state.filename === ${JSON.stringify(dep)} && state.file.code.includes("before-save"))
          require("node:fs").writeFileSync(state.filename, 'export const label = "after-save";');
      }
    } })] };
  `);
  const events = new EventEmitter();
  const first = once(events, 'build');
  const page = watchWebIslands({ projectDir: dir, outDir, mode: 'dev', css: '',
    modules: [{ key, file, reason: 'use web', why: 'use web' }] }, r => events.emit('build', r));
  try {
    const [initial] = await within(first, 60, 'no first build');
    assert.ok(initial.ok, initial.error);
    const next = once(events, 'build');
    fs.writeFileSync(file, 'import { label } from "./dep"; export default function A() { return <b>{label}</b>; }');
    const [during] = await within(next, 15, 'no rebuild after adding import');
    assert.ok(during.ok, during.error);
    assert.match(fs.readFileSync(dep, 'utf8'), /after-save/);
    const bundle = () => fs.readFileSync(path.join(outDir, 'web/islands.js'), 'utf8');
    assert.match(bundle(), /before-save/);
    const [last] = await within(once(events, 'build'), 12, 'lost the save during rebuild');
    assert.ok(last.ok, last.error);
    assert.deepEqual(last.changed, [key]);
    assert.match(bundle(), /after-save/);
  } finally {
    await page.close();
  }
});
