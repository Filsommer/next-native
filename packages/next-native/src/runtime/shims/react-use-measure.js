// `react-use-measure` in the islands bundle (pmndrs; step cards and accordions that animate to a measured height): the
// library walks the element's ancestors to `document.body` for scroll containers, which made every component using it a
// web island. Natively a ResizeObserver over native layout gives the size, getBoundingClientRect the box, and native's
// report of any scroll (the page, an overflow box, server-rendered ones too) is what its capturing window listener hears.
// Otherwise the library's behaviour (2.1.7): the same bounds keys, frozen, zeros first; `scroll`, `debounce` (a number,
// or {scroll, resize}: the observer takes `scroll`'s, the window's resize `resize`'s, as there), `offsetSize`, `polyfill`;
// the third value measures now. A rotation is a window resize here: no orientation listener.
// CommonJS, as the package's `require` build: `module.exports` is the hook for every importer.
const { useEffect, useMemo, useRef, useState } = require("react");
const { onAnyScroll } = require("../web/observers.js");

const KEYS = ["x", "y", "top", "bottom", "left", "right", "width", "height"];
const ZERO = { left: 0, top: 0, width: 0, height: 0, bottom: 0, right: 0, x: 0, y: 0 };

function debounced(fn, ms) {
  let timer;
  return () => { clearTimeout(timer); timer = setTimeout(fn, ms); };
}

module.exports = function useMeasure({ debounce, scroll, polyfill, offsetSize } = {}) {
  const [bounds, set] = useState(ZERO);
  const state = useRef(null);
  const s = state.current || (state.current = { element: null, observer: null, last: bounds, mounted: false });
  const onScroll = debounce ? (typeof debounce === "number" ? debounce : debounce.scroll) : null;
  const onResize = debounce ? (typeof debounce === "number" ? debounce : debounce.resize) : null;
  useEffect(() => { s.mounted = true; return () => { s.mounted = false; }; });

  const [measure, resized, scrolled] = useMemo(() => {
    const measure = () => {
      if (!s.element) return;
      const { left, top, width, height, bottom, right, x, y } = s.element.getBoundingClientRect();
      const next = { left, top, width, height, bottom, right, x, y };
      if (offsetSize && s.element instanceof HTMLElement) {
        next.height = s.element.offsetHeight;
        next.width = s.element.offsetWidth;
      }
      Object.freeze(next);
      if (s.mounted && KEYS.some((k) => s.last[k] !== next[k])) set((s.last = next));
    };
    return [measure, onResize ? debounced(measure, onResize) : measure, onScroll ? debounced(measure, onScroll) : measure];
  }, [offsetSize, onScroll, onResize]);

  const stop = () => { if (s.observer) { s.observer.disconnect(); s.observer = null; } };
  const start = () => {
    if (!s.element) return;
    s.observer = new (polyfill || globalThis.ResizeObserver)(scrolled);
    s.observer.observe(s.element);
  };
  // (the library's ref: null is ignored; the observer reports the element that went, and the bounds are zeros)
  const ref = (node) => {
    if (!node || node === s.element) return;
    stop();
    s.element = node;
    start();
  };
  useEffect(() => {
    if (!scroll) return undefined;
    const off = onAnyScroll(scrolled);
    addEventListener("scroll", scrolled); // (a scroll event the app dispatches; the page's under an older Android binary)
    return () => { off(); removeEventListener("scroll", scrolled); };
  }, [scroll, scrolled]);
  useEffect(() => {
    addEventListener("resize", resized);
    return () => removeEventListener("resize", resized);
  }, [resized]);
  useEffect(() => { stop(); start(); }, [scroll, scrolled, resized]);
  useEffect(() => stop, []);
  return [ref, bounds, measure];
};
