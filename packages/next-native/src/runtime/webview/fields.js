// Form fields in a web island's page (island.js): two things a browser gets right that the page cannot do alone.
//
// Typed text survives a native round trip. A field the island controls with state of a native island above it
// (chatbot's composer: `value={input}` / `onChange={(e) => setInput(e.target.value)}`, `input` and `setInput` props of
// the native chat shell) gets its new value only once native ran the call and sent the props back, a frame or more
// later. Until then React puts the field's old value back after every input event (a controlled field shows its
// prop), and each props update that is still behind puts an older keystroke back: fast typing kept one letter in four
// (an emulator's `input text`). So a value the page sets on a field while its input event (whose handler called native)
// is being dispatched, or later to one of the values it was typed through while those calls run, is not set: the
// field keeps what was typed. Native's own changes (a send clearing the field, a value it rewrote) are set as usual.
//
// The focused field's rect goes to native (`{type: "field", rect: [x, y, width, height] | null}`, the page's CSS px):
// iOS shows it above the keyboard as it shows its own fields (NNKeyboard; the WKWebView only scrolls itself, the page
// around it does not move). Android's WebView asks its parents for the rect itself.

const TEXT = /^(text|search|email|url|tel|password|number|)$/;
const isField = (el) => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement && TEXT.test(el.type) || el instanceof HTMLElement && el.isContentEditable;

/** Starts watching; returns `called()`, which island.js's function props call as they send a call to native: a
 *  function ({ok}) to call with its reply. */
export function watchFields(post) {
  let typing = null, native = false; // the field whose input event is being dispatched; it called native meanwhile
  const typed = new Map(); // field -> {values: Set of the values it was typed through, pending: calls not answered yet}
  addEventListener("input", (e) => { typing = e.target; native = false; }, true);
  addEventListener("input", () => { typing = null; }); // window's bubble phase: after React's listener at its root
  for (const C of [HTMLInputElement, HTMLTextAreaElement]) {
    const d = Object.getOwnPropertyDescriptor(C.prototype, "value");
    Object.defineProperty(C.prototype, "value", { ...d, set(v) {
      const s = String(v);
      if (s !== d.get.call(this) && (this === typing && native || typed.get(this)?.values.has(s))) return;
      d.set.call(this, v);
    } });
  }
  let last = "";
  const report = () => {
    const el = document.activeElement, r = isField(el) && el.getBoundingClientRect();
    const rect = r ? [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 100) / 100) : null, key = JSON.stringify(rect);
    if (key !== last) post({ type: "field", rect: (last = key, rect) });
  };
  addEventListener("focusin", report);
  addEventListener("focusout", () => setTimeout(report)); // (focus moving to another field: one message, its rect)
  addEventListener("input", () => requestAnimationFrame(report)); // a growing textarea

  const called = () => {
    const field = typing;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return () => {};
    native = true;
    const t = typed.get(field) ?? { values: new Set(), pending: 0 };
    typed.set(field, t);
    t.values.add(field.value);
    t.pending++;
    // answered: the props it changed come with or right after the reply; a frame later nothing typed is held any more
    return () => { if (--t.pending === 0) requestAnimationFrame(() => setTimeout(() => { if (t.pending === 0) typed.delete(field); }, 50)); };
  };
  called.report = report;
  return called;
}
