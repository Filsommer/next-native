// islands.js: Rolldown build (release + dev, watch, errors) and behaviour in JavaScriptCore via test/jsc.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/islands.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { fixtureProblem } from './fixtures.ts';
import { bundleText, runScenario } from './jsc.ts';
import { cost, giga } from './work.ts';
import { basePackage } from './warm-base.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const DEMO = fileURLToPath(new URL('../../../../../apps/demo/', import.meta.url));
// Tests over the working repository's demo apps skip where those are absent (the public export: scripts/public-export).
const NO_DEMO = !fs.existsSync(DEMO) && 'apps/demo is not here';
const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-islands-'));
/** the demo's release islands build: this tree's compiler against its merge base's (poc/next-native; NN_WARM_BASE:
 *  another ref), both in one clean process (test/warm-cost.ts --islands: one cold build each, then five warm builds
 *  each, alternating, a full GC before each). The i-th warm builds of the two run back to back and swing together
 *  with the host: the guard takes the median of their five ratios, for the JS main thread's instructions (thread.c:
 *  the compiler's plugins, the React Compiler; ≤ 1.04) and the whole process's (Rolldown's and lightningcss's
 *  threads too; ≤ 1.035). A measurement over a bound is repeated, up to three: a regression costs more every time.
 *  Same tree on both sides, natural load 530-870: main 0.970-1.005, process 0.975-1.010 (ratios of the medians, 10
 *  runs); under scripts/starve.py 170 12 the medians swing 0.88-1.02, the paired ratios 0.958-1.008. A build doing
 *  5 % more work (an injected loop in a plugin): main 1.077-1.098, process 1.039-1.057: it fails on any host; 2.5 %
 *  more: main 1.024-1.053. Until 2026-11-23 an absolute bound (19 G) on the
 *  in-process count failed at load 700-900 (19.1-21.4 G vs 17.4 G alone: the native pools spin while a starved peer
 *  holds the work) and let a +9 % build pass. The demo may grow freely (both sides build it); ISLANDS_BUDGET is the
 *  blow-up bound left for a copy without git (no base). */
const ISLANDS_MAIN_RATIO = 1.04;
const ISLANDS_PROCESS_RATIO = 1.035;
const ISLANDS_BUDGET = 30e9;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** a throwaway project that resolves packages from the repo's node_modules */
function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

for (const [mode, loading] of [['release', 'split'], ['release', 'lazy'], ['dev', undefined]] as const) {
  const name = `${mode}${loading ? `, ${loading}` : ''}`;
  test(`fixtures (${name}): runtime features in JavaScriptCore`, async () => {
    const outFile = path.join(tmp, `fixtures.${mode}${loading ? `.${loading}` : ''}.js`);
    const r = await buildIslands({ projectDir: FIXTURES, outFile, mode, loading });
    assert.ok(r.ok, r.error);
    assert.equal(r.chunks !== undefined, loading === 'split');
    const s = runScenario(outFile, ...(mode === 'dev' ? ['strict-dev.js'] : []), 'fixtures.js');
    console.log(`fixtures ${name}: ${r.bytes} B built in ${r.ms.toFixed(0)} ms; JSC eval ${s.timings.eval} ms`);
    assert.ok(s.ok, s.output);
  });
}

test('split release build of the demo: chunks load on first use, once', { skip: NO_DEMO }, async () => {
  const outFile = path.join(tmp, 'split', 'islands.js');
  const r = await buildIslands({ projectDir: DEMO, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const files = r.chunks!.map((c) => c.file);
  for (const file of files.filter(f => f.startsWith('islands/shared/action-error-'))) {
    const helper = fs.readFileSync(path.join(path.dirname(outFile), file), 'utf8');
    assert.match(helper, /UnrecognizedActionError/);
    assert.ok(helper.length < 1024, `keep the startup action error helper small (${helper.length} bytes)`);
  }
  for (const f of ['app/components/camera-card.tsx.js', 'app/web-apis/web-apis-demo.tsx.js', 'next-native/actions.js', 'next-native/web/url.js']) {
    assert.ok(files.includes(`islands/${f}`), f);
  }
  const entry = fs.readFileSync(outFile, 'utf8');
  assert.doesNotMatch(bundleText(outFile), /__nnHostCommit|three consecutive commits/, 'empty commit diagnostics stay in dev');
  assert.ok(!entry.includes('Taken at') && !entry.includes('nn-web-apis-ids'), 'client modules are not in islands.js');
  assert.ok(!entry.includes('Server Action') && !entry.includes('Invalid URL'), 'nor the Server Actions client or lazily installed web APIs');
  assert.ok(!/[^\x00-\x7f]/.test(bundleText(outFile)), 'ASCII only ("Loading…" is escaped): JavaScriptCore keeps Latin-1 sources at 1 byte per character');
  assert.equal(r.reactCompiler?.from, 'next.config', 'the demo has reactCompiler in next.config.ts');
  assert.ok(r.reactCompiler.functions > 0 && r.reactCompiler.modules > 0);
  console.log(`demo split: islands.js ${entry.length} B, ${files.length} chunks, ${r.bytes} B in all`);
  fs.rmSync(path.join(tmp, 'split/islands/app/components/route-info.tsx.js')); // chunks.js: a chunk that cannot load
  const s = runScenario(outFile, 'chunks.js');
  assert.ok(s.ok, s.output);
  const owners = [...s.output.matchAll(/"owner":"([^"]+)","reason":"Web island\./g)].map(m => m[1]);
  assert.ok(owners.length > 1, s.output);
  assert.deepEqual(owners, owners.toSorted(), 'stable web diagnostics keep the release entry and render-pass cache key reproducible');
});

// scheduler captures the prelude's timers when it first evaluates: as a CommonJS module in a shared chunk it still
// evaluates lazily, after the prelude
test('split build: a client module that imports scheduler shares React\'s, and default-priority updates render', async () => {
  const dir = tempProject({
    'app/later.tsx': `"use client";
import { useEffect, useState } from "react";
import { unstable_now } from "scheduler";
export default function Later() {
  const [text, setText] = useState("mounted");
  useEffect(() => { setTimeout(() => setText("updated at " + Math.round(unstable_now() * 0)), 0); }, []);
  return <p>{text}</p>;
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/later.tsx", "default", "{}", 1); } },
  { name: "a default-priority update rendered through scheduler", run: function () { nn.check(nn.text(-1) === "updated at 0", nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.ok(r.chunks!.some((c) => c.file.startsWith('islands/shared/') && c.modules.some((m) => m.includes('scheduler'))), 'scheduler is a shared chunk');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// Radix's useLayoutEffect is a no-op without `document` (its SSR guard): Radix's packages get React's (Avatar: its `new Image()`
// preload's status reaches the component; Presence unmounts closed content, as in Chrome)
test('Radix\'s layout effects run in islands (Avatar, Presence)', async () => {
  const pkg = (name: string, src: string) => ({
    [`vendor/node_modules/@radix-ui/${name}/package.json`]: JSON.stringify({ name: `@radix-ui/${name}`, version: '1.0.0', main: 'index.js' }),
    [`vendor/node_modules/@radix-ui/${name}/index.js`]: src,
  });
  const uses = (label: string) => `import * as React from "react";
import { useLayoutEffect } from "@radix-ui/react-use-layout-effect";
export function Status() { const [s, set] = React.useState("idle"); useLayoutEffect(() => set("ran"), []); return React.createElement("span", null, "${label}:" + s); }
`;
  const dir = tempProject({
    ...pkg('react-use-layout-effect', 'import * as React from "react";\nexport const useLayoutEffect = globalThis?.document ? React.useLayoutEffect : () => {};\n'),
    ...pkg('react-avatar', uses('avatar')),
    ...pkg('react-presence', uses('presence')),
    'app/both.tsx': `"use client";
import { Status as Avatar } from "../vendor/node_modules/@radix-ui/react-avatar";
import { Status as Presence } from "../vendor/node_modules/@radix-ui/react-presence";
export default function Both() { return <p><Avatar /> <Presence /></p>; }
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/both.tsx", "default", "{}", 1); } },
  { name: "effects", run: function () { nn.check(nn.text(-1) === "avatar:ran presence:ran", nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// shims/react-dom.js is react-dom in islands and in the Server Actions chunk (Next's Flight client imports it): its
// version is the installed react-dom's (a hard-coded copy stayed 19.3.0 after the React 19.3.1 upgrade)
for (const mode of ['release', 'dev'] as const) test(`${mode} build: react-dom's version in islands is the installed react-dom's`, async () => {
  const installed = createRequire(path.join(REPO, 'package.json'))('react-dom/package.json').version;
  const dir = tempProject({
    'app/version.tsx': `"use client";
import ReactDOM, { version } from "react-dom";
export default function Version() { return <p>{version + " " + ReactDOM.version}</p>; }
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/version.tsx", "default", "{}", 1); } },
  { name: "react-dom's version (named and default export)", run: function () { nn.check(nn.text(-1) === ${JSON.stringify(`${installed} ${installed}`)}, nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// Rolldown rewrites `[ ] + # %`… in entry names; the loaders must ask for the files it writes
test('split build: client modules in dynamic-route folders load from the chunk files Rolldown writes', async () => {
  const like = (text: string) => `"use client";\nexport default function Like() { return <p>${text}</p>; }\n`;
  const dir = tempProject({
    'app/blog/[slug]/like.tsx': like('slug'),
    'app/shop/[[...path]]/cart.tsx': like('catch-all'),
    'app/(group)/(.)x/[id]/p#1%.tsx': like('intercepted'),
    'app/blog/_slug_/like.tsx': like('underscores'),
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnMountIsland(-1, "[project]/app/blog/[slug]/like.tsx", "default", "{}", 1);
    __nnMountIsland(-2, "[project]/app/shop/[[...path]]/cart.tsx", "default", "{}", 2);
    __nnMountIsland(-3, "[project]/app/(group)/(.)x/[id]/p#1%.tsx", "default", "{}", 3);
    __nnMountIsland(-4, "[project]/app/blog/_slug_/like.tsx", "default", "{}", 4);
  } },
  { name: "every island rendered from its chunk", run: function () {
    nn.check(nn.text(-1) === "slug", nn.text(-1)); nn.check(nn.text(-2) === "catch-all", nn.text(-2));
    nn.check(nn.text(-3) === "intercepted", nn.text(-3)); nn.check(nn.text(-4) === "underscores", nn.text(-4));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const entry = fs.readFileSync(outFile, 'utf8');
  for (const m of entry.matchAll(/__nnRequire\("(islands\/app\/[^"]+)"\)/g)) assert.ok(fs.existsSync(path.join(dir, 'out', m[1])), m[1]);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// react-compiler.ts: next.config `reactCompiler` turns it on for the islands, next-native.config.json overrides it
test('React Compiler: follows next.config, memoizes in JavaScriptCore, off in next-native.config.json', async () => {
  const files = {
    'next.config.mjs': 'export default { reactCompiler: true };\n',
    // Row writes outside itself, so the compiler leaves it as written; Counter's <Row /> element is memoized
    'app/counter.tsx': `"use client";
import { useState } from "react";
function Row({ label }: { label: string }) {
  globalThis.__rowRenders = (globalThis.__rowRenders ?? 0) + 1;
  return <li>{label}</li>;
}
export default function Counter() {
  const [n, setN] = useState(0);
  return <ul><button onClick={() => setN(n + 1)}>{"n=" + n}</button><Row label="row" /></ul>;
}
`,
    'scenario.js': `var compiled = __compiled;
globalThis.__scenario = [
  { name: "mount, tap 3x", run: function () {
    __nnMountIsland(-1, "[project]/app/counter.tsx", "default", "{}", 1);
    for (var i = 0; i < 3; i++) nn.tap(nn.byText(-1, "n="));
  } },
  { name: "Row renders once when compiled", run: function () {
    nn.check(nn.text(-1) === "n=3row", nn.text(-1));
    nn.check(globalThis.__rowRenders === (compiled ? 1 : 4), "Row rendered " + globalThis.__rowRenders + " times");
  } },
];
`,
  };
  for (const own of [undefined, false]) {
    const dir = tempProject(own === undefined ? files : { ...files, 'next-native.config.json': JSON.stringify({ reactCompiler: own }) });
    const outFile = path.join(dir, 'out', 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    const compiled = own === undefined;
    assert.deepEqual(r.reactCompiler, compiled ? { from: 'next.config', functions: 1, modules: 1, skipped: ['app/counter.tsx:4: This value cannot be modified'] } : null);
    fs.writeFileSync(path.join(dir, 'compiled.js'), `var __compiled = ${compiled};\n`);
    const s = runScenario(outFile, path.join(dir, 'compiled.js'), path.join(dir, 'scenario.js'));
    assert.ok(s.ok, s.output);
  }
});

// a module Babel's parser rejects is left as written, reported as skipped: the compiler is an optimization, the build
// goes on (cdb-fix). tablecn: a barrel-import rewrite drops `import { type A as B }` and keeps `export { type B }`
// ("Export 'B' is not defined"); here the same export of a type with no binding, which Rolldown strips
test('React Compiler: a module Babel cannot parse is left uncompiled, not a failed build', async () => {
  const dir = tempProject({
    'next.config.mjs': 'export default { reactCompiler: true };\n',
    'app/types.ts': 'export type DialogProps = { open: boolean };\n',
    'app/dialog.tsx': `"use client";
import { useState, type ReactNode } from "react";
export function Dialog({ children }: { children: ReactNode }) {
  const [open] = useState(true);
  return <div data-open={open}>{children}</div>;
}
export { type DialogPrimitiveProps };
`,
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(r.reactCompiler?.functions, 0);
  assert.equal(r.reactCompiler?.skipped.length, 1);
  assert.match(r.reactCompiler!.skipped[0], /^app\/dialog\.tsx: not parsed by Babel \(Export 'DialogPrimitiveProps' is not defined/);
});

test('demo client components (dev build) in JavaScriptCore', { skip: NO_DEMO }, async () => {
  // the fixture: next dev's manifests after it compiled /base-ui-lab (fixtures.ts), not whatever a dev session left
  const problem = fixtureProblem('demo-dev-manifests');
  assert.ok(!problem, problem!);
  const outFile = path.join(tmp, 'demo.dev.js');
  const r = await buildIslands({ projectDir: DEMO, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.modules, [
    '[project]/apps/demo/app/a11y-lab/focus/focus-lab.tsx', '[project]/apps/demo/app/alert/lab.tsx', '[project]/apps/demo/app/anim-lab/runner.tsx',
    '[project]/apps/demo/app/attribute-lab/page.tsx', '[project]/apps/demo/app/base-ui-lab/lab.tsx',
    '[project]/apps/demo/app/blog/error.tsx', '[project]/apps/demo/app/chat-lab/chat.tsx', '[project]/apps/demo/app/chat-lab/native-list.tsx',
    '[project]/apps/demo/app/chat-lab/web-list.tsx', '[project]/apps/demo/app/components/camera-card.tsx', '[project]/apps/demo/app/components/native-counter.tsx', '[project]/apps/demo/app/components/platform-badge.tsx',
    '[project]/apps/demo/app/components/route-info.tsx', '[project]/apps/demo/app/dialogs/dialog-lab.tsx', '[project]/apps/demo/app/dialogs/target/mounted.tsx',
    '[project]/apps/demo/app/document-head/head-reader.tsx',
    '[project]/apps/demo/app/extension-targets/shared/shared-item.tsx', '[project]/apps/demo/app/extension-targets/widget-demo.tsx',
    '[project]/apps/demo/app/feed/client-list.tsx', '[project]/apps/demo/app/gallery/ui/back.tsx', '[project]/apps/demo/app/gallery/ui/confirm.tsx',
    '[project]/apps/demo/app/gallery/ui/forward.tsx', '[project]/apps/demo/app/gallery/ui/like.tsx', '[project]/apps/demo/app/gallery/ui/modals.tsx',
    '[project]/apps/demo/app/geolocation/checks/checks.tsx', '[project]/apps/demo/app/geolocation/geolocation-demo.tsx',
    '[project]/apps/demo/app/geolocation/island/web-geolocation.tsx',
    '[project]/apps/demo/app/glass/material-switch.tsx',
    '[project]/apps/demo/app/guestbook/controls/controls.tsx', '[project]/apps/demo/app/guestbook/guestbook-form.tsx', '[project]/apps/demo/app/guestbook/like-button.tsx',
    '[project]/apps/demo/app/haptics-lab/lab.tsx', '[project]/apps/demo/app/island-input/pop-select.tsx', '[project]/apps/demo/app/island-tiles/tile-card.tsx', '[project]/apps/demo/app/motion/motion-demo.tsx', '[project]/apps/demo/app/native-code/native-demo.tsx', '[project]/apps/demo/app/native-code/rerender/blip.tsx', '[project]/apps/demo/app/native-code/rerender/frame.tsx', '[project]/apps/demo/app/native-code/rerender/rerender-check.tsx', '[project]/apps/demo/app/native-look/[look]/gallery.tsx', '[project]/apps/demo/app/nn-check/cookies/native-side.tsx', '[project]/apps/demo/app/nn-check/cookies/web-side.tsx', '[project]/apps/demo/app/object-order/keys.tsx', '[project]/apps/demo/app/object-order/web-keys.tsx', '[project]/apps/demo/app/opfs/opfs-demo.tsx',
    '[project]/apps/demo/app/parity-lab/ink-island.tsx', '[project]/apps/demo/app/parity-lab/pseudo-toggle.tsx', '[project]/apps/demo/app/push/push-demo.tsx', '[project]/apps/demo/app/realtime/realtime-demo.tsx', '[project]/apps/demo/app/resize-lab/resize-probe.tsx', '[project]/apps/demo/app/router-lab/search-list.tsx', '[project]/apps/demo/app/safety-net/reveal.tsx', '[project]/apps/demo/app/segment-lab/counter.tsx', '[project]/apps/demo/app/starting-lab/leftovers.tsx', '[project]/apps/demo/app/starting-lab/runner.tsx', '[project]/apps/demo/app/storage/storage-demo.tsx', '[project]/apps/demo/app/styles-lab/platform-info.tsx', '[project]/apps/demo/app/table/client.tsx', '[project]/apps/demo/app/tabs/drafts-action.tsx', '[project]/apps/demo/app/toasts/toast-lab.tsx',
    '[project]/apps/demo/app/web-apis/web-apis-demo.tsx',
    '[project]/apps/demo/app/web-fallback/color-field.tsx', '[project]/apps/demo/app/web-fallback/fallback-demo.tsx', '[project]/apps/demo/app/web-fallback/sales-chart.tsx',
    '[project]/apps/demo/app/web-fallback/sparkline.tsx',
    // shadcn/ui on Base UI (/base-ui-lab): the "use client" ones (SPEC §10.1)
    ...['alert-dialog', 'checkbox', 'collapsible', 'context-menu', 'dialog', 'drawer', 'dropdown-menu', 'label', 'popover', 'radio-group',
      'scroll-area', 'select', 'separator', 'sheet', 'sonner', 'switch', 'tabs', 'toggle-group', 'toggle', 'tooltip'].map((c) => `[project]/apps/demo/components/ui/${c}.tsx`),
    // Base UI's own "use client" modules, from next dev's manifest of /base-ui-lab: its server page renders
    // components/ui/button (no "use client"), which imports Base UI's Button
    '[project]/node_modules/@base-ui/react/button/Button.mjs', '[project]/node_modules/@base-ui/utils/useRefWithInit.mjs',
  ]);
  assert.deepEqual(r.web.map((m) => [m.key, m.reason]), [
    ['[project]/apps/demo/app/chat-lab/web-list.tsx', 'use web'],
    ['[project]/apps/demo/app/geolocation/island/web-geolocation.tsx', 'use web'],
    ['[project]/apps/demo/app/island-input/pop-select.tsx', 'use web'],
    ['[project]/apps/demo/app/island-tiles/tile-card.tsx', 'use web'],
    ['[project]/apps/demo/app/nn-check/cookies/web-side.tsx', 'use web'],
    ['[project]/apps/demo/app/object-order/web-keys.tsx', 'use web'], ['[project]/apps/demo/app/parity-lab/ink-island.tsx', 'use web'],
    ['[project]/apps/demo/app/safety-net/reveal.tsx', 'recorded'], // (the demo's next-native.web-islands.json)
    ['[project]/apps/demo/app/web-fallback/color-field.tsx', 'auto'], ['[project]/apps/demo/app/web-fallback/sales-chart.tsx', 'use web'],
  ], 'Chart.js ("use web") and react-colorful (detected) render in web islands');
  const s = runScenario(outFile, 'demo.js');
  assert.ok(s.ok, s.output);
});

test('release build of the demo: size and cost', { skip: NO_DEMO }, async () => {
  const problem = fixtureProblem('demo-build');
  assert.ok(!problem, problem!);
  const outFile = path.join(tmp, 'demo.release.js');
  const first = await cost(() => buildIslands({ projectDir: DEMO, outFile, mode: 'release' }));
  assert.ok(first.value.ok, first.value.error);
  const made = basePackage(REPO, process.env.NN_WARM_BASE ?? 'poc/next-native');
  const median = (n: number[]) => [...n].sort((x, y) => x - y)[n.length >> 1];
  const paired = (a: number[], b: number[]) => (a.length && b.length ? median(a.map((x, i) => x / b[i])) : NaN);
  const g = (n: number[]) => n.map((x) => x.toFixed(3)).join(' / ');
  let main = NaN;
  let proc = NaN;
  let warm: Record<'main' | 'process' | 'refMain' | 'refProcess', number[]>;
  for (let attempt = 1; ; attempt++) {
    const out = execFileSync(process.execPath, ['--expose-gc', '--experimental-strip-types', '--no-warnings',
      fileURLToPath(new URL('./warm-cost.ts', import.meta.url)), DEMO, '5', ...(made ? [made.dir] : []), '--islands'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }); // stderr: Rolldown's plugin timings; in the error when it fails
    warm = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{"main"')).pop()!);
    assert.ok(warm.process.length && (!made || warm.refProcess.length), `warm-cost.ts measured no warm build (${JSON.stringify(warm)})`);
    main = paired(warm.main, warm.refMain);
    proc = paired(warm.process, warm.refProcess);
    console.log(`demo release islands.js: ${first.value.bytes} B; first build ${giga(first.instructions)} (${first.ms.toFixed(0)} ms); warm (${attempt}) main ${g(warm.main)} G` +
      ` vs base ${made?.base.slice(0, 9) ?? '-'} ${g(warm.refMain)} G; process ${g(warm.process)} G vs ${g(warm.refProcess)} G; paired ratios main ${main.toFixed(4)},` +
      ` process ${proc.toFixed(4)} (load ${os.loadavg()[0].toFixed(0)})`);
    if (attempt === 3 || !(main >= ISLANDS_MAIN_RATIO || proc >= ISLANDS_PROCESS_RATIO)) break;
  }
  assert.ok(median(warm.process) * 1e9 < ISLANDS_BUDGET, `release build < ${giga(ISLANDS_BUDGET)} instructions (median warm build ${median(warm.process).toFixed(3)} G)`);
  const why = `the merge base's ${made?.base.slice(0, 9)} (median of the paired warm builds' ratios, three measurements; an intended cost: say so in the report, NN_WARM_BASE=HEAD skips it)`;
  assert.ok(!(proc >= ISLANDS_PROCESS_RATIO), `release islands build's instructions ≤ ${ISLANDS_PROCESS_RATIO} × ${why}: ${proc.toFixed(4)}`);
  assert.ok(!(main >= ISLANDS_MAIN_RATIO), `release islands build's main-thread instructions ≤ ${ISLANDS_MAIN_RATIO} × ${why}: ${main.toFixed(4)}`);
  const code = bundleText(outFile);
  assert.ok(!/process\.env|jsxDEV/.test(code), 'production React, NODE_ENV inlined');
  assert.ok(code.includes('__nnHost.callModule') || code.includes('.callModule('), 'native module bridge included');
});

test('an unresolved import fails the build instead of becoming a global', async () => {
  const dir = tempProject({ 'app/broken.tsx': '"use client";\nimport x from "does-not-exist";\nexport default () => x;\n' });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out.js'), mode: 'release' });
  assert.equal(r.ok, false);
  assert.match(r.error!, /Could not resolve 'does-not-exist'/);
});

test('CSS imports: global CSS is dropped, CSS modules map to the class names Next generated', async () => {
  // what Turbopack writes for app/ui/styled.module.css: a flat source map in production (short class names since
  // Next 16.4), an index map in dev
  const generated = (names: Record<string, string>) =>
    `__turbopack_context__.v({\n${Object.entries(names).map(([k, v]) => `  "${k}": "${v}",\n`).join('')}});\n`;
  const sourceMap = (names: Record<string, string>, layer: string) => ({
    version: 3,
    sources: [`turbopack:///[project]/app/ui/styled.module.css [${layer}] (css module)`, 'turbopack:///[project]/app/ui/styled.tsx'],
    sourcesContent: [generated(names), ''],
    mappings: '',
  });
  const files = {
    'app/ui/styled.tsx': '"use client";\nimport s from "./styled.module.css";\nimport "./global.css";\nexport default () => <p className={s.card}>x</p>;\n',
    'app/ui/styled.module.css': '.card{padding:4px}',
    'app/ui/global.css': '.g{color:red}',
    '.next/server/chunks/ssr/app_ui_0abc._.js.map': JSON.stringify(sourceMap({ card: 'O5ZphG_card' }, 'app-ssr')),
    '.next/dev/server/chunks/ssr/_0def._.js.map': JSON.stringify({
      version: 3, sources: [], sections: [{ offset: { line: 0, column: 0 }, map: sourceMap({ card: 'styled-module__O5ZphG__card' }, 'app-ssr') }],
    }),
  };
  for (const [mode, expected] of [['release', 'O5ZphG_card'], ['dev', 'styled-module__O5ZphG__card']] as const) {
    const dir = tempProject(files);
    const outFile = path.join(dir, 'out.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const code = bundleText(outFile);
    assert.match(code, new RegExp(`card"?:\\s*[\`"]${expected}[\`"]`), mode);
    assert.ok(!code.includes('color:red'));
  }
});

test('CSS imports of a webpack build (`next build --webpack`): CSS modules map to the names its css-loader generated', async () => {
  // no source maps to read: Next's getCssModuleLocalIdent names them `<file|folder>_<local>__<sha1 of path and name>`
  const dir = tempProject({
    'app/ui/styled.tsx': '"use client";\nimport s from "./styled.module.css";\nimport b from "./button/index.module.css";\nexport default () => <p className={s.card + " " + b.Button}>x</p>;\n',
    'app/ui/styled.module.css': '/* .comment */ .card{padding:4px;background:url(a.png)} .card:hover .icon-x{opacity:.5}',
    'app/ui/button/index.module.css': '.Button{color:red}',
    '.next/server/webpack-runtime.js': '',
  });
  const outFile = path.join(dir, 'out.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const code = bundleText(outFile);
  const hash = (rel: string, name: string) => createHash('sha1').update(`filePath:${rel}#className:${name}`).digest('base64').slice(0, 5).replace(/[^a-zA-Z0-9-_]/g, '_');
  for (const [local, generated] of [['card', `styled_card__${hash('app/ui/styled.module.css', 'card')}`],
    ['icon-x', `styled_icon-x__${hash('app/ui/styled.module.css', 'icon-x')}`], ['Button', `button_Button__${hash('app/ui/button/index.module.css', 'Button')}`]]) {
    assert.ok(code.includes(generated), `${local} -> ${generated}`);
  }
  // (the bundle's runtime has words like "png" of its own, e.g. opfs.js's MIME table: look for generated class names only)
  assert.ok(!/styled_(comment|png|a)__/.test(code), 'no names from comments or URLs');
});

test('next/image with the app\'s images.loaderFile: an island running the loader (server and client components)', async () => {
  const dir = fs.realpathSync(tempProject({
    'package.json': '{"name":"loader-fixture","private":true}',
    'next.config.mjs': 'export default { images: { loader: "custom", loaderFile: "./image-loader.js" } };',
    'image-loader.js': 'export default function loader({ src, width }) { return `/real${src}-LOADED.png?w=${width}`; }',
    'app/pic.tsx': '"use client";\nimport Image from "next/image";\nexport default () => <Image src="/probe.png" alt="" width={200} height={200} />;\n',
    '.next/images-manifest.json': JSON.stringify({ version: 1, images: { loader: 'custom', loaderFile: './image-loader.js', path: '/_next/image' } }),
  }));
  const imageKey = '[project]/node_modules/next/dist/client/image-component.js';
  fs.mkdirSync(path.join(dir, '.next/server/app'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'),
    `globalThis.__RSC_MANIFEST={};globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { [imageKey]: { id: 777, name: 'Image', chunks: [], async: false } } })};`);
  const { discoverClientModules } = await import('../client-modules.ts');
  const { buildModuleMap } = await import('../module-map.ts');
  const found = discoverClientModules(dir, dir, 'release');
  assert.equal(found.idMap['777'], imageKey, "the server's next/image reference is an island");
  assert.match(found.modules.find((m) => m.key === imageKey)!.file, /shims[\\/]next-image\.js$/);
  assert.deepEqual((await buildModuleMap(dir, 'release'))['777'], { path: imageKey, builtin: null, internal: null, island: true });
  const outFile = path.join(dir, 'out.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.ok(bundleText(outFile).includes('-LOADED.png?w='), 'the loader file is bundled for next/image');
  fs.rmSync(path.join(dir, '.next/images-manifest.json'));
  assert.equal((await buildModuleMap(dir, 'release'))['777'].builtin, 'next/image', 'the default loader: native next/image');
});

test('a deploymentId never reaches the islands: a server-only redeploy changes no island (OTA, SPEC §15)', async () => {
  // next/image's shim imports Next's shared/lib/deployment-id; inlining next.config's deploymentId there (as test-hygiene
  // did) made every island that renders an <Image> a new blob per deployment (ota-modal-fuzz: the Shop's search view),
  // and the app's own build (no id in its environment) differ from the deployment it embeds
  const bundles: string[] = [];
  for (const id of ['dpl_one', 'dpl_two', undefined]) {
    const dir = fs.realpathSync(tempProject({
      'package.json': '{"name":"dpl-fixture","private":true}',
      'next.config.mjs': `export default ${id ? `{ deploymentId: ${JSON.stringify(id)} }` : '{}'};`,
      'app/pic.tsx': '"use client";\nimport Image from "next/image";\nexport default () => <Image src="/probe.png" alt="" width={200} height={200} />;\n',
    }));
    const outFile = path.join(dir, 'out.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    bundles.push(bundleText(outFile));
  }
  assert.ok(bundles[0].includes('removeAttribute'), "Next's deployment-id module is in the islands");
  assert.ok(!/dpl_one|process\.env/.test(bundles[0]), 'no deployment id, no process.env');
  assert.equal(bundles[1], bundles[0], 'the same islands for two deployments');
  assert.equal(bundles[2], bundles[0], 'and without a deployment id (the app build)');
});

test('a webpack build (`next build --webpack`): client references keyed by absolute path become registry keys', async () => {
  const dir = fs.realpathSync(tempProject({
    'package.json': '{"name":"webpack-fixture","private":true}',
    'app/counter.tsx': '"use client";\nexport default function Counter() { return <b>WEBPACK-COUNTER</b>; }\n',
  }));
  const manifest = { '/page': { clientModules: {
    [path.join(dir, 'app/counter.tsx')]: { id: 4242, name: '*', chunks: [], async: false },
    [path.join(dir, 'node_modules/next/dist/client/components/client-page.js')]: { id: 1304, name: '*', chunks: [], async: false },
  } } };
  fs.mkdirSync(path.join(dir, '.next/server/app'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'),
    `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify(manifest['/page'])};`);
  const { discoverClientModules } = await import('../client-modules.ts');
  const { buildModuleMap } = await import('../module-map.ts');
  assert.deepEqual(discoverClientModules(dir, dir, 'release').idMap, { 4242: '[project]/app/counter.tsx' });
  const map = await buildModuleMap(dir, 'release');
  assert.deepEqual(map['4242'], { path: '[project]/app/counter.tsx', builtin: null, internal: null });
  assert.equal(map['1304'].internal, 'client-page');
});

// npm-sample-2 §3.1: after `next build`, a "use client" file no route renders (a leftover importing a package that is not
// installed) failed the release islands build, and with it withNextNative's publish step: `next build` failed where
// Next itself never compiles the file. Now the build is retried without the files no manifest names, which are named.
test('release after next build: a failure from "use client" files no route renders is built without them, named', async () => {
  const dir = fs.realpathSync(tempProject({
    'package.json': '{"name":"unreferenced-fixture","private":true}',
    'app/counter.tsx': '"use client";\nimport { Inner } from "./inner";\nexport default function Counter() { return <b>LISTED-COUNTER<Inner /></b>; }\n',
    'app/inner.tsx': '"use client";\nexport function Inner() { return <i>CLIENT-ONLY-IMPORT</i>; }\n',
    'lib/leftover.tsx': '"use client";\nimport { Map } from "not-installed-package";\nexport default function Leftover() { return <Map />; }\n',
  }));
  const outFile = path.join(dir, 'out.js');
  const before = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(!before.ok && /not-installed-package/.test(before.error ?? ''), 'without manifests (no next build) every scanned file is built');
  fs.mkdirSync(path.join(dir, '.next/server/app'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'),
    `globalThis.__RSC_MANIFEST={};globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { '[project]/app/counter.tsx [app-client] (ecmascript, async loader)': { id: 11, name: '*', chunks: [], async: false } } })};`);
  const { discoverClientModules } = await import('../client-modules.ts');
  const all = discoverClientModules(dir, dir, 'release');
  assert.deepEqual(all.modules.map((m) => m.key), ['[project]/app/counter.tsx', '[project]/app/inner.tsx', '[project]/lib/leftover.tsx'],
    'a build that works keeps every scanned file (the registry and its chunks as before)');
  assert.deepEqual(all.unreferenced, ['[project]/app/inner.tsx', '[project]/lib/leftover.tsx']);
  assert.deepEqual(discoverClientModules(dir, dir, 'release', true).modules.map((m) => m.key), ['[project]/app/counter.tsx']);
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.leftOut, ['lib/leftover.tsx'], 'only the file no chunk holds is named (inner.tsx is bundled through counter.tsx)');
  assert.match(r.leftOutError ?? '', /not-installed-package/);
  const code = [outFile, ...(r.chunks ?? []).map((c) => path.join(path.dirname(outFile), c.file))].map(bundleText).join('\n');
  assert.ok(code.includes('LISTED-COUNTER') && code.includes('CLIENT-ONLY-IMPORT'), 'the listed module and its client imports are bundled');
  // a referenced module importing the missing package still fails, with the first error
  fs.writeFileSync(path.join(dir, 'app/inner.tsx'), '"use client";\nimport { Map } from "not-installed-package";\nexport function Inner() { return <Map />; }\n');
  const still = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(!still.ok && /not-installed-package/.test(still.error ?? ''), 'a rendered import of it still fails the build');
});

// npm-package-build-bugs §1: a CJS `require()` of a dual package (`"import"` + `"default"` exports, as @babel/runtime's
// helpers) gets its CJS file, an `import` its ESM one. With an explicit 'import' condition for every kind, react-select's
// `require('@babel/runtime/helpers/taggedTemplateLiteral')` got the ESM namespace object ("is not a function" at init),
// natively and in the web islands page (one throw there blanked every web island in dev).
const DUAL = {
  'vendor/node_modules/dual-helper/package.json': JSON.stringify({ name: 'dual-helper', version: '1.0.0',
    exports: { '.': { import: './esm.mjs', default: './cjs.js' } } }),
  'vendor/node_modules/dual-helper/cjs.js': 'function tag(s) { return "cjs:" + s[0]; }\nmodule.exports = tag, module.exports.__esModule = true, module.exports["default"] = module.exports;\n',
  'vendor/node_modules/dual-helper/esm.mjs': 'export default function tag(s) { return "esm:" + s[0]; }\n',
  'vendor/node_modules/cjs-user/package.json': JSON.stringify({ name: 'cjs-user', version: '1.0.0', main: 'index.js' }),
  'vendor/node_modules/cjs-user/index.js': 'var _tag = require("dual-helper");\nexports.label = function label() { return _tag(["a"]); };\n',
  'vendor/node_modules/esm-user/package.json': JSON.stringify({ name: 'esm-user', version: '1.0.0', type: 'module', main: 'index.js' }),
  'vendor/node_modules/esm-user/index.js': 'import tag from "dual-helper";\nexport const label = () => tag(["b"]);\n',
};
for (const mode of ['release', 'dev'] as const) test(`${mode} build: require() of a dual package gets its CJS file, import its ESM file`, async () => {
  const dir = tempProject({
    ...DUAL,
    'app/both.tsx': `"use client";
import { label as cjs } from "../vendor/node_modules/cjs-user";
import { label as esm } from "../vendor/node_modules/esm-user";
export default function Both() { return <p>{cjs() + " " + esm()}</p>; }
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/both.tsx", "default", "{}", 1); } },
  { name: "require -> CJS, import -> ESM", run: function () { nn.check(nn.text(-1) === "cjs:a esm:b", nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('web islands page: require() of a dual package gets its CJS file', async () => {
  const dir = tempProject({
    ...DUAL,
    'app/web.tsx': `"use client";
"use web";
import { label } from "../vendor/node_modules/cjs-user";
export default function Web() { return <p>{label()}</p>; }
`,
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/web.tsx']);
  const { buildWebIslands, readPack } = await import('../web-islands.ts');
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  const page = [...readPack(path.join(dir, 'out', 'web')).values()].map((b) => b.toString('utf8')).join('\n');
  assert.ok(page.includes('cjs:') && !page.includes('esm:'), 'the page bundles dual-helper\'s CJS file only');
});

// islands-module-condition: package exports resolve as in Next's client build (Turbopack: `browser`, `module` for either
// import kind, `development` / `production`). react-select's shape: `module` → its ESM build, which imports Floating
// UI's .mjs as Radix does; without `module` its `import` export was the CJS wrapper, whose require() took Floating UI's
// UMD: two copies on one page (Chrome has one).
const MODULE_COND = {
  'vendor/node_modules/floaty/package.json': JSON.stringify({ name: 'floaty', version: '1.0.0',
    exports: { '.': { import: './floaty.mjs', default: './floaty.umd.js' } } }),
  'vendor/node_modules/floaty/floaty.mjs': 'export const place = () => "floaty-mjs";\n',
  'vendor/node_modules/floaty/floaty.umd.js': 'exports.place = function () { return "floaty-umd"; };\n',
  'vendor/node_modules/selectish/package.json': JSON.stringify({ name: 'selectish', version: '1.0.0', main: 'cjs.js',
    exports: { '.': { module: './esm.js', import: './cjs.mjs', default: './cjs.js' } } }),
  'vendor/node_modules/selectish/esm.js': 'import { place } from "floaty";\nexport const pick = () => "select-esm/" + place();\n',
  'vendor/node_modules/selectish/cjs.mjs': 'export { pick } from "./cjs.js";\n',
  'vendor/node_modules/selectish/cjs.js': 'var f = require("floaty");\nexports.pick = function () { return "select-cjs/" + f.place(); };\n',
  'vendor/node_modules/popish/package.json': JSON.stringify({ name: 'popish', version: '1.0.0', type: 'module', main: 'index.js' }),
  'vendor/node_modules/popish/index.js': 'import { place } from "floaty";\nexport const pop = () => "pop/" + place();\n',
  'vendor/node_modules/moded/package.json': JSON.stringify({ name: 'moded', version: '1.0.0',
    exports: { '.': { development: './dev.js', production: './prod.js', default: './none.js' } } }),
  'vendor/node_modules/moded/dev.js': 'exports.mode = "development";\n',
  'vendor/node_modules/moded/prod.js': 'exports.mode = "production";\n',
  'vendor/node_modules/moded/none.js': 'exports.mode = "none";\n',
  // the app's modules import these by bare specifier from here (the test project's node_modules is the repo's)
  'vendor/node_modules/uses/package.json': JSON.stringify({ name: 'uses', version: '1.0.0', type: 'module', main: 'index.js' }),
  'vendor/node_modules/uses/index.js': 'export { pick } from "selectish";\nexport { pop } from "popish";\nexport { mode } from "moded";\n',
};
const MODULE_USER = `import { pick, pop, mode } from "../vendor/node_modules/uses";
export default function Both() { return <p>{pick() + " " + pop() + " " + mode}</p>; }
`;
for (const mode of ['release', 'dev'] as const) test(`${mode} build: package exports resolve with Next's client conditions (module, ${mode === 'dev' ? 'development' : 'production'})`, async () => {
  const dir = tempProject({
    ...MODULE_COND,
    'app/both.tsx': '"use client";\n' + MODULE_USER,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/both.tsx", "default", "{}", 1); } },
  { name: "one Floating-UI-like copy", run: function () { nn.check(nn.text(-1) === "select-esm/floaty-mjs pop/floaty-mjs ${mode === 'dev' ? 'development' : 'production'}", nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
  assert.ok(!fs.readFileSync(outFile, 'utf8').includes('floaty-umd'), 'the bundle holds one floaty copy (its .mjs)');
});

test('web islands page: one copy of a package imported by a `module` export and an ESM importer', async () => {
  const dir = tempProject({
    ...MODULE_COND,
    'app/pick.tsx': `"use client";\n"use web";\nimport { pick } from "../vendor/node_modules/uses";\nexport default function Pick() { return <p>{pick()}</p>; }\n`,
    'app/pop.tsx': `"use client";\n"use web";\nimport { pop, mode } from "../vendor/node_modules/uses";\nexport default function Pop() { return <p>{pop() + mode}</p>; }\n`,
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key).sort(), ['[project]/app/pick.tsx', '[project]/app/pop.tsx']);
  const { buildWebIslands, readPack } = await import('../web-islands.ts');
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  const page = [...readPack(path.join(dir, 'out', 'web')).values()].map((b) => b.toString('utf8')).join('\n');
  assert.ok(page.includes('floaty-mjs') && !page.includes('floaty-umd'), 'the page bundles floaty\'s .mjs only');
  assert.ok(page.includes('select-esm/') && !page.includes('select-cjs/'), 'selectish\'s `module` export');
  assert.ok(/mode\s*=\s*["'`]production/.test(page) && !/mode\s*=\s*["'`](development|none)/.test(page), 'the mode condition');
});

// npm-package-build-bugs §2: lottie-web's UMD is `typeof document !== "undefined" && (function (global, factory) {
// module.exports = factory() … })(…)`; the islands' define folds the test, the module had no exports, and an importer's
// default import failed the build (MISSING_EXPORT; withNextNative's publish step, so `next build`). Now a DOM use: the
// importing client component is a web island, natively the module is a stub that throws when used.
const UMD = {
  'vendor/node_modules/umd-anim/package.json': JSON.stringify({ name: 'umd-anim', version: '1.0.0', main: 'player.js' }),
  'vendor/node_modules/umd-anim/player.js': `(typeof document !== "undefined") && (typeof navigator !== "undefined") && (function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = factory() :
  typeof define === 'function' && define.amd ? define(factory) : (global.anim = factory());
})(this, (function () { return { load: function (el) { return document.createElement("svg"); } }; }));
`,
  'vendor/node_modules/anim-react/package.json': JSON.stringify({ name: 'anim-react', version: '1.0.0', type: 'module', main: 'index.js' }),
  'vendor/node_modules/anim-react/index.js': 'import anim from "umd-anim";\nexport const load = (el) => anim.load(el);\n',
};
for (const mode of ['release', 'dev'] as const) test(`${mode} build: a UMD whose exports need a document makes its importer a web island, not a build error`, async () => {
  const dir = tempProject({
    ...UMD,
    'app/anim.tsx': `"use client";
import { useEffect, useRef } from "react";
import { load } from "../vendor/node_modules/anim-react";
export default function Anim() { const ref = useRef(null); useEffect(() => { load(ref.current); }, []); return <div ref={ref}>anim</div>; }
`,
    'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>native</p>; }\n',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.why]), [['[project]/app/anim.tsx', 'auto: app/anim.tsx → anim-react → umd-anim uses document']]);
});

// islands-module-condition fix: Emotion's browser build (picked through `browser` + `module`) creates its cache as
// `typeof HTMLElement !== 'undefined' ? createCache() : null` and reads `cache.registered` unconditionally. When the
// islands build folded `typeof HTMLElement` to "undefined", createCache and its package left the bundle, the DOM scan
// saw no DOM use and MUI's island rendered natively with a null cache (TypeError 'registered' of null, release only;
// pre-merge the CJS build's top-level require() kept @emotion/cache in the graph).
const EMOTION = {
  'vendor/node_modules/emo-cache/package.json': JSON.stringify({ name: 'emo-cache', version: '1.0.0', sideEffects: false, main: 'cjs.js',
    exports: { '.': { browser: { module: './browser.esm.js', default: './cjs.js' }, module: './browser.esm.js', default: './cjs.js' } } }),
  'vendor/node_modules/emo-cache/browser.esm.js': `export default function createCache(o) {
  const tags = [document.createElement("style")]; document.head.appendChild(tags[0]);
  // (@emotion/sheet's insert: each rule a text node into the last <style>)
  const insert = (rule) => tags[tags.length - 1].appendChild(document.createTextNode(rule)); insert("");
  return { key: o.key, registered: {}, inserted: {}, insert };
}
`,
  'vendor/node_modules/emo-cache/cjs.js': 'module.exports = function createCache(o) { var tags = [document.createElement("style")]; document.head.appendChild(tags[0]); tags[tags.length - 1].appendChild(document.createTextNode("")); return { key: o.key, registered: {} }; };\n',
  'vendor/node_modules/emo-react/package.json': JSON.stringify({ name: 'emo-react', version: '1.0.0', sideEffects: false, main: 'cjs.js',
    exports: { '.': { browser: { module: './browser.esm.js', default: './cjs.js' }, module: './browser.esm.js', default: './cjs.js' } } }),
  'vendor/node_modules/emo-react/browser.esm.js': `import { createContext, createElement, useContext } from "react";
import createCache from "emo-cache";
const CacheContext = createContext(typeof HTMLElement !== "undefined" ? createCache({ key: "css" }) : null);
export function Styled(props) { const cache = useContext(CacheContext); return createElement("button", { className: cache.key + "-" + Object.keys(cache.registered).length }, props.children); }
`,
  'vendor/node_modules/emo-react/cjs.js': `var React = require("react"); var createCache = require("emo-cache");
var CacheContext = React.createContext(typeof HTMLElement !== "undefined" ? createCache({ key: "css" }) : null);
exports.Styled = function (props) { var cache = React.useContext(CacheContext); return React.createElement("button", { className: cache.key }, props.children); };
`,
  // MUI's place: imports Emotion by bare specifier (a relative import of emo-react would skip its exports)
  'vendor/node_modules/emo-mui/package.json': JSON.stringify({ name: 'emo-mui', version: '1.0.0', type: 'module', sideEffects: false, main: 'index.js' }),
  'vendor/node_modules/emo-mui/index.js': 'export { Styled as Button } from "emo-react";\n',
};
for (const mode of ['release', 'dev'] as const) test(`${mode} build: an Emotion-shaped package initializes its cache and renders natively`, async () => {
  const dir = tempProject({
    ...EMOTION,
    'app/mui.tsx': '"use client";\nimport { Button } from "../vendor/node_modules/emo-mui";\nexport default function Mui() { return <Button>Hello</Button>; }\n',
    'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>native</p>; }\n',
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/plain.tsx", "default", "{}", 1); } },
  { name: "mount styled", run: function () { __nnMountIsland(-2, "[project]/app/mui.tsx", "default", "{}"); } },
  { name: "cache", run: function () { nn.check(nn.text(-2) === "Hello" && nn.tree(-2).children[0].props.className === "css-0", JSON.stringify(nn.tree(-2))); } },
  { name: "native island", run: function () { nn.check(nn.text(-1) === "native", nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, []);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
  assert.ok(!/typeof HTMLElement\b/.test(fs.readFileSync(outFile, 'utf8')), 'typeof HTMLElement is rewritten');
});
