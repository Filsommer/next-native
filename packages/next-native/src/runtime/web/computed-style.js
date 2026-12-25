// getComputedStyle for islands (installed on first use, web/index.js): an element's resolved values as native has them
// (forms.js's "style" op: display, position, visibility, opacity, font-size, font-weight, line-height, letter-spacing, background-attachment,
// color, background-color, padding-* / margin-*, border-*-width, box-sizing);
// any other property, and anything that is no element (an island's, or a page element found by its id: below), reads ""
// (as an element that is not rendered does in a browser). document-lite's <html> / <body> (web/document.js) are the shown page's root elements (id 0 with
// `root`), static blocks without a native page (tests).
// Custom properties (`getPropertyValue("--x")`, the theme colours @react-spring/web and charts read from <html>) are
// native's resolved values (the "customProperty" op: the element's own or inherited value, else the `:root` one in
// the page's scheme as its CSS text, else its @property initial value; "" for none), as Chrome computes them (var()s
// substituted, a registered `<color>` / `<length>` one as Chrome serializes it); one an island set on <html>'s or
// <body>'s style (`documentElement.style.setProperty("--x", v)`) is native's too (setRootTheme "var": the root's inline
// custom properties); without a native page (tests) it reads back as set.
import { expireStyles, styleEpoch } from "./style-epoch.js";
import { op } from "../forms.js";

// document-lite's <html> / <body> without a native page: the root boxes as an app's are (floating-ui tests their position)
const LITE = { display: "block", position: "static" };

// A page element `getElementById` / `querySelector("#id")` found (server-rendered, no island instance: web/document.js
// pageElement) is native's element with that id attribute in the shown pages ("domId"), as "elementById" finds it; one
// another selector found (pageQuery) is native's element by its own id.
export function getComputedStyle(el) {
  const lite = el && el.$nnLite, page = !lite && el && typeof el.__nnDomId === "string" ? el.__nnDomId : null; // (<body>'s proxy throws on other keys)
  // (a page node document.querySelector found: native's element by its own id, negative for a server-rendered one)
  const node = !lite && page === null && el && typeof el.__nnNode === "number" ? el.__nnNode : null;
  const id = el && typeof el.nnId === "number" ? el.nnId : node ?? (lite || page !== null ? 0 : -1);
  const known = id >= 0 || node !== null;
  const arg = page !== null ? { domId: page } : lite === "body" ? { root: "body" } : lite ? { root: "html" } : undefined;
  let epoch = -1, values;
  const get = (name) => {
    const n = String(name);
    if (n.startsWith("--")) {
      if (!known) return "";
      const v = op("customProperty", id, { ...arg, name: n });
      return typeof v === "string" ? v : lite ? el.style.getPropertyValue(n) : "";
    }
    if (!known) return "";
    if (epoch !== styleEpoch) {
      epoch = styleEpoch;
      values = op("style", id, arg) || (lite ? LITE : {});
      expireStyles();
    }
    const key = n.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
    return values[key] ?? "";
  };
  return new Proxy({ getPropertyValue: get }, { get: (t, k) => (k in t ? t[k] : typeof k === "string" && !k.startsWith("--") ? get(k) : undefined) });
}
