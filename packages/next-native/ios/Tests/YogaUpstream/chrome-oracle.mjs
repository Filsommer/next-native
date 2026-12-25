#!/usr/bin/env node
// Re-checks the generated tests' expectations against today's Chrome: lays out every gentest fixture
// (gentest/fixtures/*.html, the LTR copy) in headless Chrome with gentest's stylesheet (test-template.html) and compares
// each box's rounded left / top / width / height (gentest's calculateTree) with the LTR assertions of the generated test.
//
//   node chrome-oracle.mjs [<yoga-3.2.1 dir>] [<out dir>]     (run.sh's download; take the Chrome lock first)
// CHROME: the browser (default /Applications/Google Chrome.app). Prints one line per test whose expectation differs from
// Chrome's layout, then a summary; writes <out>/chrome-oracle.json ({test: [[node, prop, expected, chrome], …]}) and
// <out>/chrome-layout.json (every fixture's boxes: {test: {root: {left, top, width, height}, root_child0: …}}).
// The fixtures are read as text; nothing of the download is run (the page's script is this file's).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const yoga = path.resolve(process.argv[2] ?? path.join(os.homedir(), '.cache/next-native/yoga-upstream-tests/src/yoga-3.2.1'));
const out = path.resolve(process.argv[3] ?? path.join(process.env.TMPDIR ?? '/tmp', 'nn-yoga-tests/chrome'));
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(yoga, 'gentest/fonts/Ahem.ttf'), path.join(out, 'Ahem.ttf'));

// gentest/test-template.html's stylesheet (Yoga's defaults as CSS)
const css = `@font-face { font-family: 'Ahem'; src: url('./Ahem.ttf') format('truetype'); }
body { padding: 0; margin: 0; font: 10px/1 Ahem; font-weight: 100; }
div, span { box-sizing: border-box; position: relative; border: 0 solid black; margin: 0; padding: 0; display: flex;
  flex-direction: column; align-items: stretch; align-content: flex-start; justify-content: flex-start; flex-shrink: 0; }
body > * { position: absolute; }
#ltr-container > * { position: absolute; direction: ltr; }`;
// gentest.js's calculateTree / getRoundedSize, keyed by gentest's node names (root, root_child0, …)
const probe = `document.fonts.ready.then(() => {
  const res = {};
  const walk = (el, name, pl, pt, into) => {
    const r = el.getBoundingClientRect();
    into[name] = { left: Math.round(r.left - pl), top: Math.round(r.top - pt),
      width: Math.round(r.right) - Math.round(r.left), height: Math.round(r.bottom) - Math.round(r.top) };
    [...el.children].forEach((c, i) => walk(c, name + '_child' + i, r.left, r.top, into));
  };
  const box = document.getElementById('ltr-container');
  const b = box.getBoundingClientRect();
  for (const t of box.children) {
    if (!t.id) continue;
    res[t.id] = {}; walk(t, 'root', b.left, b.top, res[t.id]);
    // next-native's own fixtures (android/tests/yoga-fixtures/fixtures; not the YGMeasureTest boxes above): the root's
    // scroll extent too
    if (t.id.startsWith('nn_') && !t.id.startsWith('nn_measure_')) res[t.id].root_scroll = { left: 0, top: 0, width: t.scrollWidth, height: t.scrollHeight };
  }
  const pre = document.createElement('pre'); pre.id = 'nn-out'; pre.textContent = JSON.stringify(res);
  document.body.appendChild(pre);
});`;

const fixtures = fs.readdirSync(path.join(yoga, 'gentest/fixtures')).filter((f) => f.endsWith('.html')).sort();
// + the hand-written YGMeasureTest cases that fail on the vendored Yoga, as boxes: _simulate_wrapping_text (68 x 16 at
// max-content, 50 x 32 when narrower) = two 34 x 16 inline blocks; a 50 px row, the item `flex-shrink: 0` (Yoga's default)
const wrap = '<div style="display: block"><i style="display: inline-block; width: 34px; height: 16px"></i><i style="display: inline-block; width: 34px; height: 16px"></i></div>';
const extra = {
  nn_measure_flex_direction_row_no_padding: `<div id="nn_measure_flex_direction_row_no_padding" style="flex-direction: row; margin-top: 20px; width: 50px; height: 50px">${wrap}<div style="width: 5px; height: 5px"></div></div>`,
  nn_measure_flex_direction_row_and_padding: `<div id="nn_measure_flex_direction_row_and_padding" style="flex-direction: row; margin-top: 20px; padding: 25px; width: 50px; height: 50px">${wrap}<div style="width: 5px; height: 5px"></div></div>`,
  nn_measure_flex_direction_row_no_padding_align_items_flexstart: `<div id="nn_measure_flex_direction_row_no_padding_align_items_flexstart" style="flex-direction: row; margin-top: 20px; width: 50px; height: 50px; align-items: flex-start">${wrap}<div style="width: 5px; height: 5px"></div></div>`,
};
const markup = fixtures.map((f) => fs.readFileSync(path.join(yoga, 'gentest/fixtures', f), 'utf8')).join('\n') + Object.values(extra).join('\n');
const page = path.join(out, 'oracle.html');
fs.writeFileSync(page, `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${css}</style></head><body>
<div id="ltr-container">${markup}</div><script>${probe}</script></body></html>`);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-yoga-chrome-'));
let dom;
try {
  dom = execFileSync(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--allow-file-access-from-files', '--window-size=1200,900',
    '--virtual-time-budget=10000', '--dump-dom', `file://${page}`],
  { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 180000, stdio: ['ignore', 'pipe', 'ignore'] });
} catch (e) {
  dom = e.stdout ?? ''; // Chrome 157 headless can exit 2 after dumping the DOM
  if (!dom.includes('nn-out')) throw e;
} finally {
  fs.rmSync(profile, { recursive: true, force: true });
}
const m = dom.match(/<pre id="nn-out">([\s\S]*?)<\/pre>/);
if (!m) throw new Error('chrome-oracle: no output in the dumped DOM');
const layout = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
const version = execFileSync(chrome, ['--version'], { encoding: 'utf8' }).trim();

// the generated tests' LTR assertions (before the first YGDirectionRTL layout)
const prop = { Left: 'left', Top: 'top', Width: 'width', Height: 'height' };
const report = {};
let tests = 0, asserts = 0, unmatched = [];
for (const f of fs.readdirSync(path.join(yoga, 'tests/generated')).filter((x) => x.endsWith('.cpp')).sort()) {
  const src = fs.readFileSync(path.join(yoga, 'tests/generated', f), 'utf8');
  for (const block of src.split(/\nTEST\(YogaTest, /).slice(1)) {
    const name = block.slice(0, block.indexOf(')'));
    const ltr = block.split('YGDirectionRTL')[0];
    const chromeTree = layout[name];
    if (!chromeTree) { unmatched.push(name); continue; }
    tests++;
    const diffs = [];
    for (const a of ltr.matchAll(/ASSERT_FLOAT_EQ\((-?[\d.]+), YGNodeLayoutGet(Left|Top|Width|Height)\((\w+)\)\);/g)) {
      asserts++;
      const got = chromeTree[a[3]]?.[prop[a[2]]];
      if (got !== Number(a[1])) diffs.push([a[3], prop[a[2]], Number(a[1]), got ?? null]);
    }
    if (diffs.length) report[name] = { file: f, disabled: /GTEST_SKIP/.test(block.split('\n').slice(0, 3).join('\n')), diffs };
  }
}
fs.writeFileSync(path.join(out, 'chrome-oracle.json'), JSON.stringify({ chrome: version, report }, null, 1));
fs.writeFileSync(path.join(out, 'chrome-layout.json'), JSON.stringify({ chrome: version, layout }));
for (const [name, r] of Object.entries(report)) {
  console.log(`${name}${r.disabled ? ' (disabled)' : ''}: ${r.diffs.slice(0, 4).map(([n, p, e, g]) => `${n}.${p} test ${e} chrome ${g}`).join('; ')}${r.diffs.length > 4 ? ` (+${r.diffs.length - 4})` : ''}`);
}
for (const id of Object.keys(extra)) console.log(`${id}: ${JSON.stringify(layout[id])}`);
console.log(`chrome-oracle: ${version}: ${tests} generated tests, ${asserts} LTR assertions; ${Object.keys(report).length} tests differ from Chrome${unmatched.length ? `; no fixture for ${unmatched.join(', ')}` : ''}`);
