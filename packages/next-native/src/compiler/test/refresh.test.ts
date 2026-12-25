// React Fast Refresh: dev watch builds turn edits into patches (islands-dev.ts) that src/runtime/dev/hot.js applies
// in JavaScriptCore (test/jsc/refresh.js) with the component state kept, remounts, reloads and error recovery.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/refresh.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, type IslandsPatch } from '../index.ts';
import { runScenario } from './jsc.ts';
import { WATCHER, watchSequence, within } from './within.ts';

watchSequence();
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-refresh-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * a throwaway project that resolves packages from the repo's node_modules; `workspace`: as apps/web of an npm workspace
 * (module ids and registry keys start at the workspace root: "apps/web/app/counter.tsx")
 */
function project(files: Record<string, string>, workspace = false): string {
  let dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  if (workspace) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
    dir = path.join(dir, 'apps/web');
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.mkdirSync(path.join(dir, 'app'));
  for (const [file, src] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), src);
  return dir;
}

const counter = (body: string, extra = '') => `"use client";
import { useState } from "react";
import { label } from "./label";
${extra}
export default function Counter() {
  const [n, setN] = useState(0);
${body}
}
`;
const BUTTON = '  return <button onClick={() => setN((c) => c + 1)}>{label}: {n}</button>;';

// with the React Compiler (react-compiler.ts) too: an edit must not show a render memoized before it; and in an npm
// workspace, where patches name modules from the workspace root as registry keys do
for (const [compiler, workspace] of [[false, false], [true, false], [false, true]]) test(`Fast Refresh${compiler ? ' with the React Compiler' : ''}${workspace ? ' in a workspace app' : ''}: patches keep state, remount on hook changes, reload on other exports, recover from errors`, async () => {
  // import.meta (zustand's devtools reads import.meta.env) must not break the classic-script dev bundle
  const dir = project({
    'app/label.ts': 'export const label = import.meta.env ? "Env" : "Count";\n', 'app/counter.tsx': counter('  if (n >= 5) throw new Error("five boom");\n' + BUTTON),
    'next-native.config.json': JSON.stringify({ reactCompiler: compiler }),
  }, workspace);
  const prefix = workspace ? 'apps/web/' : '';
  const write = (file: string, src: string) => fs.writeFileSync(path.join(dir, 'app', file), src);

  type Event = { patch: IslandsPatch } | { error: string };
  let next: (e: Event) => void = () => {};
  const outFile = path.join(dir, 'islands.js');
  const w = await buildIslands({
    projectDir: dir, outFile, mode: 'dev', watch: true,
    onPatch: (patch) => next({ patch }),
    onRebuild: (r) => { if (!r.ok) next({ error: r.error ?? '' }); },
  });
  const patches: (IslandsPatch & { name: string })[] = [];
  const edit = async (name: string, file: string, src: string) => {
    const event = new Promise<Event>((resolve) => (next = resolve));
    await new Promise((r) => setTimeout(r, 30)); // a new mtime, and the watcher sees one change at a time
    write(file, src);
    const e = await within(event, 180, `${name}: no patch or error after saving ${file}: ${WATCHER}`);
    if ('patch' in e) patches.push({ name, ...e.patch });
    return e;
  };
  try {
    assert.ok(w.ok, w.error);
    assert.equal(w.reactCompiler?.functions ?? 0, compiler ? 1 : 0, JSON.stringify(w.reactCompiler));
    assert.equal(/compiler_runtime\w*\.c\)\(\d+\)/.test(fs.readFileSync(outFile, 'utf8')), compiler, 'Counter is compiled');
    const initial = path.join(dir, 'initial.js');
    fs.copyFileSync(outFile, initial);
    await edit('text', 'counter.tsx', counter(BUTTON.replace('{label}:', '{label} =')));
    await edit('imported module', 'label.ts', 'export const label = "Taps";\n');
    await edit('module throws', 'counter.tsx', counter(BUTTON, 'throw new Error("module boom");'));
    await edit('module fixed', 'counter.tsx', counter(BUTTON));
    await edit('render throws', 'counter.tsx', counter('  if (n >= 0) throw new Error("render boom");\n' + BUTTON));
    await edit('render fixed', 'counter.tsx', counter(BUTTON.replace('{label}:', '{label} is')));
    const syntax = await edit('syntax error', 'counter.tsx', counter(BUTTON.replace('</button>', '</butto')));
    assert.ok('error' in syntax && /counter\.tsx/.test(syntax.error), 'a syntax error fails the build: ' + JSON.stringify(syntax));
    await edit('syntax fixed', 'counter.tsx', counter(BUTTON.replace('{label}:', '{label} ~')));
    await edit('hook added', 'counter.tsx', counter('  const [m] = useState(1);\n' + BUTTON.replace('{label}:', '{label} ~')));
    // the app's own error boundary catches the patch's render error: the app's handled error, not a failed patch
    await edit('caught', 'counter.tsx', counter('  return <Guard><Thrower /></Guard>;', `import { Component, type ReactNode } from "react";
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>recovered</p> : this.props.children; }
}
function Thrower(): ReactNode { throw new Error("caught boom"); }`));
    await edit('caught fixed', 'counter.tsx', counter('  const [m] = useState(1);\n' + BUTTON.replace('{label}:', '{label} ~')));
    // a save that adds props React DOM warns about (an unknown and a misspelt event prop: dev/event-props.js) and a list
    // without keys: console.error warnings, not a failed patch (Chrome applies it: the console and the issues badge)
    await edit('warns', 'counter.tsx', counter('  const [m] = useState(1);\n  return <div onSwipe={() => {}} onclick={() => {}}>{[1, 2].map((i) => <i>{i}</i>)}<button onClick={() => setN((c) => c + 1)}>{label} !: {n}</button></div>;'));
    await edit('non-component export', 'counter.tsx', counter(BUTTON, 'export const helper = 1;'));

    console.log(patches.map((p) => `${p.name}: ${p.modules.join(',')} ${p.code.length} B, save -> patch ${p.ms.toFixed(0)} ms`).join('\n'));
    for (const p of patches) assert.deepEqual(p.modules, [prefix + (p.name === 'imported module' ? 'app/label.ts' : 'app/counter.tsx')]);
    const patchFile = path.join(dir, 'patches.js');
    fs.writeFileSync(patchFile, `var __root = ${JSON.stringify(prefix)};\nvar __patches = ${JSON.stringify(Object.fromEntries(patches.map((p) => [p.name, p])))};\n`);
    const s = runScenario(initial, patchFile, 'refresh.js');
    console.log(`refresh: ${s.pass} checks; apply ${JSON.stringify(s.timings['apply text patch'])} ms`);
    assert.ok(s.ok, s.output);
    await w.latest!();
    assert.match(fs.readFileSync(outFile, 'utf8'), /\bhelper\b/, 'latest() writes the current sources');
  } finally {
    await w.close!();
  }
});

test('dev bundles report the promise rejections nothing handles in JavaScriptCore (the rejection callback; else dev/rejections.js)', async () => {
  const dir = project({ 'app/rejects.tsx': `"use client";
import { useEffect } from "react";
const fail = (what: string) => Promise.resolve().then(() => { throw new Error(what); });
export default function Rejects() {
  useEffect(() => {
    fail("effect chain");
    fail("caught").catch(() => {});
    (async () => { try { await fail("awaited"); } catch {} })();
    Promise.all([fail("all")]).catch(() => {});
    Promise.reject(new Error("bare reject"));
    const later = fail("later");
    Promise.resolve().then(() => later.catch(() => {}));
  }, []);
  return <button onClick={async () => { await null; throw new Error("async handler"); }}>go</button>;
}
` });
  const outFile = path.join(dir, 'islands.js');
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  try {
    assert.ok(w.ok, w.error);
    const s = runScenario(outFile, 'strict-dev.js', 'rejections.js');
    assert.ok(s.ok, s.output);
    const t = runScenario(outFile, 'strict-dev.js', 'rejections.js', { NN_NO_REJECTION_TRACKING: '1' });
    assert.ok(t.ok, t.output);
  } finally {
    await w.close!();
  }
});

test('a dev build that starts with a syntax error reports the fix as a full rebuild', async () => {
  const dir = project({ 'app/a.tsx': '"use client";\nexport default function A() { return <b>a</b; }\n' });
  const outFile = path.join(dir, 'islands.js');
  let rebuilt: (r: { ok: boolean }) => void = () => {};
  const fixed = new Promise<{ ok: boolean }>((resolve) => (rebuilt = resolve));
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true, onRebuild: (r) => rebuilt(r) });
  try {
    assert.equal(w.ok, false);
    assert.match(w.error!, /PARSE_ERROR/);
    fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nexport default function A() { return <b>fixed</b>; }\n');
    assert.equal((await within(fixed, 180, `no rebuild after fixing app/a.tsx: ${WATCHER}`)).ok, true);
    assert.match(fs.readFileSync(outFile, 'utf8'), /"fixed"/);
  } finally {
    await w.close!();
  }
});

test('fixing syntax but leaving an unresolved import only reports success after a clean bundle', async () => {
  const dir = project({ 'app/a.tsx': '"use client";\nexport default function A() { return <b>a</b; }\n' });
  const outFile = path.join(dir, 'islands.js');
  type Result = { ok: boolean; error?: string };
  let rebuilt: (r: Result) => void = () => {};
  const save = (source: string) => {
    const result = new Promise<Result>((resolve) => (rebuilt = resolve));
    fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\n' + source);
    return within(result, 30, 'no rebuild after editing app/a.tsx');
  };
  const patches: IslandsPatch[] = [];
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
    onRebuild: (r) => rebuilt(r), onPatch: (p) => patches.push(p) });
  try {
    assert.match(w.error!, /PARSE_ERROR/);
    const broken = await save('import { value } from "not-installed-xyz"; export default function A() { return <b>{value}</b>; }');
    assert.equal(broken.ok, false);
    assert.match(broken.error!, /UNRESOLVED_IMPORT.*not-installed-xyz/);
    assert.equal((await save('export default function A() { return <b>fixed</b>; }')).ok, true);
    assert.match(fs.readFileSync(outFile, 'utf8'), /"fixed"/);
    assert.deepEqual(patches, []);
  } finally {
    await w.close!();
  }
});
