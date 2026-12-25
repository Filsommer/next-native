// Focus between a web island's page (island.js) and the native page around it, as one browser page has it (SPEC §12):
// a tap on native content is a tap outside the page, and a browser's tap on a spot that takes no focus (or on another
// element) clears the page's focus: the focused field gets its blur / focusout (forms that validate on blur, popovers
// that close on focusout) and the soft keyboard goes. The page tells native whether it has a focused element
// ({type: "focused", on}); native's click on its own content then calls `__nnWebIsland.blur()` on that page.
const focused = () => { const el = document.activeElement; return el && el !== document.body && el !== document.documentElement ? el : null; };

// Hardware Tab reaches the page at its place in the native page's order (DOM/NNFocus, both twins): native drives every
// Tab (its key commands / Activity take the key), so `enter(forward)` focuses the page's first (last) tabbable element and
// `tab(forward)` the next (previous) one, after a Tab keydown the page can prevent (a focus trap of its own); past its
// last (first) one, or with none, the page blurs and posts {type: "tabOut", forward}: native focuses what follows it.
const STOPS = "a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable]";

/** The page's sequential focus order (Chrome's): tabindex > 0 ascending, then the rest in tree order; rendered and
 *  visible (`checkVisibility`: not in a closed <details>, not visibility: hidden), enabled (`:disabled`, a disabled
 *  fieldset's controls too), not inert; a radio group (name + form) is one stop (its checked radio, else its first);
 *  inside an open modal <dialog> only. */
export function tabStops(root = document) {
  const scope = root.querySelector("dialog:modal") || root;
  const shown = [...scope.querySelectorAll(STOPS)].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.type !== "hidden"
    && !el.closest("[inert]") && el.getClientRects().length
    && (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : getComputedStyle(el).visibility === "visible"));
  const forms = new Map(), radios = new Map();
  const group = (el) => el.type === "radio" && el.name ? `${el.form ? forms.get(el.form) ?? forms.set(el.form, forms.size).get(el.form) : -1}:${el.name}` : null;
  for (const el of shown) { const g = group(el), c = g && radios.get(g); if (g && (!c || el.checked && !c.checked)) radios.set(g, el); }
  const all = shown.filter((el) => { const g = group(el); return !g || radios.get(g) === el; });
  return [...all.filter((el) => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex), ...all.filter((el) => el.tabIndex === 0)];
}

/** Starts watching; returns `blur()`, with `enter(forward)` and `tab(forward)` (hardware Tab from native). */
export function watchFocus(post, stops = tabStops) {
  let on = false;
  const report = () => { const f = !!focused(); if (f !== on) post({ type: "focused", on: (on = f) }); };
  addEventListener("focusin", report);
  addEventListener("focusout", () => setTimeout(report)); // (focus moving on inside the page: no message)
  const blur = () => { const el = focused(); if (el && typeof el.blur === "function") el.blur(); };
  const out = (forward) => { blur(); on = false; post({ type: "tabOut", forward }); };
  // the stops from list[i] on in Tab's direction: the first that takes focus (one that refuses it is passed), else out;
  // native scrolls the focused one into view ({type: "reveal", rect}: in the page's viewport, the island's box)
  const go = (list, i, forward) => {
    for (; i >= 0 && i < list.length; i += forward ? 1 : -1) {
      list[i].focus({ focusVisible: true });
      if (document.activeElement !== list[i]) continue;
      const r = list[i].getBoundingClientRect();
      return post({ type: "reveal", rect: [r.left, r.top, r.width, r.height] });
    }
    out(forward);
  };
  blur.enter = (forward) => { const list = stops(); go(list, forward ? 0 : list.length - 1, forward); };
  blur.tab = (forward) => {
    const cur = focused();
    if (cur && !cur.dispatchEvent(new globalThis.KeyboardEvent("keydown", { key: "Tab", code: "Tab", shiftKey: !forward, bubbles: true, cancelable: true }))) return;
    const list = stops(), now = focused();
    if (!now) return blur.enter(forward);
    let i = list.indexOf(now);
    if (i >= 0) i += forward ? 1 : -1;
    else { // focused outside the order (tabindex -1, a radio the arrows checked): on from its place in the tree, as Chrome
      const after = list.findIndex((el) => now.compareDocumentPosition(el) & 4 /* FOLLOWING */);
      i = after < 0 ? (forward ? list.length : list.length - 1) : forward ? after : after - 1;
    }
    go(list, i, forward);
  };
  // iOS: a hardware key while a non-field element of the page has Tab's focus (WebKit delivers none to a script-focused
  // button or radio:). Native's key command forwards it: a cancelable keydown,
  // then Chrome's default action (as DOM/NNFocus.key natively); a key the element leaves unused scrolls the native
  // scroll container around the island ({type: "keyScroll", key}).
  blur.key = (key, shift) => {
    const el = focused();
    if (!el) return;
    const init = { key, code: key === " " ? "Space" : key, shiftKey: shift, bubbles: true, cancelable: true };
    const type = el.localName === "input" ? el.type : "", button = el.localName === "button" || ["button", "submit", "reset", "image"].includes(type);
    if (!el.dispatchEvent(new globalThis.KeyboardEvent("keydown", init))) { /* prevented: no default action */ }
    else if (key === "Enter" ? (el.localName === "a" && el.href) || button || el.localName === "summary"
      : key === " " && (button || el.localName === "summary" || type === "checkbox" || type === "radio")) el.click();
    else if (key !== "Enter" && !step(el, key)) post({ type: "keyScroll", key: key === " " ? (shift ? "PageUp" : "PageDown") : key });
    el.dispatchEvent(new globalThis.KeyboardEvent("keyup", init));
  };
  return blur;
}

// The arrow / Home / End / page keys' default actions (Chrome's): a radio checks the next / previous enabled radio of
// its group (wrapping), a select picks the next / previous enabled option, a range steps; true when the key was used.
function step(el, key) {
  const fwd = key === "ArrowDown" || key === "ArrowRight", back = key === "ArrowUp" || key === "ArrowLeft";
  const changed = () => { el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; };
  if (el.type === "radio" && el.name && (fwd || back)) {
    const group = [...(el.form || document).querySelectorAll("input[type=radio]")].filter((r) => r.name === el.name && r.form === el.form && (r === el || !r.matches(":disabled")));
    const next = group[(group.indexOf(el) + (fwd ? 1 : group.length - 1)) % group.length];
    if (next !== el) { next.focus(); next.click(); }
    return true;
  }
  if (el.localName === "select" && !el.multiple) {
    const on = [...el.options].filter((o) => !o.disabled), i = el.selectedIndex;
    const to = fwd ? on.find((o) => o.index > i) : back ? on.findLast((o) => o.index < i)
      : key === "Home" || key === "PageUp" ? on[0] : key === "End" || key === "PageDown" ? on.at(-1) : undefined;
    if (!fwd && !back && !["Home", "End", "PageUp", "PageDown"].includes(key)) return false;
    if (to && to.index !== i) { el.selectedIndex = to.index; changed(); }
    return true;
  }
  if (el.type === "range") {
    const v = el.value;
    if (fwd) el.stepUp(); else if (back) el.stepDown(); else if (key === "Home") el.value = el.min || 0; else if (key === "End") el.value = el.max || 100; else return false;
    return el.value === v || changed();
  }
  return false;
}
