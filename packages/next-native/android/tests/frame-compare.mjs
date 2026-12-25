#!/usr/bin/env node
// Compares the native box frames (nn-tree.json from `am start --ez NNDumpTree true`: debuggable builds, NN_DEBUGGABLE=1 for release, pulled from the app's external
// files dir) with the web reference's element boxes (web-reference.mjs <out>-<scheme>.json)
// §5 A.3's optional automated check: each native element box is matched to the next web element with the same tag
// and classes in document order. Two verdicts per box, at a tolerance in CSS px:
//   * absolute: its frame in document coordinates;
//   * local: its size and its offset inside its parent box (also matched), which is what "misplaced" means once an
//     earlier difference (an island without JS, a sub-pixel line box) has shifted everything after it.
// Web boxes the matching skips over (no native box with their tag and classes at that point) and the ones left after
// the last match are counted and listed as missing natively (the phase A skeptic: a box the native tree lacks is a
// difference too, e.g. an island that renders nothing without JS). Inline elements that native lays out inside a
// text run (a `code` chip, an `a` in a sentence) have no box of their own and are listed there as well.
//
//   node frame-compare.mjs <web.json> <nn-tree.json> [--tolerance 2] [--all]
import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : d; };
const tol = opt('--tolerance', 2);
const all = args.includes('--all');
const web = JSON.parse(fs.readFileSync(args[0], 'utf8'));
const native = JSON.parse(fs.readFileSync(args[1], 'utf8'));

const wboxes = web.boxes;
let wi = 0;
let matched = 0;
let offAbs = 0;
let offLocal = 0;
const unmatched = [];
const missing = []; // web boxes without a native counterpart (zero-area ones, e.g. scripts, are not counted)
const visible = (w) => w.w > 0 && w.h > 0;
const rows = [];
const stack = []; // native ancestors: {depth, n, w}
const fmt = (a) => a.map((v) => v.toFixed(1)).join(',');
for (const n of native.boxes) {
  if (n.tag === 'html' || n.tag === '#anon' || n.fixed) continue;
  while (stack.length && stack[stack.length - 1].depth >= n.depth) stack.pop();
  const parent = stack[stack.length - 1];
  let j = wi;
  while (j < wboxes.length && !(wboxes[j].tag === n.tag && wboxes[j].cls === n.cls)) j++;
  if (j >= wboxes.length) { unmatched.push(`  unmatched native <${n.tag} class="${n.cls.slice(0, 50)}">`); stack.push({ depth: n.depth, n, w: null }); continue; }
  for (let k = wi; k < j; k++) if (visible(wboxes[k])) missing.push(wboxes[k]);
  const w = wboxes[j];
  wi = j + 1;
  matched++;
  stack.push({ depth: n.depth, n, w });
  const d = [n.x - w.x, n.y - w.y, n.w - w.w, n.h - w.h];
  const abs = d.some((v) => Math.abs(v) > tol);
  let local = null;
  if (parent?.w) {
    const l = [(n.x - parent.n.x) - (w.x - parent.w.x), (n.y - parent.n.y) - (w.y - parent.w.y), d[2], d[3]];
    if (l.some((v) => Math.abs(v) > tol)) local = l;
  } else if (abs) local = d;
  if (abs) offAbs++;
  if (local) offLocal++;
  if (local || (all && abs)) {
    rows.push(`  <${n.tag} class="${n.cls.slice(0, 48)}"> web ${fmt([w.x, w.y, w.w, w.h])} native ${fmt([n.x, n.y, n.w, n.h])}  Δ ${fmt(d)}${local ? `  local Δ ${fmt(local)}` : ''}  ${(n.text || w.text || '').slice(0, 30)}`);
  }
}
for (let k = wi; k < wboxes.length; k++) if (visible(wboxes[k])) missing.push(wboxes[k]);
// The fixed layer (`position: fixed` boxes, dumped in viewport coordinates): matched to the remaining web boxes by tag
// and classes, so they are not counted as missing; x and size are compared, y is only reported (the native viewport
// excludes the system bars, the web reference's 952 px does not, so a bottom-anchored bar sits higher natively).
const fixedRows = [];
let fixedMatched = 0, fixedOff = 0;
for (const n of native.boxes) {
  if (!n.fixed || n.tag === '#anon') continue;
  const k = missing.findIndex((w) => w.tag === n.tag && w.cls === n.cls);
  if (k < 0) { unmatched.push(`  unmatched native (fixed) <${n.tag} class="${n.cls.slice(0, 50)}">`); continue; }
  const w = missing.splice(k, 1)[0];
  fixedMatched++;
  const d = [n.x - w.x, n.y - w.y, n.w - w.w, n.h - w.h];
  const off = [d[0], d[2], d[3]].some((v) => Math.abs(v) > tol);
  if (off) fixedOff++;
  if (off || all) fixedRows.push(`  fixed <${n.tag} class="${n.cls.slice(0, 48)}"> web ${fmt([w.x, w.y, w.w, w.h])} native ${fmt([n.x, n.y, n.w, n.h])}  Δ ${fmt(d)}  ${(n.text || w.text || '').slice(0, 30)}`);
}
console.log(`content height: web ${web.contentHeight} px, native ${native.contentHeight.toFixed(1)} px`);
console.log(`${matched} native boxes matched; ${offAbs} differ by more than ±${tol} px in document coordinates, ${offLocal} in size or in their offset inside their parent; ${missing.length} web boxes have no native box`);
if (fixedMatched) console.log(`fixed layer: ${fixedMatched} native boxes matched (viewport coordinates); ${fixedOff} differ by more than ±${tol} px in x or size (y not compared: the viewports differ in height)`);
for (const r of [...rows, ...fixedRows, ...unmatched]) console.log(r);
for (const w of missing.slice(0, all ? missing.length : 40)) console.log(`  missing natively <${w.tag} class="${(w.cls || '').slice(0, 48)}"> web ${fmt([w.x, w.y, w.w, w.h])}  ${(w.text || '').slice(0, 30)}`);
if (!all && missing.length > 40) console.log(`  … ${missing.length - 40} more (--all)`);
