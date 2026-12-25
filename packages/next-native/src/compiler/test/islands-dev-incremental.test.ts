// islands-dev-incremental: a new or removed client module goes into the running dev engine as a patch of the entry's
// `added` module, which holds every client module's loader (islands-dev-module-patch, dev-dom-modules; no full build,
// no bundle): one that needs a DOM as its web island's proxy, decided by its own DOM scan as the whole graph's would
// (dev-dom-modules). Fast Refresh keeps working after both.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/islands-dev-incremental.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, type IslandsPatch } from '../index.ts';
import { runScenario } from './jsc.ts';
import { watchSequence, within } from './within.ts';

watchSequence();
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-idi-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// app/c.tsx is a web island module: its proxy registers it (web-proxy.js webModule)
const proxiedC = (code: string) => /webModule[\w$]*\)?\("\[project\]\/app\/c\.tsx"/.test(code);

test('dev: new and removed client modules come as patches; one that needs a DOM as its web island', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'project-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  };
  write('app/a.tsx', '"use client";\nexport default function A() { return <b>a-first</b>; }\n');
  write('app/shared.tsx', 'export function Shared() { return <i>shared</i>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let rebuilt: (r: { ok: boolean; error?: string }) => void = () => {};
  let patched: (p: { modules: string[]; code: string }) => void = () => {};
  let added: (r: { modules: string[] }) => void = () => {};
  const patchedIds: string[] = [];
  let bundles = 0;
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
    onRebuild: (r) => { bundles++; rebuilt(r); }, onPatch: (p) => { patchedIds.push(...p.modules); patched(p); }, onPatched: (r) => added(r) });
  const next = <T,>(set: (f: (v: T) => void) => void) => new Promise<T>((resolve) => set(resolve));
  const bundle = () => fs.readFileSync(outFile, 'utf8');
  try {
    assert.ok(w.ok, w.error);
    assert.equal(w.web.length, 0);

    // a new client module (it imports an existing one): a patch of `added` carrying it, no bundle, no web island; the
    // bundle file has it once asked for (/__nn/islands.js)
    let a = next<{ modules: string[] }>((f) => (added = f));
    let p = next<{ modules: string[]; code: string }>((f) => (patched = f));
    write('app/b.tsx', '"use client";\nimport { Shared } from "./shared";\nexport default function B() { return <p>b-first<Shared /></p>; }\n');
    assert.ok((await within(a, 180, 'no patch after app/b.tsx')).modules.includes('[project]/app/b.tsx'));
    const adding = await within(p, 10, 'the patch was not sent');
    assert.ok(adding.modules.some((m) => m.endsWith('islands.added.js')) && adding.code.includes('b-first'), JSON.stringify(adding.modules));
    assert.equal(bundles, 0, 'no bundle for a new client module');
    assert.ok(!bundle().includes('"[project]/app/b.tsx"'));
    await within(w.latest!(), 180, 'no bundle');
    assert.ok(bundle().includes('"[project]/app/b.tsx"') && bundle().includes('b-first'), 'b.tsx is in the bundle');
    assert.equal(w.web.length, 0);
    assert.deepEqual(await w.ensure!('[project]/app/b.tsx'), { present: true, patch: true });

    // Fast Refresh still patches, the patched-in module too
    p = next<{ modules: string[]; code: string }>((f) => (patched = f));
    write('app/b.tsx', fs.readFileSync(path.join(dir, 'app/b.tsx'), 'utf8').replace('b-first', 'b-edited'));
    const patch = await within(p, 180, 'no patch after editing app/b.tsx');
    assert.ok(patch.modules.some((m) => m.endsWith('app/b.tsx')) && patch.code.includes('b-edited'), JSON.stringify(patch.modules));

    // a new client module that needs a DOM: an auto web island, as a restart's whole scan decides, and its proxy as a
    // patch
    a = next((f) => (added = f));
    p = next((f) => (patched = f));
    write('app/c.tsx', '"use client";\nimport { useEffect } from "react";\nexport default function C() { useEffect(() => { document.body.append("x"); }, []); return <p>c-dom</p>; }\n');
    assert.ok((await within(a, 180, 'no patch after app/c.tsx')).modules.includes('[project]/app/c.tsx'));
    const proxy = await within(p, 10, 'the patch was not sent');
    // (the module's own code too: natively its exports are its own values, islands.ts webProxies)
    assert.ok(proxiedC(proxy.code), 'the patch carries the proxy');
    assert.deepEqual(w.web.map((m) => [m.key, m.reason]), [['[project]/app/c.tsx', 'auto']]);
    assert.ok(w.dom.some((f) => f.boundary === '[project]/app/c.tsx'), JSON.stringify(w.dom));
    assert.equal(bundles, 0, 'no bundle for a new web island');
    // as the whole scan of a new engine decides
    const whole = await buildIslands({ projectDir: dir, outFile: path.join(dir, '.next-native', 'check.js'), mode: 'dev' });
    assert.deepEqual(whole.web, w.web);

    // a removed module the engine started with (a.tsx is in `added` too): a patch, no bundle; the web island stays
    a = next((f) => (added = f));
    fs.rmSync(path.join(dir, 'app/b.tsx'));
    assert.ok(!(await within(a, 180, 'no patch after app/b.tsx was removed')).modules.includes('[project]/app/b.tsx'));
    assert.equal(bundles, 0, 'no bundle for a removed module');
    await within(w.latest!(), 180, 'no bundle');
    assert.ok(!bundle().includes('"[project]/app/b.tsx"'), 'b.tsx left the bundle');
    assert.ok(proxiedC(bundle()), 'c.tsx is its proxy in the bundle');
    assert.deepEqual(w.web.map((m) => m.key), ['[project]/app/c.tsx']);

    // the web island removed (only `added` imports its proxy): a patch too, its findings gone
    a = next((f) => (added = f));
    fs.rmSync(path.join(dir, 'app/c.tsx'));
    assert.ok(!(await within(a, 180, 'no patch after app/c.tsx was removed')).modules.includes('[project]/app/c.tsx'));
    assert.deepEqual([w.web, w.dom, bundles], [[], [], 0]);

    // and back (an agent's undo/redo): a patch again, not a restart (its proxy is still in the engine's graph, as it
    // left); then it loses "use client" and gets it back (the file stays): both ways patches, the web island back
    const cSrc = '"use client";\nimport { useEffect } from "react";\nexport default function C() { useEffect(() => { document.body.append("x"); }, []); return <p>c-dom</p>; }\n';
    for (const [what, leave] of [['written again', () => {}], ['"use client" back', () => write('app/c.tsx', cSrc.replace('"use client";\n', ''))]] as const) {
      a = next((f) => (added = f));
      write('app/c.tsx', cSrc);
      assert.ok((await within(a, 180, `no patch after app/c.tsx was ${what}`)).modules.includes('[project]/app/c.tsx'));
      assert.deepEqual([w.web.map((m) => [m.key, m.reason]), w.dom.some((f) => f.boundary === '[project]/app/c.tsx'), bundles], [[['[project]/app/c.tsx', 'auto']], true, 0]);
      await within(w.latest!(), 180, 'no bundle');
      assert.ok(proxiedC(bundle()), `c.tsx ${what} is its proxy in the bundle`);
      a = next((f) => (added = f));
      leave();
      if (what === 'written again') fs.rmSync(path.join(dir, 'app/c.tsx'));
      assert.ok(!(await within(a, 180, `no patch after app/c.tsx left (${what})`)).modules.includes('[project]/app/c.tsx'));
      assert.deepEqual([w.web, bundles], [[], 0]);
    }
    // edited while out of the islands (no DOM use now), then back: native, not the proxy the engine still holds (a
    // restart: the engine keeps the module nothing imports, as it last loaded it)
    write('app/c.tsx', 'export default function C() { return <p>c-native</p>; }\n');
    await new Promise((r) => setTimeout(r, 3000));
    const r = next<{ ok: boolean }>((f) => (rebuilt = f));
    write('app/c.tsx', '"use client";\nexport default function C() { return <p>c-native</p>; }\n');
    assert.ok((await within(r, 180, 'no bundle after app/c.tsx came back native')).ok);
    rebuilt = () => {};
    assert.deepEqual(w.web, []);
    assert.ok(bundle().includes('c-native') && !proxiedC(bundle()), 'c.tsx is native in the bundle');
    a = next((f) => (added = f));
    fs.rmSync(path.join(dir, 'app/c.tsx'));
    assert.ok(!(await within(a, 180, 'no patch after app/c.tsx was removed (native)')).modules.includes('[project]/app/c.tsx'));

    // a new module, then removed again: two patches of `added`, no bundle
    bundles = 0;
    a = next((f) => (added = f));
    write('app/d.tsx', '"use client";\nexport default function D() { return <p>d-only-marker</p>; }\n');
    assert.ok((await within(a, 180, 'no patch after app/d.tsx')).modules.includes('[project]/app/d.tsx'));
    a = next((f) => (added = f));
    p = next((f) => (patched = f));
    fs.rmSync(path.join(dir, 'app/d.tsx'));
    assert.ok(!(await within(a, 180, 'no patch after app/d.tsx was removed')).modules.includes('[project]/app/d.tsx'));
    assert.ok(!(await within(p, 10, 'the patch was not sent')).code.includes('d-only-marker'));
    assert.equal(bundles, 0, 'no bundle for a new client module removed again');

    // a module the engine started with loses "use client" (the file stays): a patch; an edit of it then is no save the
    // engine missed (nothing in the islands imports it: no full build after the lost-save check's 5 s); then back again
    a = next((f) => (added = f));
    const aSrc = fs.readFileSync(path.join(dir, 'app/a.tsx'), 'utf8');
    write('app/a.tsx', aSrc.replace('"use client";\n', ''));
    assert.ok(!(await within(a, 180, 'no patch after app/a.tsx lost "use client"')).modules.includes('[project]/app/a.tsx'));
    write('app/a.tsx', aSrc.replace('"use client";\n', '').replace('a-first', 'a-server')); // edited as a server component
    await new Promise((r) => setTimeout(r, 7000));
    assert.equal(bundles, 0, 'no full build after a module left `added`');
    a = next((f) => (added = f));
    write('app/a.tsx', aSrc);
    assert.ok((await within(a, 180, 'no patch after app/a.tsx got "use client" back')).modules.includes('[project]/app/a.tsx'));
    assert.equal(bundles, 0, 'no bundle');

    // and edits after the swaps still patch
    p = next((f) => (patched = f));
    write('app/a.tsx', '"use client";\nexport default function A() { return <b>a-edited</b>; }\n');
    assert.ok((await within(p, 180, 'no patch after editing app/a.tsx')).code.includes('a-edited'));
    assert.equal(bundles, 0, 'no bundle in the whole run');
    // the entry changes only through swaps and restarts (a full bundle): never as a patch a shell would reload for
    assert.ok(!patchedIds.some((id) => id.includes('nn-islands-entry')), patchedIds.join(', '));
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});

// A swap sets the new entry and the engine's full build runs: an edit in that window patches its module against the
// new graph, which already has the new client module, so the patch calls it without carrying it. Before the swap's
// bundle reached the shells, hot.js failed with "No factory registered for module app/c.tsx" (a Runtime error overlay
// until the bundle came). Every patch a shell takes must find what it calls: in the last bundle or a patch since.
test('dev: an edit importing a new client module never patches before the swap\'s bundle', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'race-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, src: string) => fs.writeFileSync(path.join(dir, file), src);
  fs.mkdirSync(path.join(dir, 'app'));
  write('app/a.tsx', '"use client";\nexport default function A() { return <b>a-first</b>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let shell = ''; // the bundle the shells run: the file as each onRebuild announced it
  let factories = new Set<string>(); // the modules patches registered on top of it
  const bad: string[] = [];
  let rounds = 0, swapped: () => void = () => {};
  let last = ''; // the last bundle or patch carrying a.tsx, in the order the shells take them
  let wanted = '', arrived: () => void = () => {}; // (the round's edit reached the shells: an event, not a 1.5 s sleep)
  const note = () => { if (wanted && last.includes(wanted)) { wanted = ''; arrived(); } };
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
    onPatched: () => swapped(), // a new module as a patch (islands-dev-module-patch): the shells keep their bundle
    onRebuild: (r) => { if (r.ok) { last = shell = fs.readFileSync(outFile, 'utf8'); factories = new Set(); swapped(); note(); } },
    onPatch: (p) => {
      if (p.code.includes('registerFactory("app/a.tsx"')) last = p.code;
      note();
      // what the patch runs (initModule/loadExports) must exist: in the bundle, or its factory in this or an earlier patch
      for (const [, m] of p.code.matchAll(/registerFactory\("(app\/[^"]+)"/g)) factories.add(m);
      for (const [, m] of p.code.matchAll(/(?:initModule|loadExports)\("(app\/c\d\.tsx)"\)/g)) {
        if (!factories.has(m) && !shell.includes(`registerModule(${JSON.stringify(m)}`)) bad.push(`${p.modules} calls ${m}`);
      }
    } });
  try {
    assert.ok(w.ok, w.error);
    shell = fs.readFileSync(outFile, 'utf8');
    // a new client module, then (after a delay) a.tsx importing it: one round per delay, each with its own module, as
    // the edit lands before, during or after the swap's build
    for (const delay of [100, 200, 300, 400, 500, 600, 800]) {
      const c = `c${rounds++}`;
      const done = new Promise<void>((resolve) => (swapped = resolve));
      write(`app/${c}.tsx`, `"use client";\nexport default function C() { return <i>${c}</i>; }\n`);
      await new Promise((r) => setTimeout(r, delay));
      write('app/a.tsx', `"use client";\nimport C from "./${c}";\nexport default function A() { return <b>a-${c}<C /></b>; }\n`);
      await within(done, 120, `no rebuild after app/${c}.tsx`);
      await within(w.latest!(), 60, 'the engine did not settle');
      // the edit's bundle or patch reaches the shells (a starved host can take longer than the 1.5 s this slept:
      // merge-check-flakes, load ~900; Rolldown's watcher can miss the edit, a save right after a patch that grew the
      // graph: islands-dev.ts' check sends a bundle 5 s later); once it did and the engine settled again, it must still
      // be the last one
      if (!last.includes(`a-${c}`)) await within(new Promise<void>((r) => { wanted = `a-${c}`; arrived = r; }), 120, `the shells' last bundle or patch lacks a.tsx importing ${c}`);
      await within(w.latest!(), 60, 'the engine did not settle');
      assert.ok(last.includes(`a-${c}`), `the shells' last bundle or patch lacks a.tsx importing ${c}`);
    }
    assert.deepEqual(bad, []);
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});

// islands-dev-module-patch: the patch that adds a new client module, applied in JavaScriptCore on the bundle the shells
// run (test/jsc/added-module.js): the module joins the running registry, a screen it held renders, state is kept;
// then Fast Refresh of it, its removal, and the removal of a module the engine started with (dev-dom-modules).
test('dev: a new client module as a patch: the running islands take it without a new bundle (JavaScriptCore)', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'added-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, src: string) => fs.writeFileSync(path.join(dir, file), src);
  fs.mkdirSync(path.join(dir, 'app'));
  write('app/a.tsx', '"use client";\nimport { useState } from "react";\nexport default function A() { const [n, setN] = useState(0); return <button onClick={() => setN((c) => c + 1)}>a: {n}</button>; }\n');
  write('app/r.tsx', '"use client";\nimport type { ComponentType } from "react";\nexport function Render({ as: As }: { as: ComponentType }) { return <As />; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let next: (p: IslandsPatch) => void = () => {};
  let bundles = 0;
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: () => bundles++, onPatch: (p) => next(p) });
  const patches: Record<string, IslandsPatch> = {};
  // the patch with `want` in it (a missed save's bundle would not come as one: the test fails on bundles below)
  const save = async (name: string, change: () => void, want: (p: IslandsPatch) => boolean) => {
    const p = new Promise<IslandsPatch>((resolve) => (next = (q) => { if (want(q)) resolve(q); }));
    await new Promise((r) => setTimeout(r, 30));
    change();
    patches[name] = await within(p, 120, `no patch for ${name}`);
  };
  try {
    assert.ok(w.ok, w.error);
    const initial = path.join(dir, 'initial.js');
    fs.copyFileSync(outFile, initial);
    const adds = (p: IslandsPatch) => p.modules.some((m) => m.endsWith('islands.added.js'));
    await save('add c', () => write('app/c.tsx', '"use client";\nexport default function C() { return <i>c-new</i>; }\n'), (p) => adds(p) && p.code.includes('c-new'));
    await save('edit c', () => write('app/c.tsx', '"use client";\nexport default function C() { return <i>c-edited</i>; }\n'), (p) => p.code.includes('c-edited'));
    await save('remove c', () => fs.rmSync(path.join(dir, 'app/c.tsx')), adds);
    await save('remove r', () => fs.rmSync(path.join(dir, 'app/r.tsx')), adds);
    assert.equal(bundles, 0, 'no bundle');
    const patchFile = path.join(dir, 'patches.js');
    fs.writeFileSync(patchFile, `var __patches = ${JSON.stringify(patches)};\n`);
    const s = runScenario(initial, patchFile, 'added-module.js');
    assert.ok(s.ok, s.output);
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});

// dev-save-overhead: the islands hold a "use server" module as one reference per export, which the dev engine builds in
// a load hook and reports no change for: a save of its body read as a save the engine missed (5 s later, a full build:
// 11 s on juno, and every patch meanwhile waited for it); a new or removed export needs that build, at once
test('dev: a save of a "use server" module\'s body needs no build; a new export does', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'actions-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  };
  write('app/act.ts', '"use server";\nexport async function ping(n: number) { return n + 1; }\n');
  write('app/a.tsx', '"use client";\nimport { ping } from "./act";\nexport default function A() { return <b onClick={() => ping(1)}>a</b>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let bundles = 0;
  let rebuilt: () => void = () => {};
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: () => { bundles++; rebuilt(); } });
  try {
    assert.ok(w.ok, w.error);
    write('app/act.ts', '"use server";\nexport async function ping(n: number) { return n + 2; }\n');
    await new Promise((r) => setTimeout(r, 8000)); // the lost-save check runs 5 s after a save
    assert.equal(bundles, 0, 'the body of an action: no build');
    // a new export: the engine reports nothing either, so the full build starts at once, not after the lost-save check's
    // 30 s for saves away from a graph-growing patch (33.6 s on MAIN a4929b56, load ~900: vela-dev-loop skeptic)
    const again = new Promise<void>((resolve) => (rebuilt = resolve));
    const t = performance.now();
    write('app/act.ts', '"use server";\nexport async function ping(n: number) { return n + 2; }\nexport async function pong() { return 0; }\n');
    await within(again, 20, 'no build after a new export');
    assert.match(fs.readFileSync(outFile, 'utf8'), /app\/act\.ts#pong/);
    console.log(`a new export's reference in the bundle: ${((performance.now() - t) / 1000).toFixed(1)} s`);
    // an export removed: the same
    const gone = new Promise<void>((resolve) => (rebuilt = resolve));
    write('app/act.ts', '"use server";\nexport async function ping(n: number) { return n + 2; }\n');
    await within(gone, 20, 'no build after a removed export');
    assert.doesNotMatch(fs.readFileSync(outFile, 'utf8'), /app\/act\.ts#pong/);
  } finally {
    await w.close!();
  }
});

// dev-save-overhead: next dev compiles a client component's CSS module for the server only when a page renders as HTML,
// and the shells only request payloads, so the server source maps css-imports.ts read never named it: the dev islands used
// the local names (`calendarBounce`) and the style table had `create-travel-module__ezP_2q__calendarBounce` (unstyled).
// The class map now comes from the client chunk the companion converts, as a patch.
test('dev: a CSS module\'s class names come from next dev\'s client chunk, as a patch', async () => {
  const { writeClassMaps } = await import('../../cli/dev/styles.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'css-modules-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/card.module.css'), '.box { color: red }\n');
  fs.writeFileSync(path.join(dir, 'app/card.tsx'), '"use client";\nimport s from "./card.module.css";\nexport default function Card() { return <b className={s.box}>card</b>; }\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let patched: (p: { code: string }) => void = () => {};
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onPatch: (p) => patched(p), onRebuild: () => {} });
  try {
    assert.ok(w.ok, w.error);
    const p = new Promise<{ code: string }>((resolve) => (patched = resolve));
    writeClassMaps(dir, ['/* [project]/app/card.module.css [app-client] (css) */\n.card-module__AbC_12__box {\n  color: red;\n}\n']);
    assert.match((await within(p, 180, 'no patch after the class map')).code, /card-module__AbC_12__box/);
  } finally {
    await w.close!();
  }
});

test('dev: adding and removing instrumentation changes startup even with an empty registry', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'startup-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page(){ return <p>Server</p> }');
  const file = path.join(dir, 'instrumentation-client.ts');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let done: (r: { ok: boolean; error?: string }) => void = () => {};
  const rebuild = () => new Promise<{ ok: boolean; error?: string }>((resolve) => { done = resolve; });
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => done(r) });
  try {
    assert.ok(w.ok, w.error);
    assert.deepEqual(w.modules, []);
    assert.equal(w.instrumentation, false);
    for (const add of [true, false]) {
      const next = rebuild();
      if (add) fs.writeFileSync(file, 'globalThis.__startupProbe = document.readyState;');
      else fs.unlinkSync(file);
      const result = await within(next, 180, 'instrumentation change did not rebuild');
      assert.ok(result.ok, result.error);
      assert.equal(w.instrumentation, add);
      assert.equal(fs.readFileSync(outFile, 'utf8').includes('__startupProbe'), add);
    }
  } finally {
    await w.close!();
  }
});
