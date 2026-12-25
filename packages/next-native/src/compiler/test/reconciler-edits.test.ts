// The islands bundle's edits of react-reconciler and scheduler (islands.ts RECONCILER_EDITS, SCHEDULER_EDITS) still find
// what they change in the installed versions: a React upgrade that moves it must not drop an edit silently.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { applySourceEdits, RECONCILER_EDITS, SCHEDULER_EDITS } from '../islands.ts';

const require = createRequire(import.meta.url);
for (const mode of ['production', 'development']) {
  test(`scheduler ${mode}: clock corrections cannot extend a scroll slice or change ordinary deadlines`, () => {
    const file = path.join(path.dirname(require.resolve('scheduler/package.json')), `cjs/scheduler.${mode}.js`);
    const code = applySourceEdits(fs.readFileSync(file, 'utf8'), SCHEDULER_EDITS, file);
    for (const scrolling of [true, false]) {
      let wall = 10_000, now = 0;
      const callbacks: (() => void)[] = [];
      const scheduler: any = {};
      Function('exports', 'globalThis', 'Date', 'performance', 'setImmediate', 'process', code)(
        scheduler, { __nnScrolls: scrolling }, { now: () => wall }, { now: () => now },
        (cb: () => void) => callbacks.push(cb), { env: { NODE_ENV: mode } });
      const yields: boolean[] = [];
      scheduler.unstable_scheduleCallback(scheduler.unstable_NormalPriority, () => {
        yields.push(scheduler.unstable_shouldYield());
        wall -= 60_000;
        yields.push(scheduler.unstable_shouldYield());
        wall += 60_001;
        yields.push(scheduler.unstable_shouldYield());
        now = 5;
        yields.push(scheduler.unstable_shouldYield());
      });
      callbacks.shift()!();
      assert.deepEqual(yields, [false, scrolling, scrolling, true]);
    }
  });
}

for (const [pkg, edits] of [['react-reconciler', RECONCILER_EDITS], ['scheduler', SCHEDULER_EDITS]] as const) {
  for (const mode of pkg === 'scheduler' ? ['production', 'development'] : ['production', 'development', 'profiling']) {
    const file = path.join(path.dirname(require.resolve(`${pkg}/package.json`)), `cjs/${pkg}.${mode}.js`);
    // exact-rules: one test per edit on the installed React, each finding exactly its count of places
    for (const edit of edits) {
      test(`${pkg}.${mode}.js: the edit ${edit.name} finds its ${edit.count} place(s) and changes them`, () => {
        const code = fs.readFileSync(file, 'utf8');
        const edited = applySourceEdits(code, [edit], file);
        assert.notEqual(edited, code);
      });
    }
    test(`${pkg}.${mode}.js: reject source drift even when every rule still matches`, () => {
      const code = fs.readFileSync(file, 'utf8');
      // The match counts survive a change to control flow or time units.
      const changed = pkg === 'scheduler'
        ? code.replace('startTime = currentTime;', 'startTime = currentTime; startTime *= 1000;')
        : code.replace('function recursivelyTraverseDisconnectPassiveEffects(parentFiber) {', '$& if (!parentFiber.child) return;');
      assert.notEqual(changed, code);
      for (const { re, count } of edits) assert.equal(changed.match(new RegExp(re.source, 'g'))?.length, count);
      assert.throws(() => applySourceEdits(changed, edits, file), (error: Error) =>
        error.message.includes(path.basename(file)) && error.message.includes(edits[0].name) &&
        error.message.includes(require(`${pkg}/package.json`).version) && /re-derive/.test(error.message));
    });
    test(`${pkg}.${mode}.js: every edit applies`, () => {
      const code = fs.readFileSync(file, 'utf8');
      // both reads of an external store render as concurrent renders do while default updates are sliced
      if (pkg === 'react-reconciler') assert.equal(applySourceEdits(code, edits, file).split('globalThis.__nnScrolls').length - 1, 3);
      else applySourceEdits(code, edits, file);
    });
  }
}

// exact-rules (fails on MAIN: the edit was dropped silently): a React whose code moved fails the islands build, naming
// the edit and the versions
test('an edit that does not find its places (another React version) fails with its name and the version', () => {
  const file = require.resolve('react-reconciler/package.json').replace('package.json', 'cjs/react-reconciler.production.js');
  const code = fs.readFileSync(file, 'utf8');
  const version = JSON.parse(fs.readFileSync(require.resolve('react-reconciler/package.json'), 'utf8')).version;
  const moved = code.replace(/pushHiddenContext\(workInProgress, prevState\)/g, 'pushHiddenContext(workInProgress, prevState$1)');
  assert.throws(() => applySourceEdits(moved, RECONCILER_EDITS, file),
    new RegExp(`edit "parked-transition-lanes" of react-reconciler ${version.replace(/\./g, '\\.')} \\(the copy next-native's islands runtime imports: [^)]*\\) found 0 place\\(s\\) in react-reconciler\\.production\\.js, not 1`));
  // one place more than expected fails too (the edit would change code it was not derived for)
  const scheduler = require.resolve('scheduler/package.json').replace('package.json', 'cjs/scheduler.production.js');
  assert.throws(() => applySourceEdits(fs.readFileSync(scheduler, 'utf8') + '\nstartTime = currentTime;', SCHEDULER_EDITS, scheduler), /edit "scroll-slice-start" of scheduler \d\S* \(the copy next-native's islands runtime imports: [^)]*\) found 2 place\(s\)/);
});

//: React marks every element rendered again (new props object) for the commit, which
// does not yield: a 200-row list rendered for a count of them was 550 commitUpdate calls in one pass
test('an element rendered again with the same props is not committed; a changed prop, style, handler or removed prop is', async () => {
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
  }`));
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const file = require.resolve('react-reconciler/package.json').replace('package.json', 'cjs/react-reconciler.production.js');
  const module = { exports: {} as any };
  new Function('module', 'exports', 'require', applySourceEdits(fs.readFileSync(file, 'utf8'), RECONCILER_EDITS, file))(module, module.exports, createRequire(file));
  const sent: unknown[][] = [];
  const { config, instances } = createHostConfig({ commit: (payload: string) => { sent.push(JSON.parse(payload)); } });
  const updated: string[] = [];
  const commitUpdate = config.commitUpdate;
  config.commitUpdate = (i: any, type: string, a: any, b: any, f: unknown) => { updated.push(b.id); commitUpdate(i, type, a, b, f); };
  const r = module.exports(config);
  const root = r.createContainer({ rootId: 1 }, 1, null, false, null, '', console.error, console.error, console.error, null);
  const render = (el: React.ReactNode) => { r.updateContainerSync(el, root, null, null); r.flushSyncWork(); updated.sort(); return updated.splice(0); };
  const h = React.createElement, calls: string[] = [];
  const tree = (n: number, same = () => {}) => h('section', { id: 'box' },
    ...Array.from({ length: 5 }, (_, i) => h('div', { id: `row${i}`, key: i, className: 'row', style: { height: 48 } }, 'Row ', i)),
    h('p', { id: 'style', style: { height: n } }), h('p', { id: 'class', className: `c${n}` }),
    h('p', { id: 'gone', ...(n === 1 ? { title: 'x' } : {}) }), h('p', { id: 'same', onClick: same }),
    h('p', { id: 'handler', onClick: () => calls.push(`click ${n}`) }), h('b', { id: 'count' }, n));
  const fixed = () => {};
  render(tree(1, fixed)); sent.length = 0;
  assert.deepEqual(render(tree(2, fixed)), ['class', 'gone', 'handler', 'style']);
  // (the count's text too: ops 6 = props, 7 = text)
  const ops = sent.flat().filter((x, i, all) => typeof x === 'number' && (x === 6 || x === 7) && typeof all[i + 1] === 'number' && typeof all[i + 2] !== 'number');
  assert.equal(ops.length, 4, JSON.stringify(sent));
  const handler: any = [...instances.values()].find((i: any) => i.props.id === 'handler');
  handler.handlers.onClick();
  assert.deepEqual(calls, ['click 2']);
  assert.deepEqual(render(tree(2, fixed)), ['handler'], 'the inline handler alone is new');
});

// exact-rules fix (fails before: `edit "keep-alternate-siblings" of
// react-reconciler 0.31.0 … found 0 place(s)`): an app whose client code brings its own react-reconciler (a second
// renderer: @pixi/react 9.0.0 pins 0.31.0) builds its islands; only the copy the islands runtime imports is edited, the
// other is bundled as installed (a pattern that happens to match in it is not changed either)
test('a second react-reconciler in the app (another renderer\'s, another version) is left as installed', async () => {
  const os = await import('node:os');
  const { buildIslands } = await import('../index.ts');
  const { editedPackages } = await import('../islands.ts');
  const NM = path.join(path.dirname(require.resolve('react/package.json')), '..');
  assert.equal(editedPackages().reconciler, fs.realpathSync(path.dirname(require.resolve('react-reconciler/package.json'))));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-foreign-reconciler-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules'));
    for (const e of fs.readdirSync(NM)) if (e !== '.bin' && e !== '.package-lock.json') fs.symlinkSync(path.join(NM, e), path.join(dir, 'node_modules', e));
    const fr = path.join(dir, 'node_modules/fake-renderer'), rr = path.join(fr, 'node_modules/react-reconciler');
    fs.mkdirSync(path.join(rr, 'cjs'), { recursive: true });
    fs.writeFileSync(path.join(fr, 'package.json'), JSON.stringify({ name: 'fake-renderer', version: '1.0.0', main: 'index.js', dependencies: { 'react-reconciler': '0.31.0' } }));
    fs.writeFileSync(path.join(fr, 'index.js'), 'const Reconciler = require("react-reconciler");\nexports.renderToThing = function () { return Reconciler(1, { expiredLanes: 0 }); };\n');
    fs.writeFileSync(path.join(rr, 'package.json'), JSON.stringify({ name: 'react-reconciler', version: '0.31.0', main: 'index.js' }));
    fs.writeFileSync(path.join(rr, 'index.js'), 'module.exports = require("./cjs/react-reconciler.production.js");\n');
    for (const mode of ['production', 'development']) {
      fs.writeFileSync(path.join(rr, `cjs/react-reconciler.${mode}.js`), 'module.exports = function foreignReconciler(lanes, root) {\n'
        + '  return 0 === (lanes & 127) &&\n    0 === (lanes & root.expiredLanes) ? "foreign reconciler 0.31.0" : "busy";\n};\n');
    }
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true }); fs.mkdirSync(path.join(dir, '.next/server/app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'foreign-app', private: true }));
    fs.writeFileSync(path.join(dir, 'app/page.tsx'), '"use client";\nimport { renderToThing } from "fake-renderer";\nexport default function P() { return <p>{renderToThing()}</p>; }\n');
    fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
      + 'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};');
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.equal(r.ok, true, String(r.error));
    // the runtime in islands.js, the page's modules in its chunks (islands/…)
    const out = [outFile, ...(fs.readdirSync(path.join(dir, 'islands'), { recursive: true }) as string[]).map((f) => path.join(dir, 'islands', f))]
      .filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    assert.match(out, /foreign reconciler 0\.31\.0/);
    assert.doesNotMatch(out, /__nnScrolls\s*\?\s*95\s*:\s*127\)\s*&&\s*0\s*===?\s*\(\w+\s*&\s*\w+\.expiredLanes\)\s*\?\s*["`]foreign/, 'the foreign copy is not edited');
    // next-native's own reconciler is edited as before
    assert.match(out, /__nnWebType/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
