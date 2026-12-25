// Run-time stylesheets (ui-sdk-native-gaps): the CSS of `<style>` elements scripts create and insert (web/document.js:
// UI SDK's bind-time rules, style-inject, react-toastify) as style-table entries, so natively they apply as in Chrome.
// A small CSS Syntax 3 block reader (rules, at-rules, declarations; not a full tokenizer) and a selector reader that
// writes lightningcss's selector AST, which the build converter's own analysis files (compiler/styles/selectors.ts: the
// same targets, structural matches and specificity, so a rule behaves as it would in a build sheet). Declarations stay
// text: the natives type them as an inline style's (NNInlineStyle, the converter's value rules). The cascade places
// each rule among the build's rules by the table's `cascade` runs (origin, layer, importance, specificity: converter
// index.ts cascadeRuns): before the build's rules of its run when its sheet comes first in the document (a `<style>`
// prepended to <head>), after them otherwise; among run-time rules by their own layer, importance, specificity and
// document order. Read: style rules, `@layer` (blocks and statements; a layer the build does not have is first or
// last of the layers, as its sheet is before or after the build's), `@media` (prefers-color-scheme, width / height
// ranges and min- / max-, orientation, prefers-reduced-motion, hover, any-hover, the media types all / screen; others
// drop the rule), `@supports` (CSS.supports), `@keyframes` (outside @media: by name, defined in the style table as an
// inline style's run-time keyframes). Left out with a dev warning: other at-rules (@font-face, @container…), @keyframes
// under a condition, nested rules and selectors the converter cannot file (its own skip reasons).
import { analyzeAlternatives, expandSelector, usesHover } from "../../compiler/styles/selectors.ts";
import { condKey } from "../../compiler/styles/cond-key.ts";
import { KNOWN_PROPS } from "../../compiler/styles/known-props.ts";

const warned = new Set();
function warn(what) {
  if (process.env.NODE_ENV === "production" || warned.has(what)) return;
  warned.add(what);
  console.warn(`next-native: a run-time <style> ${what}: left out natively (docs/COMPAT.md "run-time stylesheets")`);
}

// ---- blocks --------------------------------------------------------------------------------------------------------
/** `text` without comments (strings kept whole). */
function uncomment(text) {
  let out = "", i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "*") { const e = text.indexOf("*/", i + 2); i = e < 0 ? text.length : e + 2; out += " "; continue; }
    if (c === '"' || c === "'") { const e = stringEnd(text, i); out += text.slice(i, e); i = e; continue; }
    out += c; i++;
  }
  return out;
}
function stringEnd(text, i) {
  const q = text[i];
  for (let j = i + 1; j < text.length; j++) { if (text[j] === "\\") j++; else if (text[j] === q || text[j] === "\n") return j + 1; }
  return text.length;
}
/** The index after the bracket closing the one at `i` (`{`, `(` or `[`), strings and inner brackets skipped. */
function closeOf(text, i) {
  const stack = [];
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (c === '"' || c === "'") { j = stringEnd(text, j) - 1; continue; }
    if (c === "{" || c === "(" || c === "[") stack.push(c === "{" ? "}" : c === "(" ? ")" : "]");
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return j + 1; }
  }
  return text.length;
}
/** The top-level items of a rule list: `{ prelude, body }` (`body` null for a statement ending in `;`). */
function items(text) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") { i = stringEnd(text, i) - 1; continue; }
    if (c === "(" || c === "[") { i = closeOf(text, i) - 1; continue; }
    if (c === "{") { const end = closeOf(text, i); out.push({ prelude: text.slice(start, i).trim(), body: text.slice(i + 1, end - 1) }); i = end - 1; start = end; continue; }
    if (c === ";") { const p = text.slice(start, i).trim(); if (p) out.push({ prelude: p, body: null }); start = i + 1; continue; }
    if (c === "}") start = i + 1; // a stray close: dropped
  }
  return out;
}
/** `text` split at top-level `sep` characters (outside strings and brackets). */
function splitTop(text, sep) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") { i = stringEnd(text, i) - 1; continue; }
    if (c === "(" || c === "[" || c === "{") { i = closeOf(text, i) - 1; continue; }
    if (c === sep) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out;
}
// The native length reader also accepts identifiers (for properties with
// keywords). Discard invalid spacing literals before folding into a style
// object. Substitutions and math are resolved later, including invalid var().
function validSpacing(name, value) {
  if (!/^(?:padding|margin)(?:-(?:top|right|bottom|left|(?:inline|block)(?:-start|-end)?))?$/.test(name)) return true;
  if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(value) || value.includes("(")) return true;
  const parts = value.split(/\s+/);
  const limit = !name.includes("-") ? 4 : /-(inline|block)$/.test(name) ? 2 : 1;
  return parts.length <= limit && parts.every((part) => {
    if (name.startsWith("margin") && /^auto$/i.test(part)) return true;
    const m = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(%|px|cm|mm|q|in|pt|pc|r?(?:em|ex|cap|ch|ic|lh)|[sld]?v(?:h|w|i|b|min|max)|cq(?:h|w|i|b|min|max))?$/i.exec(part);
    return m && (m[2] || Number(m[1]) === 0) && (!name.startsWith("padding") || Number(m[1]) >= 0);
  });
}

/** A style rule's declarations as [property, value, important]; nested rules (CSS Nesting) are left out. */
function declarations(body) {
  const out = [];
  for (const part of splitTop(body, ";")) {
    if (part.includes("{")) { warn("nested rule"); continue; }
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim(), custom = name.startsWith("--");
    let value = part.slice(colon + 1).trim();
    const imp = /!\s*important\s*$/i.exec(value);
    if (imp) value = value.slice(0, imp.index).trim();
    if (!name || (!value && !custom)) continue;
    const prop = custom ? name : name.toLowerCase();
    if (validSpacing(prop, value)) out.push([prop, value, !!imp]);
  }
  return out;
}

// ---- selectors (lightningcss's AST: compiler/styles/selectors.ts reads it) -----------------------------------------
const IDENT = /^-?(?:[a-zA-Z_ -￿]|\\.)(?:[\w -￿-]|\\.)*/;
// (a code point that is 0, a surrogate or past U+10FFFF is U+FFFD: CSS Syntax §4.3.7)
const unescape = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, ch) => {
  if (!hex) return ch;
  const c = parseInt(hex, 16);
  return String.fromCodePoint(c === 0 || (c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff ? 0xfffd : c);
});
const PSEUDO_ELEMENT_LEGACY = new Set(["before", "after", "first-line", "first-letter"]);
const COMBINATOR = { ">": "child", "+": "next-sibling", "~": "later-sibling" };
const ATTR_OPS = { "=": "equal", "~=": "includes", "|=": "dash-match", "^=": "prefix", "*=": "substring", "$=": "suffix" };
/** A selector list as lightningcss's [[component…]…]; null when one complex selector does not parse (the rule is
 *  dropped, as a browser drops it). `relative`: :has()'s arguments (a leading combinator after `:scope`). */
export function selectorList(text, relative = false) {
  const out = [];
  for (const part of splitTop(text, ",")) {
    const sel = complex(part.trim(), relative);
    if (!sel) return null;
    out.push(sel);
  }
  return out;
}
function complex(text, relative) {
  const out = [];
  let i = 0, pendingSpace = false;
  if (!text) return null;
  if (relative && /^[>+~]/.test(text)) out.push({ type: "pseudo-class", kind: "scope" });
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { pendingSpace = true; i++; continue; }
    if (c === ">" || c === "+" || c === "~") {
      if (out.length && out[out.length - 1].type === "combinator") return null;
      out.push({ type: "combinator", value: COMBINATOR[c] }); pendingSpace = false; i++; continue;
    }
    if (pendingSpace && out.length && out[out.length - 1].type !== "combinator") out.push({ type: "combinator", value: "descendant" });
    pendingSpace = false;
    const r = simple(text, i);
    if (!r) return null;
    // Reserve leading scope for the implicit anchor inserted above, as in the build reader.
    if (relative && !out.length && r.components[0].kind === "scope") r.components[0].kind = "root";
    out.push(...r.components);
    i = r.end;
  }
  if (!out.length || out[out.length - 1].type === "combinator") return null;
  return out;
}
/** One simple selector at `i`: { components, end }. */
function simple(text, i) {
  const c = text[i];
  if (c === "*") return { components: [{ type: "universal" }], end: i + 1 };
  if (c === "&") return { components: [{ type: "nesting" }], end: i + 1 };
  if (c === "." || c === "#") {
    const m = IDENT.exec(text.slice(i + 1));
    if (!m) return null;
    return { components: [{ type: c === "." ? "class" : "id", name: unescape(m[0]) }], end: i + 1 + m[0].length };
  }
  if (c === "[") {
    const end = closeOf(text, i);
    const m = /^\s*(-?[\w-]+|\*\|[\w-]+)\s*(?:([~|^$*]?=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\]]+))\s*([iIsS])?\s*)?$/.exec(text.slice(i + 1, end - 1));
    if (!m) return null;
    const name = m[1].replace(/^\*\|/, "").toLowerCase();
    const flag = (m[6] || "").toLowerCase();
    const operation = m[2] ? { operator: ATTR_OPS[m[2]], value: unescape(m[3] ?? m[4] ?? m[5] ?? ""),
      caseSensitivity: flag === "i" ? "ascii-case-insensitive" : flag === "s" ? "explicit-case-sensitive" : "case-sensitive" } : null;
    return { components: [{ type: "attribute", namespace: null, name, operation }], end };
  }
  if (c === ":") {
    const element = text[i + 1] === ":";
    const at = i + (element ? 2 : 1);
    const m = /^-?[\w-]+/.exec(text.slice(at));
    if (!m) return null;
    const raw = m[0].toLowerCase();
    let end = at + m[0].length, arg = null;
    if (text[end] === "(") { const close = closeOf(text, end); arg = text.slice(end + 1, close - 1).trim(); end = close; }
    const vendor = /^-(webkit|moz|ms|o)-/.exec(raw);
    if (element || (arg === null && PSEUDO_ELEMENT_LEGACY.has(raw))) {
      const kind = vendor && raw.startsWith("-webkit-scrollbar") ? "webkit-scrollbar" : raw;
      return { components: [{ type: "pseudo-element", kind, vendorPrefix: [] }], end };
    }
    const pc = pseudoClass(vendor ? raw.slice(vendor[0].length) : raw, arg, vendor ? [vendor[1]] : []);
    return pc ? { components: [pc], end } : null;
  }
  const m = IDENT.exec(text.slice(i));
  if (!m) return null;
  return { components: [{ type: "type", name: unescape(m[0]).toLowerCase() }], end: i + m[0].length };
}
const LIST_PSEUDOS = new Set(["is", "where", "not", "matches", "any"]);
function pseudoClass(kind, arg, vendorPrefix) {
  const base = vendorPrefix.length ? { type: "pseudo-class", kind, vendorPrefix } : { type: "pseudo-class", kind };
  if (arg === null) return base;
  if (LIST_PSEUDOS.has(kind)) {
    // :is() / :where() are forgiving (an argument that does not parse is dropped); :not() is not
    const parts = splitTop(arg, ",").map((p) => complex(p.trim(), false));
    if (kind === "not" && parts.some((p) => !p)) return null;
    const selectors = parts.filter(Boolean);
    return selectors.length || kind !== "not" ? { type: "pseudo-class", kind: kind === "not" ? "not" : kind === "where" ? "where" : "is", selectors } : null;
  }
  if (kind === "has") { const selectors = selectorList(arg, true); return selectors && { type: "pseudo-class", kind, selectors }; }
  if (/^nth-(last-)?(child|of-type)$/.test(kind)) {
    const ofAt = /\s+of\s+/i.exec(arg);
    const ab = nth(ofAt ? arg.slice(0, ofAt.index) : arg);
    if (!ab) return null;
    const of = ofAt ? selectorList(arg.slice(ofAt.index + ofAt[0].length)) : null;
    if (ofAt && !of) return null;
    return { type: "pseudo-class", kind, a: ab[0], b: ab[1], ...(kind.endsWith("child") ? { of } : {}) };
  }
  if (kind === "lang") return { type: "pseudo-class", kind, languages: splitTop(arg, ",").map((s) => s.trim().replace(/^["']|["']$/g, "")) };
  if (kind === "dir") return { type: "pseudo-class", kind, direction: arg.toLowerCase() };
  return { type: "pseudo-class", kind: "custom", name: kind };
}
/** An+B (CSS Syntax 3 §6) as [a, b]; null when it is not one. */
function nth(text) {
  const t = text.replace(/\s+/g, "").toLowerCase();
  if (t === "odd") return [2, 1];
  if (t === "even") return [2, 0];
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(t);
  if (m) return [m[1] === "" || m[1] === "+" ? 1 : m[1] === "-" ? -1 : Number(m[1]), m[2] ? Number(m[2]) : 0];
  return /^[+-]?\d+$/.test(t) ? [0, Number(t)] : null;
}

// ---- @media / @supports --------------------------------------------------------------------------------------------
/** A media feature's length in CSS px (rem / em of the initial 16 px, as media queries take them). */
const lengthPx = (v) => {
  const m = /^(-?[\d.]+)(px|rem|em|pt)?$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "rem" || m[2] === "em" ? n * 16 : m[2] === "pt" ? (n * 4) / 3 : !m[2] && n !== 0 ? null : n;
};
/** A media query list's condition atoms (the converter's, conditions.ts): `[]` always holds; `false` never holds (print,
 *  `not all`); null: a query this does not read (warned; the rule is left out). */
export function mediaAtoms(text) {
  const lists = splitTop(text, ",").map((q) => q.trim()).filter(Boolean);
  if (!lists.length) return [];
  if (lists.length !== 1) { warn(`@media list "${text}"`); return null; } // a list is an "or": not one entry
  let q = lists[0].toLowerCase();
  const type = /^(only\s+)?(not\s+)?(all|screen|print)\b(\s+and\b)?/.exec(q);
  if (type) {
    const not = !!type[2], rest = q.slice(type[0].length).trim();
    if (not && rest) { warn(`@media "${text}"`); return null; }
    if ((type[3] === "print") !== not) return false;
    q = rest;
  }
  const atoms = [];
  for (const part of q ? q.split(/\s+and\s+/) : []) {
    const f = /^\(\s*([\w-]+)\s*(?::\s*([^)]+?))?\s*\)$/.exec(part.trim());
    const range = /^\(\s*([\w-]+)\s*(<=|>=|<|>|=)\s*([^)]+?)\s*\)$/.exec(part.trim());
    const atom = range ? rangeAtom(range[1], range[2], range[3]) : f ? feature(f[1], f[2]) : undefined;
    if (atom === undefined) { warn(`@media "${text}"`); return null; }
    atoms.push(atom);
  }
  return atoms;
}
function rangeAtom(name, op, value) {
  const px = lengthPx(value);
  return px === null || (name !== "width" && name !== "height") ? undefined : `${name[0]}${op}${px}`;
}
function feature(name, value) {
  const v = value?.trim();
  switch (name) {
    case "min-width": case "min-height": case "max-width": case "max-height": {
      const px = v !== undefined ? lengthPx(v) : null;
      return px === null ? undefined : `${name[4]}${name.startsWith("min") ? ">=" : "<="}${px}`;
    }
    case "prefers-color-scheme": return v === "dark" ? "dark" : v === "light" ? "light" : undefined;
    case "prefers-reduced-motion": return v === "reduce" || v === undefined ? "reduce-motion" : v === "no-preference" ? "motion-ok" : undefined;
    case "orientation": return v === "portrait" || v === "landscape" ? v : undefined;
    case "hover": case "any-hover": return v === "hover" || v === undefined ? "can-hover" : v === "none" ? "no-hover" : undefined;
    default: return undefined;
  }
}
/** An `@supports` condition (CSS Conditional 3 §2): `not`, `and`, `or`, `(property: value)` (a property the natives
 *  have, the converter's KNOWN_PROPS; a custom property; a vendor-prefixed one is not; the value is not checked further)
 *  and `selector(…)` (one the converter files). The islands' CSS.supports has no engine to ask: these are the natives'. */
export function supports(text) {
  const t = text.trim();
  const not = /^not\s+([\s\S]*)$/i.exec(t);
  if (not) return !supports(not[1]);
  const parts = splitWords(t);
  if (parts.length > 1) {
    const ops = parts.filter((_, i) => i % 2 === 1).map((o) => o.toLowerCase());
    const terms = parts.filter((_, i) => i % 2 === 0);
    if (ops.every((o) => o === "and")) return terms.every(supports);
    if (ops.every((o) => o === "or")) return terms.some(supports);
    return false;
  }
  const sel = /^selector\(([\s\S]*)\)$/i.exec(t);
  if (sel) { const list = selectorList(sel[1]); return !!list && list.every((c) => analyzeAlternatives(expandSelector(c)).every((alt) => !("skip" in alt))); }
  if (!t.startsWith("(") || closeOf(t, 0) !== t.length) return false;
  const inner = t.slice(1, -1).trim();
  if (inner.startsWith("(") || /^not\s/i.test(inner) || /^selector\(/i.test(inner)) return supports(inner);
  const colon = inner.indexOf(":");
  if (colon < 0) return false;
  const prop = inner.slice(0, colon).trim().toLowerCase(), value = inner.slice(colon + 1).trim();
  if (!value) return false;
  return prop.startsWith("--") ? prop !== "--" : !/^-(webkit|moz|ms|o)-/.test(prop) && KNOWN_PROPS.has(prop);
}
/** `a and b or c` at the top level: [term, op, term…]. */
function splitWords(text) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") { i = closeOf(text, i) - 1; continue; }
    const m = /^\s+(and|or)\s+/i.exec(text.slice(i));
    if (m) { out.push(text.slice(start, i).trim(), m[1]); i += m[0].length - 1; start = i + 1; }
  }
  out.push(text.slice(start).trim());
  return out;
}

// ---- rules -> entries ----------------------------------------------------------------------------------------------
/** A sheet's style rules, in source order: { selector, decls, atoms, layer }, and `{ declare }` for `@layer a, b;`. */
export function readSheet(text) {
  const rules = [];
  const walk = (list, atoms, layer) => {
    for (const { prelude, body } of items(list)) {
      if (prelude[0] !== "@") { if (body !== null && prelude) rules.push({ selector: prelude, decls: declarations(body), atoms, layer }); continue; }
      const at = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude);
      const name = at ? at[1].toLowerCase() : "", rest = at ? at[2].trim() : "";
      if (name === "layer") {
        const own = (n) => (layer ? layer + "." + n : n);
        if (body === null) { for (const n of rest.split(",")) if (n.trim()) rules.push({ declare: own(n.trim()) }); continue; }
        walk(body, atoms, own(rest || "<anon>" + rules.length));
      } else if (name === "media" && body !== null) {
        const m = mediaAtoms(rest);
        if (m) walk(body, [...atoms, ...m], layer);
      } else if (name === "supports" && body !== null) {
        if (supports(rest)) walk(body, atoms, layer);
      } else if ((name === "keyframes" || name === "-webkit-keyframes") && body !== null && !atoms.length) {
        const k = keyframes(rest, body);
        if (k) rules.push(k);
      } else if (name !== "charset" && name !== "import" && name !== "namespace") warn(`@${name} rule`);
    }
  };
  walk(uncomment(String(text)), [], null);
  return rules;
}

/** An @keyframes rule as { keyframes: name, stops: [[offset, {key: value}]…] } (CSS Animations 1 §4): `from`, `to` and
 *  percentages, a selector list per block; blocks of one offset cascade (the later declaration wins); `!important`
 *  declarations are ignored. Null for an invalid name (`none`, a CSS-wide keyword). */
function keyframes(prelude, body) {
  const name = /^(["'])(.*)\1$/.exec(prelude)?.[2] ?? prelude;
  if (!name || /^(none|initial|inherit|unset|revert|revert-layer|default)$/i.test(name)) return null;
  const at = new Map();
  for (const { prelude: sel, body: block } of items(body)) {
    if (block === null) continue;
    const offsets = sel.split(",").map((t) => { t = t.trim().toLowerCase(); return t === "from" ? 0 : t === "to" ? 1 : /^-?[\d.]+%$/.test(t) ? parseFloat(t) / 100 : NaN; });
    if (offsets.some((o) => !(o >= 0 && o <= 1))) continue; // an invalid selector drops its block
    const decls = declarations(block).filter((d) => !d[2]);
    for (const o of offsets) { const own = at.get(o) ?? {}; for (const [prop, value] of decls) own[styleKey(prop)] = value; at.set(o, own); }
  }
  return { keyframes: name, stops: [...at].sort((a, b) => a[0] - b[0]) };
}

/** `name` as a style object key (`background-color` → `backgroundColor`, `-webkit-box-orient` → `WebkitBoxOrient`). */
const styleKey = (name) => (name.startsWith("--") ? name : name.replace(/^-ms-/, "ms-").replace(/^-(\w)/, (_, c) => c.toUpperCase()).replace(/-([a-z])/g, (_, c) => c.toUpperCase()));

/** Where a rule goes in the build's cascade (the table's `cascade`: `layers` in their order, `runs` [first order, rank,
 *  a, b, c] per run of rules only source order separates, `end` the orders' end), ranked as flatten.ts ranks: `at`
 *  [order, side] (side -1: just before the build's entry at that order, +1: just after) and the rule's `key`. */
function placeIn(cascade, layers, layer, important, spec, before) {
  const L = cascade.layers.length;
  const li = layer == null ? -1 : cascade.layers.indexOf(layer);
  // a layer the build does not have: before the build's layers when its sheet comes first, else after them (in the order
  // the run-time sheets first name them)
  const at = layer == null ? -1 : li >= 0 ? li : before ? -1 + (layers.indexOf(layer) + 1) / (layers.length + 1) : L - 1 + (layers.indexOf(layer) + 1) / (layers.length + 1);
  const rank = !important ? (layer == null ? 1 + L : 1 + at) : layer == null ? 2 + L : 2 + L + (L - at);
  const key = [rank, spec[0], spec[1], spec[2]];
  const runs = cascade.runs, n = runs.length / 5;
  const cmp = (i) => { for (let k = 0; k < 4; k++) { const d = runs[i * 5 + 1 + k] - key[k]; if (d) return d; } return 0; };
  let lo = 0, hi = n; // the first run whose key is above the rule's
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cmp(mid) <= 0) lo = mid + 1; else hi = mid; }
  const last = (i) => (i + 1 < n ? runs[(i + 1) * 5] : cascade.end) - 1;
  if (lo > 0 && cmp(lo - 1) === 0) return { key, at: before ? [runs[(lo - 1) * 5], -1] : [last(lo - 1), 1] };
  return { key, at: lo > 0 ? [last(lo - 1), 1] : [n ? runs[0] : 0, -1] };
}

/** The entries of the connected run-time sheets, as the natives' `runtimeSheets` takes them: `{ tags, classes,
 *  children, descendants }` of [order, cond, {$inline: [[key, value]…]}, match | null, tie, important]. `sheets`: their
 *  CSS in document order, each `{ css, before, media }` (`before`: it comes before the build's stylesheets, as a
 *  `<style>` prepended to <head>; `media`: its media attribute). */
export function runtimeEntries(sheets, cascade) {
  /** @type {Record<"tags" | "classes" | "children" | "descendants", Record<string, any[][]>>} */
  const out = { tags: {}, classes: {}, children: {}, descendants: {} };
  // a key's own list (a class named constructor or __proto__ too: never Object.prototype's member)
  const bucketOf = (d, k) => (Object.hasOwn(d, k) ? d[k] : Object.defineProperty(d, k, { value: [], writable: true, enumerable: true, configurable: true })[k]);
  const placed = [];
  // layers the run-time sheets name that the build has not, per side, in the order they are first named
  const read = sheets.map((s) => ({ ...s, own: s.media ? mediaAtoms(s.media) : [], rules: readSheet(s.css) }));
  const newLayers = { before: [], after: [] };
  for (const s of read) for (const r of s.rules) {
    const name = r.declare ?? r.layer, side = s.before ? newLayers.before : newLayers.after;
    if (name != null && !cascade.layers.includes(name) && !side.includes(name)) side.push(name);
  }
  // the build's folded :root vars, each at its last unconditional declaration's order (the table's cascade)
  const rootAt = new Map((cascade.rootVars ?? []).map((name, i) => [name, cascade.rootAt[i]]));
  let seq = 0;
  // @keyframes by name, the last in document order winning (CSS Animations 1 §4); a prepended sheet's lose to the
  // build's of the same name (the natives define them only where the build has none), an appended sheet's win
  const keyframesBefore = {}, keyframesAfter = {};
  for (const { before, own, rules } of read) {
    if (!own) continue;
    const side = before ? newLayers.before : newLayers.after;
    for (const rule of rules) {
      if (rule.keyframes) { if (!own.length) (before ? keyframesBefore : keyframesAfter)[rule.keyframes] = rule.stops; continue; }
      if (rule.declare) continue;
      const list = selectorList(rule.selector);
      if (!list) { warn(`selector "${rule.selector}" (it does not parse)`); continue; }
      for (const important of [false, true]) {
        const decls = rule.decls.filter((d) => d[2] === important).map(([prop, value]) => [styleKey(prop), value]);
        if (!decls.length) continue;
        for (const sel of list.flatMap((c) => analyzeAlternatives(expandSelector(c)))) {
          if ("skip" in sel) { if (!sel.quiet) warn(`selector "${rule.selector}" (${sel.skip})`); continue; }
          const t = sel.target;
          const p = placeIn(cascade, side, rule.layer, important, sel.spec, before);
          // a rule on <html> before the build's :root declaration of a var loses it (a prepended sheet's default the
          // app's own :root overrides): the natives would read the entry's value over the folded one
          const precedes = (name) => { const o = rootAt.get(name); return o !== undefined && (p.at[0] < o || (p.at[0] === o && p.at[1] < 0)); };
          const kept = rootAt.size && (t.kind === "root" || (t.kind === "tag" && t.name === "html")) ? decls.filter(([k]) => !precedes(k)) : decls;
          if (!kept.length) continue;
          const bucket = t.kind === "class" ? bucketOf(out.classes, t.name) : t.kind === "children" ? bucketOf(out.children, t.name)
            : t.kind === "descendants" ? bucketOf(out.descendants, t.name)
            : bucketOf(out.tags, t.kind === "tag" ? t.name : t.kind === "universal" ? "*" : ":root");
          // A native inline object has unique keys. Start another entry on a
          // repeated key so each value is parsed in order and a rejected
          // declaration cannot erase a fallback (including across shorthands).
          const cond = condKey([...own, ...rule.atoms, ...sel.states], usesHover(sel));
          const seen = new Set();
          let start = 0;
          for (let i = 0; i <= kept.length; i++) {
            if (i === kept.length || seen.has(kept[i][0])) {
              const entry = [0, cond, { $inline: kept.slice(start, i) }, sel.match ?? null, 0, important ? 1 : 0];
              bucket.push(entry);
              placed.push({ entry, at: p.at, key: p.key, seq: seq++ });
              start = i;
              seen.clear();
            }
            if (i < kept.length) seen.add(kept[i][0]);
          }
        }
      }
    }
  }
  // run-time entries at one order: by their side of the build's entry, then their own cascade (rank, specificity), then
  // document order; one index over both sides gives each order's entries before the build's ties -N…-1 and the ones
  // after it 1…N, ascending (the natives sort by order, then tie)
  placed.sort((x, y) => x.at[0] - y.at[0] || x.at[1] - y.at[1] || x.key[0] - y.key[0] || x.key[1] - y.key[1] || x.key[2] - y.key[2] || x.key[3] - y.key[3] || x.seq - y.seq);
  placed.forEach((p, i) => { p.entry[0] = p.at[0]; p.entry[4] = p.at[1] < 0 ? i - placed.length : i + 1; });
  // (as the JSON text an inline style's `$keyframes` is: NNStyleTable.define(keyframes:))
  if (Object.keys(keyframesBefore).length) out.keyframesBefore = JSON.stringify(keyframesBefore);
  if (Object.keys(keyframesAfter).length) out.keyframes = JSON.stringify(keyframesAfter);
  return out;
}

/** A sheet's top-level rules as text (a `<style>`'s CSSOM `cssRules`, web/document.js): `prelude{body}` or `prelude;`. */
export function topLevelRules(text) {
  return items(uncomment(String(text))).map(({ prelude, body }) => (body === null ? prelude + ";" : `${prelude} {${body}}`));
}
