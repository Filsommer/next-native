// env-probe-sweep skeptic r5 and shapes/b05: a guard around DOM code stays folded, so a sibling guard without document
// use keeps the no-DOM answer too (it reads what the first never set: `null.length`, `this.el.hidden`)
// expect-held:
let links = null;
export function collect() { if (typeof document !== "undefined") links = document.querySelectorAll("link[rel=preload]"); }
export function count() { return typeof document !== "undefined" ? links.length : 0; }
export class Tip {
  constructor() { if (typeof document !== "undefined") { this.el = document.createElement("div"); } }
  show(text) { if (typeof document === "undefined") return; this.el.hidden = false; this.el.dataset.text = text; }
}
