// `next-native check` (compiler/check.ts): what an app uses that native renders differently, from its source alone. One
// app with a use of each kind (and, beside each, the supported things that must stay quiet), the CLI's output and exit
// codes, and the two things that keep the checker's own table and docs/COMPAT.md true: SPEC §14 and the generator.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkApp, enclosing, readableColors, subjectClasses, type CheckFinding } from '../../compiler/check.ts';
import { FIX } from '../../compiler/compat.ts';
import { buildIslands } from '../../compiler/islands.ts';
import { compatDoc } from '../commands/check.ts';
import { compatMarkdown, cssStatus, cssWarning, ELEMENTS, MOTION_GAPS, specRows } from '../../compiler/compat.ts';
process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; // (review-2 #12: this test's local server stands in for a font service)

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
// Tests of the working repository's planning docs, reports and private apps skip where those are absent (the public
// export: scripts/public-export).
const WORKING_REPO = !fs.existsSync(path.join(REPO, 'docs/SPEC.md')) && 'the working repository\'s docs/SPEC.md is not here';
const bin = path.resolve(import.meta.dirname, '../../../bin/next-native.mjs');
// the packages the apps below resolve: the checkout's node_modules, or (a git worktree) the nearest one above it
const modules = (() => { for (let d = REPO; ; d = path.dirname(d)) if (fs.existsSync(path.join(d, 'node_modules/react'))) return path.join(d, 'node_modules'); })();
const dirs: string[] = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function app(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-check-')));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const name of fs.readdirSync(modules)) fs.symlinkSync(path.join(modules, name), path.join(dir, 'node_modules', name));
  for (const [f, s] of Object.entries({ 'package.json': '{"name":"check-app","private":true,"dependencies":{"next":"*"}}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
  return dir;
}

const APP = {
  'postcss.config.mjs': 'export default { plugins: { "@tailwindcss/postcss": {} } };\n',
  'app/globals.css': [
    '@import "tailwindcss";',
    '',
    '.card {',
    '  color: red;',
    '  -webkit-font-smoothing: antialiased;',
    '  writing-mode: vertical-rl;',
    '}',
    '.quiet { scrollbar-gutter: stable; overscroll-behavior-x: contain; -ms-overflow-style: none; cursor: pointer; object-position: center; }',
    '@media (forced-colors: active) { .card { color: CanvasText; } }',
    '@media (min-aspect-ratio: 16/9) {',
    '  .installed { display: none; }',
    '}',
    'input:-webkit-autofill { color: red; }',
    '',
  ].join('\n'),
  'app/layout.tsx': 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
  // a server component: supported classes and elements beside the ones native lacks
  'app/page.tsx': [
    'import { Chart } from "../components/chart";',
    'import styles from "../components/box.module.css";',
    'export default function Page() {',
    '  return (',
    '    <main className="flex gap-2 rounded-xl bg-blue-500/50 p-4 backdrop-blur-md hover:underline md:grid md:grid-cols-2 dark:text-white">',
    '      <h1 className="text-2xl font-bold tracking-tight">Hi</h1>',
    '      <p className="columns-2 text-sm">two columns on the web</p>',
    '      <img className="object-cover object-top" src="/a.png" alt="" />',
    '      <video src="/a.mp4" controls />',
    '      <details><summary>More</summary><dialog open>x</dialog><ruby>漢<rt>kan</rt></ruby></details>',
    '      <iframe src="https://example.com" />',
    '      <my-widget />',
    '      <div contentEditable suppressContentEditableWarning>edit</div>',
    '      <div contentEditable={false} className={styles.box}>fixed</div>',
    '      <Chart />',
    '    </main>',
    '  );',
    '}',
    '',
  ].join('\n'),
  'components/box.module.css': ':global(.dark) .box { color: white; }\n.box { color: black; scrollbar-width: none; }\n',
  // a client component whose import needs a DOM: a web island
  'components/chart.tsx': '"use client";\nimport { useState } from "react";\nimport { draw } from "dom-lib";\n\nexport function Chart() {\n  const [n] = useState(1);\n  return <div ref={(el) => { if (el) draw(el, n); }} />;\n}\n',
  'node_modules/dom-lib/package.json': '{"name":"dom-lib","version":"1.0.0","main":"index.js"}',
  'node_modules/dom-lib/index.js': 'export function draw(el, n) { const c = el.ownerDocument.createElement("canvas"); c.getContext("2d").fillRect(0, 0, n, n); el.appendChild(c); }\nexport const unused = () => document.createRange();\n',
  // its own code needs one
  'components/own.tsx': '"use client";\nimport { useEffect } from "react";\n\nexport function Own() {\n  useEffect(() => {\n    const s = document.createElement("script");\n    document.head.appendChild(s);\n  }, []);\n  return null;\n}\n',
  // only in an event handler: stays native, fails when it runs
  'components/handler.tsx': '"use client";\nexport function Copy() {\n  return (\n    <button onClick={() => {\n      const range = document.createRange();\n      range.selectNode(document.body);\n    }}>copy</button>\n  );\n}\n',
  // what islands have: quiet
  'components/fine.tsx': [
    '"use client";',
    'import { useEffect, useRef, useState } from "react";',
    'import { toast } from "sonner";',
    'export function Fine() {',
    '  const ref = useRef<HTMLDivElement>(null);',
    '  const [w, setW] = useState(0);',
    '  useEffect(() => {',
    '    const el = ref.current;',
    '    if (!el) return;',
    '    const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width));',
    '    ro.observe(el);',
    '    document.documentElement.classList.toggle("dark", localStorage.getItem("theme") === "dark");',
    '    if (typeof document !== "undefined" && el instanceof HTMLElement) document.title = "x";',
    '    return () => ro.disconnect();',
    '  }, []);',
    '  return <div ref={ref} className="size-4" onClick={(e) => { e.currentTarget.querySelector("input")?.focus(); toast("hi"); }}>{w}</div>;',
    '}',
    '',
  ].join('\n'),
  // Motion features the shim does not play, a color input (native on both since android-color-picker: quiet), inline styles; comments name things that are not used
  'components/extras.tsx': [
    'import { motion, useInView } from "motion/react";',
    '// a comment naming columns-4 and document.createRange is no use of them',
    'export function Extras() {',
    '  const variants = { show: { opacity: 1, transition: { staggerChildren: 0.1 } } };',
    '  return (',
    '    <motion.ul variants={variants} initial="hidden" animate="show" whileHover={{ scale: 1.1 }} layout>',
    '      <motion.li onPan={() => {}} drag="x" whileInView={{ opacity: 1 }} drag-x={false}>a</motion.li>',
    '      <input type="color" /><input type="text" />',
    '      {/* <iframe src="x" /> */}',
    '      <div style={{ columnCount: 2, padding: 8, WebkitLineClamp: 2, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitBoxReflect: "below", ["x" + 1]: 1 }} />',
    '    </motion.ul>',
    '  );',
    '}',
    '',
  ].join('\n'),
  // tests and stories are not the app
  'components/__tests__/page.test.tsx': 'export const t = <div className="columns-2"><iframe /></div>;\n',
  'components/card.stories.tsx': 'export const s = <ruby>x</ruby>;\n',
  // asked for: a web island, with a canvas of its own
  'components/web.tsx': '"use client";\n"use web";\nimport { Inner } from "./web-inner";\nexport function Web() {\n  return <div className="columns-3"><canvas /><Inner /></div>;\n}\n',
  'components/web-inner.tsx': 'export function Inner() {\n  return <iframe src="https://example.com" />;\n}\n',
};

const posixRel = (dir: string, file: string) => path.relative(dir, file).split(path.sep).join('/');
const brief = (f: CheckFinding) => `${f.file}:${f.line} ${f.status} ${f.area} ${f.what}`;

test('check: an app\'s CSS, classes, elements, DOM uses and libraries, each at its line; supported things stay quiet', async () => {
  const dir = app(APP);
  const r = await checkApp(dir, { all: true });
  // (columns-3: only the web island uses it)
  // (columns-3: only the web island uses it; columns-4: only a comment names it)
  assert.deepEqual(r.notes, [
    "no `next build` output (.next/server/app): checked as a dev session's first build; the packages' client components your Server Components render (a search button, a UI kit's parts) are not all checked: Next names them in its build manifests; run `next build` once, then check again",
    "2 style converter warnings not placed in the app's source (a package's sheet, a class only web islands use): not listed"]);
  assert.deepEqual(r.files, { source: 10, css: 2, client: 5 });
  const found = r.findings.filter((f) => f.status !== 'supported').map(brief).sort();
  assert.deepEqual(found, [
    // the app's own CSS, where it is written (the vendor property, the autofill rule, forced-colors and .quiet's
    // declarations without an effect on a phone are no findings)
    'app/globals.css:11 unsupported css @media: media range feature aspect-ratio',
    'app/globals.css:6 unsupported css writing-mode: vertical-rl in .card',
    // Tailwind classes, where the markup uses them (flex, md:grid, backdrop-blur-md, object-cover, object-top… convert)
    'app/page.tsx:7 unsupported css class columns-2 → columns: 2',
    // elements of SPEC §14 (video, details, dialog, ruby are native: ruby since wpt-text; contentEditable={false} is nothing)
    'app/page.tsx:11 unsupported html <iframe>',
    'app/page.tsx:12 unsupported html <my-widget>',
    'app/page.tsx:13 unsupported html contentEditable on <div>',
    // the DOM scan: a web island for the import and for the file's own code, a failing handler
    'components/chart.tsx:3 partial library dom-lib (uses .getContext, document.createElement)',
    'components/handler.tsx:5 unsupported dom DOM API document.body, document.createRange in an event handler',
    // renders no element of its own, DOM only in its effect: native, the effect skipped where it throws (vela-trial-gaps)
    'components/own.tsx:6 partial dom DOM API document.createElement in an effect of a component that renders no element of its own',
    // the Motion shim's gaps (initial, animate, variants with staggerChildren, whileHover, whileInView, useInView, layout
    // are played), inline styles the converter drops
    'components/extras.tsx:7 partial library motion: onPan',
    'components/extras.tsx:10 unsupported css inline style columnCount: 2 (column-count)',
    'components/extras.tsx:10 unsupported css inline style WebkitBoxReflect: below (-webkit-box-reflect)',
  ].sort());
  // the web island's own canvas, its class and the iframe of the file only it imports are the web's
  assert.ok(!r.findings.some((f) => f.status !== 'supported' && /^components\/(web|web-inner|fine)\.tsx/.test(f.file)), 'web islands and supported code are quiet');
  // --all: what is used and has a native answer worth knowing
  assert.deepEqual(r.findings.filter((f) => f.status === 'supported').map(brief).sort(), [
    'app/page.tsx:5 supported css backdrop-blur', // (check-vs-juno: iOS 26's Liquid Glass is `native-glass`)
    'components/fine.tsx:3 supported library sonner → native shim',
    'components/web.tsx:1 supported dom "use web"',
  ]);
  for (const f of r.findings.filter((x) => x.status !== 'supported')) assert.ok(f.consequence && f.fix && f.source, brief(f));
  const island = r.findings.find((f) => f.area === 'library')!;
  assert.match(island.consequence, /^this client file renders in a web island/);
  assert.match(island.fix, /"use web".*\.native\.tsx.*"aliases".*dom\.native/);
  assert.ok(!fs.existsSync(path.join(dir, '.next-native')) && !fs.existsSync(path.join(dir, '.next')), 'nothing is written');
  assert.equal((await checkApp(dir)).findings.some((f) => f.status === 'supported'), false, 'without --all only what differs');
});

test('check: the CLI prints findings, --json is JSON alone, the exit code is 0 unless --strict', () => {
  const dir = app({
    'app/page.tsx': 'export default function Page() {\n  return <main><math><mi>x</mi></math></main>;\n}\n',
  });
  const run = (...args: string[]) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', bin, 'check', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^app\/page\.tsx:2 {2}✗ not supported {2}<math>\n {4}MathML is not rendered natively \(not planned\)\n {4}fix: render it from a client component marked "use web"/);
  assert.match(text.stdout, /› 1 not supported, 0 partial in 1 source files, 0 client components, 0 CSS files/);
  const json = run('.', '--json', '--strict');
  assert.equal(json.status, 1, 'strict: a finding fails the command');
  const report = JSON.parse(json.stdout) as { v: number; findings: CheckFinding[]; summary: Record<string, number> };
  assert.equal(report.v, 1);
  assert.deepEqual(report.summary, { unsupported: 1, partial: 0, supported: 0 });
  assert.deepEqual({ ...report.findings[0], consequence: '', fix: '' }, { file: 'app/page.tsx', line: 2, area: 'html', what: '<math>', status: 'unsupported', consequence: '', fix: '',
    source: 'SPEC §14 (math, embed/object, map/area: not planned)' });
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page() {\n  return <main><p>fine</p></main>;\n}\n');
  const clean = run('--strict');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /✓ no native differences detected in 1 source files/);
  const missing = run(path.join(dir, 'nowhere'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /is not a directory/);
  // a folder that is not a Next app, an app without its dependencies: an error, not a partial answer
  const notNext = app({ 'package.json': '{"name":"lib","dependencies":{"react":"*"}}', 'index.tsx': 'export const x = <iframe />;\n' });
  const r1 = run(notNext, '--json');
  assert.equal(r1.status, 1);
  assert.equal(r1.stdout, '');
  assert.match(r1.stderr, /is not a Next\.js app \(its package\.json has no "next" dependency\)/);
  const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-check-')));
  dirs.push(bare);
  fs.writeFileSync(path.join(bare, 'package.json'), '{"name":"x","dependencies":{"next":"16.4.0"}}');
  const r2 = run(bare);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /has no installed dependencies \("next" does not resolve from it\): run npm install/);
  // through a symlinked path: the same findings, at the same places
  const link = path.join(fs.realpathSync(os.tmpdir()), `nn-check-link-${process.pid}`);
  fs.symlinkSync(dir, link);
  try {
    fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page() {\n  return <main className="columns-2"><math>x</math></main>;\n}\n');
    const [a, b] = [run(dir, '--json'), run(link, '--json')].map((x) => (JSON.parse(x.stdout) as { findings: CheckFinding[] }).findings.map(brief));
    assert.deepEqual(b, a);
    assert.equal(a.length, 1);
  } finally { fs.rmSync(link); }
});

test('check: converter warnings that say nothing about native are no findings', () => {
  const quiet = ['[property] unsupported property -ms-overflow-style: none @a.css:1:1', '[property] unsupported property -webkit-mask-composite: source-in @a.css:1:1',
    '[property] unsupported property scrollbar-gutter: stable @a.css:1:1',
    '[media] dropped @media rule: media feature (forced-colors:active) @a.css:1:1',
    '[media] dropped @media rule: media feature (-webkit-min-device-pixel-ratio:2) @a.css:1:1', '[selector] skipped selector (pseudo-class :autofill) @a.css:1:1',
    '[vars] font-family references an undefined var: invalid at computed time (unset) @a.css:1:1', '[font] no iOS match for font-family Geist - using the browsers\' fallback font',
    '[at-rule] @import ignored (feed resolved chunks instead) @a.css:1:1', '[unparsed] could not type background-repeat: no-repeat,padding-box @a.css:1:1',
    '[parse] Unknown at rule: @tailwind @a.css:1:1',
    // check-accuracy: Chrome drops these too (shadcn-v4's left-over `@utility`, tailadmin's momentum scrolling)
    '[at-rule] @unknown ignored @a.css:493:1', '[at-rule] @page ignored @a.css:1:1', '[property] unsupported property -webkit-overflow-scrolling: touch @a.css:1:1'];
  for (const w of quiet) assert.equal(cssWarning(w), null, w);
  // a -webkit- property without a standard twin native knows is a finding (no blanket vendor filter)
  for (const p of ['-webkit-text-stroke: 1px red', '-webkit-box-reflect: below', '-webkit-touch-callout: none']) {
    assert.equal(cssWarning(`[property] unsupported property ${p} @a.css:1:1`)?.status, 'unsupported', p);
  }
  assert.equal(cssWarning('[property] unsupported property -moz-appearance: none @a.css:1:1'), null);
  assert.equal(cssWarning('[selector] skipped selector (pseudo-element ::-moz-selection) @a.css:1:1'), null);
  assert.deepEqual(cssWarning('[property] unsupported property writing-mode: vertical-rl @app/x.css:12:3'),
    { code: 'property', what: 'writing-mode: vertical-rl', status: 'unsupported', consequence: 'ignored natively (iOS and Android): the declaration is dropped', prop: 'writing-mode', line: 12, column: 3 });
  assert.equal(cssWarning('[container] dropped @container rule: container style() query @a.css:3:1')?.what, '@container: container style() query');
  assert.equal(cssWarning('[background] background-attachment other than scroll not supported (scroll used) @a.css:3:1')?.status, 'partial');
  assert.equal(cssWarning('[at-rule] @keyframes k inside @media ignored @a.css:3:1')?.status, 'unsupported', 'an at-rule Chrome applies stays a finding');
  // the converter itself, on what Tailwind's preflight and a shadcn theme hold: nothing to say
  assert.deepEqual(cssStatus('*,::before,::after{box-sizing:border-box;border:0 solid}html{-webkit-text-size-adjust:100%;tab-size:4;-webkit-tap-highlight-color:transparent}'
    + ':root{--radius:.625rem;--background:oklch(1 0 0)}.dark{--background:oklch(.145 0 0)}body{background:var(--background)}'
    + '.x{border-radius:calc(var(--radius) - 2px);outline:2px solid color-mix(in oklab,var(--background) 50%,transparent)}'), { status: 'supported', why: [] });
  assert.equal(cssStatus('.x{columns:2}').status, 'unsupported');
});

test('check: a warning\'s place in a sheet → the rule around it → the class the app wrote', () => {
  const css = '@layer utilities {\n  .a\\:b {\n    color: red;\n    &:hover {\n      @media (hover: hover) {\n        columns: 2;\n      }\n    }\n  }\n  .c { top: 0 }\n}\n';
  assert.deepEqual(enclosing(css, 2, 3), ['@layer utilities', '.a\\:b']); // a rule's start
  assert.deepEqual(enclosing(css, 6, 9), ['@layer utilities', '.a\\:b', '&:hover', '@media (hover: hover)']); // a declaration
  assert.deepEqual(enclosing(css, 10, 3), ['@layer utilities', '.c']);
  // an escaped quote in a class name is no string
  assert.deepEqual(enclosing(".\\[\\&_\\[x\\=\\'a\\'\\]\\]\\:p-1 [x='a'] { top: 0 }\n.d { columns: 2 }\n", 2, 1), ['.d']);
  assert.deepEqual(subjectClasses('.a\\:b'), ['a:b']);
  assert.deepEqual(subjectClasses('.dark\\:bg-x:is(.dark *)'), ['dark:bg-x']); // Tailwind 4's dark variant, flattened
  assert.deepEqual(subjectClasses('.group:hover .group-hover\\:x'), ['group-hover:x']); // Tailwind 3
  assert.deepEqual(subjectClasses(':is(.dark .dark\\:x)'), ['dark:x']);
  assert.deepEqual(subjectClasses('.md\\:w-\\[calc\\(100\\%-2rem\\)\\], .\\32xl\\:p-4'), ['md:w-[calc(100%-2rem)]', '2xl:p-4']);
  assert.deepEqual(subjectClasses('html, body > div'), []);
});

test('check: the element table says what SPEC §14 says, and docs/COMPAT.md is the generator\'s output', { skip: WORKING_REPO }, () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs/SPEC.md'), 'utf8');
  const rows = specRows(spec);
  assert.ok(rows.size > 100, 'SPEC §14 is read');
  for (const e of ELEMENTS) {
    const status = rows.get(e.row);
    assert.ok(status !== undefined, `SPEC §14 has no row "${e.row}": bring compat.ts ELEMENTS along`);
    assert.ok(status.includes(e.specStatus), `SPEC §14 "${e.row}" is now "${status.slice(0, 120)}", compat.ts expects "${e.specStatus}": bring ELEMENTS along (is it native now?)`);
  }
  // the Motion gaps are what the shim takes without playing: props it swallows, exports that are stubs
  const shim = fs.readFileSync(path.join(REPO, 'packages/next-native/src/runtime/shims/motion.js'), 'utf8');
  const taken = new Set(/const MOTION_PROPS = new Set\(\[([^\]]*)\]/.exec(shim)![1].match(/"[\w]+"/g)!.map((q) => q.slice(1, -1)));
  for (const p of MOTION_GAPS.props) assert.ok(taken.has(p), `motion.js no longer takes ${p}: is it played or passed on now? bring compat.ts MOTION_GAPS along`);
  for (const i of MOTION_GAPS.imports) assert.match(shim, new RegExp(`export (function|const) ${i}\\b`), `motion.js has no export ${i}`);
  assert.match(shim, /Pan gestures \(onPan, onPanStart, onPanEnd\) are not played/, 'motion.js plays more now: bring compat.ts MOTION_GAPS along');
  assert.equal(fs.readFileSync(path.join(REPO, 'docs/COMPAT.md'), 'utf8'), compatMarkdown(spec),
    'docs/COMPAT.md is stale: node --experimental-strip-types --no-warnings packages/next-native/src/compiler/compat.ts > docs/COMPAT.md');
});

test('check: navigator.geolocation without permissions.location is a finding at its line; declared, it is quiet', async () => {
  const files = {
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Near from "./near";\nexport default function Page() {\n  return <main><Near /></main>;\n}\n',
    'app/near.tsx': '"use client";\nexport default function Near() {\n  const find = () => navigator.geolocation.getCurrentPosition(() => {});\n  return <button onClick={find}>Near me</button>;\n}\n',
  };
  const without = (await checkApp(app(files))).findings.filter((f) => f.what === 'navigator.geolocation');
  assert.deepEqual(without.map((f) => [f.file, f.line, f.status]), [['app/near.tsx', 3, 'partial']]);
  assert.match(without[0].fix, /"permissions": \{"location"/);
  const declared = app({ ...files, 'next-native.config.json': '{"permissions":{"location":"Show the stores near you."}}' });
  assert.deepEqual((await checkApp(declared)).findings.filter((f) => f.what === 'navigator.geolocation'), []);
  assert.equal((await checkApp(declared, { all: true })).findings.find((f) => f.what === 'navigator.geolocation')?.status, 'supported');
});

test('check: legacy menu settings point to Native Select even for a single plain item', async (t) => {
  const findings = async (jsx: string, css = '', presentation?: unknown, imports = '') => {
    const dir = app({
      'app/layout.tsx': 'import "./globals.css"; export default function Layout({ children }) { return <html><body>{children}</body></html> }',
      'app/globals.css': css,
      'app/page.tsx': `${imports} export default function Page() { return ${jsx} }`,
      'next-native.config.json': JSON.stringify({ presentation }),
    });
    return (await checkApp(dir)).findings.filter((f) => f.consequence.includes('Native Select')).length;
  };
  await t.test('CSS targets the matching slot beside a styled Select', async () => {
    const jsx = '<><select data-slot="native-select" /><Select.Popup data-slot="select-content" /></>';
    assert.equal(await findings(jsx, '[data-slot="native-select"] { --native-look: platform }'), 0);
    assert.equal(await findings(jsx, '[data-slot="select-content"] { --native-look: platform }'), 1);
  });
  await t.test('a styled Select inherits its ancestor’s look', async () => {
    const css = '.choices { --native-look: platform }';
    assert.equal(await findings('<><div className="choices" /><Select /></>', css), 0);
    assert.equal(await findings('<div className="choices"><section><Select /></section></div>', css), 1);
  });
  await t.test('React Aria sets the menu overlay on the trigger’s Popover', async () => {
    const imports = 'import { Button, Menu, MenuTrigger, Popover } from "react-aria-components";';
    assert.equal(await findings('<MenuTrigger><Button>Open</Button><Popover data-native-overlay="menu"><Menu /></Popover></MenuTrigger>', '', undefined, imports), 1);
    assert.equal(await findings('<DialogTrigger><Popover data-native-overlay="system"><Select /></Popover></DialogTrigger>'), 0);
  });
  for (const attr of ['data-native-control="platform"', 'data-native-overlay="menu"', 'data-native-overlay="system"',
    'className="md:native-menu"', 'className="native-system"', 'style={{ "--native-presentation": "menu" }}']) {
    assert.equal(await findings(`<DropdownMenuContent ${attr}>Copy</DropdownMenuContent>`), 1, attr);
  }
  assert.equal(await findings('<Select.Popup />', 'html { --native-look: platform; }'), 1);
  assert.equal(await findings('<Menubar className="menu" />', '.menu { --native-presentation: system }'), 1);
  assert.equal(await findings('<main data-native-control="platform"><ContextMenu /></main>'), 1);
  assert.equal(await findings('<Menu.Popup className="choices" />', '.choices { --native-look: platform }'), 1);
  assert.equal(await findings('<Dialog className="details"><Select /></Dialog>', '.details { --native-presentation: system }'), 0);
  assert.equal(await findings('<><select /><Select /></>', 'select { --native-look: platform }'), 0);
  assert.equal(await findings('<D.Content data-native-overlay="menu" />', '', undefined, 'import * as D from "@radix-ui/react-dropdown-menu";'), 1);
  assert.equal(await findings('<S.Popup className="native-menu" />', '', undefined, 'import { Select as S } from "@base-ui/react/select";'), 1);
  assert.equal(await findings('<FilterableSelect />', '', 'system'), 1);
  assert.equal(await findings('<div />', '', { menu: 'system', select: 'menu' }), 1);
  assert.equal(await findings('<><Dialog data-native-overlay="system" /><Select /><select data-native-control="platform" /></>'), 0);
  assert.equal(await findings('<NativeSelect className="native-look-platform" />', '', 'system'), 0);
});

test('check: devicemotion without permissions.motion is a finding (iOS answers "denied"); declared, it is quiet', async () => {
  const files = {
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Tilt from "./tilt";\nexport default function Page() {\n  return <main><Tilt /></main>;\n}\n',
    'app/tilt.tsx': '"use client";\nimport { useEffect } from "react";\nexport default function Tilt() {\n  useEffect(() => { window.addEventListener("deviceorientation", () => {}); }, []);\n  return <div />;\n}\n',
  };
  const without = (await checkApp(app(files))).findings.filter((f) => f.what === 'devicemotion / deviceorientation');
  assert.deepEqual(without.map((f) => [f.file, f.line, f.status]), [['app/tilt.tsx', 4, 'partial']]);
  assert.match(without[0].fix, /"permissions": \{"motion"/);
  const declared = app({ ...files, 'next-native.config.json': '{"permissions":{"motion":"Tilt the card."}}' });
  assert.deepEqual((await checkApp(declared)).findings.filter((f) => f.what === 'devicemotion / deviceorientation'), []);
});

// web-realtime-apis: WebSocket, EventSource and MessageChannel run natively (quiet); a Worker does not: the file that
// constructs one becomes a web island (its WebView has workers), and check says so at the line
test('check: new Worker / SharedWorker in a client file is a finding (it renders in a web island); WebSocket, EventSource, MessageChannel are quiet', async () => {
  const files = {
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Chat from "./chat";\nimport Hash from "./hash";\nexport default function Page() {\n  return <main><Chat /><Hash /></main>;\n}\n',
    'app/chat.tsx': '"use client";\nimport { useEffect } from "react";\nexport default function Chat() {\n  useEffect(() => {\n    const ws = new WebSocket("wss://example.com/chat");\n    const es = new EventSource("/api/stream");\n    const { port1 } = new MessageChannel();\n    port1.start();\n    return () => { ws.close(); es.close(); };\n  }, []);\n  return <p>chat</p>;\n}\n',
    'app/hash.tsx': '"use client";\nimport { useEffect } from "react";\nexport default function Hash() {\n  useEffect(() => {\n    const w = new Worker(new URL("./hash.worker.ts", import.meta.url));\n    return () => w.terminate();\n  }, []);\n  return <p>hash</p>;\n}\n',
    'app/hash.worker.ts': 'self.onmessage = (e) => self.postMessage(e.data);\n',
  };
  const r = await checkApp(app(files));
  assert.deepEqual(r.findings.filter((f) => f.area === 'dom' && f.what.startsWith('DOM API')).map((f) => [f.file, f.line, f.status, f.what]), [['app/hash.tsx', 5, 'partial', 'DOM API Worker']]);
  assert.match(r.findings.find((f) => f.what === 'DOM API Worker')!.consequence, /web island/);
  assert.match(r.findings.find((f) => f.what === 'DOM API Worker')!.fix, /use web/);
});

// juno-gap-web-island-fill-fix: a Worker's script found by `new URL(…, import.meta.url)` is copied unbundled into the
// web islands (Turbopack bundles it): a TypeScript script, or one importing other files, does not load there (skeptic
// probe meta2 `ts-import`: Chrome ok, iOS / Android error). Plain .js / .mjs scripts and a package's prebuilt one are quiet.
test('check: a Worker script that is TypeScript or imports files is a finding at the new Worker line; plain scripts are quiet', async () => {
  const worker = (url: string) => `new Worker(new URL("${url}", import.meta.url), { type: "module" });`;
  const files = {
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Work from "./work";\nexport default function Page() {\n  return <main><Work /></main>;\n}\n',
    'app/work.tsx': ['"use client";', 'import { useEffect } from "react";', 'export default function Work() {', '  useEffect(() => {',
      `    ${worker('./w/ts.worker.ts')}`, `    ${worker('./w/imports.worker.js')}`, `    ${worker('./w/plain.worker.mjs')}`,
      `    new SharedWorker(new URL('../lib/classic.js', import.meta.url));`, `    ${worker('some-pkg/dist/worker.mjs')}`,
      '  }, []);', '  return <p>work</p>;', '}', ''].join('\n'),
    'app/w/ts.worker.ts': 'self.onmessage = (e: MessageEvent) => self.postMessage(e.data);\n',
    'app/w/imports.worker.js': 'import { reply } from "./dep.js";\nself.onmessage = (e) => self.postMessage(reply(e.data));\n',
    'app/w/dep.js': 'export const reply = (d) => d;\n',
    'app/w/plain.worker.mjs': '// import nothing\nself.onmessage = (e) => self.postMessage(e.data);\n',
    'lib/classic.js': 'onconnect = (e) => e.ports[0].postMessage("hi");\n',
  };
  const r = await checkApp(app(files));
  const found = r.findings.filter((f) => f.what.startsWith('Worker script')).map((f) => [f.file, f.line, f.status, f.what]);
  assert.deepEqual(found, [['app/work.tsx', 5, 'unsupported', 'Worker script ./w/ts.worker.ts (TypeScript)'], ['app/work.tsx', 6, 'unsupported', 'Worker script ./w/imports.worker.js (imports other files)']]);
  assert.match(r.findings.find((f) => f.what.startsWith('Worker script'))!.consequence, /not bundled as Turbopack/);
});

// install-dx-leftovers F5: the summary's "everything native supports" link must open in an installed app: the tarball
// ships docs/COMPAT.md and docs/LIMITS.md (bin/pack.mjs copies them; package.test.ts packs a copy and checks the
// tarball) and check names the installed copy. Never `npm pack` this checkout here: prepack rewrites it in place.
test('check: the COMPAT.md it points at is in the tarball and is the installed copy\'s path', async () => {
  const { SHIPPED_DOCS } = await import('../../../bin/pack.mjs');
  for (const doc of ['docs/COMPAT.md', 'docs/LIMITS.md']) assert.ok(SHIPPED_DOCS.includes(doc), `${doc} is not in the tarball`);
  const installed = app({});
  // its own next-native folder (app() links node_modules' entries: writing through that link would reach the checkout)
  fs.rmSync(path.join(installed, 'node_modules/@next-native'), { force: true, recursive: true });
  fs.mkdirSync(path.join(installed, 'node_modules/@next-native/core/docs'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'node_modules/@next-native/core/docs/COMPAT.md'), '# COMPAT');
  fs.writeFileSync(path.join(installed, 'node_modules/@next-native/core/package.json'), '{"name":"@next-native/core"}');
  assert.equal(path.resolve(compatDoc(installed)), path.join(installed, 'node_modules/@next-native/core/docs/COMPAT.md'));
  assert.ok(fs.existsSync(path.resolve(compatDoc(app({})))), 'a checkout points at the repository docs/COMPAT.md');
});

test('findings name colours as hex and the README by its path (skill-eval-real-apps F11)', () => {
  // Tailwind 4's palette reaches the converter as lab(): `text-stroke-neutral-900` was "lab(7.78201 -0.0000149012 0 / 1)"
  assert.equal(readableColors('-webkit-text-stroke: 1px lab(7.78201 -0.0000149012 0 / 1)'), '-webkit-text-stroke: 1px #171717');
  assert.equal(readableColors('color: oklch(0.5 0.2 240 / 0.5)'), 'color: #006aa280');
  assert.equal(readableColors('display: contents'), 'display: contents');
  assert.match(FIX.css, /node_modules\/@next-native\/core\/README\.md, section "Platform differences"/);
});

// edge-logged-in-skeptic must-fix 2: COMPAT had zoom ✅ "as Chrome" while lengths in transforms (and more) below it are
// not scaled; check lists each zoom other than 1 with what is not
test('a zoom other than 1 is a partial finding naming what it does not scale; zoom 1 / normal are none', async () => {
  const dir = app({
    'app/globals.css': '.page { zoom: 1; }\n.mock { zoom: .36; box-shadow: 0 40px 90px #0006; }\n.half { zoom: 50%; }\n.plain { zoom: normal; }\n',
    'app/layout.tsx': 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'export default function Page() {\n  return <main className="page plain"><div className="mock" /><div className="half" />\n    <div style={{ zoom: 0.5 }} /><div style={{ zoom: 1 }} /></main>;\n}\n',
  });
  const r = await checkApp(dir);
  assert.deepEqual(r.findings.map(brief).sort(), ['app/globals.css:2 partial css zoom: .36 in .mock', 'app/globals.css:3 partial css zoom: 50% in .half', 'app/page.tsx:3 partial css inline style zoom: 0.5']);
  assert.match(r.findings[0].consequence, /not those in transforms \(translate\(\)\) and filters, the px part of a calc\(\) with em/);
});

test('check-accuracy: a package\'s client component a Server Component renders, one finding per library, .native variants, motion style keys, selectable text', async () => {
  const dir = app({
    'postcss.config.mjs': 'export default { plugins: { "@tailwindcss/postcss": {} } };\n',
    'app/globals.css': '@import "tailwindcss";\n.code { user-select: all; }\n',
    'app/layout.tsx': 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    // a server page: a package's own "use client" component (pliny's KBarButton), and app components
    'app/page.tsx': [
      'import { formatDate } from "search-kit/format";',
      'import { SearchButton } from "search-kit/button";',
      'import { A } from "../components/a";',
      'import { B } from "../components/b";',
      'import Spark from "../components/spark";',
      'import { Moving } from "../components/moving";',
      'import { C, Plain } from "../components/c";',
      'import { D } from "../components/d";',
      'import { E1 } from "../components/e1";',
      'import { E2 } from "../components/e2";',
      'export default function Page() {',
      '  return <main><SearchButton />{formatDate()}<A /><B /><Spark /><Moving /><C /><Plain /><D /><E1 /><E2 /><p className="select-text code">id</p></main>;',
      '}',
      '',
    ].join('\n'),
    // what `next build` leaves: Next's client-reference manifest names the package's client component
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"moduleLoading":{"prefix":""},"clientModules":{"[project]/node_modules/search-kit/button.js":{"id":7,"name":"*","chunks":[],"async":false}},"entryCSSFiles":{}};\n',
    'node_modules/search-kit/package.json': '{"name":"search-kit","version":"1.0.0","exports":{"./button":"./button.js","./format":"./format.js"}}',
    'node_modules/search-kit/format.js': 'export const formatDate = () => "today";\n',
    'node_modules/search-kit/button.js': '"use client";\nimport { createElement, useEffect } from "react";\nimport { mount } from "palette-lib";\nexport function SearchButton() {\n  useEffect(() => mount(), []);\n  return createElement("button", null, "Search");\n}\n',
    'node_modules/palette-lib/package.json': '{"name":"palette-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/palette-lib/index.js': 'export function mount() { const el = document.createElement("div"); document.body.appendChild(el); }\n',
    // two files reaching different parts of one DOM library: one finding, both places, every API
    'node_modules/dom-lib/package.json': '{"name":"dom-lib","version":"1.0.0","main":"index.js","sideEffects":false}',
    'node_modules/dom-lib/index.js': 'export function draw(el) { el.getContext("2d"); }\nexport function measure() { return document.createRange(); }\n',
    'components/a.tsx': '"use client";\nimport { draw } from "dom-lib";\nexport function A() {\n  return <div ref={(el) => { if (el) draw(el); }} />;\n}\n',
    'components/b.tsx': '"use client";\nimport { useEffect } from "react";\nimport { measure } from "dom-lib";\nexport function B() {\n  useEffect(() => { measure(); }, []);\n  return null;\n}\n',
    // a file where only one export uses it (its consequence names that export) and one more after it: still one finding
    'components/c.tsx': '"use client";\nimport { draw } from "dom-lib";\nexport function C() {\n  return <div ref={(el) => { if (el) draw(el); }} />;\n}\nexport function Plain() {\n  return <p />;\n}\n',
    'components/d.tsx': '"use client";\nimport { measure } from "dom-lib";\nexport function D() {\n  return <p onPointerDown={() => measure()} ref={() => { measure(); }} />;\n}\n',
    // one app hook needing a DOM, imported by two client files: one finding, at both imports (fix the hook once)
    'components/use-copy.ts': 'export function copy(text: string) {\n  const t = document.createElement("textarea");\n  t.value = text;\n  document.body.appendChild(t);\n}\nexport const ready = typeof window === "object" && document.execCommand("copy");\n',
    'components/e1.tsx': '"use client";\nimport { copy } from "./use-copy";\nexport function E1() {\n  return <button onClick={() => copy("a")}>a</button>;\n}\n',
    'components/e2.tsx': '"use client";\n\nimport { copy } from "./use-copy";\nexport function E2() {\n  return <button onClick={() => copy("b")}>b</button>;\n}\n',
    // the web's file and its native variant: native never renders the canvas
    'components/spark.tsx': '"use client";\nexport default function Spark() {\n  return <canvas className="columns-2" />;\n}\n',
    'components/spark.native.tsx': '"use client";\nexport default function Spark() {\n  return <div />;\n}\n',
    // Motion's transform keys are the shim's, originX / originY its transform-origin (motion-scroll-ui-thread): no finding
    'components/moving.tsx': '"use client";\nimport { motion } from "motion/react";\nexport function Moving() {\n  return <motion.div animate={{ opacity: 1 }} style={{ x: 10, scale: 2, rotate: 3, originX: 0 }} />;\n}\n',
  });
  const r = await checkApp(dir);
  const found = r.findings.map(brief).sort();
  assert.deepEqual(found, [
    'app/globals.css:2 unsupported css user-select: all in .code',
    'app/page.tsx:2 partial library search-kit → palette-lib (uses document.createElement)',
    'app/page.tsx:12 unsupported css class select-text → user-select: text',
    'components/e1.tsx:2 partial dom import of components/use-copy.ts (uses document.createElement, document.execCommand)',
    // The exported constant runs execCommand at import time, before either click handler.
    'components/use-copy.ts:2 partial dom DOM API document.createElement, document.execCommand',
    'components/a.tsx:2 partial library dom-lib (uses .getContext, document.createRange)',
    'components/b.tsx:5 partial dom DOM API document.createRange in an effect of a component that renders no element of its own',
  ].sort(), found.join('\n'));
  const pkg = r.findings.find((f) => f.what.startsWith('search-kit'))!;
  assert.match(pkg.consequence, /^renders natively first; where its DOM code runs .* re-mounts as a web island at run time/);
  const lib = r.findings.find((f) => f.what.startsWith('dom-lib'))!;
  // (b.tsx renders null and measures only in its effect: native, its own finding; vela-trial-gaps)
  assert.deepEqual(lib.more, [{ file: 'components/c.tsx', line: 2 }, { file: 'components/d.tsx', line: 2 }]);
  assert.match(lib.consequence, /^the client files importing it \(or their exports that use it\) render in a web island/);
  assert.deepEqual(r.findings.find((f) => f.what.startsWith('import of components/use-copy.ts'))!.more, [{ file: 'components/e2.tsx', line: 3 }]);
  assert.match(r.findings.find((f) => f.what.startsWith('user-select'))!.fix, /navigator\.clipboard\.writeText/);
  // (spark.tsx's columns-2: only the web's file uses it)
  assert.deepEqual(r.notes, ["1 style converter warning not placed in the app's source (a package's sheet, a class only web islands use): not listed"]);
  // without a build's manifests the package's component is not known, and the report says so
  fs.rmSync(path.join(dir, '.next'), { recursive: true });
  const bare = await checkApp(dir);
  assert.ok(!bare.findings.some((f) => f.what.startsWith('search-kit')));
  assert.match(bare.notes.join('\n'), /no `next build` output .* run `next build` once, then check again/);
});

test('check-accuracy: the CLI exits once its report is written, whatever the app\'s config leaves running', () => {
  // fumadocs-mdx's next.config starts a file watcher in development: shadcn-v4's check printed its report and never exited
  const dir = app({ 'next.config.mjs': 'setInterval(() => {}, 1000);\nexport default {};\n', 'app/page.tsx': 'export default function Page() {\n  return <main />;\n}\n' });
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', bin, 'check', dir, '--json'], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, NO_COLOR: '1' } });
  assert.equal(r.signal, null, 'check did not exit by itself');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).summary.unsupported, 0);
});

test('check-accuracy fix: no `next build`: a workspace package\'s "use client" files are checked (as in dev); next.config distDir is output, not source', async () => {
  // base-ui-docs: docs/ beside packages/react (linked source), no .next: MAIN 1309e750's release-mode scan named 7 of dev's 9 package islands;
  // its next.config builds into export/, whose chunks named `select-text` as a finding of the app's source
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-check-ws-')));
  dirs.push(root);
  const write = (f: string, s: string) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); };
  write('packages/ui/package.json', '{"name":"ui","version":"1.0.0","exports":{"./popup":"./src/popup.tsx"}}');
  // (a portal into a page element: one into document.body is native since chartlib-native)
  write('packages/ui/src/popup.tsx', '"use client";\nimport { createPortal } from "react-dom";\nexport function Popup() {\n  return createPortal(<div />, document.body.lastElementChild!);\n}\n');
  write('docs/package.json', '{"name":"docs","private":true,"dependencies":{"next":"*","ui":"*"}}');
  // (a config reading a file relative to the working directory, as fumadocs-mdx's builds source.config.ts: check loads it
  // in the project's directory, as Next does)
  write('docs/dist.txt', 'export\n');
  write('docs/next.config.mjs', `import fs from "node:fs";\nexport default { distDir: fs.readFileSync("dist.txt", "utf8").trim(), turbopack: { root: ${JSON.stringify(root)} } };\n`);
  // a Tailwind app under src/ (base-ui-docs' layout: export/ sorts before src/, so a class's first use was the chunk's)
  write('docs/postcss.config.mjs', 'export default { plugins: { "@tailwindcss/postcss": {} } };\n');
  write('docs/src/app/globals.css', '@import "tailwindcss";\n');
  write('docs/src/app/layout.tsx', 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n');
  write('docs/src/app/page.tsx', 'import { Popup } from "ui/popup";\nexport default function Page() {\n  return <main><Popup /><p className="select-text">id</p></main>;\n}\n');
  write('docs/export/static/chunks/app/page-1.js', '(()=>{let e=()=>React.createElement("p",{className:"select-text"});document.title="x"})();\n');
  write('docs/export/static/css/a.css', '.select-text { user-select: text; }\n');
  fs.mkdirSync(path.join(root, 'docs/node_modules'));
  for (const name of fs.readdirSync(modules)) fs.symlinkSync(path.join(modules, name), path.join(root, 'docs/node_modules', name));
  fs.symlinkSync(path.join(root, 'packages/ui'), path.join(root, 'docs/node_modules/ui'));
  const r = await checkApp(path.join(root, 'docs'));
  const found = r.findings.filter((f) => f.status !== 'supported').map(brief);
  assert.ok(found.some((f) => f.startsWith('../packages/ui/src/popup.tsx:4 partial dom DOM API document.body')), found.join('\n'));
  assert.ok(found.includes('src/app/page.tsx:3 unsupported css class select-text → user-select: text'), found.join('\n'));
  assert.ok(!r.findings.some((f) => f.file.startsWith('export/') || f.more?.some((m) => m.file.startsWith('export/'))), found.join('\n'));
  assert.match(r.notes.join('\n'), /no `next build` output/);
});

// next-script-strategies: next/script's code runs natively (runtime/shims/next-script.js); inline code that builds DOM,
// worker and module scripts are findings at their line; src scripts a note (their code shows only when they run)
test('check: next/script inline code that builds DOM, worker and module scripts are findings; src scripts a note', async () => {
  const r = await checkApp(app({
    'app/layout.tsx': [
      'import Script from "next/script";',
      'export default function Layout({ children }: { children: React.ReactNode }) {',
      '  return <html><body>{children}',
      '    <Script src="https://plausible.io/js/plausible.js" data-domain="x.com" />',
      '    <Script id="gtm" dangerouslySetInnerHTML={{ __html: `(function(w,d){var j=d.createElement("script");d.getElementsByTagName("head")[0].appendChild(j)})(window,document)` }} />',
      '    <Script id="theme">{`document.documentElement.classList.add("dark")`}</Script>',
      '    <Script strategy="worker" src="/w.js" />',
      '    <Script type="module" src="/m.js" />',
      '  </body></html>;',
      '}',
    ].join('\n'),
  }));
  const scripts = r.findings.filter((f) => f.what.startsWith('next/script'));
  assert.deepEqual(scripts.map((f) => [f.line, f.status, f.what]), [
    [7, 'unsupported', 'next/script: strategy="worker"'], [8, 'unsupported', 'next/script: type="module"'],
    [5, 'partial', 'next/script: inline code that builds DOM']].sort((a, b) => (a[1] === b[1] ? 0 : a[1] === 'unsupported' ? -1 : 1)));
  assert.ok(r.notes.some((n) => /next\/script src scripts \(1: app\/layout\.tsx:4 https:\/\/plausible\.io/.test(n)), r.notes.join('\n'));
});

// inline-scripts-and-roots: a server component's inline <script> runs natively once per document (runtime/islands.js
// inlineScripts): the docs' theme script is no finding; one that writes a page element (the docs' date script), a
// src, a module are; a client component's <script> (the docs' InlineScript helper) is not checked. MAIN: no finding.
test('check: inline <script>s in server markup: page writes, src and module scripts are findings, theme scripts not', async () => {
  const r = await checkApp(app({
    'app/layout.tsx': [
      'const THEME = `(function(){try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;',
      'const COLOR = `var meta=document.createElement("meta");document.head.appendChild(meta)`;',
      'export default function Layout({ children }: { children: React.ReactNode }) {',
      '  return <html data-theme="light"><head>',
      '    <script dangerouslySetInnerHTML={{ __html: THEME }} />',
      '    <script dangerouslySetInnerHTML={{ __html: COLOR }} />',
      '    <script src="https://example.com/a.js" />',
      '    <script type="module" dangerouslySetInnerHTML={{ __html: "import x from \'/x.js\'" }} />',
      '    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@type": "Thing" }) }} />',
      '  </head><body>{children}</body></html>;',
      '}',
    ].join('\n'),
    'app/page.tsx': [
      'export default function Page() {',
      '  return <section><p id="d">x</p>',
      '    <script dangerouslySetInnerHTML={{ __html: `document.getElementById("d").textContent=new Date().toLocaleDateString()` }} />',
      '  </section>;',
      '}',
    ].join('\n'),
    'app/inline-script.tsx': '"use client";\nexport function InlineScript({ html }: { html: string }) {\n  return <script dangerouslySetInnerHTML={{ __html: html + ".textContent=1" }} />;\n}\n',
  }));
  const found = r.findings.filter((f) => f.what.includes('<script')).map((f) => `${f.file}:${f.line} ${f.status} ${f.what}`).sort();
  assert.deepEqual(found, [
    'app/layout.tsx:6 partial inline <script> that writes page elements',
    'app/layout.tsx:7 unsupported <script src>',
    'app/layout.tsx:8 unsupported <script type="module">',
    'app/page.tsx:3 partial inline <script> that writes page elements',
  ]);
  const date = r.findings.find((f) => f.file === 'app/page.tsx')!;
  assert.match(date.consequence, /keeps its content at \.textContent=/);
  assert.match(r.findings.find((f) => f.line === 6)!.consequence, /throws at document\.createElement\(/);
});

// nda-host-leftovers: Next APIs that render natively but whose purpose does not happen there, silently (MAIN: no finding)
test('check: @next/third-parties embeds and tags, useReportWebVitals; useLinkStatus under a server <Link> and router.bfcacheId work (nda-link-form-details: no finding)', async () => {
  const r = await checkApp(app({
    'app/layout.tsx': [
      'import { GoogleTagManager } from "@next/third-parties/google";',
      'import Link from "next/link";',
      'import { Hint } from "./hint";',
      'import { Plain } from "./plain";',
      'export default function Layout({ children }: { children: React.ReactNode }) {',
      '  return <html><body><GoogleTagManager gtmId="GTM-X" />',
      '    <nav><Link href="/a">A <Hint /></Link><Link href="/b"><Plain /></Link></nav>',
      '    <Hint />{children}</body></html>;',
      '}',
    ].join('\n'),
    'app/hint.tsx': '"use client";\nimport { useLinkStatus } from "next/link";\nexport function Hint() { const { pending } = useLinkStatus(); return <i>{pending ? "…" : ""}</i>; }\n',
    'app/plain.tsx': '"use client";\nexport function Plain() { return <i>b</i>; }\n',
    'app/page.tsx': [
      'import { YouTubeEmbed, GoogleMapsEmbed } from "@next/third-parties/google";',
      'import Vitals from "./vitals";',
      'import Keyed from "./keyed";',
      'export default function Page() {',
      '  return <main><YouTubeEmbed videoid="x" /><GoogleMapsEmbed apiKey="k" mode="place" q="x" /><Vitals /><Keyed /></main>;',
      '}',
    ].join('\n'),
    'app/vitals.tsx': '"use client";\nimport { useReportWebVitals } from "next/web-vitals";\nimport { sendGAEvent } from "@next/third-parties/google";\nexport default function Vitals() { useReportWebVitals((m) => sendGAEvent("event", m.name)); return null; }\n',
    'app/keyed.tsx': '"use client";\nimport { Fragment } from "react";\nimport { useRouter } from "next/navigation";\nexport default function Keyed() { const { bfcacheId } = useRouter(); const r = useRouter(); return <Fragment key={bfcacheId ?? r.bfcacheId}><input /></Fragment>; }\n',
    'app/client-nav.tsx': '"use client";\nimport Link from "next/link";\nimport { Hint } from "./hint";\nexport function Nav() { return <Link href="/c">C <Hint /></Link>; }\n',
    // a file without a directive that only a "use client" module imports is client code (nda-host-leftovers skeptic §2.2:
    // MAIN 5d003045 called its <Link> server-rendered)
    'app/menu.tsx': '"use client";\nimport { useState } from "react";\nimport { NavLinks } from "./nav-links";\nexport function Menu() { const [o] = useState(true); return o ? <NavLinks /> : null; }\n',
    'app/nav-links.tsx': 'import Link from "next/link";\nimport { Hint } from "./hint";\nexport function NavLinks() { return <nav><Link href="/d">D <Hint /></Link></nav>; }\n',
    'app/web.tsx': '"use client";\n"use web";\nimport { YouTubeEmbed } from "@next/third-parties/google";\nexport function W() { return <YouTubeEmbed videoid="y" />; }\n',
  }));
  const found = r.findings.filter((f) => /third-parties|web-vitals|useLinkStatus|bfcacheId/.test(f.what)).map((f) => `${f.file}:${f.line} ${f.status} ${f.what}`).sort();
  assert.deepEqual(found, [
    'app/layout.tsx:6 unsupported @next/third-parties GoogleTagManager',
    'app/page.tsx:5 unsupported @next/third-parties GoogleMapsEmbed',
    'app/page.tsx:5 unsupported @next/third-parties YouTubeEmbed',
    'app/vitals.tsx:2 partial next/web-vitals useReportWebVitals',
    'app/vitals.tsx:4 unsupported @next/third-parties sendGAEvent()',
  ]);
  assert.match(r.findings.find((f) => f.what.includes('YouTubeEmbed'))!.fix, /"use web"/);
});

// juno-perf-fixes: React state set from the scroll position re-renders on the main thread at every scroll event natively
test('check: scroll position in React state (onScroll / scroll listeners); threshold state, page indexes, refs and updaters are no finding', async () => {
  const r = await checkApp(app({
    'app/page.tsx': 'import { A } from "./a";\nimport { B } from "./b";\nimport { C } from "./c";\nexport default function Page() { return <main><A /><B /><C /></main>; }\n',
    'app/a.tsx': [
      '"use client";',
      'import { useCallback, useState } from "react";',
      'export function A() {',
      '  const [y, setY] = useState(0);',
      '  const [x, setX] = useState(0);',
      '  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => { const top = e.currentTarget.scrollTop; setY(Math.round(top)); }, []);',
      '  return <div><div onScroll={onScroll}>{y}</div><div onScroll={(e) => setX(e.currentTarget.scrollLeft)}>{x}</div></div>;',
      '}',
    ].join('\n'),
    'app/b.tsx': [
      '"use client";',
      'import { useEffect, useRef, useState } from "react";',
      'export function B() {',
      '  const ref = useRef<HTMLDivElement>(null);',
      '  const last = useRef(0);',
      '  const [hidden, setHidden] = useState(false);',
      '  const [n, setN] = useState(0);',
      '  useEffect(() => {',
      '    const el = ref.current!;',
      '    function onScroll() { setN(window.scrollY); }',
      '    el.addEventListener("scroll", onScroll, { passive: true });',
      '    return () => el.removeEventListener("scroll", onScroll);',
      '  }, []);',
      '  return <div ref={ref} onScroll={(e) => { last.current = e.currentTarget.scrollTop; setHidden(e.currentTarget.scrollTop > 120); }}>{n}{String(hidden)}</div>;',
      '}',
    ].join('\n'),
    'app/c.tsx': [
      '"use client";',
      'import { useState } from "react";',
      'export function C() {',
      '  const [o, setO] = useState(0);',
      '  const [d, setD] = useState("up");',
      '  const [page, setPage] = useState(0);',
      '  return <div onScroll={(e) => { setO(e.currentTarget.scrollTop > 10 ? 1 : 0); setD((p) => (p === "up" ? "down" : "up")); const i = Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth); setPage(i); }}>{o}{d}{page}</div>;',
      '}',
    ].join('\n'),
  }));
  const found = r.findings.filter((f) => /scroll position/.test(f.what)).map((f) => `${f.file}:${f.line} ${f.status} ${f.what}`).sort();
  assert.deepEqual(found, [
    'app/a.tsx:6 partial scroll position in React state (setY in a scroll handler)',
    'app/a.tsx:7 partial scroll position in React state (setX in a scroll handler)',
    'app/b.tsx:10 partial scroll position in React state (setN in a scroll handler)',
  ]);
  assert.match(r.findings.find((f) => f.what.includes('setY'))!.fix, /animation-timeline: scroll\(\)/);
});

// juno-perf-fixes-skeptic scroll-probe.mts (11 of 27 cases differed): destructuring, useReducer dispatch, `x.onscroll =`,
// a ternary branch and an updater's result carry the position; a clamped page index and a cleared setTimeout (debounce)
// are no finding. The last four cases are the rule's documented limits (check.ts "Limits"): quiet, not wanted.
test('check: scroll position in React state, edge cases (destructuring, dispatch, onscroll =, clamp, debounce) and limits', async () => {
  const head = '"use client";\nimport { useCallback, useEffect, useReducer, useRef, useState } from "react";\nexport function C() {\n  ';
  const cases: Record<string, string> = {
    destructured: 'const [y, setY] = useState(0);\n  return <div onScroll={(e) => { const { scrollTop } = e.currentTarget; setY(scrollTop); }}>{y}</div>;',
    renamed: 'const [y, setY] = useState(0);\n  return <div onScroll={(e) => { const { scrollLeft: x } = e.currentTarget; setY(x); }}>{y}</div>;',
    reducer: 'const [y, dispatch] = useReducer((_: number, a: number) => a, 0);\n  return <div onScroll={(e) => dispatch(e.currentTarget.scrollTop)}>{y}</div>;',
    onscroll: 'const [y, setY] = useState(0);\n  useEffect(() => { window.onscroll = () => setY(window.scrollY); return () => { window.onscroll = null; }; }, []);\n  return <p>{y}</p>;',
    ternary: 'const [y, setY] = useState(0);\n  return <div onScroll={(e) => { const t = e.currentTarget.scrollTop; setY(t > 0 ? t : 0); }}>{y}</div>;',
    updater: 'const [y, setY] = useState(0);\n  return <div onScroll={(e) => { const el = e.currentTarget; setY(() => el.scrollTop); }}>{y}</div>;',
    opacity: 'const [o, setO] = useState(0);\n  return <div onScroll={(e) => { const t = e.currentTarget.scrollTop; setO(Math.min(1, t / 100)); }}>{o}</div>;',
    // no finding
    clamped: 'const [i, setI] = useState(0);\n  return <div onScroll={(e) => { const x = e.currentTarget.scrollLeft; const w = e.currentTarget.clientWidth; setI(Math.min(4, Math.max(0, Math.round(x / w)))); }}>{i}</div>;',
    debounced: 'const [y, setY] = useState(0);\n  const t = useRef<ReturnType<typeof setTimeout>>(undefined);\n  return <div onScroll={(e) => { const el = e.currentTarget; clearTimeout(t.current); t.current = setTimeout(() => setY(el.scrollTop), 200); }}>{y}</div>;',
    flipTernary: 'const [o, setO] = useState(0);\n  return <div onScroll={(e) => setO(e.currentTarget.scrollTop > 10 ? 1 : 0)}>{o}</div>;',
    toggle: 'const [d, setD] = useState(false);\n  return <div onScroll={() => setD((p) => !p)}>{String(d)}</div>;',
    // limits: per-event state the rule does not see
    oneHop: 'const [y, setY] = useState(0);\n  const handle = (e: React.UIEvent<HTMLDivElement>) => setY(e.currentTarget.scrollTop);\n  return <div onScroll={(e) => handle(e)}>{y}</div>;',
    propSetter: 'const [y, setY] = useState(0);\n  return <List onY={setY} y={y} />;\n}\nfunction List({ onY, y }: { onY: (y: number) => void; y: number }) {\n  return <div onScroll={(e) => onY(e.currentTarget.scrollTop)}>{y}</div>;',
    wrapped: 'const [y, setY] = useState(0);\n  const onScroll = useCallback(raf((e: React.UIEvent<HTMLDivElement>) => setY((e.target as HTMLElement).scrollTop)), []);\n  return <div onScroll={onScroll}>{y}</div>;\n}\nfunction raf<T extends unknown[]>(f: (...a: T) => void) { let id = 0; return (...a: T) => { cancelAnimationFrame(id); id = requestAnimationFrame(() => f(...a)); };',
    rect: 'const ref = useRef<HTMLDivElement>(null);\n  const [top, setTop] = useState(0);\n  return <div onScroll={() => setTop(ref.current!.getBoundingClientRect().top)}><div ref={ref}>{top}</div></div>;',
  };
  const names = Object.keys(cases);
  const r = await checkApp(app({
    'app/page.tsx': names.map((n) => `import { C as C_${n} } from "./${n}";`).join('\n') + `\nexport default function Page() { return <main>${names.map((n) => `<C_${n} />`).join('')}</main>; }\n`,
    ...Object.fromEntries(names.map((n) => [`app/${n}.tsx`, `${head}${cases[n]}\n}\n`])),
  }));
  const found = [...new Set(r.findings.filter((f) => /scroll position/.test(f.what)).map((f) => f.file.replace(/^app\/|\.tsx$/g, '')))].sort();
  assert.deepEqual(found, ['destructured', 'onscroll', 'opacity', 'reducer', 'renamed', 'ternary', 'updater']);
});

// error-dx-audit: a CSS file the check could not read printed "✓ nothing that native renders differently" (a Yarn PnP app)
test('check: a part it could not read is no pass: the summary says so and --strict fails', () => {
  const dir = app({
    'app/layout.tsx': 'import "./globals.css";\nexport default function L({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n',
    'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
    'app/globals.css': '.a { color: red }\n',
    // the app's own PostCSS plugin that fails, as Yarn PnP's resolution did in check-accuracy's apps
    'postcss.config.js': 'module.exports = { plugins: [{ postcssPlugin: "boom", Once() { throw new Error("Qualified path resolution failed"); } }] };\n',
  });
  const run = (...args: string[]) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', bin, 'check', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /app\/globals\.css not checked: /);
  assert.match(text.stdout, /› no native differences detected in what it read; 1 part not checked \(above\)/);
  assert.doesNotMatch(text.stdout, /✓ nothing/);
  assert.equal(run('--strict').status, 1);
});

// check-vs-juno: the platform gaps the RecoTravels port met that MAIN's check passed over,
// each beside the use that must stay quiet
test('check-vs-juno: missing browser APIs, beforeunload, name autocomplete, big AVIF, a template URL against a variable holding import.meta.url (hairline borders, emoji, pull-to-refresh in an overflow box and autoFocus: no longer limits)', async () => {
  // (the ftyp + ispe boxes check reads: width and height after ispe's version / flags)
  const avif = (w: number, h: number) => { const b = Buffer.alloc(40); b.write('ftypavif', 4); b.write('ispe', 20); b.writeUInt32BE(w, 28); b.writeUInt32BE(h, 32); return b; };
  const layout = 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n';
  const dir = app({
    'postcss.config.mjs': 'export default { plugins: { "@tailwindcss/postcss": {} } };\n',
    'app/globals.css': '@import "tailwindcss";\n.ring { border: 0.5px solid #eee; }\n.solid { border: 1px solid #eee; border-top-width: 1.5px; }\n',
    'app/layout.tsx': layout,
    'app/page.tsx': [
      'import Voice from "./voice";', 'import Friends from "./friends";', 'import Edit from "./edit";', 'import Map from "./map";', 'import Timing from "./timing"; import Guard from "./guard";',
      'export default function Page() {',
      '  return (',
      '    <main className="ring solid border-[0.5px] border-2">',
      '      <span>🇩🇪 Deutsch</span><span>★ 4</span>',
      '      <img src="/big.avif" alt="" /><img src="/small.avif" alt="" />',
      '      <div style={{ borderWidth: 0.5, outline: "1px solid red" }} className="backdrop-blur-md" />',
      '      <Voice /><Friends /><Edit /><Map /><Timing /><Guard />',
      '    </main>',
      '  );',
      '}', '',
    ].join('\n'),
    'app/api/hello/route.ts': 'export function GET() { return Response.json({ msg: "hi 👋" }); }\n',
    'app/voice.tsx': '"use client";\nexport default function Voice() {\n  const go = async () => {\n    if (!navigator.mediaDevices?.getUserMedia) return;\n    const s = await navigator.mediaDevices.getUserMedia({ audio: true });\n    new MediaRecorder(s).start();\n  };\n  return <button onClick={go}>Record</button>;\n}\n',
    'app/friends.tsx': [
      '"use client";',
      'import { PullToRefresh } from "@next-native/core/refresh";',
      'export default function Friends({ navigation }: { navigation?: { navigate(to: string): void } }) {',
      '  const pick = async () => (navigator as unknown as { contacts: { select(p: string[]): Promise<unknown[]> } }).contacts.select(["email"]);',
      '  return (',
      '    <>',
      '      <div className="flex-1 overflow-y-auto">',
      '        <PullToRefresh onRefresh={pick}><p>rows</p></PullToRefresh>',
      '      </div>',
      '      <PullToRefresh onRefresh={async () => navigation?.navigate("x")}><p>page rows</p></PullToRefresh>',
      '    </>',
      '  );',
      '}', '',
    ].join('\n'),
    'app/edit.tsx': [
      '"use client";',
      'import { useEffect } from "react";',
      'export default function Edit() {',
      '  useEffect(() => {',
      '    const ask = (e: Event) => e.preventDefault();',
      '    (window as unknown as { navigation: EventTarget }).navigation.addEventListener("navigate", ask); (window as unknown as { navigation: { navigate(u: string): void } }).navigation.navigate("/x");',
      '    window.addEventListener("beforeunload", ask);',
      '  }, []);',
      '  return (',
      '    <form>',
      '      <input autoFocus autoComplete="family-name" />',
      '      <input autoFocus={false} autoComplete="email" />',
      '    </form>',
      '  );',
      '}', '',
    ].join('\n'),
    // (a `navigate` listener alone: works natively since navigation-api-back-guard, no finding)
    'app/guard.tsx': '"use client";\nimport { useEffect } from "react";\nexport default function Guard() {\n  useEffect(() => { (window as unknown as { navigation: EventTarget }).navigation.addEventListener("navigate", (e) => e.preventDefault()); }, []);\n  return null;\n}\n',
    'app/map.tsx': '"use web";\nimport { start } from "geo-lib";\nimport { plain } from "plain-worker-lib";\nimport { tpl } from "var-lib";\nimport { lit } from "lit-var-lib";\n'
      + 'const here = import.meta.url;\nconst own = (n: string) => new URL(`./${n}.bin`, here).href;\n'
      + 'export function Map() {\n  return <div ref={(el) => { if (el) { start(el); plain(); tpl("a"); lit(); own("x"); } }} />;\n}\nexport default Map;\n'
      + 'export const invite = () => (navigator as unknown as { contacts: { select(p: string[]): Promise<unknown[]> } }).contacts.select(["tel"]);\n',
    // (a template against a variable holding import.meta.url: not shipped (maplibre-gl 6's shape); a literal is)
    'node_modules/var-lib/package.json': '{"name":"var-lib","version":"1.0.0","type":"module","module":"index.mjs"}',
    'node_modules/var-lib/index.mjs': 'export function tpl(t) { let e = import.meta.url; if (!/^https?:/.test(e)) return ""; return new URL(`./${t}-worker.mjs`, e).href; }\n',
    'node_modules/lit-var-lib/package.json': '{"name":"lit-var-lib","version":"1.0.0","type":"module","module":"index.mjs"}',
    'node_modules/lit-var-lib/index.mjs': 'const base = import.meta.url;\nexport const lit = () => new URL("./w.mjs", base).href;\n',
    'node_modules/geo-lib/package.json': '{"name":"geo-lib","version":"1.0.0","type":"module","exports":{".":{"import":"./dist/geo.mjs","require":"./dist/geo.cjs"}}}',
    'node_modules/geo-lib/dist/geo.mjs': 'export function start(el) { const n = "geo-worker.mjs"; return new Worker(new URL(`./${n}`, import.meta.url), { type: "module" }); }\n',
    'node_modules/plain-worker-lib/package.json': '{"name":"plain-worker-lib","version":"1.0.0","module":"index.mjs"}',
    'node_modules/plain-worker-lib/index.mjs': 'export function plain() { return new Worker(new URL("./w.js", import.meta.url)); }\n',
    'app/timing.tsx': '"use client";\nimport { useEffect } from "react";\nimport { observePaint } from "perf-lib";\nimport { safePaint } from "safe-perf-lib";\nimport { imgPaint } from "img-perf-lib";\nimport { words } from "grammar-lib";\nexport default function Timing() {\n  useEffect(() => { observePaint(() => {}); safePaint(() => {}); imgPaint(() => {}); console.log(words); }, []);\n  return <p>t</p>;\n}\n',
    'node_modules/perf-lib/package.json': '{"name":"perf-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/perf-lib/index.js': 'export function observePaint(cb) { const o = new PerformanceObserver((l) => cb(l.getEntries())); o.observe({ type: "paint" }); }\n',
    'node_modules/safe-perf-lib/package.json': '{"name":"safe-perf-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/safe-perf-lib/index.js': 'export function safePaint(cb) { if (typeof PerformanceObserver === "undefined") return; new PerformanceObserver(cb).observe({ type: "paint" }); }\n',
    // (next/image's test: `… && window.PerformanceObserver`)
    'node_modules/img-perf-lib/package.json': '{"name":"img-perf-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/img-perf-lib/index.js': 'export function imgPaint(cb) { if (typeof window !== "undefined" && window.PerformanceObserver) new PerformanceObserver(cb).observe({ type: "paint" }); }\n',
    // (a syntax highlighter's grammar names the APIs in strings: base-ui-docs' @wooorm/starry-night)
    'node_modules/grammar-lib/package.json': '{"name":"grammar-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/grammar-lib/index.js': 'export const words = { match: "\\\\b(?:PerformanceObserver|MediaRecorder|mediaDevices|getUserMedia)\\\\b" };\n',
  });
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public/big.avif'), avif(5000, 3000));
  fs.writeFileSync(path.join(dir, 'public/small.avif'), avif(800, 600));
  const { findings } = await checkApp(dir);
  const got = (re: RegExp) => findings.filter((f) => re.test(f.what)).map((f) => [f.file, f.line, f.status, f.what, ...(f.more ?? []).map((m) => `${m.file}:${m.line}`)]);
  // (native client components record since microphone-native-recorder: the finding is the missing permissions.microphone)
  assert.deepEqual(got(/^microphone/), [['app/voice.tsx', 4, 'partial', 'microphone (navigator.mediaDevices, MediaRecorder)']]);
  // contacts: the system picker natively since contact-picker (app/friends.tsx: no finding); a web island's WebView has none
  assert.deepEqual(got(/^contacts/), [['app/map.tsx', 12, 'unsupported', 'contacts in a web island (navigator.contacts, the Contact Picker API)']]);
  // (a component's own `navigation` prop is no Navigation API; a `navigate` listener works natively since
  // navigation-api-back-guard: only navigate() is flagged, the first use on line 6 after the listener)
  assert.deepEqual(got(/Navigation API/), [['app/edit.tsx', 6, 'partial', 'the Navigation API beyond back / forward (navigation.navigate(), entries(), …)']]);
  assert.deepEqual(findings.filter((f) => /Navigation API/.test(f.what) && f.file === 'app/guard.tsx'), []);
  assert.deepEqual(got(/^beforeunload/), [['app/edit.tsx', 7, 'partial', 'beforeunload listener']]);
  assert.deepEqual(got(/^autoFocus/), []); // (raises the keyboard natively since autofocus-keyboard)
  assert.deepEqual(got(/^autoComplete/), [['app/edit.tsx', 11, 'partial', 'autoComplete="family-name"']]);
  // a PullToRefresh inside an overflow box gives that box the control since pull-to-refresh-overflow-box: no finding
  assert.deepEqual(got(/pull-to-refresh/), []);
  // emoji in text take 1 em as Chrome's on both runtimes since juno-web-parity-gaps (09690b0b): no finding
  assert.deepEqual(findings.filter((f) => /emoji/i.test(f.what + f.consequence)), []);
  assert.deepEqual(got(/^AVIF/), [['app/page.tsx', 10, 'unsupported', 'AVIF picture /big.avif (5000 × 3000)']]);
  // a web island's module that builds a file's URL from a template against a variable holding import.meta.url (the one
  // form the web islands do not ship since juno-gap-import-meta-url-fix; Turbopack does): the island file, a package;
  // not geo-lib's template against import.meta.url, nor lit-var-lib's literal against a variable (both ship)
  assert.deepEqual(got(/import\.meta\.url/), [['app/map.tsx', 4, 'partial', 'var-lib in a web island (a file\'s URL from a template and a variable holding import.meta.url)'], ['app/map.tsx', 7, 'partial', 'app/map.tsx in a web island (a file\'s URL from a template and a variable holding import.meta.url)']]);
  // PerformanceObserver is defined natively since instrumentation-browser-globals (it supports no entry type): no finding
  assert.deepEqual(got(/PerformanceObserver/), []);
  // border / outline widths under 1 px snap in device px as Chrome's since juno-web-parity-gaps (09690b0b): no finding
  assert.deepEqual(findings.filter((f) => /\.5px|0\.5\b|hairline|1 CSS px/.test(`${f.what} ${f.consequence} ${f.fix}`)).map((f) => [f.file, f.line, f.what]), []);
  assert.ok(!findings.some((f) => f.what === 'backdrop-blur'), 'the Liquid Glass hint is a --all note');
  // the worker handed over by the app (maplibregl.setWorkerUrl): quiet
  fs.writeFileSync(path.join(dir, 'app/map.tsx'), fs.readFileSync(path.join(dir, 'app/map.tsx'), 'utf8').replace('start(el);', 'setWorkerUrl("/geo-worker.mjs"); start(el);').replace('export function Map', 'declare function setWorkerUrl(u: string): void;\nexport function Map'));
  assert.deepEqual((await checkApp(dir)).findings.filter((f) => /import\.meta\.url/.test(f.what)), []);
  const all = await checkApp(dir, { all: true });
  assert.equal(all.findings.find((f) => f.what === 'backdrop-blur')?.status, 'supported');
  assert.match(all.findings.find((f) => f.what === 'backdrop-blur')!.consequence, /native-glass/);
});

// check-vs-juno-fix: the skeptic's six, each beside the shape that stays as it was
test('check-vs-juno-fix: next/image AVIF, microphone in web islands, onbeforeunload =, island packages through modules, emoji in logs / og images, isNative branches', async () => {
  const avif = (w: number, h: number) => { const b = Buffer.alloc(40); b.write('ftypavif', 4); b.write('ispe', 20); b.writeUInt32BE(w, 28); b.writeUInt32BE(h, 32); return b; };
  const layout = 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n';
  const geo = 'export function start(el, n = "geo-worker.mjs") { const base = import.meta.url; return new Worker(new URL(`./${n}`, base), { type: "module" }); }\n';
  const dir = app({
    'app/layout.tsx': layout,
    'app/page.tsx': [
      'import Image from "next/image";', 'import Rec from "./rec";', 'import Pick from "./pick";', 'import Logs from "./logs";', 'import Unload from "./unload";',
      'import WebRec from "./web-rec";', 'import FarMap from "./far-map";', 'import WrapMap from "./wrap-map";', 'import TypedMap from "./typed-map";',
      'export default function Page() {',
      '  return (',
      '    <main>',
      '      <Image src="/big.avif" width={5000} height={3000} alt="" />',
      '      <Image src="https://cdn.example.com/photo.avif" width={800} height={600} alt="" />',
      '      <Image src="/big.avif" width={5000} height={3000} alt="" unoptimized />',
      '      <Rec /><Pick /><Logs /><Unload /><WebRec /><FarMap /><WrapMap /><TypedMap />',
      '    </main>',
      '  );',
      '}', '',
    ].join('\n'),
    // (6) the web path behind isNative, and `if (isNative) return` before the call
    'app/rec.tsx': '"use client";\nimport { isNative } from "@next-native/core/platform";\nexport default function Rec() {\n  const go = async () => {\n    if (!isNative) {\n      const s = await navigator.mediaDevices.getUserMedia({ audio: true });\n      new MediaRecorder(s).start();\n      return;\n    }\n    console.log("native module");\n  };\n  return <button onClick={go}>rec</button>;\n}\n',
    'app/pick.tsx': '"use client";\nimport { isNative } from "@next-native/core/platform";\nexport default function Pick() {\n  const pick = async () => {\n    if (isNative) return [];\n    return (navigator as unknown as { contacts: { select(p: string[]): Promise<unknown[]> } }).contacts.select(["email"]);\n  };\n  return <button onClick={pick}>{isNative ? "Pick" : "🔍 Pick"}</button>;\n}\n',
    // (5) a log and an image next/og draws
    'app/logs.tsx': '"use client";\nexport default function Logs() {\n  const go = () => console.log("✅ saved", `🔍 ${1}`);\n  return <button onClick={go}>⭐ go</button>;\n}\n',
    'app/opengraph-image.tsx': 'import { ImageResponse } from "next/og";\nexport default function Image() { return new ImageResponse(<div>🚀 launch</div>); }\n',
    // (3) the assignment form (its reset to null is no second place)
    'app/unload.tsx': '"use client";\nimport { useEffect } from "react";\nexport default function Unload() {\n  useEffect(() => {\n    window.onbeforeunload = (e) => { e.preventDefault(); };\n    return () => { window.onbeforeunload = null; };\n  }, []);\n  return <p>edit</p>;\n}\n',
    // (2) the microphone in a module a web island imports
    'app/web-rec.tsx': '"use web";\nimport { webRecord } from "../lib/web-recorder";\nexport default function WebRec() { return <button onClick={() => webRecord()}>web rec</button>; }\n',
    'lib/web-recorder.ts': 'export async function webRecord() {\n  const s = await navigator.mediaDevices.getUserMedia({ audio: true });\n  new MediaRecorder(s).start();\n}\n',
    // (4) the package one module away, and through another package's subpath (a dynamic import, as react-map-gl's)
    'app/far-map.tsx': '"use web";\nimport { makeMap } from "../lib/make-map";\nexport default function FarMap() {\n  return <div ref={(el) => { if (el) makeMap(el); }} />;\n}\n',
    'lib/make-map.ts': 'import { start } from "geo-lib";\nexport const makeMap = (el: HTMLElement) => start(el);\n',
    'app/wrap-map.tsx': '"use web";\nimport { Wrapped } from "wrap-lib/geo";\nexport default function WrapMap() {\n  return <Wrapped />;\n}\n',
    'node_modules/geo-lib/package.json': '{"name":"geo-lib","version":"1.0.0","type":"module","exports":{".":{"import":"./dist/geo.mjs","require":"./dist/geo.cjs"}}}',
    'node_modules/geo-lib/dist/geo.mjs': geo,
    'node_modules/wrap-lib/package.json': '{"name":"wrap-lib","version":"1.0.0","type":"module","exports":{".":"./dist/index.js","./geo":"./dist/geo.js"}}',
    'node_modules/wrap-lib/dist/index.js': 'export const x = 1;\n',
    'node_modules/wrap-lib/dist/geo.js': 'import { load } from "./load.js";\nexport function Wrapped() { load(); return null; }\n',
    'node_modules/wrap-lib/dist/load.js': 'export const load = () => import("geo-lib").then((m) => m.start);\n',
    // (quiet: a type-only import that leads to the package (the port's lib/api-types → an API route), a "use server"
    // module, a package that names import.meta.url in a comment and a string only (base-ui-docs' createSitemap))
    'app/typed-map.tsx': '"use web";\nimport type { Opts } from "../lib/geo-types";\nimport { save } from "../lib/actions";\nimport { sitemap } from "doc-lib";\nexport default function TypedMap(p: Opts) {\n  return <form action={save}>{sitemap("x")}</form>;\n}\n',
    'lib/geo-types.ts': 'import { start } from "geo-lib";\nexport type Opts = { el?: HTMLElement };\nexport const go = start;\n',
    'lib/actions.ts': '"use server";\nimport { start } from "geo-lib";\nexport async function save() { void start; }\n',
    'node_modules/doc-lib/package.json': '{"name":"doc-lib","version":"1.0.0","type":"module","exports":"./index.mjs"}',
    'node_modules/doc-lib/index.mjs': '/** @param url Depends on `import.meta.url` */\nexport function sitemap(url) { if (!url) throw new Error("Use `import.meta.url` here"); return url; }\n',
  });
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public/big.avif'), avif(5000, 3000));
  const { findings } = await checkApp(dir);
  const got = (re: RegExp) => findings.filter((f) => re.test(f.what)).map((f) => [f.file, f.line, f.status, f.what, ...(f.more ?? []).map((m) => `${m.file}:${m.line}`)]);
  // (1) the optimizer answers next/image with a sized WebP: only the unoptimized one draws nothing
  assert.deepEqual(got(/^AVIF/), [['app/page.tsx', 15, 'unsupported', 'AVIF picture /big.avif (5000 × 3000)']]);
  // (2) and (6): no native microphone / contacts finding behind isNative; the web island records only when the app
  // declares the microphone (microphone-recording: permissions.microphone)
  assert.deepEqual(got(/^microphone|^contacts/), [['lib/web-recorder.ts', 2, 'partial', 'microphone in a web island (navigator.mediaDevices, MediaRecorder)']]);
  assert.match(findings.find((f) => f.what.startsWith('microphone'))!.fix, /"permissions": \{"microphone"/);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ permissions: { microphone: 'Record a voice note' } }));
  assert.deepEqual((await checkApp(dir)).findings.filter((f) => /^microphone/.test(f.what)), []);
  fs.rmSync(path.join(dir, 'next-native.config.json'));
  assert.deepEqual(got(/^beforeunload/), [['app/unload.tsx', 5, 'partial', 'beforeunload listener']]);
  assert.deepEqual(got(/import\.meta\.url/), [['app/far-map.tsx', 2, 'partial', 'geo-lib in a web island (a file\'s URL from a template and a variable holding import.meta.url)', 'app/wrap-map.tsx:2']]);
  // (5) emoji: no rule since juno-web-parity-gaps-fix (1 em as Chrome's on both runtimes), in the button's ⭐ either
  assert.deepEqual(got(/^emoji/), []); // no emoji rule since juno-web-parity-gaps-fix
  // the app's own worker URL quiets the package (through a module too)
  fs.appendFileSync(path.join(dir, 'lib/make-map.ts'), 'declare function setWorkerUrl(u: string): void;\nsetWorkerUrl("/geo-worker.mjs");\n');
  assert.deepEqual((await checkApp(dir)).findings.filter((f) => /import\.meta\.url/.test(f.what)).map((f) => f.file), ['app/wrap-map.tsx']);
});

// microphone-recording fix: the camera stays refused in islands whatever
// permissions.microphone says, so its finding is "not supported" with or without the key and never offers the key
test('microphone-recording fix: the camera in a web island is not supported, with or without permissions.microphone', async () => {
  const dir = app({
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Cam from "./cam";\nimport Both from "./both";\nimport Voice from "./voice";\nexport default function Page() { return <main><Cam /><Both /><Voice /></main>; }\n',
    'app/cam.tsx': '"use client";\n"use web";\nimport { useEffect, useRef } from "react";\nexport default function Cam() {\n  const ref = useRef<HTMLVideoElement>(null);\n  useEffect(() => {\n    navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { if (ref.current) ref.current.srcObject = s; });\n  }, []);\n  return <video ref={ref} autoPlay playsInline />;\n}\n',
    'app/both.tsx': '"use web";\nexport default function Both() {\n  const go = () => navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "user" } });\n  return <button onClick={go}>call</button>;\n}\n',
    // (a video: false request is the microphone's)
    'app/voice.tsx': '"use web";\nexport default function Voice() {\n  const go = () => navigator.mediaDevices.getUserMedia({ audio: true, video: false });\n  return <button onClick={go}>voice</button>;\n}\n',
  });
  const media = async () => (await checkApp(dir)).findings.filter((f) => /^microphone|^camera/.test(f.what))
    .map((f) => [f.file, f.line, f.status, f.what, ...(f.more ?? []).map((m) => `${m.file}:${m.line}`), /"permissions"/.test(f.fix)]);
  const camera = ['app/both.tsx', 3, 'unsupported', 'camera in a web island (getUserMedia with video)', 'app/cam.tsx:7', false];
  assert.deepEqual(await media(), [camera, ['app/voice.tsx', 3, 'partial', 'microphone in a web island (navigator.mediaDevices, MediaRecorder)', true]]);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ permissions: { microphone: 'Record a voice note' } }));
  assert.deepEqual(await media(), [camera]);
});

// remote-font-import: a remote @import (Google Fonts in globals.css) is fetched at build time and its fonts embedded
// (compiler/remote-css.ts), so it is no finding; one that cannot be fetched from here is, at its line
test('remote-font-import: a remote @import that cannot be fetched is a finding at its line; one that can is none', async () => {
  const { default: http } = await import('node:http');
  const server = http.createServer((_, res) => res.end("@font-face{font-family:'Poppins';src:url(data:font/woff2;base64,AAAA) format('woff2')}"));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ok = `http://127.0.0.1:${(server.address() as { port: number }).port}/css2?family=Poppins:wght@400;700&display=swap`;
  try {
    const dir = app({
      'app/globals.css': `@import url("https://fonts.invalid/css2?family=Inter&display=swap");\n@import url("${ok}");\nbody { font-family: Poppins, Inter, system-ui, sans-serif; }\n`,
      'app/layout.tsx': 'import "./globals.css";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
      'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
    });
    const remote = (await checkApp(dir)).findings.filter((f) => f.source === 'remote stylesheet');
    assert.deepEqual(remote.map((f) => [f.file, f.line, f.status, f.what]), [['app/globals.css', 1, 'unsupported', '@import url(https://fonts.invalid/css2?family=Inter&display=swap)']]);
    assert.match(remote[0].consequence, /^not fetched \(.+\): its fonts and rules are left out/);
  } finally { server.close(); }
});

// microphone-native-recorder: native client components record (web/media-recorder.js) once the app declares the
// microphone; without the key a "partial" finding naming it; the camera (getUserMedia with video) natively is "not
// supported" with or without it; packages that record are no longer flagged
test('microphone-native-recorder: native recording needs permissions.microphone; the camera natively is not supported', async () => {
  const dir = app({
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Voice from "./voice";\nimport Scan from "./scan";\nimport Lib from "./lib";\nexport default function Page() { return <main><Voice /><Scan /><Lib /></main>; }\n',
    'app/voice.tsx': '"use client";\nexport default function Voice() {\n  const go = async () => {\n    const s = await navigator.mediaDevices.getUserMedia({ audio: true });\n    new MediaRecorder(s).start();\n  };\n  return <button onClick={go}>Record</button>;\n}\n',
    'app/scan.tsx': '"use client";\nexport default function Scan() {\n  const go = () => navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });\n  return <button onClick={go}>Scan</button>;\n}\n',
    'app/lib.tsx': '"use client";\nimport { rec } from "rec-lib";\nexport default function Lib() { return <button onClick={() => rec()}>lib</button>; }\n',
    'node_modules/rec-lib/package.json': '{"name":"rec-lib","version":"1.0.0","main":"index.js"}',
    'node_modules/rec-lib/index.js': 'export async function rec() { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); new MediaRecorder(s).start(); }\n',
  });
  const media = async () => (await checkApp(dir)).findings.filter((f) => /microphone|camera|rec-lib/.test(f.what))
    .map((f) => [f.file, f.line, f.status, f.what, /"permissions"/.test(f.fix)]);
  const camera = ['app/scan.tsx', 3, 'unsupported', 'camera (getUserMedia with video)', false];
  assert.deepEqual(await media(), [camera, ['app/voice.tsx', 4, 'partial', 'microphone (navigator.mediaDevices, MediaRecorder)', true]]);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ permissions: { microphone: 'Record a voice note' } }));
  assert.deepEqual(await media(), [camera]);
});

// microphone-native-recorder fix: with permissions.microphone a
// native recorder that names a WebM / Ogg type, streams start(timeslice) chunks or uses Web Audio beyond a level meter
// (audio-level-metering: an AudioContext + AnalyserNode meter works natively; a ScriptProcessor does not) throws or
// differs natively: a "partial" finding naming what; the same recorder written for both (an MP4 type, one clip at stop,
// an analyser meter, unguarded as RecoTravels') gets none
test('microphone-native-recorder fix: a native recorder with a WebM type, timeslice chunks and a ScriptProcessor is partial; an AnalyserNode meter is not', async () => {
  const recorder = (body: string) => `"use client";\nexport default function Voice() {\n  const go = async () => {\n    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });\n${body}  };\n  return <button onClick={go}>Record</button>;\n}\n`;
  const dir = app({
    'next-native.config.json': JSON.stringify({ permissions: { microphone: 'Record a voice note' } }),
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Voice from "./voice";\nexport default function Page() { return <main><Voice /></main>; }\n',
    'app/voice.tsx': recorder('    const ctx = new AudioContext();\n    ctx.createMediaStreamSource(stream).connect(ctx.createScriptProcessor(1024, 1, 1));\n    const r = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });\n    r.ondataavailable = (e) => console.log(e.data);\n    r.start(250);\n'),
  });
  const media = async () => (await checkApp(dir)).findings.filter((f) => /microphone|recorder/.test(f.what)).map((f) => [f.file, f.line, f.status, f.what, f.consequence]);
  assert.deepEqual(await media(), [['app/voice.tsx', 4, 'partial', 'native recorder (MediaRecorder: WebM / Ogg, timeslice chunks, Web Audio beyond a meter)',
    'a WebM / Ogg mimeType throws NotSupportedError (AAC in MP4 only: isTypeSupported("audio/mp4")); start(timeslice) gives no live chunks (one dataavailable at stop()); Web Audio natively is the level-meter subset (AudioContext, createMediaStreamSource, AnalyserNode): createScriptProcessor / createGain / audioWorklet… are not there (TypeError)']]);
  fs.writeFileSync(path.join(dir, 'app/voice.tsx'), recorder('    const ctx = new AudioContext();\n    const analyser = ctx.createAnalyser();\n    analyser.fftSize = 1024;\n    ctx.createMediaStreamSource(stream).connect(analyser);\n    const type = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "";\n    const r = new MediaRecorder(stream, { mimeType: type });\n    r.ondataavailable = (e) => console.log(e.data);\n    r.start();\n'));
  assert.deepEqual(await media(), []);
});

test('push-screen-hint: layouts with in-flow markup and no client state get the data-native-push="screen" hint; client state, sticky bars, sidebars, opt-ins, one page are no suggestion', async () => {
  const page = 'export default function P() { return <p>page</p>; }\n';
  const pages = (d: string) => ({ [`app/${d}/page.tsx`]: page, [`app/${d}/b/page.tsx`]: page });
  const dir = app({
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
    'app/layout.tsx': 'export default function Root({ children }: { children: React.ReactNode }) {\n  return (\n    <html>\n      <head><title>x</title></head>\n      <body>{children}<div className="fixed top-0 ios:hidden" /></body>\n    </html>\n  );\n}\n',
    'app/page.tsx': page,
    'components/header.tsx': 'import Link from "next/link";\nexport function Header({ title }: { title: string }) {\n  return <header><Link href="/">Back</Link><h1>{title}</h1></header>;\n}\n',
    // one client file, two components: only the one a layout renders counts
    'components/client.tsx': '"use client";\nimport { useState } from "react";\nimport { usePathname } from "next/navigation";\nexport function Nav() {\n  const path = usePathname();\n  return <nav>{path}</nav>;\n}\nexport function Search() {\n  const [q, setQ] = useState("");\n  return <label>{q}<button onClick={() => setQ("x")}>go</button></label>;\n}\n',
    'components/sticky.tsx': 'export function Bar() {\n  return <div className="sticky top-0">bar</div>;\n}\n',
    // A: in flow, a client component without state → suggested, at <main>
    'app/plain/layout.tsx': 'import { Header } from "@/components/header";\nimport { Nav } from "@/components/client";\n\nexport default function L({ children }: { children: React.ReactNode }) {\n  return (\n    <main className="flex flex-col">\n      <Header title="Plain" />\n      <Nav />\n      <div className="px-5">{children}</div>\n    </main>\n  );\n}\n',
    ...pages('plain'),
    // B: a client component with useState beside {children} → kept, with why
    'app/state/layout.tsx': 'import { Search } from "@/components/client";\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <section><h1>State</h1><Search />{children}</section>;\n}\n',
    ...pages('state'),
    // C: a server-rendered <input> holds what is typed → kept
    'app/field/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div><input name="q" />{children}</div>;\n}\n',
    ...pages('field'),
    // D: a sticky bar (through a component) → nothing; E: its own style={{position:"fixed"}} → nothing
    'app/bars/layout.tsx': 'import { Bar } from "@/components/sticky";\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <div><Bar />{children}</div>;\n}\n',
    ...pages('bars'),
    'app/bars/inner/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div><h2>Inner</h2>{children}</div>;\n}\n',
    'app/bars/inner/page.tsx': page, 'app/bars/inner/c/page.tsx': page,
    'app/fixed/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div><p style={{ position: "fixed" }}>x</p>{children}</div>;\n}\n',
    ...pages('fixed'),
    // F: opted in already (and its inner layout is covered by it)
    'app/opted/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <main data-native-push="screen"><h1>Opted</h1>{children}</main>;\n}\n',
    ...pages('opted'),
    'app/opted/sub/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div><h2>Sub</h2>{children}</div>;\n}\n',
    'app/opted/sub/page.tsx': page, 'app/opted/sub/x/page.tsx': page,
    // G: draws nothing of its own (a slot prop, a hidden box): nothing to say; H: one page only
    'app/bare/layout.tsx': 'export default function L({ children, modal }: { children: React.ReactNode; modal: React.ReactNode }) {\n  return <>{children}{modal}<aside className="hidden lg:flex">web</aside></>;\n}\n',
    ...pages('bare'),
    'app/single/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div><h1>One</h1>{children}</div>;\n}\n',
    'app/single/page.tsx': page,
    // J: a sidebar beside {children} (a flex row): the column slide's case → nothing
    'app/side/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <div className="flex gap-4"><aside>menu</aside><main>{children}</main></div>;\n}\n',
    ...pages('side'),
    // I: a dynamic segment is many pages
    'app/item/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) {\n  return <article><h1>Item</h1>{children}</article>;\n}\n',
    'app/item/[id]/page.tsx': page,
  });
  const r = await checkApp(dir);
  const hints = r.pushScreen.map((h) => `${h.file}:${h.line} ${h.element} ${h.suggest ? 'suggest' : 'kept'}`);
  assert.deepEqual(hints, [
    'app/item/layout.tsx:2 <article> suggest',
    'app/plain/layout.tsx:6 <main> suggest',
    'app/field/layout.tsx:2 <div> kept',
    'app/state/layout.tsx:3 <section> kept',
  ]);
  const by = (f: string) => r.pushScreen.find((h) => h.file === f)!;
  assert.match(by('app/plain/layout.tsx').reason, /^its markup around \{children\} \(Header, Nav\) scrolls with the page, no sticky \/ fixed bar, no client state of its own$/);
  assert.match(by('app/state/layout.tsx').reason, /^kept as the in-layout slide: it holds client state, useState \(components\/client\.tsx:9\); a whole-screen push would draw that same instance on the new screen too/);
  assert.match(by('app/field/layout.tsx').reason, /<input> \(app\/field\/layout\.tsx:2\)/);
  assert.equal(r.findings.length, 0, 'hints, never findings');
  // the CLI: one line per layout under a heading, --strict unaffected
  const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', bin, 'check', '--strict'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /› pushes under a layout slide inside it; a whole-screen native push \(iOS\) fits 2 of these:\n {2}app\/item\/layout\.tsx:2 <article>: add data-native-push="screen" to this layout's element for a whole-screen native push: /);
  assert.match(run.stdout, /\n {2}app\/state\/layout\.tsx:3 <section>: kept as the in-layout slide: it holds client state, useState/);
  // marked: the hint goes away
  fs.writeFileSync(path.join(dir, 'app/plain/layout.tsx'), fs.readFileSync(path.join(dir, 'app/plain/layout.tsx'), 'utf8').replace('<main className', '<main data-native-push="screen" className'));
  assert.ok(!(await checkApp(dir)).pushScreen.some((h) => h.file === 'app/plain/layout.tsx'));
});

test('push-screen-hint: state in a file made client by its importer, and components reached through a barrel, count', async () => {
  const page = 'export default function P() { return <p>page</p>; }\n';
  const pages = (d: string) => ({ [`app/${d}/page.tsx`]: page, [`app/${d}/b/page.tsx`]: page });
  const layout = (imp: string, el: string) => `${imp}\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <main><h1>T</h1>${el}{children}</main>;\n}\n`;
  const dir = app({
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
    'app/layout.tsx': 'export default function Root({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': page,
    // a "use client" header renders a search box from a file without the directive: client too (its importer's boundary)
    'components/header.tsx': '"use client";\nimport { SearchBox } from "./search-box";\nexport function Header() {\n  return <header><h1>H</h1><SearchBox /></header>;\n}\n',
    'components/search-box.tsx': 'import { useState } from "react";\nexport function SearchBox() {\n  const [q, setQ] = useState("");\n  return <button onClick={() => setQ("x")}>{q}</button>;\n}\n',
    'app/inherit/layout.tsx': layout('import { Header } from "@/components/header";', '<Header />'),
    ...pages('inherit'),
    // a barrel: `export { X } from`, `export *`, `import … ; export { … }`, `export { default as … } from`
    'components/search.tsx': '"use client";\nimport { useState } from "react";\nexport function Search() {\n  const [q] = useState("");\n  return <p>{q}</p>;\n}\n',
    'components/bar.tsx': 'export function Bar() {\n  return <div className="sticky top-0">bar</div>;\n}\n',
    'components/timer.tsx': '"use client";\nimport { useRef } from "react";\nexport default function Timer() {\n  const t = useRef(0);\n  return <p>{t.current}</p>;\n}\n',
    'components/clock.tsx': '"use client";\nimport { useReducer } from "react";\nexport function Clock() {\n  const [n] = useReducer((x: number) => x + 1, 0);\n  return <p>{n}</p>;\n}\n',
    'components/index.ts': 'export { Search } from "./search";\nexport * from "./bar";\nexport { default as Timer } from "./timer";\nimport { Clock } from "./clock";\nexport { Clock };\n',
    'app/named/layout.tsx': layout('import { Search } from "@/components";', '<Search />'),
    ...pages('named'),
    'app/star/layout.tsx': layout('import { Bar } from "@/components";', '<Bar />'),
    ...pages('star'),
    'app/dflt/layout.tsx': layout('import { Timer } from "@/components";', '<Timer />'),
    ...pages('dflt'),
    'app/local/layout.tsx': layout('import { Clock } from "@/components";', '<Clock />'),
    ...pages('local'),
    'app/ns/layout.tsx': layout('import * as UI from "@/components";', '<UI.Search />'),
    ...pages('ns'),
    // an app hook through a barrel
    'lib/draft.ts': 'import { useState } from "react";\nexport function useDraft() {\n  return useState("");\n}\n',
    'lib/index.ts': 'export * from "./draft";\n',
    'components/note.tsx': '"use client";\nimport { useDraft } from "@/lib";\nexport function Note() {\n  const [d] = useDraft();\n  return <p>{d}</p>;\n}\n',
    'app/hook/layout.tsx': layout('import { Note } from "@/components/note";', '<Note />'),
    ...pages('hook'),
  });
  const r = await checkApp(dir);
  assert.deepEqual(r.pushScreen.map((h) => `${h.file} ${h.suggest ? 'suggest' : 'kept'}`), [
    'app/dflt/layout.tsx kept',
    'app/hook/layout.tsx kept',
    'app/inherit/layout.tsx kept',
    'app/local/layout.tsx kept',
    'app/named/layout.tsx kept',
    'app/ns/layout.tsx kept',
  ], 'the sticky bar through `export *` is no suggestion; the rest hold state');
  const by = (f: string) => r.pushScreen.find((h) => h.file === f)!.reason;
  assert.match(by('app/inherit/layout.tsx'), /useState \(components\/search-box\.tsx:3\)/);
  assert.match(by('app/named/layout.tsx'), /useState \(components\/search\.tsx:4\)/);
  assert.match(by('app/dflt/layout.tsx'), /useRef \(components\/timer\.tsx:4\)/);
  assert.match(by('app/local/layout.tsx'), /useReducer \(components\/clock\.tsx:4\)/);
  assert.match(by('app/hook/layout.tsx'), /useState in useDraft \(lib\/draft\.ts:3\)/);
});

test('check-misses-runtime-islands: each UI kit entry the islands build makes a web island is its own finding, named by the entry the file imports', async () => {
  // the shadcn ui-sdk gallery app's shape (@ui-sdk/react beta.24):
  // components/ui/*.tsx import one entry each as `* as XPrimitive`; the entries reach @ui-sdk/core's modules, which
  // need a DOM as the real ones do (popup.js `target.ownerDocument.getSelection()`, the OTP input's elementsFromPoint);
  // dialog has a shim; resizable-handles.js reaches the document only through `el.ownerDocument` (listen(doc)).
  // Check used to name one finding "@ui-sdk/react" at calendar.tsx, carousel / combobox / command / input-otp only as
  // its other places.
  const entry = (name: string, core: string, exports: string[]) => [`node_modules/@ui-sdk/react/dist/${name}.js`,
    `import { createElement } from "react";\n${core ? `import { ${core} } from "@ui-sdk/core/${core}";\n` : ''}${exports.map((e) => `export function ${e}(props) {\n  return createElement("div", { ref: (el) => { if (el) ${core ? `${core}(el)` : 'void el'}; } }, props.children);\n}\n`).join('')}`];
  const ui = (file: string, ns: string, spec: string, parts: string[], extra = '') => [`components/ui/${file}.tsx`,
    `"use client"\n\nimport * as React from "react"\nimport * as ${ns} from "${spec}"\n${extra}\n${parts.map((p) => `function ${p}(props: React.ComponentProps<typeof ${ns}.${p}>) {\n  return <${ns}.${p} {...props} />\n}\n`).join('\n')}\nexport { ${parts.join(', ')} }\n`];
  const dir = app(Object.fromEntries([
    ['node_modules/@ui-sdk/react/package.json', JSON.stringify({ name: '@ui-sdk/react', version: '0.1.0-beta.24', type: 'module', sideEffects: false,
      exports: Object.fromEntries(['calendar', 'carousel', 'combobox', 'command', 'otp-input', 'resizable', 'dialog', 'kbd'].map((n) => [`./${n}`, `./dist/${n}.js`])) })],
    ['node_modules/@ui-sdk/core/package.json', JSON.stringify({ name: '@ui-sdk/core', version: '0.1.0-beta.24', type: 'module', sideEffects: false,
      exports: Object.fromEntries(['focusRecovery', 'restoreSelection', 'listboxSearch', 'otpCaret', 'listen'].map((n) => [`./${n}`, `./${n}.js`])) })],
    ['node_modules/@ui-sdk/core/focusRecovery.js', 'export function focusRecovery(el) { if (!el.contains(document.activeElement)) document.body.focus(); }\n'],
    ['node_modules/@ui-sdk/core/restoreSelection.js', 'export function restoreSelection(target) { const selection = target.ownerDocument.getSelection(); return selection && selection.rangeCount; }\n'],
    ['node_modules/@ui-sdk/core/listboxSearch.js', 'export function listboxSearch(el) { const probe = document.createElement("span"); el.append(probe); }\n'],
    ['node_modules/@ui-sdk/core/otpCaret.js', 'export function otpCaret(el) { const [top] = document.elementsFromPoint(1, 1); if (top === el) document.execCommand("insertText", false, ""); }\n'],
    // resizable-handles.js: the document through the handle's ownerDocument, passed to a function
    ['node_modules/@ui-sdk/core/listen.js', 'function listenOn(doc) {\n  doc.addEventListener("pointermove", () => {});\n  doc.documentElement.addEventListener("pointerleave", () => {});\n}\nexport function listen(el) { listenOn(el.ownerDocument); }\n'],
    entry('calendar', 'focusRecovery', ['Calendar', 'CalendarGrid']),
    entry('carousel', 'restoreSelection', ['Carousel', 'CarouselContent', 'CarouselItem']),
    entry('combobox', 'listboxSearch', ['Combobox', 'ComboboxInput']),
    entry('command', 'listboxSearch', ['Command', 'CommandInput']),
    entry('otp-input', 'otpCaret', ['OTPInput', 'OTPInputGroup']),
    entry('resizable', 'listen', ['Resizable', 'ResizablePanel', 'ResizableHandle']),
    entry('kbd', '', ['Kbd']),
    ['node_modules/@ui-sdk/react/dist/dialog.js', 'export const Dialog = () => null;\n'],
    ui('calendar', 'CalendarPrimitive', '@ui-sdk/react/calendar', ['Calendar', 'CalendarGrid']),
    // (and a DOM-free entry beside it, not in the gallery's file: the finding names the entry reaching the DOM)
    ui('carousel', 'CarouselPrimitive', '@ui-sdk/react/carousel', ['Carousel', 'CarouselContent', 'CarouselItem'], 'import { Kbd } from "@ui-sdk/react/kbd"\nexport { Kbd }\n'),
    ui('combobox', 'ComboboxPrimitive', '@ui-sdk/react/combobox', ['Combobox', 'ComboboxInput']),
    ui('command', 'CommandPrimitive', '@ui-sdk/react/command', ['Command', 'CommandInput']),
    ui('input-otp', 'OTPInputPrimitive', '@ui-sdk/react/otp-input', ['OTPInput', 'OTPInputGroup']),
    ui('resizable', 'ResizablePrimitive', '@ui-sdk/react/resizable', ['Resizable', 'ResizablePanel', 'ResizableHandle']),
    ui('dialog', 'DialogPrimitive', '@ui-sdk/react/dialog', ['Dialog', 'DialogTrigger', 'DialogContent', 'DialogTitle']),
    ['app/page.tsx', [
      'import { Calendar } from "@/components/ui/calendar";', 'import { Carousel, Kbd } from "@/components/ui/carousel";',
      'import { Combobox } from "@/components/ui/combobox";', 'import { Command } from "@/components/ui/command";',
      'import { OTPInput } from "@/components/ui/input-otp";', 'import { Resizable } from "@/components/ui/resizable";',
      'import { Dialog } from "@/components/ui/dialog";',
      'export default function Page() {',
      '  return <main><Calendar /><Carousel /><Kbd /><Combobox /><Command /><OTPInput /><Resizable /><Dialog /></main>;',
      '}', ''].join('\n')],
    ['tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } })],
  ]));
  const r = await checkApp(dir);
  const found = r.findings.filter((f) => f.area === 'library' || f.area === 'dom').map((f) => `${f.file}:${f.line} ${f.what.replace(/ \(uses .*/, '')}`).sort();
  const islands = ['calendar', 'carousel', 'combobox', 'command', 'input-otp'].map((n) => `components/ui/${n}.tsx`);
  const entries = ['calendar', 'carousel', 'combobox', 'command', 'otp-input'];
  // what the islands build decides (no .next here: check reads the app as a dev session's first build, so does this)
  const built = await buildIslands({ projectDir: dir, outFile: path.join(dir, '.next-native', 'islands.js'), mode: 'dev', platform: 'ios' });
  assert.ok(built.ok, built.error);
  const web = built.web.filter((m) => m.reason === 'auto').map((m) => posixRel(dir, m.file)).sort();
  // (resizable: whatever the build decides, check says the same; on this MAIN the ownerDocument use is not seen: native)
  assert.deepEqual(web.filter((f) => !f.endsWith('resizable.tsx')), islands, web.join('\n'));
  assert.deepEqual(found, [...islands.map((f, i) => `${f}:4 @ui-sdk/react/${entries[i]}`), ...web.includes('components/ui/resizable.tsx') ? ['components/ui/resizable.tsx:4 @ui-sdk/react/resizable'] : []].sort(), found.join('\n'));
  const carousel = r.findings.find((f) => f.file === 'components/ui/carousel.tsx')!;
  assert.match(carousel.what, /uses document\.getSelection\)$/);
  assert.match(carousel.consequence, /^its exports Carousel, CarouselContent, CarouselItem render in a web island/);
  assert.equal(carousel.more, undefined);
  assert.match(r.findings.find((f) => f.file === 'components/ui/input-otp.tsx')!.what, /document\.elementsFromPoint, document\.execCommand/);
});

test('unknown-event-prop-warning: a React event native never fires on a built-in element is a finding at its line; a component\'s prop, motion.div\'s drag and the events native fires are quiet', async () => {
  const dir = app({
    'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'app/page.tsx': 'import Board from "./board";\nexport default function Page() {\n  return <main><Board /></main>;\n}\n',
    'app/board.tsx': [
      '"use client";',
      'import { motion } from "motion/react";',
      'function Card(p: { onDragStart?: () => void }) { return <p>{String(!!p.onDragStart)}</p>; }',
      'export default function Board() {',
      '  const go = () => {};',
      '  return <section onClick={go} onPointerDown={go} onAnimationEnd={go} onTransitionEndCapture={go}>',
      '    <div draggable onDragStart={go} onDrop={go}>a</div>',
      '    <textarea onPaste={go} onKeyDown={go} />',
      '    <li onDragStart={go}>b</li>',
      '    <Card onDragStart={go} />',
      '    <motion.div drag onDragStart={go} />',
      '  </section>;',
      '}',
      '',
    ].join('\n'),
  });
  const found = (await checkApp(dir)).findings.filter((f) => /a React event native never fires/.test(f.what));
  assert.deepEqual(found.map((f) => [f.file, f.line, f.what, f.status, f.more?.map((m) => m.line)]), [
    ['app/board.tsx', 7, '`onDragStart` (a React event native never fires)', 'unsupported', [9]],
    ['app/board.tsx', 7, '`onDrop` (a React event native never fires)', 'unsupported', undefined],
    ['app/board.tsx', 8, '`onPaste` (a React event native never fires)', 'unsupported', undefined],
  ]);
  assert.match(found[0].consequence, /^its handler never runs natively: HTML drag and drop does not exist natively/);
  assert.match(found[0].compat!, /React event props native never fires/);
});

test('the compat module loads from a script on standard input (argv[1] is "-", not a file)', () => {
  const url = new URL('../../compiler/compat.ts', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-'],
    { input: `import { compatMarkdown } from ${JSON.stringify(url)}; process.stdout.write(typeof compatMarkdown);`, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'function');
});
