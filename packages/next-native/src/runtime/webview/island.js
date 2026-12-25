// The page of a web island (SPEC §12), in the WKWebView that ios/Runtime/WebIslands/NNWebIslandView.swift hosts or
// the WebView of android/runtime/kotlin/dev/nextnative/web/NNWebIslandView.kt, bundled with the real react-dom and the
// web island modules (src/compiler/web-islands.ts). Native drives it through `__nnWebIsland`'s functions, called over a
// channel only this document holds (`bridge`: never a script evaluated in whatever document the web view shows now),
// and listens on `webkit.messageHandlers.nn` (iOS) or on the MessagePort the Android shell posts to this page's main
// frame once it loaded (messages wait for it):
//   native → page: mount(json {module, export, props, html, attrs, body, style, ancestors, viewport, queries?, rootHas?}), update(propsJSON), theme(json {html, attrs}),
//                  viewport(json [width, height])   (the app screen's CSS viewport: viewport.js)
//                  (style: the container's CSS, the text the island inherits and its parent's flex context)
//                  style(css), reply(callId, ok, json), overlay(json {x, y, width, height} | null, id?), outside(), closeRequest(), blur(),
//                  outset(json [left, top, right, bottom]), box(height, width)   (the island's box: overlays.js)
//                  event(json), storage(json {key, value})   (native's window event / localStorage write: window-events.js)
//                  session(json [[key, value], …])   (the app's sessionStorage, the one tab's: window-events.js)
//                  ancestors(list [{tag, attrs}])   (the native ancestors' attributes now: setAncestors)
//                  rootHas(list [{tag, attrs}])   (what the app's `html:has(…)` rules find in its document now: rootHas)
//                  cookies(value, seq)   (document.cookie's copy of the app's cookies: cookies.js)
//                  (the props carry $nnRoute and $nnNav for next/navigation: next-navigation.js, $nnBoot the document's boot
//                  scripts, run once before the first render: boot.js, and $nnCtx and
//                  $nnNeeds for the React context of the native islands above: src/runtime/context-bridge.js)
//   page → native: {type: "ready", calls: 1} | {type: "size", height} | {type: "rendered", height} | {type: "log", level, message}
//                  | {type: "field", rect}   (the focused field's [x, y, width, height], null: none; fields.js)
//                  | {type: "metrics", width, fillsWidth, maxWidth, fillsHeight, grow, minHeight, empty, margins, body?}   (layout: islandMetrics;
//                    body: a whole-page island's <body> margin)
//                  | {type: "closeable", on}   (an open modal dialog, auto popover or CloseWatcher: Android Back closes it; closers.js)
//                  | {type: "bootWait"}  (external scripts still pending before the first render)
//                  | {type: "focused", on}   (the page has a focused element: a tap on native content blurs it; focus.js)
//                  | {type: "reveal", rect, popup?}  (native scrolls a Tab stop or field and popup into view: focus.js, overlays.js)
//                  | {type: "keyScroll", key}  (iOS: a forwarded key the focused element left unused scrolls around the island; focus.js)
//                  | {type: "inFlow", id}   (painted back in the card)
//                  | {type: "overlay", rects, promoted}   (portals and fixed boxes on screen: watchOverlays)
//                  | {type: "queries", answers}   (the style table's island queries: queries.js)
//                  | {type: "outset", ink, rects}   (in-flow content drawn outside the box: [l, t, r, b], its touch rects)
//                  | {type: "call", fn, args, callId, t}   (a function prop; `t` = Date.now() with sub-ms, for latency)
//                  | {type: "module", module, method, args, callId}   (a native module call: `__nnModules.call`; answered by reply)
//                  | {type: "body", key, body, contentType}  (a request's body, base64; bodies.js)
//                  | {type: "event", event} | {type: "storage", key, oldValue, newValue}   (window-events.js)
//                  | {type: "cookie", value, seq}   (document.cookie = value: cookies.js)
//                  | {type: "result", id, value}   (what a native call that asked for it returned: Android closeRequest)
//                  | {type: "error", kind, text, message, digest}   (`fail`: a render error; dev builds: every error, for the dev overlay)
// Props are JSON with {"$nnFn": path} for functions, {"$nnDate": iso} for dates and {"$nnEl": …} for React elements
// (src/runtime/web-proxy.js).
import { createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { callArgs } from "./args.js";
import { setRoute } from "./next-navigation.js";
import { watchDownloads } from "./downloads.js";
import { watchFields } from "./fields.js";
import { watchClosers } from "./closers.js";
import { watchFocus } from "./focus.js";
import { watchOverlays } from "./overlays.js";
import { watchQueries } from "./queries.js";
import { watchWindowEvents } from "./window-events.js";
import { watchCookies } from "./cookies.js";
import { setViewport } from "./viewport.js";
import { component, guarded, islandElement, reviver } from "./props.js";
import { provider, retry } from "./provide.js";
import { renderAfterBoot } from "./boot.js";

const post = bridge();
const now = () => performance.timeOrigin + performance.now();

/**
 * `modules`: module key -> () => its namespace; `connect` (bodies.js's connectBodies) gets the bridge first. `manifest`
 * (release builds, compiler/web-islands.ts): the url of islands-manifest.json; `modules` fills from it as islands need.
 */
export function startWebIslands(modules, connect, manifest) {
  if (connect) connect(post);
  const load = manifest ? loader(modules, manifest) : null;
  let container = document.getElementById("nn-island");
  let whole = false; // a whole-page island (hostStyle)
  const calls = new Map();
  const functions = new Map(); // path -> stable function, so effects depending on a callback do not re-run
  let nextCall = 1;
  let Component = null;
  const windowEvents = watchWindowEvents(post, log); // window events and localStorage shared with native (window-events.js)
  const cookies = watchCookies(post); // document.cookie: the app's store (cookies.js)
  const calling = watchFields(post); // typed text kept over a native round trip; the focused field's rect (fields.js)
  let root, scrollPort, portStyle, queries, rootsMeasured;
  const makeRoot = (target) => createRoot(target, {
    // Next's app router renders in <StrictMode> unless next.config reactStrictMode is false (compiler/next-config.ts
    // clientEnv): double renders and effects in development React, as in Chrome
    unstable_strictMode: process.env.__NEXT_STRICT_MODE_APP === true,
    // the render threw: nothing commits, the container is empty; it reports as rendered (nothing in flow: no room).
    // When it read a context native provides but had not sent (now, or in an earlier render native has not answered
    // yet: contextReads), it renders again with it: not an error yet.
    onUncaughtError: (e) => {
      if (reads.threw()) log(1, "next-native: the web island renders again with the context it read, once native sends it:", e);
      else fail("render", e); // release too: the error.tsx above the island takes over, else global-error.js
      committed();
    },
    // a boundary of the island's (or props.js's Guard) caught what may be such an error: its fallback would stay, so
    // the answer retries what is in it (only that: the island's state stays)
    onCaughtError: (e, info) => {
      if (reads.threw() && info && info.errorBoundary) caught.add(info.errorBoundary);
      if (process.env.NODE_ENV !== "production") fail("caught", e, info && info.errorBoundary);
      else log(3, e);
    },
    onRecoverableError: (e) => log(2, e),
  });

  const fn = (path) => {
    if (!functions.has(path)) {
      functions.set(path, (...args) => new Promise((resolve, reject) => {
        // A failed conversion rejects the promise without posting or starting a field round trip.
        const encoded = callArgs(args);
        const callId = nextCall++;
        const answered = calling();
        calls.set(callId, { resolve, reject, answered });
        try {
          post({ type: "call", fn: path, args: encoded, callId, t: now() });
        } catch (error) {
          if (calls.delete(callId)) answered();
          reject(error);
        }
      }));
    }
    return functions.get(path);
  };
  watchDownloads(fn("$nnDownload"));
  const revive = reviver(modules, fn, log);
  // a Server Action the island imports (compiler/server-actions.ts webServerActionStubs): native calls it
  window.__nnWebAction = (key, args) => fn("$nnAction")(key, args);
  // the app's native modules (src/runtime/modules.js's `call`), for package modules' web builds that run in a web
  // island (@next-native/core/secure-store's index.web.ts): settled by `reply`
  window.__nnModules = {
    call: (module, method, ...args) => new Promise((resolve, reject) => {
      const callId = nextCall++;
      // a failure {code, message} as modules.js's moduleError: "<module>.<method>: <message>" with its code
      const failed = (e) => reject(Object.assign(new Error(`${module}.${method}: ${e.message}`), { code: e.code || "E_MODULE" }));
      calls.set(callId, { resolve, reject: failed, answered() {} });
      post({ type: "module", module, method, args, callId });
    }),
  };

  let lastHeight = -1, lastMetrics = "", rendered = false, lastShift = "";
  let given; // <html>/<body>'s attributes as native gave them (mount, theme): pageBody
  const marks = {}; // the first mount's milestones (Date.now() ms), sent with the first `rendered`: the shell's timings
  // the roots' outer top and bottom margins are the island box's (`margins`, islandMetrics): the container is pulled up
  // by the top one (the page's viewport starts at the first root's border box) and its height is sent without them
  const shift = document.head.appendChild(document.createElement("style"));
  const layout = () => {
    const m = rendered ? islandMetrics(container, scrolled, !!scrollPort) : null;
    const [mt, mb] = m ? m.margins : [0, 0];
    if (`${mt},${mb}` !== lastShift) {
      lastShift = `${mt},${mb}`;
      if (scrollPort) scrollPort.style.setProperty("margin-top", -mt + "px", "important");
      else shift.textContent = mt ? `#nn-island{margin-top:${-mt}px!important}` : "";
    }
    const height = Math.ceil(container.getBoundingClientRect().height - mt - mb);
    if (height !== lastHeight) post({ type: "size", height: (lastHeight = height) });
    if (!m) return;
    rootsMeasured();
    swipeHolds();
    // a whole-page island: its page's <body> margin and background (MUI's CssBaseline `margin: 0` and its palette's
    // background, dark after its mode switch: Emotion's runtime CSS the native document never sees) are the native
    // <body>'s ([top, right, bottom, left]; a color, none when transparent)
    if (whole) [m.body, m.bodyBackground] = pageBody(given);
    const key = JSON.stringify(m);
    if (key === lastMetrics) return;
    lastMetrics = key;
    overlays.place(m.fillsHeight);
    post({ type: "metrics", ...m });
  };
  const overlays = watchOverlays(container, post, calling.report);
  const swipeHolds = watchSwipeHolds(post, () => scrollPort);
  const closeRequest = watchClosers(post); // Android Back as a close request (closers.js)
  const blur = watchFocus(post); // a tap on native content blurs the page's focused element (focus.js)
  const resized = new ResizeObserver(layout);
  // the content changed (a root added or gone, text): its max-content width may have, though no box size did
  let queued = false;
  const changed = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; layout(); overlays.check(); }); } };
  watchPage(changed);

  // `rendered` once React committed the render (a frame later: laid out), not a frame after asking for it: a page's
  // container is empty until then (its height 0), and a lazy module or a slow render commits later than that frame
  let asked = false; // once per render (a state change inside the island commits too)
  const committed = () => {
    if (!asked) return;
    asked = false;
    marks.commit ??= now();
    requestAnimationFrame(() => { rendered = true; marks.frame ??= now(); layout(); overlays.check(); post({ type: "rendered", height: lastHeight, marks }); });
  };
  // React context from the native islands above (src/runtime/context-bridge.js): `values` provided here (provide.js),
  // `wrap` the islands re-created around the island (outermost first), `held` the ids whose reads go back (contextReads)
  const reads = contextReads();
  // (a read in a render the island asked for itself, a menu it opened or what a Suspense held back: no commit of ours reports it)
  globalThis.__nnCtxRead = (c) => { if (reads.read(c && c.$nnId) && !asked) setTimeout(reads.report); };
  let island = null, own = "";
  const caught = new Set(); // boundaries to retry (onCaughtError)
  const render = renderAfterBoot(renderIsland, log, () => post({ type: "bootWait" }));
  const provide = provider(() => Promise.resolve().then(() => render()));
  function renderIsland(propsJSON) {
    // the screen's route and the native router (web-proxy.js), for next/navigation (next-navigation.js)
    const { $nnRoute, $nnNav, $nnCtx = {}, $nnNeeds, $nnBoot, ...props } = revive(propsJSON);
    setRoute($nnRoute, $nnNav);
    reads.props($nnCtx.held, $nnNeeds);
    // the same props again (a context's value came, the route changed): the same element, so only what reads those
    // renders, as under a provider in Chrome (`$nnRoute` follows the island's own props: web-proxy.js)
    const route = propsJSON.lastIndexOf('"$nnRoute":');
    const json = propsJSON.slice(0, route);
    if (!island || island.type !== Component || json !== own) { island = islandElement(Component, props); own = json; }
    let el = provide($nnCtx, island, $nnCtx.values && JSON.parse("{" + propsJSON.slice(route)).$nnCtx);
    for (const w of [...($nnCtx.wrap ?? [])].reverse()) {
      let type;
      try { type = component(modules, w.module, w.export); } catch (e) { log(2, "next-native: " + w.module + " cannot load in a web island:", e); }
      if (type) el = createElement(guarded(type, w.module, log), w.props, el);
      else log(2, "next-native: the web islands page has no " + w.module + "#" + w.export + " to provide its context");
    }
    asked = true;
    root.render(createElement(Committed, { done: () => { reads.report(); committed(); } }, el));
    for (const boundary of caught) retry(boundary);
    caught.clear();
  }

  // <html>'s theme (next-themes: the class, or an attribute such as data-theme, and `style="color-scheme: dark"`, which
  // WebKit draws form controls by: a select's chevron, checkboxes, date fields), as the native documents have it
  const deviceListeners = new Set();
  let device;
  window.__nnDevice = {
    read: () => device,
    subscribe(listener) {
      deviceListeners.add(listener);
      return () => deviceListeners.delete(listener);
    },
  };
  let themeAttrs = {};
  const theme = (m) => {
    const html = document.documentElement;
    html.className = m.html;
    const attrs = m.attrs ?? {};
    for (const name of Object.keys(themeAttrs)) if (!(name in attrs)) html.removeAttribute(name);
    for (const [name, value] of Object.entries(attrs)) html.setAttribute(name, value);
    themeAttrs = attrs;
    if (m.device) {
      device = m.device;
      html.setAttribute("data-nn-device", device.kind);
      deviceListeners.forEach((listener) => listener());
    }
  };

  // a mount or update runs once the modules it names are loaded (at once when they are), in the order they came
  let queue = null;
  const whenLoaded = (keys, run) => {
    if (!load || (!queue && keys.every((k) => k in modules))) return run();
    const step = queue = (queue || Promise.resolve()).then(() => load(keys)).then(run).catch((e) => log(3, e))
      .then(() => { if (queue === step) queue = null; });
  };
  const latest = latestRender(whenLoaded, render);

  const api = window.__nnWebIsland = {
    // dev: the page's CSS changed (a class used for the first time): the new islands.css in place of the old, so the
    // islands keep their state (a reload starts a map over); viewport.js reads a new <style> as it reads the link. The
    // page's own file by its path: the page's URL is the screen's (next-navigation.js showScreenURL), where a relative
    // "islands.css" is the app server's (next dev's 404 page put in place of the stylesheet); a non-ok answer keeps it
    css() {
      fetch("/__nn/web/islands.css", { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error("next-native: islands.css answered " + r.status);
        return r.text();
      }).then((text) => {
        const style = document.createElement("style");
        style.dataset.nnCss = "";
        style.textContent = text;
        const old = document.querySelector('link[href="/__nn/web/islands.css"], style[data-nn-css]');
        if (old) old.replaceWith(style);
        else document.head.append(style);
      }).catch((e) => log(3, e));
    },
    mount(json) {
      marks.mount ??= now();
      const m = JSON.parse(json);
      setViewport(m.viewport); // the app screen's viewport (viewport.js)
      theme(m);
      document.body.className = m.body;
      if (!root) {
        scrollPort = ancestors(container, m.ancestors);
        if (scrollPort) {
          container = scrollPort;
          portStyle = container.style.cssText;
          overlays.useQueryBox(container.parentElement);
        }
        root = makeRoot(container);
        queries = watchQueries(container, post);
        rootsMeasured = watchRoots(container, () => { if (rendered) layout(); });
        resized.observe(container);
      }
      rootHas(m.rootHas);
      whole = !m.ancestors?.length;
      hostStyle(container, m.style, whole, portStyle);
      given = pageAttrs();
      overlays.place();
      queries.set(m.queries);
      latest([m.module, ...(load ? needs(m.props) : [])], m.props, () => {
        marks.loaded ??= now();
        Component = component(modules, m.module, m.export);
        if (!Component) { log(3, "next-native: no web island " + m.module + "#" + m.export); return false; }
      });
    },
    update: (json) => latest(load ? needs(json) : [], json),
    // the app's cookies for document.cookie (cookies.js): at ready (null: no server, the page keeps its own jar), on a
    // store change, as the answer to write `seq`
    cookies: (value, seq) => cookies(value, seq),
    // the app screen's CSS viewport changed (a rotation, a size-class change): [width, height] (viewport.js)
    viewport: (json) => setViewport(JSON.parse(json)),
    // a theme toggle (NNDocument.setRootTheme) after the mount: the page restyles live, as the native page does
    theme: (json) => { theme(JSON.parse(json)); given = pageAttrs(); },
    // the text the island inherits from its native box (color, font…) after the mount: a theme change restyled it
    style(css) { hostStyle(container, css, whole, portStyle); overlays.place(); },
    // the island's box height (CSS px) as native laid it out: what a filled container (`h-full`) is sized to (overlays.js)
    box: (height, width) => overlays.box(height, width),
    // agents (`next-native type` on an nn-web element): into the focused field, else the page's first one, as typing does
    type(text) {
      const active = document.activeElement;
      const field = active && /^(INPUT|TEXTAREA)$/.test(active.tagName) ? active : document.querySelector("input, textarea");
      if (!field) return log(2, "next-native: no field to type into in this web island");
      field.focus();
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set;
      setter.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    },
    // agents (`next-native tap` into the page): the visible element `{text}` names (its rendered text, a submit / button
    // input's value or an aria-label: exact first, then containing, case-insensitive; the innermost, as native's) or
    // `{testid}` (data-testid); its box in the page's viewport (CSS px), null when none
    find(json) {
      const q = JSON.parse(json);
      const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const label = (e) => (e.tagName === "INPUT" && /^(submit|button|reset|image)$/i.test(e.type)
        ? e.value || e.alt || ({ submit: "Submit", reset: "Reset" })[e.type.toLowerCase()] || ""
        : e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().toLowerCase();
      const all = [...document.body.querySelectorAll("*")].filter(shown);
      const innermost = (hits) => hits.reduce((best, e) => (best && best.contains(e) ? e : best), hits[0]);
      let el;
      if (q.testid != null) el = all.find((e) => e.getAttribute("data-testid") === q.testid);
      else {
        const needle = String(q.text).replace(/\s+/g, " ").trim().toLowerCase();
        const labels = all.map((e) => [e, label(e)]);
        el = innermost(labels.filter(([, t]) => t === needle).map(([e]) => e))
          || innermost(labels.filter(([, t]) => t.includes(needle)).map(([e]) => e));
      }
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, tag: el.tagName.toLowerCase() };
    },
    // iOS agents' tap at a page point (native cannot hand WebKit a touch): the events Mobile Safari fires for a finger's
    // tap, on what is there: pointer and touch events, then (unless touchend was canceled) the mouse events and click
    // (into a same-origin iframe's document, as the finger's touch goes: a challenge page the page's own scripts framed;
    // another origin's frame is out of reach, as of any script of the page)
    touch(x, y) {
      let t = document.elementFromPoint(x, y), view = window;
      const sx = x, sy = y;
      for (let doc; t && t.tagName === "IFRAME" && (doc = (() => { try { return t.contentDocument; } catch { return null; } })()); ) {
        const r = t.getBoundingClientRect();
        x -= r.left + t.clientLeft; y -= r.top + t.clientTop;
        view = t.contentWindow;
        const inner = doc.elementFromPoint(x, y);
        if (!inner) break;
        t = inner;
      }
      if (!t) return false;
      const { PointerEvent, MouseEvent } = view;
      const at = { bubbles: true, cancelable: true, composed: true, view, clientX: x, clientY: y, screenX: sx, screenY: sy, button: 0 };
      const pointer = (type, o) => t.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 1, pointerType: "touch", isPrimary: true, width: 1, height: 1, ...o }));
      let touch = null;
      try { touch = new view.Touch({ identifier: 1, target: t, clientX: x, clientY: y, pageX: x + view.scrollX, pageY: y + view.scrollY, screenX: sx, screenY: sy }); } catch {}
      const touches = (type, list) => !touch || t.dispatchEvent(new view.TouchEvent(type, { ...at, touches: list, targetTouches: list, changedTouches: [touch] }));
      pointer("pointerover");
      pointer("pointerenter", { bubbles: false, cancelable: false });
      pointer("pointerdown", { buttons: 1, pressure: 0.5 });
      touches("touchstart", touch ? [touch] : []);
      pointer("pointerup", { pressure: 0 });
      pointer("pointerout");
      pointer("pointerleave", { bubbles: false, cancelable: false });
      if (!touches("touchend", [])) return true; // a canceled touchend: no mouse events, no click
      const mouse = (type, o) => t.dispatchEvent(new MouseEvent(type, { ...at, ...o }));
      mouse("mouseover");
      mouse("mousemove");
      const field = t.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
      if (mouse("mousedown", { buttons: 1, detail: 1 }) && field) field.focus();
      mouse("mouseup", { detail: 1 });
      mouse("click", { detail: 1 });
      return true;
    },
    // native moved the page to its overlay layer (the screen's viewport: {x, y, width, height} = the island's box in
    // it) for the portals and fixed boxes on screen, or back into the box (null)
    overlay: (json, id) => overlays.promote(JSON.parse(json), id),
    // native grew the page by the content's ink outside the box ([left, top, right, bottom] CSS px; `outset` message)
    outset: (json) => overlays.outset(JSON.parse(json)),
    // a touch outside the overlay's boxes went to the native page: what a browser's press outside does to them
    outside: () => overlays.outside(),
    // Android Back while the page reported {type: "closeable", on: true}: the newest modal dialog / auto popover /
    // CloseWatcher gets a close request, as in Chrome on Android (closers.js); false: none was open
    closeRequest: () => closeRequest(),
    // a tap on native content while the page reported {type: "focused", on: true}: its focused element blurs (focus.js)
    blur: () => blur(),
    // hardware Tab at the island's place in the native order, and Tab / Shift-Tab while it has focus (focus.js)
    focusEnter: (forward) => blur.enter(forward),
    tab: (forward) => blur.tab(forward),
    key: (key, shift) => blur.key(key, shift), // iOS: a hardware key at the page's focused non-field element (focus.js)
    event: windowEvents.event,
    storage: windowEvents.storage,
    session: windowEvents.session,
    ancestors: (list) => setAncestors(container, list, scrollPort),
    rootHas: (list) => rootHas(list),
    reply(callId, ok, json) {
      const call = calls.get(callId);
      calls.delete(callId);
      call?.answered();
      if (!call) return;
      let v;
      try { v = JSON.parse(json); } catch (e) { return call.reject(e); } // (else the call would wait forever)
      ok ? call.resolve(v) : call.reject(rejection(v));
    },
  };

  // a native call's rejection: a message, or {name, message} of the error thrown there (web-proxy.js `failed`), rebuilt
  // as the same built-in class (TypeError "Failed to fetch" from a Server Action) or an Error with the thrown one's name
  function rejection(v) {
    if (!v || typeof v !== "object") return new Error(v);
    const E = { TypeError, RangeError, SyntaxError, ReferenceError }[v.name] || Error;
    const e = new E(v.message);
    if (v.name && e.name !== v.name) e.name = v.name;
    if (v.code) e.code = v.code; // a native module's {code, message}
    return e;
  }

  for (const [level, name] of [[0, "log"], [1, "info"], [2, "warn"], [3, "error"]]) {
    const original = console[name];
    console[name] = (...args) => { log(level, ...args); original.apply(console, args); };
  }
  if (process.env.NODE_ENV !== "production") {
    // (no thrown value, e.g. "ResizeObserver loop completed with undelivered notifications.": no error, as Next's overlay: use-error-handler.js)
    addEventListener("error", (e) => { if (e.error) fail("uncaught", e.error); });
    addEventListener("unhandledrejection", (e) => fail("rejection", e.reason));
  } else {
    addEventListener("error", (e) => log(3, e.error || e.message));
    addEventListener("unhandledrejection", (e) => log(3, e.reason));
  }
  claimTouches();
  // native's calls: only to this document (bridge), to these functions (a page script replacing window.__nnWebIsland
  // changes nothing); `id`: the value goes back ({type: "result"})
  post.listen(([f, args, id]) => {
    let value = null;
    const name = f.startsWith("__nnWebIsland.") ? f.slice(14) : null;
    try {
      if (f === "window.open") window.open(...args); // iOS: the host page opens the next island's page (NNWebIslands)
      else if (name && Object.prototype.hasOwnProperty.call(api, name)) value = api[name](...args) ?? null;
      else log(3, "next-native: no web island function " + f);
    } catch (e) { log(3, e); }
    if (id != null) post({ type: "result", id, value });
  });
  post({ type: "ready", calls: 1 }); // calls: native's calls come over bridge's channel (a page before it: evaluated)
  globalThis.__nnStoresReady?.(); // the stores' hellos (stores.js), after "ready": native answers ready pages only
}

// Release builds: a module key's entry chunk and the chunks it needs (islands-manifest.json: [name, imports] per chunk
// the page's script does not have) are import()ed at once, dependencies first, on its first use; a page hosting several
// islands loads each chunk once and shares its modules.
function loader(modules, url) {
  const manifest = fetch(url).then((r) => r.json());
  const loading = new Map();
  return (keys) => Promise.all(keys.filter((k) => !(k in modules)).map((k) => {
    if (!loading.has(k)) {
      loading.set(k, manifest.then(({ files, islands }) => {
        if (!(k in islands)) return; // not a module of the page: what names it shows its children (props.js)
        const order = [], seen = new Set();
        const visit = (i) => { if (!seen.has(i)) { seen.add(i); files[i][1].forEach(visit); order.push(i); } };
        visit(islands[k]);
        return Promise.all(order.map((i) => import("./islands/" + files[i][0]))).then((ns) => { const m = ns[ns.length - 1]; modules[k] = () => m; });
      }).catch((e) => log(3, "next-native: " + k + " did not load in this web island:", e)));
    }
    return loading.get(k);
  }));
}

// The module keys a props JSON names: React elements of a module ({"$nnEl": {module}}, a settled promise's value
// included), module values ({"$nnRef": {module}}) and the native islands' providers re-created around the island ($nnCtx.wrap).
// The island's reads of the contexts native provides but did not send (`held`: React's useContext/use report a read,
// compiler/context-ids.ts): each goes back once through `$nnNeeds` (`report`: at the commit, when the render threw, or a
// task after a later render of the island's own),
// and native answers with props that send it: the island renders again with it. A render error (`threw`) with a read
// reported then, or earlier and not answered yet, is not the app's error yet: an island that read the context
// tolerantly at first (`useContext(Ctx) ?? "none"`, reported at the commit) and needs it in a later render (a mount
// effect's state change, in its own module or a component of its server children) throws before the answer arrives,
// where Chrome renders with the value. The answer renders the island again; an error then is the app's
// (island-error-boundary fix: probe /r2, /r3).
function contextReads() {
  let held = new Set(), needs = null;
  const seen = new Set(), pending = [], asked = new Set();
  const report = () => {
    if (!pending.length || !needs) return false;
    const ids = pending.splice(0);
    for (const id of ids) asked.add(id);
    needs(ids).catch(() => {});
    return true;
  };
  return {
    props(ids, report) { // native's props: the ids it still holds back (an asked one no longer held is answered)
      held = new Set(ids);
      needs = report;
      for (const id of asked) if (!held.has(id)) asked.delete(id);
    },
    read(id) { // whether it is to be reported
      if (!id || !held.has(id) || seen.has(id)) return false;
      seen.add(id);
      return pending.push(id) > 0;
    },
    report,
    threw: () => report() || asked.size > 0,
  };
}

// Renders that wait for their modules (whenLoaded): only the last one asked renders, with its props. The props a native
// island module's context reads re-send (web-proxy.js: every island of the module renders again with them) mostly arrive
// while the page still loads its modules for the mount: one render with them, not the mount's and then theirs (base-ui
// /menu: 11 pages). `ready` (the mount's module lookup) runs either way; false: nothing to render.
function latestRender(whenLoaded, render) {
  let asked = 0, props;
  return (keys, json, ready) => {
    const n = ++asked;
    props = json;
    whenLoaded(keys, () => { if (ready && ready() === false) return; if (n === asked) render(props); });
  };
}

function needs(json) {
  const keys = new Set();
  JSON.parse(json, (k, v) => {
    if (v && v.$nnEl && typeof v.$nnEl.module === "string") keys.add(v.$nnEl.module);
    if (v && v.$nnRef && typeof v.$nnRef.module === "string") keys.add(v.$nnRef.module);
    if (k === "$nnCtx" && v && Array.isArray(v.wrap)) for (const w of v.wrap) if (w && typeof w.module === "string") keys.add(w.module);
    return v;
  });
  return [...keys];
}

// The container's CSS from native (its box, its parent's flex context and the text it inherits). An island directly
// under <body> (no native ancestor: a whole-page island, such as a CSS-in-JS provider wrapping the page, MUI's
// AppRouterCacheProvider) gets the inherited text on <html>, in the page's first cascade layer: the page's own rules for
// <body> (MUI's CssBaseline in `@layer mui`, a global style, a preflight) then win as they do in the app's page, and
// without them the content still inherits the native text. Other islands keep it on the container, where an ancestor's
// text (`font-mono` around the island) has to reach the content (corpus-new-apps).
const INHERITED = /^(color|font(-.*)?|line-height|letter-spacing|word-spacing|text-(align|indent|transform|shadow|rendering)|white-space(-collapse)?|text-wrap(-mode|-style)?|direction|visibility|cursor|tab-size|hyphens|word-break|overflow-wrap|-webkit-text-(fill-color|stroke(-.*)?)|-webkit-font-smoothing)$/;
function splitHostStyle(css, whole, parse) {
  if (!whole) return { own: css, root: "" };
  const own = [], root = [];
  for (const [name, value, important] of parse(css)) (INHERITED.test(name) ? root : own).push(`${name}:${value}${important ? "!important" : ""}`);
  return { own: own.join(";"), root: root.join(";") };
}
function hostStyle(container, css, whole, portStyle) {
  const parse = (text) => {
    const st = document.createElement("i").style;
    st.cssText = text;
    return Array.from(st, (n) => [n, st.getPropertyValue(n), st.getPropertyPriority(n) === "important"]);
  };
  if (portStyle) {
    // Restore the scroll rules on a theme change. The native text and flex
    // context must override the mirror's all:unset!important reset.
    const margin = container.style.marginTop;
    container.style.cssText = portStyle;
    for (const [name, value] of parse(css)) container.style.setProperty(name, value, "important");
    if (margin) container.style.setProperty("margin-top", margin, "important");
    return;
  }
  const { own, root } = splitHostStyle(css, whole, parse);
  container.style.cssText = own;
  let sheet = document.getElementById("nn-host-text");
  if (!root && !sheet) return;
  if (!sheet) {
    sheet = document.createElement("style");
    sheet.id = "nn-host-text";
    document.head.insertBefore(sheet, document.head.firstChild); // the first layer declared: the lowest
  }
  sheet.textContent = `@layer nn-host{html{${root}}}`;
}

// Elements of the app's document that `html:has(…)` rules look for (NNWebIslandView.rootHas: {tag, attrs}): this page's
// <html> holds only the island, so they are mirrored in its <head> (never rendered, outside the body's structure), and
// `html:has([data-launch-sequence]) [data-site-nav] .text-cork-black` matches the island's burger as in the app's page.
let mirrors = null;
const INERT_NOT = /^(on|src|srcset$|href$|xlink:href$|poster$|action$|formaction$|data$|style$|background$|ping$|content$|http-equiv$)/i;
function rootHas(list) {
  if (!mirrors && !list?.length) return;
  if (!mirrors) { mirrors = document.createElement("nn-root-has"); mirrors.hidden = true; document.head.appendChild(mirrors); }
  mirrors.replaceChildren(...(list ?? []).flatMap((a) => {
    try {
      const el = document.createElement(a.tag);
      // (no attribute that loads or runs anything: the mirrors only match selectors)
      for (const [name, value] of Object.entries(a.attrs ?? {})) if (!INERT_NOT.test(name)) { try { el.setAttribute(name, value); } catch {} }
      return [el];
    } catch { return []; }
  }));
}

// The island's ancestors in the native document below <body> (outermost first: {tag, attrs}) as `display: contents`
// boxes around the container: rules through an ancestor (`.prose code`, `[data-slot=docs] pre`, `[dir=rtl] .x`) match as
// in the app's page; they lay nothing out (the container's CSS has the inherited text) and pass on no custom property.
function ancestors(container, list) {
  let host = document.body;
  for (const a of list ?? []) {
    let el;
    try { el = document.createElement(a.tag); } catch { continue; }
    for (const [name, value] of Object.entries(a.attrs ?? {})) { try { el.setAttribute(name, value); } catch {} }
    el.style.setProperty("display", "contents", "important");
    host.appendChild(el);
    host = el;
  }
  if (host === document.body) return;
  // Keep the entire mirror chain intact. The scroll port itself becomes
  // React's container, so its children are also the roots for queries, sizing
  // and mutation tracking. The query box owns the outside geometry.
  const outer = host.parentElement;
  if (outer && outer !== document.body && getComputedStyle(outer).containerType === "inline-size") {
    const saved = outer.style.cssText;
    const name = getComputedStyle(outer).containerName;
    outer.style.cssText = "all:unset!important;display:block!important;container-type:inline-size!important";
    outer.style.setProperty("container-name", name, "important");
    const cs = getComputedStyle(host);
    if (/^(auto|scroll)$/.test(cs.overflowX)) {
      const snap = cs.scrollSnapType, pad = cs.scrollPaddingInline, behavior = cs.overscrollBehaviorX;
      // Reuse the page's mount node when it can represent the port. Otherwise
      // keep the actual tag (e.g. <nav>), including its selector semantics.
      if (container.localName === host.localName) {
        container.removeAttribute("id");
        for (const attr of host.attributes) if (attr.name !== "style") container.setAttribute(attr.name, attr.value);
        host.replaceWith(container);
        host = container;
      } else container.remove();
      // When native gives the query box a definite height, pass it through
      // to percentage-height roots. Otherwise the port stays content-sized.
      host.style.cssText = "all:unset!important;display:block!important;height:100%!important;overflow-x:auto!important;scrollbar-width:none!important";
      host.style.setProperty("scroll-snap-type", snap, "important");
      host.style.setProperty("scroll-padding-inline", pad, "important");
      host.style.setProperty("overscroll-behavior-x", behavior, "important");
      return host;
    }
    outer.style.cssText = saved;
  }
  host.appendChild(container);
  // their custom properties are not the island's (as before): only its selectors match through them. An inherited
  // variable can make a length valid that resolves against the page's viewport, which is the island's box on Android
  // (shadcn-admin's kanban `h-[calc(100dvh-var(--dashboard-header-height))]`: 0 px, a feedback to nothing drawn)
  const own = getComputedStyle(container), base = getComputedStyle(document.body), reset = [];
  for (let i = 0; i < own.length; i++) {
    const p = own[i];
    if (p.startsWith("--") && own.getPropertyValue(p) !== base.getPropertyValue(p)) reset.push([p, base.getPropertyValue(p) || "initial"]);
  }
  if (!reset.length) return;
  // (through the CSSOM, not as text: a name here is unescaped, `--a\}body\{…` in an ancestor's style attribute)
  const sheet = document.head.appendChild(document.createElement("style")).sheet;
  const rule = sheet.cssRules[sheet.insertRule("#nn-island{}")].style;
  for (const [p, v] of reset) rule.setProperty(p, v);
}

function Committed({ done, children }) {
  useLayoutEffect(done);
  return children;
}

// The island's box in the app stands in for the component's root element(s), which the web page puts in the parent:
// native lays it out from what the content does there (NNWebIslandView.sizeThatFits, NNWebIsland.measure):
//   width        the content's max-content width (the container as a flex row sized max-content: an auto-width block
//                takes its content's width, as a flex item of the parent's row would)
//   fillsWidth   it grows with the space it is given (`w-full`, `flex-1`, a percentage): the available width
//   maxWidth     where such content stops growing (`w-full max-w-[384px]`): the box's max-width, 0: none
//   fillsHeight  the fraction of the container's height it fills (`h-full`): the island's height as a percentage of
//                its parent's, which resolves where the parent's is definite (CSS's percentage heights), 0: none
//   grow         in a column parent, the flex-grow of the roots (`flex-1`: chatbot's message list, whose content is all
//                absolutely positioned): the island's box grows as they would there, 0: none
//   margins      [top, bottom]: the space above the first in-flow root's border box and below the last one's (their
//                margins, collapsed with their children's as the page did): the island box's margins, which native
//                collapses with its siblings' as the roots' would (base-ui docs' Demo `margin-bottom: 24px` above a
//                heading); none when the content fills or grows into the height (that space is not a margin then),
//                none on a side whose root is inline-level (a <span>, an <svg>: the space is the line box's)
//   empty        nothing in flow (a closed dialog, `hidden md:flex`): no box (no gap, no :last-child), as on the web
// Each probe restores the container's own style before the frame, so nothing is drawn or observed in between.
// The elements of the page that scrolled (a scroll event's target): the probes below lay the container out at other sizes,
// and WebKit clamps a scroller's position at once in such a layout (Chromium on the lifecycle's next update), so the
// probes put their positions back (chatbot's message list, `absolute inset-0 overflow-y-auto` in a `flex-1` root: each
// streamed chunk re-measured the island and its stick-to-bottom list went back to the top on iOS).
// (A script's scroll is noted as it is set: its event comes a frame later, and a probe may run in between.) The scroll
// event of a position put back is the probes', not the page's: the page's listeners do not get it (the hook took it for
// the user's scroll and stopped following the reply), unless the page scrolled the element again meanwhile.
// The document's own position too: an island that scrolls with the native page (NNWebIslandView.scrollViewport) has
// its document scrolled, and a probe's short layout (max-content width) clamped it to the top.
const scrolled = new Set();
scrolled.restored = new Map(); // element (document: the page's position) -> [top, left] a probe put back
addEventListener("scroll", (e) => {
  const t = e.target, at = scrolled.restored.get(t);
  if (at) {
    scrolled.restored.delete(t);
    const [top, left] = t === document ? [window.scrollY, window.scrollX] : [t.scrollTop, t.scrollLeft];
    if (top === at[0] && left === at[1]) return void e.stopImmediatePropagation();
  }
  if (t instanceof Element) scrolled.add(t);
}, { capture: true, passive: true });
for (const name of ["scrollTo", "scroll", "scrollBy"]) {
  const original = Element.prototype[name];
  Element.prototype[name] = function (...args) { scrolled.add(this); scrolled.restored.delete(this); return original.apply(this, args); };
}
for (const name of ["scrollTop", "scrollLeft"]) {
  const d = Object.getOwnPropertyDescriptor(Element.prototype, name);
  if (d && d.set) Object.defineProperty(Element.prototype, name, { ...d, set(v) { scrolled.add(this); scrolled.restored.delete(this); d.set.call(this, v); } });
}

// What re-runs layout() besides the container's size: the content (a root added or gone, text), and for a whole-page
// island's <body> background (pageBody) what restyles the page without either: an attribute on <html>/<body> (next-themes'
// class, MUI's data-mui-color-scheme) and the system appearance (a `prefers-color-scheme` rule, MUI's System mode)
function watchPage(changed) {
  new MutationObserver(changed).observe(document.body, { childList: true, subtree: true, characterData: true });
  const attrs = new MutationObserver(changed);
  attrs.observe(document.documentElement, { attributes: true });
  attrs.observe(document.body, { attributes: true });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", changed);
}

// A whole-page island's <body> margin and background color as the app's CSS (and the page's runtime CSS) gives them: the
// page's own stylesheet (compiler/web-islands.ts, `#nn-page`) zeroes html/body margins and backgrounds for the island's
// box, so it is off for this read (a style recalc, no layout for px margins; on again in the same task, nothing drawn in
// between).
//
// The background only when something besides the app's built CSS sets it (island-page-white-flash): islands.css holds
// every route's sheets, another root layout's included (Edge's landing.css `body { background: #10110e }` on /login),
// while the native <body> takes the app's CSS from the sheets its route links (NNDocument.loadSheets). Still said by: an
// attribute the page put on <html>/<body> since native gave them theirs (`given`: next-themes' class, MUI's
// data-mui-color-scheme, an inline style), or a runtime CSS rule on <html>/<body> (MUI's Emotion: CssBaseline, its
// palette variables; `pageRuntimeRule`). `given` undefined: always. Never by turning islands.css off for a read: that
// style recalc starts the page's CSS transitions (Edge's inputs flashed white, 5 frames, on each layout).
function pageBody(given, attrs) {
  const own = document.getElementById("nn-page");
  if (own) own.disabled = true;
  const b = getComputedStyle(document.body);
  const margin = [b.marginTop, b.marginRight, b.marginBottom, b.marginLeft].map((v) => parseFloat(v) || 0);
  const clear = (c) => /^(transparent|rgba\(.*,\s*0\))$/.test(c);
  let bg = b.backgroundColor;
  if (own) own.disabled = false;
  if (!clear(bg) && given !== undefined && (attrs ?? pageAttrs)() === given && !pageRuntimeRule()) bg = "transparent";
  return [margin, clear(bg) ? undefined : bg];
}

// A root's own sizing can change with no resize and no content change: a class toggle (`max-w-[200px]` to
// `max-w-[360px]`), a state style (`focus-within:max-w-[360px]`, `data-[state=open]:w-full`), a transition. Once native
// applies the island's cap (islandMetrics `maxWidth`) the page cannot grow inside the box to trigger a measure, so the box
// kept the old cap (the root stayed 200 px wide where the web's is 360: eag-fix). The roots' own attributes, and focus,
// input and transition / animation ends inside the container, re-read the roots' computed sizing (a style read, no
// layout probe); `measure` runs only when it changed. (Ancestors' attributes: <html>/<body>, watchPage; descendants'
// only through focus and form state, `:focus-within` / `:has(:checked)`: no attribute watch on the whole tree.) Returns
// what layout() calls after each measure: the sizing it measured, and the roots now.
function watchRoots(container, measure) {
  let last = "", queued = false;
  const sizing = () => Array.from(container.children, (n) => {
    const cs = getComputedStyle(n);
    return [cs.display, cs.position, cs.width, cs.minWidth, cs.maxWidth, cs.flexGrow, cs.flexShrink, cs.flexBasis, cs.marginLeft, cs.marginRight].join(" ");
  }).join("|");
  // (read at the next frame, and once more a little later: on iOS the frame right after a tap's focusin sometimes still
  // had the old style, `:focus-within` not applied yet: the box stayed 200 pt in 2 of 7 first focuses)
  const read = () => { if (sizing() !== last) measure(); };
  let later = 0;
  const check = () => {
    clearTimeout(later);
    later = setTimeout(read, 250);
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; read(); });
  };
  const roots = new MutationObserver(check);
  for (const type of ["focusin", "focusout", "input", "change", "transitionend", "animationend"]) container.addEventListener(type, check, { capture: true, passive: true });
  return () => {
    last = sizing();
    roots.disconnect();
    for (const n of container.children) roots.observe(n, { attributes: true });
  };
}

// Whether a stylesheet besides islands.css and next-native's own has a rule on <html>/<body> that sets a background or
// a custom property (any @media / @layer / @supports: a rule that might apply counts)
function pageRuntimeRule() {
  const els = [document.documentElement, document.body];
  const skip = new Set(Array.from(document.querySelectorAll('#nn-page, #nn-host-text, link[href="/__nn/web/islands.css"], style[data-nn-css]'), (n) => n.sheet));
  const sets = (style) => Array.prototype.some.call(style, (p) => p.startsWith("background") || p.startsWith("--"));
  const on = (sel) => els.some((el) => { try { return el.matches(sel); } catch { return false; } });
  const has = (rules) => Array.prototype.some.call(rules, (r) => r.selectorText != null ? sets(r.style) && on(r.selectorText) : !!r.cssRules && has(r.cssRules));
  return Array.prototype.some.call(document.styleSheets, (sheet) => {
    if (skip.has(sheet) || sheet.disabled) return false;
    try { return has(sheet.cssRules); } catch { return false; } // another origin's sheet: unreadable
  });
}

// <html>'s and <body>'s attributes (class, data-*, style), one string: what pageBody compares with native's
function pageAttrs() {
  return [document.documentElement, document.body].map((el) => Array.from(el.attributes, (a) => a.name + "=" + a.value).sort().join(" ")).join("|");
}

function islandMetrics(container, scrollers = scrolled, scrollPort = false) {
  const kept = [];
  for (const el of scrollers) {
    if (!el.isConnected) scrollers.delete(el);
    else if ((el.scrollTop || el.scrollLeft) && container.contains(el)) kept.push([el, el.scrollTop, el.scrollLeft]);
  }
  const page = document.scrollingElement, pageY = page?.scrollTop, pageX = page?.scrollLeft;
  const style = container.style, saved = ["display", "width", "height", "position"].map((p) => [p, style.getPropertyValue(p), style.getPropertyPriority(p)]);
  const own = getComputedStyle(container), column = own.display.endsWith("flex") && own.flexDirection.startsWith("column");
  const set = (p, v) => style.setProperty(p, v, "important");
  const flow = [];
  for (const node of container.childNodes) {
    if (node.nodeType === 3) { if (node.data.trim()) flow.push(node); continue; }
    if (node.nodeType !== 1) continue;
    const cs = getComputedStyle(node);
    if (cs.display !== "none" && cs.position !== "absolute" && cs.position !== "fixed") flow.push(node);
  }
  if (!flow.length) return { width: 0, fillsWidth: false, maxWidth: 0, fillsHeight: 0, grow: 0, minHeight: 0, empty: true, margins: [0, 0] };
  // in a column parent (the container takes its flex context) a root grows into the height as a flex item there
  const grow = column ? Math.max(0, ...flow.map((n) => (n.nodeType === 1 ? parseFloat(getComputedStyle(n).flexGrow) || 0 : 0))) : 0;
  const extent = () => { // the in-flow content's left, right and bottom edges (margins included), from the container's corner
    const c = container.getBoundingClientRect();
    let left = Infinity, right = 0, bottom = 0;
    for (const node of flow) {
      let r, ml = 0, mr = 0, mb = 0;
      if (node.nodeType === 3) { const range = document.createRange(); range.selectNodeContents(node); r = range.getBoundingClientRect(); }
      else { r = node.getBoundingClientRect(); const cs = getComputedStyle(node); ml = parseFloat(cs.marginLeft) || 0; mr = parseFloat(cs.marginRight) || 0; mb = parseFloat(cs.marginBottom) || 0; }
      left = Math.min(left, r.left - ml - c.left);
      right = Math.max(right, r.right + mr - c.left);
      bottom = Math.max(bottom, r.bottom + mb - c.top);
    }
    return { left: Math.max(0, left), right, bottom };
  };
  const natural = extent().bottom;
  // (a block-level root's only: an inline one's space is its line box's, half-leading and strut, which the island's box has too)
  const box = container.getBoundingClientRect(), block = (node) => node.nodeType === 1 && !/^(inline|contents)/.test(getComputedStyle(node).display);
  const edge = (node, side) => block(node) ? node.getBoundingClientRect()[side] : null;
  const top = edge(flow[0], "top"), bottom = edge(flow[flow.length - 1], "bottom");
  const outer = [top === null ? 0 : Math.max(0, top - box.top), bottom === null ? 0 : Math.max(0, box.bottom - bottom)];
  set("position", "static");
  // The native box gets the port's available width. Measuring its scrolling
  // content as the box would give the WebView the full width of the track.
  let width = 0, fillsWidth = scrollPort, maxWidth = 0;
  if (!scrollPort) {
    set("display", "flex");
    set("width", "max-content");
    width = Math.ceil(extent().right * 100) / 100;
    set("width", width + 512 + "px");
    // wider than its max-content: the content's span, not its right edge (a root the parent centres, `items-center`, moves
    // right with the wider box without growing: a 240 px <canvas> was taken for filling and stretched to the column)
    const wide = extent();
    fillsWidth = wide.right - wide.left > width + 1;
    // a filling root that stops growing (`w-full max-w-[384px]`): its span is the same in a box 512 px wider still, so the
    // island's box is capped there, as the root is; the parent places that box (Edge's login form, `justify-center`: the
    // box took the whole row and the form sat at its left edge). A percentage root (`w-1/2`) grows on: no cap.
    if (fillsWidth) {
      set("width", width + 1024 + "px");
      const wider = extent();
      if (Math.abs((wider.right - wider.left) - (wide.right - wide.left)) < 1) maxWidth = Math.ceil((wide.right - wide.left) * 100) / 100;
    }
  }
  set("display", grow ? "flex" : "flow-root"); // flex-direction stays the container's (column)
  set("width", "100%");
  set("height", "4000px");
  const tall = extent().bottom;
  const fillsHeight = tall > natural + 1 && tall > 40 ? Math.min(1, Math.round(tall / 4) / 1000) : 0;
  // the content's height unfilled (the container's height auto), for content that fills or grows into the box: native
  // keeps the box at least that tall where the parent's height is auto, so the box does not feed the page its own 0
  // height back (react-resizable-panels' `h-full min-h-32` group, 0 px on iOS); for a growing root it is CSS's
  // min-height: auto of a flex item (shadcn's NavigationMenu `flex-1`: 0 px in a column of no definite height), none
  // when a growing root scrolls or sets a minimum of its own
  let minHeight = 0;
  if (grow || fillsHeight) {
    const auto = !grow || flow.every((n) => { const cs = n.nodeType === 1 && getComputedStyle(n); return !cs || !(parseFloat(cs.flexGrow) > 0) || cs.overflowY === "visible" && cs.minHeight === "auto"; });
    set("display", "flow-root");
    set("height", "auto");
    if (auto) minHeight = Math.ceil(extent().bottom);
  }
  for (const [p, v, priority] of saved) v ? style.setProperty(p, v, priority) : style.removeProperty(p);
  for (const [el, top, left] of kept) if (el.scrollTop !== top || el.scrollLeft !== left) { el.scrollTo(left, top); scrollers.restored?.set(el, [top, left]); }
  if (page && (page.scrollTop !== pageY || page.scrollLeft !== pageX)) { page.scrollTo(pageX, pageY); scrollers.restored?.set(document, [pageY, pageX]); }
  const margins = fillsHeight || grow ? [0, 0] : outer.map((v) => Math.round(v * 100) / 100);
  return { width, fillsWidth, maxWidth, fillsHeight, grow, minHeight, empty: false, margins };
}

// As in a browser, a touch that starts where CSS `touch-action` rules out vertical panning (react-colorful's
// `touch-action: none`), or whose touchstart or a touchmove was preventDefault()ed, does not scroll the page: native
// stops the scroll views around the island until the touch ends (a pan that began is cancelled). A prevented touchmove
// is how a press-and-hold drag takes the touch once it lifts (dnd-kit's TouchSensor after its delay; before, the page
// scrolled under the dragged row: reorder-followups). A prevented pointermove alone does not stop a pan in a browser
// (Safari scrolls under a crosshair handler that prevents every move: reorder-followups-skeptic), so it claims only on
// a page that also listens to touches non-passively (`blocking`): dnd-kit's PointerSensor beside its TouchSensor (the
// PointerSensor wins and prevents only pointermove; Safari's long press holds that page). (Bubble phase on window:
// after the page's own listeners.)
// A page with a non-passive touchstart / touchmove listener (dnd-kit's TouchSensor adds one to window) is answered
// first, as Chrome waits for such a listener before it scrolls: `pending` at the touchstart holds the scroll views
// (Android: they take the stream over at a later move once released; iOS cannot hand a pan back mid-touch, so it
// ignores it), the first touchmove claims it if the page prevented it, else releases it.
function claimTouches() {
  let claimed = false, pending = false, blocking = false;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (!blocking && (type === "touchmove" || type === "touchstart")) {
      const passive = opts !== null && typeof opts === "object" ? opts.passive : undefined;
      // (Chrome's and Safari's default on window / document / body is passive)
      const own = passive === false || (passive === undefined && this !== window && this !== document && this !== document.body);
      blocking = own;
    }
    // an element's own non-passive touch listener: its drag (swipeHolds)
    if ((type === "touchmove" || type === "touchstart") && this && this.nodeType === 1 && !(opts !== null && typeof opts === "object" && opts.passive === true)) touchOwners.add(this);
    return add.call(this, type, fn, opts);
  };
  const send = (c) => { claimed = c; pending = false; post({ type: "touch", claimed }); };
  const claim = (e) => {
    if (claimed || (e.pointerType && e.pointerType !== "touch")) return;
    if ((e.defaultPrevented && (blocking || e.type !== "pointermove")) || (e.type === "touchstart" && !pansY(e.target))) send(true);
    else if (e.type === "touchstart" && blocking && e.touches.length === 1) { pending = true; post({ type: "touch", claimed, pending }); }
    else if (e.type === "touchmove" && pending) send(false);
  };
  add.call(window, "touchstart", claim, { passive: true });
  add.call(window, "touchmove", claim, { passive: true });
  add.call(window, "pointermove", claim, { passive: true });
  const release = (e) => {
    if (!(claimed || pending) || e.touches.length) return;
    send(false);
  };
  add.call(window, "touchend", release);
  add.call(window, "touchcancel", release);
}

// Where the native back swipe must not start over the page (the router's content swipe, NNRouter.contentSwipeTakes: the
// same rule as for native boxes): a box whose `touch-action` rules out the finger moving right (a map's `touch-none`, a
// carousel's `pan-y`), a horizontal scroller, a range input, an element with its own non-passive touch listener (its
// drag). Elsewhere a swipe from the left over a web island goes back as over native content (Edge's /login form: only
// a touch in the screen's first 2-3 pt went back). Rects in the page's viewport (CSS px), sent when they change; the
// touch is judged by native at once, so they are known before it (a claim the page sends at touchstart came after the
// swipe had begun under load: juno-map-memory §7).
const touchOwners = new Set();
function watchSwipeHolds(post, port = () => null) {
  let last = "", timer = 0;
  const rightOK = (a) => a === "auto" || a === "manipulation" || a.includes("pan-x") || a.includes("pan-left");
  const holds = () => {
    const out = [];
    const walk = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none") return;
      const hold = !rightOK(cs.touchAction) || touchOwners.has(el) || (el.tagName === "INPUT" && el.type === "range")
        || (/^(auto|scroll)$/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1);
      if (hold) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) out.push([r.left, r.top, r.width, r.height].map((v) => Math.round(v)));
        return; // (what is inside is held too)
      }
      for (const c of el.children) walk(c);
    };
    if (document.body) walk(document.body);
    // Android's native mirror can stop a drag even without a scroll range
    // (overscroll-behavior: contain). Tell it when WebView owns this axis.
    const row = port();
    const message = { type: "holds", rects: out };
    if (row && row.scrollWidth > row.clientWidth + 1) message.scrollPort = true;
    const key = JSON.stringify(message);
    if (key !== last) { last = key; post(message); }
  };
  // (at most every 100 ms: a page that changes every frame, prices ticking, is not walked every frame)
  const soon = () => { if (!timer) timer = setTimeout(() => { timer = 0; holds(); }, 100); };
  addEventListener("scroll", soon, { capture: true, passive: true });
  return soon;
}

function pansY(el) {
  for (; el instanceof Element; el = el.parentElement) {
    const action = getComputedStyle(el).touchAction;
    if (action !== "auto" && action !== "manipulation" && !action.includes("pan-y")) return false;
  }
  return true;
}

// page → native: iOS the shell's script message handler `nn`; Android a port in a message the shell sends
// (WebView.postWebMessage, to this origin's main frame only; a port another frame of the page sends, its window the
// message's source, is not taken). native → page (`post.listen`): calls [function, args, id?] over a channel bound to
// this document, so none reaches a document that replaces it in the web view (a form's POST answer: same origin, it
// could define __nnWebIsland), even one native sent while the navigation was under way: iOS answers this document's
// `nnPull` messages (a WKScriptMessageHandlerWithReply: WebKit resolves the promise of the document that posted it, or
// drops the answer when that document is gone), Android posts to this document's end of the port.
function bridge() {
  // iOS opens later islands' pages with window.open from the first (NNWebIslands): each drops its opener, so a document
  // that replaces one of them (a form's POST answer: no bridge, NNWebIslands.admit) cannot call another page's functions
  try { window.opener = null; } catch {}
  const handlers = window.webkit && window.webkit.messageHandlers;
  let port = null;
  let run = null;
  const waiting = [];
  const inbox = [];
  const deliver = (calls) => { for (const c of calls) run ? run(c) : inbox.push(c); };
  addEventListener("message", (e) => {
    if (port || e.data !== "nn" || e.source !== null || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = (m) => deliver([JSON.parse(m.data)]);
    for (const m of waiting.splice(0)) port.postMessage(JSON.stringify(m));
  });
  // iOS: one pull answered at a time with the calls native has for this page (JSON [[function, args], …]); null: the
  // page no longer reaches native (it is being replaced or reloaded)
  const pull = () => handlers.nnPull.postMessage({ type: "pull" }).then((calls) => {
    if (calls == null) return;
    pull();
    deliver(JSON.parse(calls));
  }, () => {});
  const post = (message) => {
    if (handlers && handlers.nn) return handlers.nn.postMessage(message);
    if (port) port.postMessage(JSON.stringify(message));
    else waiting.push(message);
  };
  post.listen = (f) => {
    run = f;
    deliver(inbox.splice(0));
    if (handlers && handlers.nnPull) pull();
  };
  return post;
}

// Sets the attributes of the page's ancestor elements (`ancestors`: the `display: contents` chain from <body> to the
// container) to the native ancestors' now; a chain of another shape is left alone.
function setAncestors(container, list, scrollPort) {
  const chain = [];
  for (let e = scrollPort || container?.parentElement; e && e !== document.body; e = e.parentElement) chain.unshift(e);
  if (chain.length !== list.length || chain.some((e, i) => e.localName !== String(list[i].tag).toLowerCase())) return;
  chain.forEach((e, i) => {
    const t = list[i].attrs || {};
    for (const x of Array.from(e.attributes)) if (x.name !== "style" && !(x.name in t)) e.removeAttribute(x.name);
    for (const k in t) if (e.getAttribute(k) !== t[k]) e.setAttribute(k, t[k]);
  });
}

function log(level, ...args) {
  const text = args.map((a) => (a instanceof Error ? a.stack || String(a) : typeof a === "string" ? a : safeJSON(a))).join(" ");
  post({ type: "log", level, message: text });
}

// An error for native, which handles it as a native island's (NNWebIslandView, `error`): `render` (nothing in the page
// caught it: native applies the error.tsx above the island, else Next's overlay in dev; release pages send only this);
// dev builds also send `caught` (an error boundary of the island's own), `uncaught` (a window error: an event handler,
// a timer) and `rejection`. `text` is "Name: message" and the stack (WebKit's has no header line, V8's has), whose frames name the
// page's script `next-native://web/islands.js` on both platforms: Next's overlay maps no http(s) frame (Android's page
// is https://appassets…), and the CLI maps this one through the dev page's source map (cli/dev/stack-frames.ts).
function fail(kind, e, boundary) {
  const error = e instanceof Error;
  const head = error ? e.name + ": " + e.message : String(e);
  const stack = error ? String(e.stack || "").replace(/(nn-web:\/\/app|https:\/\/appassets\.androidplatform\.net)\/__nn\/web\//g, "next-native://web/") : "";
  const name = boundary && boundary.constructor && boundary.constructor.name;
  post({ type: "error", kind: kind === "caught" ? "caught " + (name || "boundary") : kind, text: stack.startsWith(head) ? stack : head + (stack ? "\n" + stack : ""),
    message: error ? e.message : head, digest: e && e.digest != null ? String(e.digest) : "" });
}

function safeJSON(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

