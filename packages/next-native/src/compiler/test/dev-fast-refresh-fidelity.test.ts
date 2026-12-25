// Dev Fast Refresh where Next's web Fast Refresh keeps state (juno-next-native's FRAMEWORK-GAPS: fast-refresh-use-client-
// helpers, unresolved-import-breaks-islands, first-server-action-in-dev). One dev watch build of a small app; each save's
// patch is applied in JavaScriptCore (test/jsc/dev-fast-refresh-fidelity.js) to a mounted screen with typed text.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/dev-fast-refresh-fidelity.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, type IslandsPatch } from '../index.ts';
import { installedSince, unresolvedImports } from '../islands-dev.ts';
import { runScenario } from './jsc.ts';
import { WATCHER, watchSequence, within } from './within.ts';

watchSequence();
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dfrf-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** a throwaway app (`@/*` paths as create-next-app's) resolving packages from the repo's node_modules, no "use server" */
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./*'] } } }));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// components/field.tsx: a "use client" module exporting a component AND plain functions (a helper, a hook), as juno's
// components/ui/input.tsx (domFieldProps), cva variants files, useX + XProvider context files
const field = (label: string) => `"use client";
export function fieldLabel(name: string) { return "${label} " + name; }
export function useFieldHint() { return "hint"; }
export function Field({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  return <label>{fieldLabel(name)}<input value={value} onChange={(e) => onChange(e.target.value)} /></label>;
}
`;
// app/fr/screen.tsx: the screen (a boundary: components only) with the typed state
const screen = (o: { thing?: string; action?: boolean } = {}) => `"use client";
import { useState } from "react";
import { Field, useFieldHint } from "@/components/field";
import { thing } from "${o.thing ?? '@/lib/thing'}";
${o.action ? 'import { ping } from "@/app/fr/actions";\n' : ''}
export default function Screen() {
  const [text, setText] = useState("");
  const [pong, setPong] = useState("");
  useFieldHint();
  return <div>
    <Field name="Name" value={text} onChange={setText} />
    <p>{"typed=" + text + " thing=" + thing + " pong=" + pong}</p>
    ${o.action ? '<button onClick={async () => setPong(await ping(text))}>ping</button>' : ''}
  </div>;
}
`;

test('dev Fast Refresh keeps typed state: a "use client" helper module, a broken then fixed import, a first Server Action', async () => {
  const dir = project({
    'components/field.tsx': field('Label'),
    'lib/thing.ts': 'export const thing = "one";\n',
    'app/fr/screen.tsx': screen(),
    'app/fr/page.tsx': 'import Screen from "./screen";\nexport default function Page() { return <Screen />; }\n',
  });
  type Event = { patch: IslandsPatch } | { error: string };
  let next: (e: Event) => void = () => {};
  const events: string[] = [];
  const outFile = path.join(dir, 'islands.js');
  const w = await buildIslands({
    projectDir: dir, outFile, mode: 'dev', watch: true,
    onPatch: (patch) => (events.push('patch ' + patch.modules.join(',')), next({ patch })),
    onRebuild: (r) => { events.push(`rebuild ${r.ok}`); if (!r.ok) next({ error: r.error ?? '' }); },
  });
  const patches: Record<string, IslandsPatch> = {};
  const edit = async (name: string, files: Record<string, string>) => {
    const event = new Promise<Event>((resolve) => (next = resolve));
    await new Promise((r) => setTimeout(r, 30)); // a new mtime, and the watcher sees one change at a time
    for (const [file, src] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), src);
    const e = await within(event, 180, `${name}: no patch or error after the save: ${WATCHER}`);
    if ('patch' in e) patches[name] = e.patch;
    return e;
  };
  try {
    assert.ok(w.ok, w.error);
    // (3) no "use server" in the app: the dev bundle carries the Flight client anyway (its import resolved, no raw import)
    assert.equal(unresolvedImports(fs.readFileSync(outFile, 'utf8')), undefined);
    assert.match(fs.readFileSync(outFile, 'utf8'), /createServerReference/, 'the Server Actions client is in the dev bundle');
    const initial = path.join(dir, 'initial.js');
    fs.copyFileSync(outFile, initial);

    // (1) the helper module: a patch of field.tsx that hot.js applies without reloading
    await edit('helper', { 'components/field.tsx': field('Your') });
    assert.deepEqual(patches.helper.modules, ['components/field.tsx']);

    // (2) an unresolved import: a failed build, no patch; the fix comes as a normal patch
    const broken = await edit('broken import', { 'app/fr/screen.tsx': screen({ thing: '@/lib/thng' }) });
    assert.ok('error' in broken, 'an unresolved import fails the islands build: ' + JSON.stringify(broken).slice(0, 300));
    assert.match(broken.error, /UNRESOLVED_IMPORT.*'@\/lib\/thng' in app\/fr\/screen\.tsx/);
    // a package that is not installed: the engine's external is caught in the patch (unresolvedImports)
    const bare = await edit('missing package', { 'app/fr/screen.tsx': screen({ thing: 'not-installed-xyz' }) });
    assert.ok('error' in bare, 'a missing package fails the islands build: ' + JSON.stringify(bare).slice(0, 300));
    assert.match(bare.error, /UNRESOLVED_IMPORT.*'not-installed-xyz' in app\/fr\/screen\.tsx/);
    const fixed = await edit('import fixed', { 'app/fr/screen.tsx': screen() });
    assert.ok('patch' in fixed, 'the fix applies as a patch: ' + JSON.stringify(fixed).slice(0, 300));
    assert.ok(!unresolvedImports(patches['import fixed'].code));

    // (3) a first "use server" file, called from the screen: a patch with no raw import of React's Flight client
    fs.writeFileSync(path.join(dir, 'app/fr/actions.ts'), '"use server";\nexport async function ping(s: string) { return "pong:" + s; }\n');
    await edit('first action', { 'app/fr/screen.tsx': screen({ action: true }) });
    assert.equal(unresolvedImports(patches['first action'].code), undefined, 'no import declaration in the patch');
    assert.match(patches['first action'].code, /createServerReference\("\[project\]\/app\/fr\/actions\.ts#ping"\)/);
    assert.equal(events.filter((e) => e === 'rebuild true').length, 0, 'no full rebuild: ' + events.join('; '));

    const patchFile = path.join(dir, 'patches.js');
    fs.writeFileSync(patchFile, `var __patches = ${JSON.stringify(patches)};\n`);
    const s = runScenario(initial, patchFile, 'dev-fast-refresh-fidelity.js');
    assert.ok(s.ok, s.output);
  } finally {
    await w.close!();
  }
});

test('a dev build that starts with an unresolved import fails (no bundle with an import declaration); the fix rebuilds', async () => {
  const dir = project({ 'app/a.tsx': '"use client";\nimport { thing } from "@/lib/missing";\nexport default function A() { return <b>{thing}</b>; }\n' });
  const outFile = path.join(dir, 'islands.js');
  let rebuilt: (r: { ok: boolean; error?: string }) => void = () => {};
  const fixed = new Promise<{ ok: boolean; error?: string }>((resolve) => (rebuilt = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => rebuilt(r) });
  try {
    assert.equal(w.ok, false);
    assert.match(w.error!, /^\[UNRESOLVED_IMPORT\] Could not resolve '@\/lib\/missing' in app\/a\.tsx: module not found$/);
    // the file created, then the importer saved: Rolldown's dev engine resolves it again (an external it kept would not)
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib/missing.ts'), 'export const thing = "found";\n');
    fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nimport { thing } from "@/lib/missing";\nexport default function A() { return <b>{thing} fixed</b>; }\n');
    const r = await within(fixed, 180, `no rebuild after fixing app/a.tsx: ${WATCHER}`);
    assert.equal(r.ok, true, r.error);
    assert.equal(unresolvedImports(fs.readFileSync(outFile, 'utf8')), undefined);
  } finally {
    await w.close!();
  }
});

test('a failed first build recovers when just the missing source is created', async () => {
  const dir = project({ 'app/a.tsx': '"use client";\nimport { thing } from "./missing";\nexport default function A() { return <b>{thing}</b>; }\n' });
  const outFile = path.join(dir, 'islands.js');
  let done: (r: { ok: boolean; error?: string }) => void = () => {};
  const fixed = new Promise<{ ok: boolean; error?: string }>((resolve) => (done = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => done(r) });
  try {
    assert.match(w.error!, /UNRESOLVED_IMPORT/);
    // An unrelated server edit must not cold-start the failed engine.
    fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page() { return null; }');
    const quiet = new Promise(resolve => setTimeout(() => resolve('quiet'), 2200));
    assert.equal(await Promise.race([fixed, quiet]), 'quiet');
    fs.writeFileSync(path.join(dir, 'app/missing.ts'), 'export const thing = "now-found";\n');
    const r = await within(fixed, 15, 'no rebuild after creating the missing file');
    assert.ok(r.ok, r.error);
    assert.ok(fs.readFileSync(outFile, 'utf8').includes('now-found'));
  } finally {
    await w.close!();
  }
});

test('unresolvedImports reads only import declarations heading a module region, not text in a template literal', () => {
  assert.equal(unresolvedImports('//#region app/a.tsx\nimport * as x from "@/lib/x";\nimport "side-effect";\n__rolldown_runtime__.registerFactory("app/a.tsx", 0);\n'),
    "[UNRESOLVED_IMPORT] Could not resolve '@/lib/x' in app/a.tsx: module not found\n[UNRESOLVED_IMPORT] Could not resolve 'side-effect' in app/a.tsx: module not found");
  assert.equal(unresolvedImports('//#region app/doc.tsx\n\tconst code = `\nimport y from "z";\n`;\n'), undefined);
});

test('installedSince: a package the unresolved-import message names, installed now in the project or above (the engine then restarts)', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'installed-'));
  const app = path.join(dir, 'apps/web');
  fs.mkdirSync(app, { recursive: true });
  const msg = (spec: string) => `[UNRESOLVED_IMPORT] Could not resolve '${spec}' in app/a.tsx: module not found`;
  assert.equal(installedSince(app, msg('@scope/pkg/sub')), false);
  fs.mkdirSync(path.join(dir, 'node_modules/@scope/pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/@scope/pkg/package.json'), '{}');
  assert.equal(installedSince(app, msg('@scope/pkg/sub')), true, 'a workspace root\'s node_modules');
  assert.equal(installedSince(app, msg('@/lib/x')), false, 'an alias is no package');
  assert.equal(installedSince(app, msg('./x')), false);
});

// A mixed-export "use client" module that a server page renders directly, its only other importer a module behind
// lazy(() => import()) that has not loaded: no importer that ran ends at a boundary, so the save reloads the islands
// (dev-fast-refresh-fidelity skeptic: hot.js counted the unloaded importer as a path, answered ok and re-ran nothing).
test('a "use client" helper module whose only other importer has not run (lazy): the save reloads the islands', async () => {
  const chip = (text: string) => `"use client";
import { useState } from "react";
export function chipText() { return "${text}"; }
export function Chip() { const [n, setN] = useState(0); return <button onClick={() => setN((c) => c + 1)}>{chipText() + ":" + n}</button>; }
`;
  const dir = project({
    'components/chip.tsx': chip('chip one'),
    'lib/heavy.tsx': 'import { Chip, chipText } from "@/components/chip";\nexport default function Heavy() { return <p>{"heavy " + chipText()}<Chip /></p>; }\n',
    'app/lazy/host.tsx': '"use client";\nimport { lazy, Suspense, useState } from "react";\nconst Heavy = lazy(() => import("@/lib/heavy"));\nexport default function Host() { const [show, setShow] = useState(false); return show ? <Suspense fallback={<i>wait</i>}><Heavy /></Suspense> : <button onClick={() => setShow(true)}>show</button>; }\n',
    'app/lazy/page.tsx': 'import Host from "./host";\nimport { Chip } from "@/components/chip";\nexport default function Page() { return <><Host /><Chip /></>; }\n',
  });
  const outFile = path.join(dir, 'islands.js');
  let next: (p: IslandsPatch) => void = () => {};
  const patch = new Promise<IslandsPatch>((resolve) => (next = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onPatch: (p) => next(p) });
  try {
    assert.ok(w.ok, w.error);
    const initial = path.join(dir, 'initial.js');
    fs.copyFileSync(outFile, initial);
    await new Promise((r) => setTimeout(r, 30));
    fs.writeFileSync(path.join(dir, 'components/chip.tsx'), chip('chip two'));
    const p = await within(patch, 180, `no patch after saving chip.tsx: ${WATCHER}`);
    const patchFile = path.join(dir, 'patches.js');
    fs.writeFileSync(patchFile, `var __patches = ${JSON.stringify({ chip: p })};\n`);
    const s = runScenario(initial, patchFile, 'dev-fast-refresh-lazy.js');
    assert.ok(s.ok, s.output);
  } finally {
    await w.close!();
  }
});

// A save dropped for an unresolved package import carried a sibling module saved with it; Rolldown's dev engine counts
// it as delivered, so the fixing save's patch (the importer only) would leave the sibling's old code running.
// A split save must not restart the engine on a sibling while the importer is still broken (gate 6).
for (const split of [false, true]) test(`a save dropped for a missing package: a sibling saved with it or while broken comes with the fix (${split ? 'split writes' : 'same batch'})`, async () => {
  const screen = (from: string) => `"use client";
import { useState } from "react";
import { label } from "@/lib/label";
import { thing } from "${from}";
export default function Screen() { const [c, setC] = useState(0); return <p onClick={() => setC(c + 1)}>{label + " " + String(thing) + " c=" + c}</p>; }
`;
  const dir = project({
    'lib/label.ts': 'export const label = "label-1";\n',
    'lib/thing.ts': 'export const thing = "thing-1";\n',
    'app/fr/screen.tsx': screen('@/lib/thing'),
    'app/fr/page.tsx': 'import Screen from "./screen";\nexport default function Page() { return <Screen />; }\n',
  });
  const outFile = path.join(dir, 'islands.js');
  let parses = 0;
  let events: string[] = [];
  let received = () => {};
  const note = (event: string) => { events.push(event); received(); };
  const w = await buildIslands({
    projectDir: dir, outFile, mode: 'dev', watch: true,
    onModule: id => { if (id.endsWith('/app/fr/screen.tsx')) parses++; },
    onPatch: (p) => note('patch ' + p.modules.join(',') + (unresolvedImports(p.code) ? ' UNRESOLVED' : '')),
    onRebuild: (r) => note(r.ok ? 'rebuild ok' : 'error ' + (r.error ?? '').split('\n')[0]),
  });
  /** the events of one save: the first (≤ 180 s), then until 2 s pass without one */
  const save = async (files: Record<string, string>) => {
    await new Promise((r) => setTimeout(r, 30));
    events = [];
    const first = new Promise<void>((resolve) => (received = resolve));
    for (const [file, src] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), src);
    await within(first, 180, `no event after the save: ${WATCHER}`);
    for (let n = -1; n !== events.length;) { n = events.length; await new Promise((r) => setTimeout(r, 2000)); }
    return events;
  };
  try {
    assert.ok(w.ok, w.error);
    const broken = { 'app/fr/screen.tsx': screen('not-installed-xyz') };
    const thing = { 'lib/thing.ts': 'export const thing = "thing-2";\n' };
    const both = await save(split ? broken : { ...thing, ...broken });
    // (a busy host may report the two writes as two batches: thing.ts' own patch first, which is fine)
    assert.deepEqual(both.filter((e) => !e.startsWith('error') && e !== 'patch lib/thing.ts'), [], 'the broken save is an error, nothing sent: ' + both.join('; '));
    assert.match(both.join('\n'), /error \[UNRESOLVED_IMPORT\] Could not resolve 'not-installed-xyz' in app\/fr\/screen\.tsx/);
    const before = parses;
    if (split) await save(thing);
    const sibling = await save({ 'lib/label.ts': 'export const label = "label-2";\n' });
    assert.ok(sibling.every((e) => !e.startsWith('patch') && e !== 'rebuild ok'), 'a sibling saved while broken: still broken, nothing sent: ' + sibling.join('; '));
    if (split) assert.equal(parses, before, 'a sibling must not restart the broken importer');
    const fixed = await save({ 'app/fr/screen.tsx': screen('@/lib/thing') });
    assert.deepEqual(fixed, ['rebuild ok'], 'the fix is a full bundle: ' + fixed.join('; '));
    const bundle = fs.readFileSync(outFile, 'utf8');
    assert.equal(unresolvedImports(bundle), undefined);
    assert.ok(bundle.includes('"thing-2"') && bundle.includes('"label-2"') && !bundle.includes('"thing-1"') && !bundle.includes('"label-1"'),
      'the bundle carries both saves the dropped patches had');
  } finally {
    await w.close!();
  }
});
