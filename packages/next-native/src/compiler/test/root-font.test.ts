// Runtime rem (css-decisions-build item 2): the converter folds rem to px when <html>'s font size is a constant nothing
// changes, and keeps `Nrem` for the runtimes otherwise (styles/index.ts rootFontSize, values.ts dim, templates.ts); the
// source scan that adds scripts and the text-scale opt-in (root-font.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { convertStyles, type StyleTable } from '../index.ts';
import { htmlClasses, scanRootFont } from '../root-font.ts';

const convert = (css: string, o: Parameters<typeof convertStyles>[1] = {}) => convertStyles([{ href: 'a.css', css }], o).table;
const props = (t: StyleTable, cls: string) => Object.assign({}, ...(t.classes[cls] ?? []).map((e) => e[2]));
const html = (t: StyleTable) => Object.assign({}, ...[...(t.tags.html ?? []), ...(t.tags[':root'] ?? [])].filter((e) => e[0] > 200).map((e) => e[2]));

test('a constant root font size folds rem to px (no runtime cost)', () => {
  for (const [root, px] of [['', 16], ['html{font-size:20px}', 20], ['html{font-size:62.5%}', 10], ['html{font-size:1.25rem}', 20],
    ['html{font-size:1.25em}', 20], ['html{font-size:large}', 18], [':root{--b:18px} html{font-size:var(--b)}', 18],
    [':root{--b:1.25rem} html{font-size:var(--b)}', 20], ['html{font:15px/1.5 sans-serif}', 15], ['html{font-size:calc(1rem + 2px)}', 18],
    ['html{font-size:16px} html{font-size:20px}', 20]] as const) {
    const t = convert(`${root} .a{width:10rem;padding:calc(1rem + 2px)}`);
    assert.equal(t.rem, px, root);
    assert.equal(t.remRuntime, undefined, root);
    assert.deepEqual(props(t, 'a'), { width: 10 * px, padding: px + 2 }, root);
  }
  // <html>'s own rem is of the initial size (16 px), not of itself
  assert.equal(html(convert('html{font-size:1.25rem}')).fontSize, 20);
  assert.equal(html(convert(':root{--b:1.25rem} html{font-size:var(--b)}')).fontSize, 20);
});

test('a root font size that can change keeps rem for the runtimes', () => {
  for (const root of ['html{font-size:100vw}', ':root{font-size:clamp(14px, 1vw + 12px, 18px)}', '@media (min-width:768px){html{font-size:18px}}',
    'html.large{font-size:20px}', ':root[data-size=lg]{font-size:20px}', 'html{font-size:var(--b)} .theme{--b:20px}',
    'html:hover{font-size:20px}', 'html{font-size:16px} @container (min-width:20rem){html{font-size:18px}}', 'html{font-size:5cqw}']) {
    const t = convert(`${root} .a{width:10rem}`);
    assert.equal(t.remRuntime, true, root);
    assert.equal(props(t, 'a').width, '10rem', root);
  }
  // a script or the text-scale opt-in, whatever the sheets say
  assert.equal(convert('.a{width:10rem}', { rootFontScript: true }).remRuntime, true);
  const ts = convert('.a{width:10rem}', { textScale: true });
  assert.deepEqual([ts.remRuntime, ts.textScale, props(ts, 'a').width], [true, true, '10rem']);
  // the start value: the unconditional size
  assert.equal(convert('html{font-size:18px} @media (min-width:768px){html{font-size:20px}}').rem, 18);
});

test('runtime rem: every form keeps its rem (calc, clamp, templates, keyframes, Tailwind 4 spacing, grid tracks)', () => {
  const t = convert(`html{font-size:clamp(14px,1vw + 12px,18px)} :root{--spacing:0.25rem}
    .a{width:10rem;padding:calc(var(--spacing) * 4);height:calc(1rem + 2vw);margin-left:calc(100% - 2rem);gap:clamp(1rem,2vw,3rem);
      font-size:1.125rem;line-height:1.75rem;border-radius:.5rem;box-shadow:0 0 1rem red;translate:1rem 2rem;
      grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));background-position:1rem 2rem;min-height:max(1rem,10px)}
    @keyframes k{from{width:1rem}to{width:2rem}} .b{animation:k 1s}`);
  const a = props(t, 'a');
  assert.equal(a.width, '10rem');
  assert.equal(a.padding, '1rem');
  assert.equal(a.height, 'calc(1rem + 2vw)');
  assert.equal(a.marginLeft, 'calc(100% + -2rem)');
  assert.equal(a.gap, 'max(1rem, min(2vw, 3rem))');
  assert.deepEqual([a.fontSize, a.lineHeight, a.borderRadius, a.minHeight], ['1.125rem', '1.75rem', '0.5rem', 'max(1rem, 10px)']);
  assert.deepEqual(a.boxShadow, { $css: '0px 0px 1rem 0px #ff0000' });
  assert.deepEqual(a.translate, { $css: '1rem 2rem' });
  assert.deepEqual(a.gridTemplateColumns, [{ repeat: 'auto-fill', tracks: [{ min: '16rem', max: '1fr' }] }]);
  assert.deepEqual(a.backgroundPosition, [[0, '1rem', 0, '2rem']]);
  assert.deepEqual(t.keyframes.k, [[0, { width: '1rem' }], [1, { width: '2rem' }]]);
  // <html>'s own font size keeps its runtime form (the clamp() is the runtime's)
  assert.equal(html(t).fontSize, 'max(14px, min(calc(12px + 1vw), 18px))');
  // rem in <html>'s own font size is of the initial size: em there
  assert.equal(html(convert('html{font-size:clamp(1rem, 2vw, 1.25rem)}')).fontSize, 'max(1em, min(2vw, 1.25em))');
});

test('a font-size class the root layout puts on <html> (from the payloads) makes rem a runtime one', () => {
  const css = '.text-\\[15px\\]{font-size:15px} .other{font-size:20px} .a{width:10rem}';
  assert.equal(convert(css).remRuntime, undefined);
  assert.equal(convert(css, { rootClasses: ['dark', 'other-thing'] }).remRuntime, undefined);
  const t = convert(css, { rootClasses: ['__variable_x', 'text-[15px]'] });
  assert.deepEqual([t.remRuntime, props(t, 'a').width], [true, '10rem']);
  assert.deepEqual(htmlClasses('0:["$","html",null,{"lang":"en","className":"__variable_x text-[15px]","children":["$","body",null,{"className":"b"}]}]'), ['__variable_x', 'text-[15px]']);
  assert.deepEqual(htmlClasses('0:["$","html",null,{"lang":"en","children":["$","body",null,{"className":"b"}]}]'), []);
});

test('media queries take rem and em at the initial 16 px, whatever <html> says', () => {
  for (const root of ['html{font-size:20px}', 'html{font-size:100vw}']) {
    const t = convert(`${root} @media (min-width:40rem){.c{color:red}} @media (min-width:30em){.d{color:red}}`);
    assert.equal(t.classes.c[0][1], 'w>=640', root);
    assert.equal(t.classes.d[0][1], 'w>=480', root);
  }
});

const found = (dir: string) => { const { script, textScale, vars } = scanRootFont(dir); return { script, textScale, vars }; };

test('the source scan: a script writing <html>\'s font size, the text-scale opt-in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-root-font-'));
  try {
    fs.mkdirSync(path.join(dir, 'app'));
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app', 'layout.tsx'), 'export default function L({ children }) { return <html><head></head><body>{children}</body></html>; }');
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'document.documentElement.style.fontSize = "20px"; // <meta name="text-scale" content="scale">');
    assert.deepEqual(found(dir), { script: null, textScale: null, vars: null });
    fs.writeFileSync(path.join(dir, 'app', 'size.tsx'), '"use client"; export function S() { useEffect(() => { document.documentElement.style.fontSize = `${n}px`; }); }');
    fs.writeFileSync(path.join(dir, 'app', 'layout.tsx'), '<html><head><meta name="text-scale" content="scale" /></head></html>');
    assert.deepEqual(found(dir), { script: path.join('app', 'size.tsx'), textScale: path.join('app', 'layout.tsx'), vars: null });
    // other forms: setProperty, Next's metadata.other; reads and comparisons are not writes
    fs.writeFileSync(path.join(dir, 'app', 'size.tsx'), 'const big = document.documentElement.style.fontSize === "20px";');
    fs.writeFileSync(path.join(dir, 'app', 'layout.tsx'), 'export const metadata = { other: { "text-scale": "scale" } };');
    assert.deepEqual(found(dir), { script: null, textScale: path.join('app', 'layout.tsx'), vars: null });
    fs.writeFileSync(path.join(dir, 'app', 'size.tsx'), 'document.documentElement.style.setProperty("font-size", v);');
    assert.equal(scanRootFont(dir).script, path.join('app', 'size.tsx'));
    fs.writeFileSync(path.join(dir, 'app', 'size.tsx'), 'const root = document.documentElement; root.style.fontSize = v;');
    assert.equal(scanRootFont(dir).script, path.join('app', 'size.tsx'));
    fs.writeFileSync(path.join(dir, 'app', 'size.tsx'), 'el.style.fontSize = v;'); // no documentElement in the file
    assert.equal(scanRootFont(dir).script, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a custom property a script sets on <html>: a root font size that reads a var() is a runtime one (skeptic RscriptVar)', () => {
  // `:root{--base:16px} html{font-size:var(--base)}` + `documentElement.style.setProperty('--base', '20px')`: Chrome's
  // .w10 is 200 px; a folded table kept every rem at 16 (fix round)
  for (const root of [':root{--base:16px} html{font-size:var(--base)}', 'html{font-size:var(--fs, 16px)}']) {
    assert.equal(convert(`${root} .a{width:10rem}`).remRuntime, undefined, root); // no such script: folded
    const t = convert(`${root} .a{width:10rem}`, { rootVarScript: true });
    assert.deepEqual([t.remRuntime, t.rem, props(t, 'a').width], [true, 16, '10rem'], root);
  }
  // a root size that reads no var(): a script setting vars changes nothing
  const px = convert(':root{--base:20px} html{font-size:20px} .a{width:10rem}', { rootVarScript: true });
  assert.deepEqual([px.remRuntime, props(px, 'a').width], [undefined, 200]);
  // the scan: setProperty('--x') / a computed name / style['--x'] / cssText with a custom property, in a file naming
  // documentElement; another property's setProperty is not one
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-root-var-'));
  try {
    fs.mkdirSync(path.join(dir, 'app'));
    const f = path.join(dir, 'app', 'theme.tsx'), rel = path.join('app', 'theme.tsx');
    for (const [src, hit] of [
      ["document.documentElement.style.setProperty('--base', '20px')", true],
      ['const r = document.documentElement; for (const [k, v] of e) r.style.setProperty(`--${k}`, v)', true],
      ['const r = document.documentElement; r.style.setProperty(name, v)', true],
      ["document.documentElement.style['--base'] = '20px'", true],
      ["document.documentElement.style.cssText = '--base: 20px'", true],
      ["document.documentElement.style.setProperty('color', 'red')", false],
      ["el.style.setProperty('--base', '20px')", false],
    ] as const) {
      fs.writeFileSync(f, src);
      assert.equal(scanRootFont(dir).vars, hit ? rel : null, src);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the source scan: the custom properties the source reads in a var() (edge-sileo-native)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-source-vars-'));
  try {
    fs.mkdirSync(path.join(dir, 'app'));
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app', 'toast.tsx'), 'toast({ fill: "var(--toast-fill)" }); <svg fill="var( --icon , red)" style={{ color: `var(--c-${n})` }} />');
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'i.js'), 'el.setAttribute("fill", "var(--lib-only)")');
    assert.deepEqual([...scanRootFont(dir).sourceVars].sort(), ['--c-', '--icon', '--toast-fill']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a rule\'s custom property only the markup reads (an SVG fill="var(--x)"): kept with sourceVars (edge-sileo-native)', () => {
  // Edge's `[data-sileo-viewport]{--edge-toast-fill:…}` is read only by sileo's `<path fill="var(--edge-toast-fill)">`:
  // with no CSS reader the converter dropped it, and the toast drew sileo's fallback fill
  const css = '[data-abc]{--x:red} .card{--y:blue} .used{color:var(--z)} [data-z]{--z:green}';
  const vars = (t: StyleTable): string[] => JSON.stringify(t).match(/"--[xyz]"/g)?.sort() ?? [];
  assert.deepEqual(vars(convert(css)).includes('"--x"'), false);
  const kept = vars(convert(css, { sourceVars: ['--x'] }));
  assert.ok(kept.includes('"--x"'), JSON.stringify(kept));
});
