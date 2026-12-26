// The overlays of a web island's page (island.js): what its portals and fixed boxes draw on screen, which native
// moves the page over the screen for (NNWebIslandView `overlay`).
import { page } from "./viewport.js";

// Portals (Radix, Headless UI: into this page's body) and `position: fixed` boxes of the island are laid out against the
// viewport: on screen, native moves the page to an overlay layer the size of the screen's viewport (promote) with the
// island's in-flow content kept at its box, and back once they are gone. What they draw: a box with content or a
// background, not faded out (opacity 0, unless a fade runs: a closed menu's backdrop, `opacity-0`, draws nothing). The
// rects of what takes touches (not `pointer-events: none`: a click-through box's children may) take them there; a touch
// elsewhere goes to the native page and is a press outside here.
const FOCUS_RING_MAX = 8; // CSS px
const INK_MAX = 96; // CSS px

// Computed shadows have px lengths. Ignore commas inside colors and leave the hit box alone.
function shadowInk(ink, out, value, rings, el) {
  if (!value || value === "none") return;
  for (const shadow of value.replace(/\([^)]*\)/g, "").split(",")) {
    if (shadow.includes("inset")) continue;
    const lengths = shadow.match(/-?[\d.]+px/g);
    if (!lengths || lengths.length < 2) continue;
    const [x, y, blur = 0, spread = 0] = lengths.map(parseFloat);
    if (rings && !x && !y && !blur && spread > 0 && spread <= FOCUS_RING_MAX && el.contains(document.activeElement)) {
      rings.set(el, Math.max(rings.get(el) || 0, spread));
    }
    const radius = spread + 1.5 * blur;
    const extra = [radius - x, radius - y, radius + x, radius + y];
    for (let i = 0; i < 4; i++) {
      const edge = Math.ceil(out[i] + extra[i]);
      if (edge <= INK_MAX) ink[i] = Math.max(ink[i], edge);
    }
  }
}

export function watchOverlays(container, post, reportField) {
  let promoted = null, last = "", fixed = new Set(), focusRings;
  const shadowTransitions = new WeakMap();
  const paints = (el, cs) => el.childElementCount > 0 || (el.textContent || "").trim() !== "" || cs.backgroundImage !== "none"
    || !/rgba\(\d+, \d+, \d+, 0\)|transparent/.test(cs.backgroundColor) || (cs.backdropFilter && cs.backdropFilter !== "none");
  const faded = (el, cs = getComputedStyle(el)) => cs.opacity === "0" && el.getAnimations().length === 0;
  // never seen: boxes put off screen to measure or hide (recharts' text measurement span at `top: -20000px` under
  // every chart, `left: -9999px`) and visually hidden ones (sr-only live regions, 1 × 1 px): no overlay layer for them
  const unseen = (r) => r.right < -screen.width || r.bottom < -screen.height || r.width <= 1 && r.height <= 1;
  const visit = (el, out) => { // what el draws (out.drawn) and the rects of it that take touches (out.rects)
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || faded(el, cs)) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      // A canvas draws into its bitmap even with transparent CSS and no children.
      if (unseen(r) || (el.tagName !== "CANVAS" && !paints(el, cs))) return;
      // A single WebView can share native fixed ordering only if its visible
      // controls belong to one level. Portals and popups keep the overlay layer.
      const z = fixed.has(el) && cs.position === "fixed" && cs.zIndex !== "auto" && !popup(el)
        && !coversViewport(r) && !hasPopup(el) ? Number(cs.zIndex) : NaN;
      if (!out.drawn) out.z = z;
      else if (z !== out.z) out.z = NaN;
      out.drawn = true;
      if (cs.pointerEvents !== "none") return void out.rects.push(r);
    }
    for (const c of el.children) visit(c, out); // a wrapper without a box of its own (Headless UI's portal root), or click-through
  };
  // the island's own fixed boxes (tailadmin's modal: `fixed inset-0`, rendered in place), and how far the in-flow
  // content draws outside the container (`ink`: a carousel's `absolute -left-12` buttons; what an overflow-clipping
  // box holds is inside it, hidden and transparent boxes draw nothing) with the rects there that take touches
  const collectFixed = () => {
    fixed = new Set();
    const dropping = preview;
    preview = null;
    const c = container.getBoundingClientRect(), ink = [0, 0, 0, 0], rects = [];
    // WebKit can paint focus before the outset round trip. A popup then snapshots
    // that clipped paint. Keep the field and its :focus-within wrapper at a stable
    // origin from the first paint, without changing their touch rectangles.
    const reserve = webkit ? new Set() : null;
    if (reserve) for (const field of container.querySelectorAll(`input:is(${TRIGGER})`)) {
      reserve.add(field);
      reserve.add(field.parentElement);
    }
    let animated = false;
    const walk = (parent, clipped) => { // (fixed boxes anywhere; the ink of what no clipping or faded box holds)
      for (const el of parent.children) {
        const cs = getComputedStyle(el);
        // A dragged row becomes a click-through fixed preview. Moving its WebView to
        // the screen layer shifts client coordinates under the finger mid-gesture.
        if (cs.position === "fixed") {
          if (!promoted && cs.pointerEvents === "none" && (el === dropping || (touched && el.contains(touched)))) {
            // A fixed wrapper may let touches through except on its controls.
            // Only keep a fully click-through preview in place, even on drop.
            const hits = { rects: [] };
            visit(el, hits);
            if (!hits.rects.length) { preview = el; continue; }
          }
          fixed.add(el);
          continue;
        }
        if (cs.display === "none") continue;
        const r = el.getBoundingClientRect();
        // A root positioned against the page can be the island's only content.
        // Its empty flow box has no room for even a button. Use the existing
        // overlay and hit rectangles, without adding height to the document.
        if (parent === container && cs.position === "absolute" && c.height === 0 && !filled) {
          fixed.add(el);
          continue;
        }
        // an open popup rendered in place (Headless UI's MenuItems without `anchor`, a CSS dropdown: `absolute`, a
        // popup role or what an expanded trigger controls) drawing past the allowance: shown as a portal is (the
        // overlay layer), not clipped at the box (starter-blog's theme menu: nothing opened)
        if (!clipped && cs.position === "absolute" && (c.left - r.left > INK_MAX || c.top - r.top > INK_MAX
          || r.right - c.right > INK_MAX || r.bottom - c.bottom > INK_MAX) && popup(el)) { fixed.add(el); continue; }
        const fade = faded(el, cs);
        // A zero-size animation origin (e.g. confetti) has no ink at rest. Its children can
        // travel beyond the outset limit between checks. Use the layer only while they move.
        if (!animated && !clipped && !fade && !r.width && !r.height && el.childElementCount
          && cs.position === "relative" && cs.overflowX === "visible" && cs.overflowY === "visible") {
          // Web Animations need not emit CSS events or mutate the DOM. Follow one
          // running animation at a time and rescan for any others when it stops.
          const active = el.getAnimations({ subtree: true }).find((a) => a.playState === "running");
          if (active) {
            animated = true;
            active.addEventListener("finish", soon, { once: true });
            active.addEventListener("cancel", soon, { once: true });
          }
        }
        if (!clipped && !fade && r.width > 0 && r.height > 0 && cs.visibility !== "hidden") {
          const out = [c.left - r.left, c.top - r.top, r.right - c.right, r.bottom - c.bottom];
          shadowInk(ink, out, cs.boxShadow, focusRings, el);
          // On blur native can shrink the WebView one paint before the page
          // removes its matching offset. Keep small focus rings reserved on
          // the returning field or its wrapper, without enlarging hit rects.
          const reserved = reserve?.has(el) ? FOCUS_RING_MAX : focusRings?.get(el);
          if (reserved) for (let i = 0; i < 4; i++) {
            const edge = Math.ceil(out[i] + reserved);
            if (edge <= INK_MAX) ink[i] = Math.max(ink[i], edge);
          }
          const shadows = shadowTransitions.get(el);
          if (shadows) for (const value of shadows) shadowInk(ink, out, value);
          if (out.some((v) => v > 0.5) && paints(el, cs)) {
            for (let i = 0; i < 4; i++) ink[i] = Math.max(ink[i], Math.ceil(out[i]));
            if (cs.pointerEvents !== "none") rects.push({ out, rect: [r.left - c.left, r.top - c.top, r.width, r.height].map((v) => Math.round(v * 10) / 10) });
          }
        }
        walk(el, clipped || fade || cs.overflowX !== "visible" || cs.overflowY !== "visible");
      }
    };
    walk(container, false);
    // decorations just outside the box (buttons, badges, rings): a side the content overflows by more than INK_MAX is
    // overflowing content (shadcn-admin's kanban board, 1250 px to the right), clipped at the box as before: a WebView
    // that wide draws nothing on Android
    for (let i = 0; i < 4; i++) if (ink[i] > INK_MAX) ink[i] = 0;
    return { animated, ink, rects: rects.filter((e) => e.out.every((v, i) => v <= 0.5 || ink[i] > 0)).map((e) => e.rect) };
  };
  const POPUP = /^(menu|listbox|dialog|alertdialog|tooltip|tree|grid)$/;
  const popup = (el) => POPUP.test(el.getAttribute?.("role") || "")
    || !!el.id && !!document.querySelector?.(`[aria-expanded="true"][aria-controls="${globalThis.CSS?.escape?.(el.id) ?? el.id}"]`);
  // A full-screen backdrop or a native HTML popup must keep the page behind it inert.
  const coversViewport = (r) => r.left <= 0 && r.top <= 0 && r.right >= page.width() && r.bottom >= page.height();
  const hasPopup = (el) => el.tagName === "DIALOG" || el.hasAttribute?.("popover")
    || el.querySelector?.('dialog[open],[popover],[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]');
  const inFadedWrapper = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (faded(p)) return true;
    return false;
  };
  // A press on a popup's trigger (what names a popup: a select, menu, combobox, popover) gives the page the screen's
  // room before the popup opens: positioned in the island-sized viewport, a popup flips above its anchor with that
  // viewport's height, and one that locks its first side while open (Base UI's Combobox, `lazyFlip`) keeps it after the
  // page grows. Base UI opens a touch-pressed combobox 100 ms after the press (`touchOpenDelay`: to let the viewport
  // settle); popups that open at once are measured again on the layer's resize. Asked at the press's start, carried
  // out without moving the page during the touch (that cancels the press): Android's shell moves the page to the
  // overlay layer as soon as the touch ended (held here a moment: `holdUntil`); WebKit, which applies a new size late
  // and drops a tap whose view moved before its click, grows the page in place down to the screen's bottom (`reach`)
  // until the overlay layer takes it.
  const TRIGGER = '[aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"]';
  const HOLD = 600; // ms
  const webkit = typeof window !== "undefined" && window.webkit && window.webkit.messageHandlers;
  let touched, preview; // Keep a drag preview in place through its drop animation.
  if (webkit) {
    addEventListener("touchstart", e => { touched = e.target; }, { capture: true, passive: true });
    for (const type of ["touchend", "touchcancel"]) addEventListener(type, () => { touched = null; }, true);
  }
  let holdUntil = 0, reaching = 0, drawing = false, reached = false;
  const pressed = (e) => {
    if (promoted || !(e.target instanceof Element) || !container.contains(e.target)) return;
    const trigger = e.target.closest(TRIGGER);
    if (!trigger) return;
    // A command palette's input filters its existing inline list. Moving it
    // to the overlay host and back while typing interrupts focus and paint.
    const id = trigger.getAttribute("aria-controls");
    const list = id && document.getElementById(id);
    if (list && container.contains(list) && list.getAttribute("role") === "listbox" && list.getBoundingClientRect().height > 0) {
      const cs = getComputedStyle(list);
      if (cs.visibility === "visible" && cs.position !== "absolute" && cs.position !== "fixed") return;
    }
    if (webkit) {
      if (filled) return; // (a page as tall as its viewport would grow with it)
      if (!reached) { reached = true; post({ type: "reach", on: true }); }
      clearTimeout(reaching);
      // (withdrawn only while nothing is drawn: a popup opening as it lapsed (WebKit's click can come late) would be
      // measured again in the island-sized viewport and lock that side; the overlay layer ends the reach natively)
      reaching = setTimeout(() => { reaching = 0; check(); }, HOLD);
      return;
    }
    holdUntil = performance.now() + HOLD;
    check();
    setTimeout(check, HOLD + 20);
  };
  for (const type of webkit ? ["pointerdown", "pointerup", "click"] : ["pointerdown", "pointerup"]) addEventListener(type, pressed, true);
  let lastInk = "", ink = [0, 0, 0, 0];
  // The keyboard can leave the field visible but cover its popup. Only the native
  // page can scroll both together. For a field in the upper half of the layout
  // viewport, reveal up to half the visible height below it. Leave lower fields
  // to flip up, and let native handle fields covered by the keyboard itself.
  const revealPopup = (w, h) => {
    const v = globalThis.visualViewport, field = document.activeElement;
    if (!v || v.scale !== 1 || Math.abs(v.width - w) > 1 || v.height >= h - 1 || promoted.clip
        || !field || !container.contains(field) || field.getAttribute("aria-expanded") !== "true") return false;
    const id = field.getAttribute("aria-controls"), target = id && document.getElementById(id);
    if (!target || !/^(listbox|tree|grid|menu)$/.test(target.getAttribute("role"))) return false;
    // WebKit can pan its document on focus. Native resets that pan at reveal.
    const r = field.getBoundingClientRect(), c = container.getBoundingClientRect();
    const top = promoted.y + r.top - c.top, bottom = top + r.height;
    const middle = (top + bottom) / 2, room = Math.min(target.scrollHeight, v.height / 2);
    if (middle >= h / 2 || middle <= v.height / 2 || bottom > v.height || bottom + room <= v.height) return false;
    post({ type: "reveal", popup: true, rect: [r.left - c.left, r.top - c.top, r.width, r.height + room] });
    return true;
  };
  // A move into the overlay host and the browser's resize are asynchronous. WebKit's
  // fixed containing block can even lag its resize event. Confirm the geometry on the
  // following frame too, so placement observers have run before native reveals it.
  let measured = false, ready = false, popupReveal = null, closing, returning;
  const laidOut = (confirm = false) => {
    if (!promoted) return false;
    if (!promoted.viewport || ready) return true;
    if (popupReveal?.waiting) return false;
    const [w, h] = promoted.viewport;
    const r = fixedViewport?.getBoundingClientRect();
    if (Math.abs((r?.width ?? page.width()) - w) > 1 || Math.abs((r?.height ?? page.height()) - h) > 1) {
      measured = false;
      return false;
    }
    if (!popupReveal && revealPopup(w, h)) {
      // Another observer may check the old anchor in the very same frame.
      // Wait for promote to deliver the scroll, bounded for a page at its limit.
      const request = popupReveal = { waiting: true };
      measured = false;
      setTimeout(() => {
        if (popupReveal === request && request.waiting) { request.waiting = false; check(); }
      }, 250);
      return false;
    }
    if (!measured) {
      measured = true;
      requestAnimationFrame(() => { if (measured && laidOut(true)) check(); });
      return false;
    }
    if (confirm) {
      // A slow promotion can outlive the press hold. A transition may already
      // be running before transitionrun arrives. Commit its final position
      // under the snapshot and allow a paint before exposing the new rects.
      let moved = false;
      for (const a of document.getAnimations?.() ?? []) {
        if (a.playState !== "finished" && positioning(a.effect?.target, a.transitionProperty)) {
          a.finish();
          moved = true;
        }
      }
      if (moved) {
        measured = false;
        requestAnimationFrame(check);
        return false;
      }
      ready = true;
    }
    return ready;
  };
  // A positioning observer can run after the resize was confirmed. Don't
  // animate a portalled list from card to screen coordinates across its
  // input. Keep the entrance animation and later position changes intact.
  const positioning = (target, property) => (property === "top" || property === "left") && target instanceof Element
    && getComputedStyle(target).position === "fixed" && (target.getAttribute("role") === "listbox" || target.querySelector('[role="listbox"]'));
  addEventListener("transitionrun", ({ target, propertyName }) => {
    if (!promoted || (ready && (webkit ? !reaching : performance.now() >= holdUntil)) || !positioning(target, propertyName)) return;
    for (const a of target.getAnimations()) if (a.transitionProperty === propertyName) a.finish();
  }, true);
  const check = () => {
    const outside = collectFixed();
    // Focus can arrive after promotion. Send the field's current paint
    // bounds before native crops the return snapshot.
    const returningFocus = closing?.painted && container.contains(document.activeElement);
    const inkKey = promoted && !returningFocus ? lastInk : JSON.stringify(outside);
    if (inkKey !== lastInk) { lastInk = inkKey; post({ type: "outset", ink: outside.ink, rects: outside.rects }); }
    const out = { drawn: outside.animated, rects: [] };
    for (const el of document.body.children) {
      // (the copies of the island's ancestors around the container: island.js `ancestors`; no portal)
      if (el === container || el.contains(container) || /^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT)$/.test(el.tagName)) continue;
      visit(el, out);
    }
    for (const el of fixed) if (!inFadedWrapper(el)) visit(el, out);
    drawing = out.drawn;
    if (reached && !reaching && !drawing && !promoted) { reached = false; post({ type: "reach", on: false }); }
    if (performance.now() < holdUntil) out.drawn = true; // a popup's trigger was pressed: in the layer before it opens
    // A snapshot taken during the last animation frame can still contain
    // the backdrop. Give it a paint, then check again in case a popup reopened.
    if (!promoted || out.drawn) closing = null;
    else if (!closing?.painted) {
      if (!closing) {
        const pending = closing = {};
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (closing === pending) { pending.painted = true; check(); }
        }));
      }
      return;
    }
    const rects = out.rects.map((r) => [r.left, r.top, r.right - r.left, r.bottom - r.top].map((v) => Math.round(v * 10) / 10));
    const fixedZ = Number.isInteger(out.z) && performance.now() >= holdUntil ? out.z : undefined;
    const placed = laidOut();
    const key = JSON.stringify(rects) + out.drawn + placed + ":" + fixedZ;
    if (key === last) return;
    last = key;
    const message = { type: "overlay", rects, drawn: out.drawn, promoted: placed };
    if (fixedZ !== undefined) message.fixedZ = fixedZ;
    post(message);
  };
  // what shows or hides them without a node added or gone: a class or style change (a menu opening), a fade's end
  let queued = false;
  const soon = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; check(); }); } };
  // A focus ring can start at zero spread. Reserve both ends once, without resizing every frame.
  addEventListener("transitionrun", ({ target, propertyName }) => {
    if (propertyName !== "box-shadow" || !container.contains(target)) return;
    const a = target.getAnimations().find((a) => a.transitionProperty === propertyName);
    if (a?.effect) shadowTransitions.set(target, a.effect.getKeyframes().map((k) => k.boxShadow));
    soon();
  }, true);
  new MutationObserver((records) => { if (records.some((r) => r.target !== container)) soon(); })
    .observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "role", "popover"] });
  for (const type of ["transitionend", "transitioncancel", "animationend", "animationcancel"]) addEventListener(type, (e) => {
    if (e.propertyName === "box-shadow") shadowTransitions.delete(e.target);
    soon();
  }, true);
  page.onResize(() => { place(); requestAnimationFrame(check); }); // (every resize of the page: viewport.js)
  // WebKit can move a fixed control after the layout viewport's resize.
  globalThis.visualViewport?.addEventListener("resize", () => { if (promoted) soon(); });
  // the container: at the island's box in the overlay layer; as tall as the box when its content fills it (`h-full`:
  // the box's height is its parent's; the page's viewport is the box: innerHeight, as Android's WebView resolves vh
  // against no height; or the screen's in the layer)
  let queryBox = false;
  const place = (fillsHeight = filled) => {
    filled = fillsHeight;
    const s = container.style;
    const set = (p, v) => s.setProperty(p, v, queryBox ? "important" : "");
    for (const p of ["position", "left", "top", "width", "height"]) queryBox ? set(p, "unset") : s.removeProperty(p);
    const clip = container.parentElement !== document.body && container.parentElement ? promoted?.clip : null;
    if (promoted) {
      set("position", "absolute");
      set("left", (promoted.x - (clip?.[0] ?? 0)) + "px");
      set("top", (promoted.y - (clip?.[1] ?? 0)) + "px");
      // An absolute-only root leaves a 0 × 0 flow box. Keep right offsets
      // relative to the page without growing the island's in-flow height.
      set("width", promoted.width ? promoted.width + "px" : "100%");
      if (filled) set("height", promoted.height + "px");
    } else if (ink.some((v) => v > 0)) { // native grew the page by the ink outside the box: the container stays the box
      set("position", "absolute");
      set("left", ink[0] + "px");
      set("top", ink[1] + "px");
      // the box's width as native laid it out (`box`), not the page's less the ink at the time: the box can widen
      // later with no resize the page hears (chakra-ui.com's docs: ink [1, 0, 0, 0] while the box was 385 px, the
      // box then 402: the container stayed 385, the whole page 17 px too narrow)
      set("width", (boxWidth || page.width() - ink[0] - ink[2]) + "px");
      if (filled) set("height", (box || page.height() - ink[1] - ink[3]) + "px");
    } else if (filled) set("height", (box || page.height()) + "px"); // (the page's own: viewport.js)
  };
  // the island's box height as native laid it out (`box`): WebKit's viewport (innerHeight) follows the web view's
  // frame a few frames late, and reads part of it while the frame and the ink change, so a filled container sized by it
  // kept a stale height (shadcn-admin's `h-full` chart card cut to its header: ios-island-chart-collapse); 0: unknown.
  // Its width too: what the container takes while the page is grown by the ink (place)
  let filled = 0, box = 0, boxWidth = 0;
  let fixedViewport, fixedSize;
  return {
    check,
    // At mount the named query box takes the place of the page's empty host.
    // Clip one level above it, preserving its name and inline-size containment.
    useQueryBox(el) { container = el; queryBox = true; },
    promote(box, id) {
      // The renderer already mirrors native ancestors as display:contents.
      // Clip ordinary content at their shared scrollport without adding a DOM
      // node or reparenting live inputs. Fixed descendants keep the viewport.
      const port = container.parentElement;
      const c = box?.clip;
      if (port && port !== document.body && (c || promoted?.clip) && !c?.every((v, i) => v === promoted?.clip?.[i])) {
        port.style.cssText = c
          ? `all:unset!important;display:block!important;position:absolute!important;overflow:clip!important;left:${c[0]}px!important;top:${c[1]}px!important;width:${c[2]}px!important;height:${c[3]}px!important`
          : "display:contents!important";
      }
      // WebKit can change the fixed containing block after both resize events,
      // even reverting to the old size for a frame. Observe its actual size so
      // native hit targets follow the controls through those changes.
      if (webkit && box && !fixedViewport) {
        fixedViewport = document.createElement("nn-fixed-viewport");
        fixedViewport.inert = true;
        fixedViewport.setAttribute("aria-hidden", "true");
        fixedViewport.style.cssText = "all:initial!important;display:block!important;position:fixed!important;inset:0!important;"
          + "visibility:hidden!important;pointer-events:none!important;contain:strict!important";
        document.body.appendChild(fixedViewport);
        fixedSize = new ResizeObserver(soon);
        fixedSize.observe(fixedViewport);
      } else if (!box && fixedViewport) {
        fixedSize.disconnect();
        fixedViewport.remove();
        fixedViewport = fixedSize = undefined;
      }
      if (!box || !promoted || box.viewport?.some((v, i) => v !== promoted.viewport?.[i])) {
        measured = ready = false;
        popupReveal = null;
      }
      const scrolled = popupReveal && !popupReveal.moved && box.y !== promoted.y;
      returning = null;
      promoted = box;
      if (box) reached = false; // (the layer is the screen's: native ended the reach)
      place();
      // A selection can return the still-focused input to the card without
      // another focus event. Its last input rect was in screen coordinates.
      focusRings = null;
      if (!box && container.contains(document.activeElement)) {
        focusRings = new WeakMap();
        reportField?.();
      }
      // The scroll moved the anchor without scrolling the WebView's document.
      if (scrolled) {
        measured = false;
        popupReveal.moved = true;
        popupReveal.waiting = false;
        document.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
      requestAnimationFrame(check);
      // Chromium can paint several frames at screen width after the page
      // moves back. Wait for the card width before uncovering its first paint.
      if (!box && id != null) {
        returning = id;
        const until = performance.now() + 500; // native's snapshot timeout
        const painted = () => {
          if (returning !== id) return;
          if (boxWidth && Math.abs(page.width() - boxWidth - ink[0] - ink[2]) > 1) {
            if (performance.now() < until) requestAnimationFrame(painted);
            return;
          }
          requestAnimationFrame(() => { if (returning === id) post({ type: "inFlow", id }); });
        };
        requestAnimationFrame(painted);
      }
    },
    place,
    /** Native grew (or shrank back) the page by `[left, top, right, bottom]` around the island's box. */
    outset(sides) { ink = sides; place(); },
    /** Native laid the island's box out this tall and this wide (CSS px). */
    box(height, width) { box = height; boxWidth = width || 0; place(); },
    outside() { // as a press outside them: Radix's and Headless UI's outside-click listeners on the document
      const init = { bubbles: true, cancelable: true, composed: true, pointerType: "touch", isPrimary: true, button: 0 };
      const target = document.body;
      for (const type of ["pointerdown", "mousedown"]) target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, init));
      for (const type of ["pointerup", "mouseup", "click"]) target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, init));
    },
  };
}
