// The CSS namespace (CSSOM): `CSS.escape` as the spec serializes an identifier, for a selector built from data
// (fumadocs-style tables of contents: `querySelector(`[data-id="${CSS.escape(id)}"]`)); without it such an island threw
// ReferenceError and the page showed global-error (saas-stripe's blog posts, corpus-new-apps-3). `CSS.supports` answers
// false: the islands have no CSS engine to ask, and a feature test then takes its fallback, as in a browser without it;
// but true for the scroll-driven animation declarations the runtimes play (scroll(), view() and named timelines,
// timeline-scope, ranges in px, % or named): a feature test for them picks the CSS over a script that re-renders on
// every scroll (juno-gap-scroll-driven-animations, view-timelines).

/** https://drafts.csswg.org/cssom/#serialize-an-identifier */
function escape(value) {
  if (arguments.length === 0) throw new TypeError("Failed to execute 'escape' on 'CSS': 1 argument required, but only 0 present.");
  const s = String(value);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0) out += "�";
    else if ((c >= 0x1 && c <= 0x1f) || c === 0x7f || (i === 0 && c >= 0x30 && c <= 0x39) || (i === 1 && c >= 0x30 && c <= 0x39 && s.charCodeAt(0) === 0x2d)) out += "\\" + c.toString(16) + " ";
    else if (i === 0 && c === 0x2d && s.length === 1) out += "\\" + s[i];
    else if (c >= 0x80 || c === 0x2d || c === 0x5f || (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) out += s[i];
    else out += "\\" + s[i];
  }
  return out;
}

const RANGE = /^(normal|-?(\d+|\d*\.\d+)(px|%)|0)$/;
const NAME = /^(cover|contain|entry|exit|entry-crossing|exit-crossing|scroll)$/;
const AXIS = /^(block|inline|x|y)$/;
const INSET = (w) => w === "auto" || (w !== "normal" && RANGE.test(w));
const TIMELINE = /^(auto|none|--[\w-]+|scroll\(\s*((nearest|root|self)(\s+(block|inline|x|y))?|(block|inline|x|y)(\s+(nearest|root|self))?)?\s*\))$/;
/** `view(<axis>? <inset>{0,2})` in either order of axis and insets. */
function view(v) {
  const m = /^view\(\s*(.*?)\s*\)$/.exec(v);
  if (!m) return false;
  const w = m[1] ? m[1].split(/\s+/) : [];
  const axes = w.filter((x) => AXIS.test(x)), insets = w.filter((x) => !AXIS.test(x));
  return axes.length <= 1 && insets.length <= 2 && insets.every(INSET) && (axes.length === 0 || w.indexOf(axes[0]) === 0 || w.indexOf(axes[0]) === w.length - 1);
}
/** A range edge's words from `i`: `normal`, a length-percentage, or a range name and an optional offset; the words used. */
function edge(w, i) {
  if (i >= w.length) return 0;
  if (NAME.test(w[i])) return i + 1 < w.length && w[i + 1] !== "normal" && RANGE.test(w[i + 1]) ? 2 : 1;
  return RANGE.test(w[i]) ? 1 : -1;
}
function range(v, both) {
  const w = v.split(/\s+/);
  const a = edge(w, 0);
  if (a <= 0) return false;
  if (!both) return a === w.length;
  const b = edge(w, a);
  return b >= 0 && a + b === w.length;
}
/** `supports(property, value)` / `supports("property: value")` for the scroll-driven animation declarations. */
function supports(a, b) {
  let prop = a, value = b;
  if (arguments.length < 2) {
    let t = String(a).trim();
    if (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1);
    [, prop, value] = /^\s*([\w-]+)\s*:(.*)$/.exec(t) ?? [];
  }
  prop = String(prop ?? "").trim().toLowerCase();
  const items = String(value ?? "").trim().toLowerCase().split(/\s*,\s*/);
  if (!items[0]) return false;
  const words = (v) => v.split(/\s+/);
  switch (prop) {
    case "animation-timeline": return items.every((v) => TIMELINE.test(v) || view(v));
    case "animation-range-start": case "animation-range-end": return items.every((v) => range(v, false));
    case "animation-range": return items.every((v) => range(v, true));
    case "scroll-timeline-name": case "view-timeline-name": return items.length === 1 && /^(none|--[\w-]+)$/.test(items[0]);
    case "scroll-timeline-axis": case "view-timeline-axis": return items.length === 1 && AXIS.test(items[0]);
    case "scroll-timeline": return items.length === 1 && /^(none|--[\w-]+)(\s+(block|inline|x|y))?$/.test(items[0]);
    case "view-timeline-inset": return items.length === 1 && words(items[0]).length <= 2 && words(items[0]).every(INSET);
    case "view-timeline": {
      if (items.length !== 1) return false;
      const w = words(items[0]);
      return /^(none|--[\w-]+)$/.test(w[0]) && w.slice(1).filter((x) => AXIS.test(x)).length <= 1 && w.slice(1).filter((x) => !AXIS.test(x)).length <= 2
        && w.slice(1).filter((x) => !AXIS.test(x)).every(INSET);
    }
    case "timeline-scope": return (items.length === 1 && /^(none|all)$/.test(items[0])) || items.every((v) => /^--[\w-]+$/.test(v));
    default: return false;
  }
}

export const CSS = Object.freeze({ escape, supports });
