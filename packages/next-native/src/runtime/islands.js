// Islands runtime: owns the reconciler, island roots and event dispatch. Native-facing API (synchronous, JS thread):
//   __nnMountIsland(rootId, moduleRef, exportName, propsJSON, screenId?) -> handle
//   __nnUpdateIsland(handle, propsJSON)          an RSC refetch changed the island's props
//   __nnUnmountIsland(handle) / __nnUnmountScreen(screenId)
//   __nnFreezeRoute(key, routeJSON | null)       the island's page is parked for going back: it keeps this route
//                                                 (null: it is shown again and follows the screen's route); key: a
//                                                 handle, or "n<id>" for an island nested in server children
//   __nnRemount(keys, at)                         islands of a segment start over (Next's RedirectBoundary)
//   __nnParkIslands(keys) / __nnParkScreen(screenId, depth | null)   their page left the screen / is shown again: their
//                                                 effects clean up / run again, as in Next's hidden <Activity>
//   __nnPreload(refsJSON)                         evaluates client modules ahead of their first mount
//   __nnDispatch(viewId, eventName, payloadJSON) -> bitmask: 0 no handler | 1 handled, + 2 stopPropagation,
//     + 4 defaultPrevented (native bubbles: hit-test, then walk up ancestors whose $events contain the name until
//     it gets 2; 4 cancels the native default action, e.g. following an <a href>)
// With screenId, all islands of a screen share ONE React root and each island is a createPortal() into its native
// placeholder, so React context flows between islands exactly as on the web. Without it, one root per island.
// Every island renders inside its own error boundary: a throwing island (or an unknown module) shows its server
// children instead and leaves the other islands of the screen alone.
import { stylesChanged } from "./web/style-epoch.js";
import { cloneElement, Component, createElement, Fragment, startTransition, use, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Reconciler from "react-reconciler";
import { ContinuousEventPriority } from "react-reconciler/constants";
import { domErrorMessage, isDomGap, isOurs } from "./dom-errors.js";
import { gapReason, mounted, report, seen } from "./safety-net.js";
import { hostParent, installForms, op, runtime } from "./forms.js";
import { dispatchDocument, dispatchNative, FULLSCREEN } from "./dom-element.js";
import { forgetPromises, revivePromise } from "./promises.js";
import { createHostConfig, PARK } from "./host-config.js";
import { nativeTwin, setModuleKey, webComponent } from "./web-proxy.js";
import { hoists } from "./context-bridge.js";
import DefaultGlobalError from "./global-error.js";
import { countsAsInlineScript } from "./inline-script.js";
import { evaluate, fetchScript, scriptElement, scriptKind } from "./shims/next-script.js";
import { scrollFrom } from "./web/window.js";
import webFallback, { onWeb, webOnError, alwaysWeb } from "next-native:web-fallback"; // the build's: package client modules that become web islands when they throw; the modules the web islands page has (safety-net.js)
import { ActivityType, forgetScreenRoute, getRoute, IslandContext, MountContext, NavigationWaitContext, ParkedContext, RouteContext, routeHeld, screenRoute, SegmentDepthContext, SegmentSlotContext, subscribeRoute, takeHeldScroll } from "./route.js"; // also installs __nnSetRoute

import { unrecognizedAction } from "./action-error.js";

const g = globalThis;
// web/browser.js's (lazy; instrumentation-client's scripts, which load before startRuntime): imported there,
// next-script would be a launch chunk of its own
g.__nnScriptLoader = { fetchScript, scriptKind };
const CONTINUOUS_EVENTS = { onScroll: 1, onPointerMove: 1, onTouchMove: 1, onDrag: 1, onMouseMove: 1, onWheel: 1 };
const DISCRETE_INPUTS = new Set([
  "onPointerDown", "onPointerUp", "onPointerCancel", "onMouseDown", "onMouseUp", "onTouchStart", "onTouchEnd",
  "onTouchCancel", "onClick", "onDoubleClick", "onKeyDown", "onFocus", "onBlur", "onInput", "onChange", "onSubmit", "onReset",
]);
const LAYER_SUFFIX = / \[[^\]]+\] \([^)]+\)$/; // dev ids: "[project]/app/x.tsx [app-client] (ecmascript)"
const INTERNAL = Symbol.for("next-native.internal");
const tree = { hostParent };

/**
 * @param modules  registry: "[project]/app/x.tsx" -> () => module namespace (the first call evaluates the module)
 * @param idMap    prod Flight client-reference id -> registry key (dev ids are the key plus a layer suffix)
 */
export function startRuntime({ modules, idMap, prefixes = [], scripts: htmlScripts }) {
  const host = createHostConfig(g.__nn, mountScript);
  const reconciler = Reconciler(host.config);
  installForms(reconciler, host);
  // Fast Refresh (dev/refresh.js) gets scheduleRefresh through the DevTools hook; release builds drop this line
  if (process.env.NODE_ENV !== "production") reconciler.injectIntoDevTools();
  g.__nnRegistry = modules; // hot patches replace loaders in place

  const keyFor = (ref) => (typeof ref === "number" || /^\d+$/.test(ref) ? idMap[ref] : String(ref).replace(LAYER_SUFFIX, ""));
  setModuleKey(keyFor);
  // an island's error: logged, and counted by a Fast Refresh patch while it applies (dev/hot.js `__nnPatchErrors`: the
  // patch failed); other console.error lines (React DOM's warnings, dev/event-props.js) fail no patch, as on the web
  const failed = (...args) => { console.error(...args); if (process.env.NODE_ENV !== "production" && g.__nnPatchErrors) g.__nnPatchErrors.push(args); };
  const onUncaughtError = (e, info) => failed("[island uncaught]", e, info && info.componentStack);
  // `[island <module>]`: the island's own boundary (IslandBoundary) caught it and no error.tsx is above it, as Next's
  // root boundary would on the web (the dev shells open Next's overlay); `[caught <Boundary>]`: the app's own error
  // boundary, or an error.tsx above the island, caught it (the web: the fallback and the issues badge only; the dev
  // shells: the banner only). Render and effect errors reach a boundary; event handler errors never do ([uncaught]).
  const onCaughtError = (e, info) => {
    // a redirect (IslandBoundary `redirected`): Next's RedirectBoundary reports nothing (it opened Next's error overlay
    // in the dev shells)
    if (isRedirect(e)) return;
    const boundary = info && info.errorBoundary;
    const island = boundary instanceof IslandBoundary ? boundary.props.name : null;
    // Only a call that identifies the exact missing global assigned by the initializer. A
    // generic "undefined is not a function" cannot distinguish an unrelated application error.
    if (island != null && boundary.missingGlobals && e instanceof TypeError) {
      const call = /^(?:window|globalThis|self)\.([\w$]+) is not a function(?:\.|$)/.exec(e.message);
      if (call && boundary.missingGlobals.has(call[1]) && !(call[1] in g)) {
        console.warn("next-native: inline script unavailable during initialization of " + island, e);
        return;
      }
    }
    // a browser API islands lack (safety-net.js): no error.tsx or global-error.js takes it, as Chrome shows none;
    // componentDidCatch decides what the island shows and logs it
    if (island != null && safetyNet(boundary, e)) return;
    if (island && !boundary.shown && !boundary.props.web && !String(e?.digest || "").startsWith("NEXT_")) {
      g.__nnCompatibility?.([{ module: island.split("#")[0], owner: boundary.props.id || island,
        reason: "The client component failed during initialization (" + (e instanceof TypeError ? "TypeError" : e instanceof ReferenceError ? "ReferenceError" : "render error") + "). Its effects may not have run.",
        fix: 'Inspect the original error. For browser-only code use dom.browser for a non-visual SDK or "use web" for UI.' }]);
    }
    const handled = island != null && segmentError(boundary, e);
    const dom = domErrorMessage((island || "?").replace(/^\[project\]\//, ""), e);
    if (dom) failed(dom, "\n" + String((e && e.stack) || "").split("\n").slice(0, 8).join("\n")); // where: a library's frame
    else if (island && !handled) failed("[island " + island + "]", e, info && info.componentStack);
    else console.error("[caught " + (handled ? "error.tsx" : (boundary && boundary.constructor && boundary.constructor.name) || "boundary") + "]", e, info && info.componentStack);
  };
  // As Next's ErrorBoundary: the error.tsx above the island renders in place of its segment (native swaps it in,
  // NNScreenController/NNScreen.showClientError, after this commit); true when there is one. Next's own errors
  // (redirect()) are not error.tsx's; notFound() / forbidden() / unauthorized() show the nearest segment's HTTP fallback
  // (Next's HTTPAccessFallbackBoundary: not-found.tsx, the default 404 page). Native looks the island up in its screen:
  // the boundary's React root (the screen id `__nn.commit` gets; view ids are per screen, and the error can commit after
  // its event).
  // With no error.tsx above it, native shows global-error.js in place of the page (Next's root boundary, `global`:
  // NNScreenController/NNScreen.showGlobalError), unless the error is one of native's own gaps, where the island alone
  // stays empty (on the web the component works): an island that re-mounts as a web island (componentDidCatch, after
  // this), a DOM use (dom-errors.js), a client module the bundle lacks (an older app than its server).
  const segmentError = (boundary, e) => {
    const digest = e && e.digest != null ? String(e.digest) : "";
    const at = boundary.props.at;
    if ((digest.startsWith("NEXT_") && !digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")) || at == null || !g.__nn.islandError) return false;
    if (boundary.props.web && !boundary.webRendered) return false; // its native render threw: it re-mounts as its web island
    const root = rootOf(boundary._reactInternals);
    const global = !(e && e.$nnModule) && !isDomGap(e);
    // error.tsx and global-error.js get the thrown value itself, as Next's ErrorBoundary passes it (its class: a
    // Server Action's TypeError "Failed to fetch", an app's own Error subclass and its fields)
    // (kept only when global-error.js or an error.tsx takes it: a native gap after it must not replace the value)
    const before = thrown;
    thrown = { value: e, message: String((e && e.message) || e), digest };
    const taken = g.__nn.islandError(at, String((e && e.message) || e), digest, root, global) === true;
    if (!taken && !global) thrown = before;
    return taken;
  };
  const rootOf = (f) => {
    while (f && f.tag !== 3) f = f.return; // HostRoot
    return f && f.stateNode && f.stateNode.containerInfo ? f.stateNode.containerInfo.rootId : 0;
  };
  let thrown = null; // the value the last island error an error.tsx / global-error.js took threw (their `error` prop)
  const onRecoverableError = (e) => console.warn("[island recoverable]", e);

  // Next's app router renders in <StrictMode> unless next.config reactStrictMode is false (next-config.ts clientEnv):
  // strict roots double-invoke renders and effects in development React, as Chrome does under next dev
  const strict = process.env.__NEXT_STRICT_MODE_APP === true;
  function createRoot(rootId) {
    // 0.34: (containerInfo, tag (ignored: always concurrent), hydrationCallbacks, isStrictMode,
    //   concurrentUpdatesByDefaultOverride, identifierPrefix, onUncaughtError, onCaughtError, onRecoverableError,
    //   onDefaultTransitionIndicator). Without the error callbacks React re-throws from setTimeout.
    return reconciler.createContainer(containerFor(rootId), 1, null, strict, null, "nn" + rootId + "-",
      onUncaughtError, onCaughtError, onRecoverableError, () => {});
  }

  // React re-creates a portal whose containerInfo object changed (identity), so each native view id keeps one.
  const containers = new Map();
  function containerFor(rootId) {
    let c = containers.get(rootId);
    if (!c) containers.set(rootId, (c = { rootId }));
    return c;
  }

  // dev, load(): the module comes with the islands rebuild in flight. Thrown while rendering, a thenable that never
  // settles suspends the screen's React root (no Suspense boundary above an island): nothing of that screen commits,
  // so its islands keep showing their server children (as before JS mounts them) until the islands reload mounts the
  // screen once, with the module. Not an error: IslandBoundary never sees it.
  const HELD = { then() {} };
  // A patch of new client modules (compiler/islands-dev.ts' `added` module) wakes the roots it suspended: React renders
  // them again, now with the modules (React pings a thrown thenable once per throw; a screen that never mounted: native
  // mounts it, NNIslandsRuntime.mountHeld).
  if (process.env.NODE_ENV !== "production") {
    const waiting = [];
    HELD.then = (wake) => { waiting.push(wake); };
    g.__nnModulesAdded = () => waiting.splice(0).forEach((wake) => wake());
  }
  let heldModule = false; // a render threw HELD (renderIsland leaves such a screen suspended whole, as above)
  const Held = () => { heldModule = true; throw HELD; }; // a held module's export passed as a value ($nnRef), when it renders
  // A loader evaluates its module on first use (release bundles: the module's chunk), so JS grows with the screens shown.
  function loaderFor(moduleRef, key) {
    // dev: a library's client module (a Base UI part) by its directory (compiler/base-ui.ts)
    const prefix = !modules[key] && prefixes.find(([p]) => String(key).startsWith(p));
    // (Next's default global error, for an island's error no error.tsx or global-error.js takes: native showGlobalError)
    return modules[moduleRef] || modules[key] || (prefix && prefix[1]) || (key === "next-native/global-error" && (() => ({ default: DefaultGlobalError })));
  }
  function load(moduleRef) {
    const key = keyFor(moduleRef);
    const loader = loaderFor(moduleRef, key);
    // dev: a package's client module joins the bundle once next dev compiled a route that renders it (its manifest),
    // so a route's first visit can need one before the rebuild lands. Native asks the companion (the dev clients'
    // missingModule, by registry key): "" = hold (HELD; the islands reload the rebuild brings mounts the screen once),
    // else why it will not come (the build error); release shells answer nothing
    if (!loader) {
      const why = g.__nn && g.__nn.missingModule ? g.__nn.missingModule(String(key ?? moduleRef)) : null;
      if (why === "") { heldModule = true; throw HELD; }
      throw Object.assign(new Error("next-native: unknown client module " + moduleRef + (why ? ": " + why
        : process.env.NODE_ENV !== "production" ? " (not in the dev islands bundle)" : "")), { $nnModule: true });
    }
    return loader();
  }

  function resolveComponent(moduleRef, exportName) {
    const mod = load(moduleRef);
    // Flight export semantics: "*" = namespace, "" = CJS default interop, else a named export
    const C = exportName === "*" ? mod : exportName === "" ? (mod.__esModule || mod.default ? mod.default : mod) : mod[exportName];
    if (C === undefined) throw Object.assign(new Error("next-native: " + moduleRef + " has no export " + exportName), { $nnModule: true });
    // given to a web island, its element crosses as the web islands page's copy of the module (web-proxy.js)
    const key = keyFor(moduleRef);
    if (exportName !== "*" && exportName !== "" && modules[key] && !(C && C.$nnWeb)) nativeTwin(C, key, exportName, false);
    return C;
  }

  const isRedirect = (e) => !!e && String(e.digest).startsWith("NEXT_REDIRECT;");
  const redirectLoops = new Map(); // an island's redirect (placeholder id, digest) -> when it started over after it (the last 5 s)
  let remounts = 0;
  class IslandBoundary extends Component {
    static contextType = ParkedContext;
    constructor(props) {
      super(props);
      this.state = { failed: false, mount: 0, web: false };
    }
    static getDerivedStateFromError(e) {
      seen(e);
      return isRedirect(e) && e.handled ? { mount: ++remounts } : { failed: true };
    }
    // Next's RedirectBoundary (one around each segment) renders its segment anew after a redirect: a Server Action's
    // (`handled`: native already navigated), or redirect() in a render once its navigation ended (`$nnDone`,
    // shims/next-navigation.js; the island is empty until then, as Next's HandleRedirect). The island starts over here,
    // the segment's other islands and server-rendered fields natively (`__nn.remountSegment`, then `__nnRemount`). An
    // island on a page parked for going back waits until it shows again; one that redirects again and again (a layout's
    // that does on its own target too, an app that is offline) stays empty after three times.
    redirected(e) {
      const { at } = this.props;
      const native = () => { if (at != null && g.__nn.remountSegment) g.__nn.remountSegment(at, rootOf(this._reactInternals)); };
      if (e.handled) return native();
      this.resume = () => {
        if (this.gone || this.context) return;
        this.resume = null;
        const loop = at + " " + e.digest, now = Date.now(), times = (redirectLoops.get(loop) || []).filter((t) => now - t < 5000);
        if (times.length >= 3) return console.warn("next-native: redirect() in " + this.props.name + " keeps redirecting: " + e.digest);
        if (redirectLoops.size > 32) for (const [k, ts] of redirectLoops) if (ts.every((t) => now - t >= 5000)) redirectLoops.delete(k);
        redirectLoops.set(loop, [...times, now]);
        this.setState({ failed: false, mount: ++remounts });
        native();
      };
      if (e.$nnDone) e.$nnDone.then(() => { this.settled = true; if (this.resume) this.resume(); });
    }
    componentDidMount() { this.gone = false; if (!this.state.failed) this.shown = true; }
    componentWillUnmount() { this.gone = true; }
    componentDidUpdate() { if (!this.state.failed) this.shown = true; if (this.settled && this.resume) this.resume(); }
    // A package's client module the DOM scan says needs a DOM renders natively first (it may only use the DOM when
    // opened); when it throws, the island re-mounts as its web island (MUI's components on Emotion). Decided by what
    // this boundary rendered (`webRendered`: Island renders the web island once its module is hoisted), not by the
    // hoist set now: a second instance of the module that threw natively in the same pass (MUI's Link and Typography
    // twice on a page) finds it hoisted by the first and re-mounts too (it was shown as an app error: global-error.js).
    componentDidCatch(e) {
      if (isRedirect(e)) { this.settled = false; return this.redirected(e); }
      const { web } = this.props;
      if (this.retry && this.retry.error === e) {
        this.retry = null;
        g.__nnCompatibility?.([{ module: this.props.id.split("#")[0], owner: this.props.id,
          reason: "dom.webOnError " + this.props.id + " failed on first native render. Retrying once as a web island.",
          fix: 'Inspect the original error in development or provide a .native.tsx variant.' }]);
        if (process.env.NODE_ENV !== "production") console.warn("next-native: dom.webOnError " + this.props.id + " failed on first native render. Retrying once as a web island.", e, e && e.stack);
        return this.setState({ failed: false, mount: ++remounts, web: true, passOn: null });
      }
      if (!web && this.state.failed && this.gap && this.gap.error === e) return this.fallBack(this.gap);
      if (!this.state.failed || !web || this.webRendered) return;
      if (!hoists.has(web)) {
        hoists.add(web);
        g.__nnCompatibility?.([{ module: web, owner: this.props.id, reason: "client component " + web + " threw natively; it renders as a web island.",
          fix: 'Use "use web" or a .native.tsx variant.' }]);
        if (process.env.NODE_ENV !== "production") console.warn("next-native: client component " + web + " threw natively; it renders as a web island (its DOM use, the build's DOM scan)");
      }
      this.setState({ failed: false, mount: ++remounts });
    }
    // The safety net (safety-net.js): its error is a browser API islands lack. Nothing of it committed yet (`shown`: its
    // first render failed, so no effect ran and it has no state): it renders again as its web island, if the web islands
    // page has its module. Otherwise its server children stay in its spot and its next mount is its web island.
    fallBack({ why, error }) {
      const { id } = this.props, available = onWeb.has(id.slice(0, id.lastIndexOf("#")));
      if (!this.shown && available) {
        report(id, why, "it renders as a web island in its spot", error);
        return this.setState({ failed: false, mount: ++remounts, web: true });
      }
      if (available) learned.add(id);
      report(id, why, (this.shown ? "it failed after it was shown natively (its effects ran), so it keeps its server children until it mounts again" : "it keeps its server children")
        + (available ? "; its next mount renders as a web island" : "; the web islands page lacks its module (a build with it recorded adds it)"), error);
    }
    render() {
      if (this.state.failed) return this.props.fallback;
      this.webRendered = !!this.props.web && hoists.has(this.props.web);
      const children = this.state.web ? cloneElement(this.props.children, { web: true }) : this.props.children;
      return createElement(Fragment, { key: this.state.mount }, children);
    }
  }
  // An island's error that is a browser API islands lack (safety-net.js), with why; kept on its boundary for
  // componentDidCatch, which follows onCaughtError in the same commit.
  const learned = new Set(); // module#export: failed after it was shown; its next mounts are web islands
  const canRetry = (boundary, e) => boundary.props.retry && !boundary.shown && !boundary.state.web && !String(e && e.digest).startsWith("NEXT_");
  function safetyNet(boundary, e) {
    if (boundary.props.web) return false; // a package module the DOM scan listed: it re-mounts as before (componentDidCatch)
    // A configured client entry has its own web copy. Only a failed initial render is safe to replay. Preserve
    // Next control flow and never feed an application exception into the persistent DOM gap record.
    if (canRetry(boundary, e)) {
      boundary.retry = { error: e };
      return true;
    }
    if (boundary.state.web) return false;
    const why = gapReason(e);
    boundary.gap = why ? { error: e, why } : null;
    return !!why;
  }

  // On the web an island is no boundary: what a client component inside an app's own error boundary throws (a class
  // with getDerivedStateFromError / componentDidCatch in an island above it: the server tree's
  // `<Boundary><Form/></Boundary>`, react-error-boundary) reaches that boundary first, unless a segment between them
  // takes it (Next's ErrorBoundary of an error.tsx, its HTTPAccessFallbackBoundary for notFound() / forbidden() /
  // unauthorized(): a layout's `<Sentry.ErrorBoundary>{children}</…>` above a page with an error.tsx). Native names
  // what the segments between the island and the boundary's island have (`__nn.boundariesBetween`: "error" and the
  // fallbacks' statuses, comma-separated); the island keeps those errors (its boundary hands them to native,
  // `segmentError`; any segment between takes a redirect, "redirect": Next's RedirectBoundary) and passes the rest on,
  // but the Server Action redirect native already followed (its re-mount). An island that may re-mount as its web island (`web`) keeps its own boundary. Decided once per mount: a fiber's
  // ancestors (and the segments between two mounted islands) do not change.
  const passOnClasses = new Map();
  function passOnBoundary(kept) {
    let C = passOnClasses.get(kept);
    if (C) return C;
    const keeps = new Set(kept.split(","));
    C = class PassOnBoundary extends IslandBoundary {
      static getDerivedStateFromError(e) {
        const digest = e && e.digest != null ? String(e.digest) : "";
        seen(e);
        if (isRedirect(e) && e.handled) return { mount: ++remounts };
        if (isOurs(e)) return { failed: true }; // a browser API islands lack: the island's own (safety-net.js), not the app's boundary
        const http = digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;") ? digest.slice(25) : null;
        if (keeps.has(http ?? (isRedirect(e) ? "redirect" : digest.startsWith("NEXT_") ? null : "error"))) return { failed: true };
        // Only the instance knows whether native children have committed. Decide before committing a
        // fallback so a later render error still reaches the app boundary in the same render.
        return { failed: true, passOn: { error: e } };
      }
      render() {
        const { passOn } = this.state;
        if (passOn && !canRetry(this, passOn.error)) throw passOn.error;
        return super.render();
      }
    };
    passOnClasses.set(kept, C);
    return C;
  }
  // The boundary for an island: its own, or one passing on to an app's boundary above it.
  const boundaryFor = (fiber, at) => {
    let f = fiber && fiber.return;
    for (; f; f = f.return) {
      const t = f.tag === 1 && f.type; // ClassComponent
      if (t && !t[INTERNAL] && (typeof t.getDerivedStateFromError === "function" || typeof (t.prototype && t.prototype.componentDidCatch) === "function")) break;
    }
    if (!f) return IslandBoundary;
    let above = f;
    while (above && above.type !== IslandGate) above = above.return; // the island the app's boundary renders in
    const kept = above && at != null && g.__nn && g.__nn.boundariesBetween ? g.__nn.boundariesBetween(at, above.memoizedProps.at, rootOf(above)) : "";
    return passOnBoundary(typeof kept === "string" ? kept : "");
  };
  class IslandGate extends Component {
    render() {
      if (this.boundary === undefined) this.boundary = this.props.web ? IslandBoundary : boundaryFor(this._reactInternals, this.props.at);
      return createElement(this.boundary, this.props);
    }
  }

  // Resolved while rendering, so an unknown module or export is caught by the island's boundary. A component that
  // provides a context a web island inside it reads, with a value that cannot cross, renders as a web island of itself
  // (context-bridge.js `hoist`).
  const hoistedTypes = new Map();
  function Island({ moduleRef, exportName, props, web }) {
    const key = keyFor(moduleRef) + "#" + exportName;
    const [early] = useState(() => (mounted(key), learned.has(key))); // (safety-net.js: it failed after it was shown, earlier this run)
    let type;
    if (useSyncExternalStore(hoists.subscribe, () => hoists.has(key)) || web || early) {
      type = hoistedTypes.get(key);
      if (!type) hoistedTypes.set(key, (type = webComponent(keyFor(moduleRef), exportName)));
    } else {
      // next/script's beforeInteractive src scripts load first. Call use() on every native render once there
      // was a load, even after it settled (React expects a suspended component to read it again).
      if (bootLoad) use(bootLoad);
      type = resolveComponent(moduleRef, exportName); // HELD suspends the screen (load)
    }
    if ("serverProvidedParams" in props) { // a "use client" page.tsx / layout.tsx (the builders unwrap Next's roots)
      const { serverProvidedParams, ...rest } = props;
      return createElement(ClientRoot, { type, provided: serverProvidedParams, props: rest });
    }
    return createElement(type, props);
  }
  Island.$nnIsland = keyFor;

  // Next's ClientPageRoot / ClientSegmentRoot: the server's `serverProvidedParams` ({params, searchParams}; a layout
  // gets params only; null with Cache Components: the route's own) become the component's `params` / `searchParams`
  // props as promises (Next's createClientParams), fulfilled thenables React's use() reads without suspending.
  const fulfilled = (value) => Object.assign(Promise.resolve(value), { status: "fulfilled", value });
  const parsedQuery = (search) => {
    const out = {};
    for (const [k, v] of new URLSearchParams(search || "")) out[k] = k in out ? [].concat(out[k], v) : v;
    return out;
  };
  function ClientRoot({ type, provided, props }) {
    const latest = useSyncExternalStore(subscribeRoute, getRoute);
    const route = useContext(RouteContext) ?? latest;
    const params = provided ? provided.params : route.params;
    const search = provided ? provided.searchParams : parsedQuery(route.search);
    const key = JSON.stringify([params, search]);
    const value = useMemo(() => ({ params: fulfilled(params ?? {}), ...(search === undefined ? {} : { searchParams: fulfilled(search) }) }), [key]);
    return createElement(type, { ...props, ...value });
  } // context-bridge.js finds islands (and their modules) in the fiber tree
  // the dev inspector's owner chains end at the island's own component (dev/inspect.js)
  Island[INTERNAL] = IslandBoundary[INTERNAL] = IslandGate[INTERNAL] = true;

  function island(moduleRef, exportName, rawProps, key, at) {
    const { $nnDepth = 0, $nnInSlot = null, ...props } = revive(rawProps || {});
    const isSlot = (c) => c && c.type === "nn-slot";
    const kids = props.children;
    // the server children (one slot, or a slot per React child: native NNIslandScreen)
    const children = isSlot(kids) ? kids : Array.isArray(kids) && kids.length && kids.every(isSlot) ? kids : null;
    const safe = (c) => safeSlots.get(c) || c;
    const slot = children && (Array.isArray(children) ? children.map(safe) : safe(children));
    return createElement(SegmentDepthContext.Provider, { key, value: $nnDepth },
      createElement(SegmentSlotContext.Provider, { value: $nnInSlot },
        createElement(IslandGate, { name: String(moduleRef), id: keyFor(moduleRef) + "#" + exportName, fallback: slot, at, retry: webOnError.has(keyFor(moduleRef)), web: webFallback.has(keyFor(moduleRef)) ? keyFor(moduleRef) + "#" + exportName : null },
          createElement(Island, { moduleRef, exportName, props, web: alwaysWeb.has(keyFor(moduleRef)) }))));
  }

  // Props from the native Flight decoder: plain JSON plus markers for values JSON cannot carry:
  //   {"$nnSlot": <negative view id>, "islands": [{at, module, export, props}], key?}  server-rendered children:
  //       native already rendered them into view $nnSlot; islands nested inside are portalled so context flows into
  //       them; an array of keyed slots when two or more React children render something (one per child), `key` on a lone
  //       child of an array (its place: React keeps it when a second child renders)
  //   {"$nnEl": {module, export, props, key?}}   a client element passed as a prop value
  //   {"$nnEl": {tag, props, key?}}              a host element passed as a prop value (only host elements and text in
  //                                                it: Base UI's `render={<a href="/" />}`); children in props.children
  //   {"$nnRef": {module, export}}               a client module's export passed as a value (not rendered)
  //   {"$nnDate": "<ISO>"}                        Flight Date
  //   {"$nnError": {message, digest?, thrown?}}   the error an error.tsx boundary caught (thrown: global-error.js's,
  //                                                the value the island threw)
  //   {"$nnCall": "refresh" | "reset"}            a function calling __nn[name]() (error.tsx retry / reset)
  //   {"$nnAction": id, "bound"?: [...]}          a Server Action (bound arguments in React's reply encoding): actions.js
  //   {"$nnPromise": row, status, value|reason}  a promise a Server Component passed unawaited (`$@`): promises.js
  //   {"$nnId": key, ...} / {"$nnCycle": key}    an object that holds a reference to itself, and that reference (a
  //                                                cycle: native FlightTreeBuilder `Cycle`)
  //   {"$nnId": key, "$nnArr": [...]}             an array that holds a reference to itself
  //   "$undefined"
  const cycles = new Map(); // (one island's props: renderIsland clears it)
  function revive(value) {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === "object") {
      if (value.$nnEl) {
        const e = value.$nnEl;
        if (typeof e.tag === "string") { // the children as createElement's arguments: static, no key warning
          const { children, ...props } = revive(e.props || {});
          if (e.key != null) props.key = e.key;
          return children === undefined ? createElement(e.tag, props) : createElement(e.tag, props, ...[].concat(children));
        }
        const { $nnDepth, $nnInSlot, ...props } = revive(e.props || {});
        // the component's own element, so that what receives it can clone it with more props (Base UI's
        // `render={<Link href="/new" />}` gets the part's className and children); an unknown module throws while
        // rendering instead, inside the island's error boundary
        let type;
        try { type = resolveComponent(e.module, e.export); } catch { return createElement(Island, { key: e.key, moduleRef: e.module, exportName: e.export, props }); }
        return createElement(type, e.key == null ? props : { ...props, key: e.key });
      }
      if (value.$nnRef) { try { return resolveComponent(value.$nnRef.module, value.$nnRef.export); } catch (e) { if (e === HELD) return process.env.NODE_ENV === "production" ? Held : ((ref) => function HeldRef(props) { return createElement(resolveComponent(ref.module, ref.export), props); })(value.$nnRef); throw e; } }
      // (dev: resolved again when it renders, so the render a patch of new modules wakes, __nnModulesAdded, finds it)
      if (typeof value.$nnPromise === "string") return revivePromise(value, revive, promiseScope);
      if (typeof value.$nnDate === "string") return new Date(value.$nnDate);
      if (value.$nnError) {
        const { message, digest = "" } = value.$nnError;
        if (thrown && (value.$nnError.thrown || (thrown.message === message && thrown.digest === digest))) return thrown.value;
        // native's own (a server-rendered form's post that got no answer: NNServerActions.submit): fetch()'s TypeError
        const E = message === "Failed to fetch" && !digest ? TypeError : Error;
        return Object.assign(new E(message), digest ? { digest } : {});
      }
      if (value.$nnCall === "refresh" || value.$nnCall === "reset") return () => g.__nn[value.$nnCall](); // (native's only: antigravity-security M15)
      if (typeof value.$nnAction === "string") return g.__nnServerReference && g.__nnServerReference(value.$nnAction, value.bound);
      if (typeof value.$nnSlot === "number") {
        const nested = (value.islands || []).map(portalIsland);
        if (value.form) nested.unshift(createElement(SlotAction, { key: "form" }));
        const key = typeof value.key === "string" ? value.key : undefined;
        const slot = createElement("nn-slot", { slot: value.$nnSlot, key }, nested.length ? nested : undefined);
        if (!value.error) return slot;
        // a server error in them (native: NNIslandScreen): thrown inside the island's tree, as Next renders a Server
        // Component's error where it streamed, so catchError / an app's boundary around these children catches it;
        // the island's own boundary falls back to the children without it
        const throwing = createElement("nn-slot", { slot: value.$nnSlot, key }, [createElement(SlotError, { key: "e", error: value.error }), ...nested]);
        safeSlots.set(throwing, slot);
        return throwing;
      }
      if (typeof value.$nnCycle === "string") return cycles.get(value.$nnCycle);
      if (Array.isArray(value.$nnArr)) {
        const arr = [];
        cycles.set(value.$nnId, arr);
        for (const v of value.$nnArr) arr.push(revive(v));
        return arr;
      }
      const out = {};
      if (typeof value.$nnId === "string") cycles.set(value.$nnId, out);
      // (an own "__proto__" stays an own property, as React's Flight client's JSON.parse keeps it)
      for (const k in value) if (k === "__proto__") Object.defineProperty(out, k, { value: revive(value[k]), writable: true, enumerable: true, configurable: true }); else if (k !== "$nnId") out[k] = revive(value[k]);
      return out;
    }
    return value === "$undefined" ? undefined : value;
  }

  // A native server form has no React host fiber. Throw on the form's behalf inside its
  // slot only when the app has a boundary there. Otherwise keep the form and its input
  // intact while native prepares the new deployment. A detached slot receives nothing.
  const slotActions = new WeakMap();
  class SlotAction extends Component {
    state = { error: null };
    componentDidMount() {
      const slot = this._reactInternals.return;
      for (let f = slot.return; f; f = f.return) {
        const t = f.tag === 1 && f.type;
        if (!t) continue;
        if (t[INTERNAL]) break;
        if (typeof t.getDerivedStateFromError === "function" || typeof t.prototype?.componentDidCatch === "function") {
          this.slot = slot.stateNode;
          slotActions.set(this.slot, this);
          break;
        }
      }
    }
    componentWillUnmount() {
      if (this.slot) slotActions.delete(this.slot);
    }
    render() {
      if (this.state.error) throw this.state.error;
      return null;
    }
  }

  const safeSlots = new WeakMap();
  function SlotError({ error }) {
    throw Object.assign(new Error(error.message), error.digest ? { digest: error.digest } : {});
  }

  function portalIsland(n) {
    const element = createElement(FrozenRoute, { handle: "n" + n.at, screen: promiseScope, depth: n.props?.$nnDepth }, island(n.module, n.export, n.props, undefined, n.at));
    return reconciler.createPortal(element, containerFor(n.at), null, "i" + n.at);
  }

  let nextHandle = 1;
  let promiseScope = "";
  const islands = new Map(); // handle -> { rootId, moduleRef, exportName, screenId, fiberRoot? }
  const screens = new Map(); // screenId -> { fiberRoot, entries: Map<handle, portal>, bump }

  function ScreenRoot({ screen }) {
    useSyncExternalStore(screen.subscribe, screen.getVersion);
    // the screen's route can change while it is shown (history.pushState, web/location.js): the app's own pushState /
    // replaceState as a transition, as Next's router applies it (a component that suspends on the new search params
    // keeps showing its content and its focused input), native's changes at once (a sync update, as before)
    const [route, setRoute] = useState(() => screenRoute(screen.id));
    const seen = useRef(route);
    useLayoutEffect(() => subscribeRoute((transition) => {
      const r = screenRoute(screen.id);
      if (r === seen.current) return;
      seen.current = r;
      if (transition) startTransition(() => setRoute(r));
      else reconciler.discreteUpdates(() => setRoute(r));
    }), []);
    useLayoutEffect(() => { screen.committed = screen.getVersion(); });
    return createElement(NavigationWait, null, createElement(RouteContext.Provider, { value: route }, Array.from(screen.entries.values())));
  }

  // next/navigation's navigation inside a transition (shims/next-navigation.js `wait`): a state update of this React
  // root in the caller's transition, whose render use()s the navigation's promise with no Suspense boundary above it, so
  // React keeps that transition pending (isPending) and shows what it showed until native ends the navigation, as Next's
  // router state update suspends; the root's other updates (other transitions too) commit meanwhile.
  function NavigationWait({ children }) {
    const [navigation, wait] = useState(null);
    return createElement(NavigationWaitContext.Provider, { value: wait }, navigation && createElement(AwaitNavigation, { navigation }), children);
  }
  function AwaitNavigation({ navigation }) {
    use(navigation);
    return null;
  }

  // An island whose first render suspended outside every Suspense boundary waits in a React root of its own (renderIsland:
  // `held`), on the screen's document (its container's rootId is the screen's), with the screen's route. Its render is
  // a default-priority update: not a transition, so neither the screen's other islands nor a navigation's pending
  // transition (which would wait for it, while it waits for that navigation's commit) wait for it; it commits when its
  // data arrives, and tells native then (`__nn.islandHeld`).
  function HeldIsland({ screenId, handle, children }) {
    const route = useSyncExternalStore(subscribeRoute, () => screenRoute(screenId));
    useLayoutEffect(() => { reportHeld(handle, false); }, []);
    return createElement(NavigationWait, null, createElement(RouteContext.Provider, { value: route }, children));
  }

  function getScreen(screenId) {
    let s = screens.get(screenId);
    if (s) return s;
    const listeners = new Set();
    let version = 0;
    s = {
      id: screenId,
      fiberRoot: createRoot(screenId),
      entries: new Map(),
      committed: -1, // the version ScreenRoot last committed
      subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
      getVersion: () => version,
      bump() { version++; listeners.forEach((l) => l()); },
    };
    screens.set(screenId, s);
    renderSync(createElement(ScreenRoot, { screen: s }), s.fiberRoot);
    return s;
  }

  // Sync lane: native asked for it now, so the commit (one __nn.commit call) has happened when we return.
  function renderSync(element, fiberRoot) {
    reconciler.updateContainerSync(element, fiberRoot, null, null);
    reconciler.flushSyncWork();
  }

  // Islands of a page the native router parked for going back keep the route they had (__nnFreezeRoute), while the
  // layouts' islands around the next page follow the screen's route, as on the web.
  // The Provider is always there (a frozen island is never re-parented, so it keeps its state), and freezing keeps the
  // very route object the island saw: nothing below re-renders when its page is parked or the screen's route changes.
  const frozen = new Map(); // handle or "n<nested id>" -> route
  const seenRoutes = new Map(); // the same keys -> the route the island saw last while not frozen
  const nestedScreens = new Map(); // "n<nested id>" -> the screens that render it (its keys go with the last of them)
  const frozenListeners = new Set();
  const subscribeFrozen = (l) => (frozenListeners.add(l), () => frozenListeners.delete(l));
  // Whether the host instance `el` is on a page whose route is frozen (parked for going back, or under a presented
  // route): its views go (or stay) with that page, and so does what is portalled into it (shims/react-dom.js Parked).
  // Its mount's keys (MountContext, the nearest above its fiber), as __nnFreezeRoute's.
  runtime.frozenAt = (el) => {
    for (let f = el && el.fiber; f; f = f.return) {
      if (f.tag !== 10 || (f.type !== MountContext && f.type?._context !== MountContext)) continue;
      const keys = f.memoizedProps?.value?.keys;
      return !!keys && keys.some((key) => frozen.has(key));
    }
    return false;
  };
  function FrozenRoute({ handle, screen, depth = 0, children }) {
    const inherited = useContext(RouteContext);
    const parked = useContext(ParkedContext);
    const route = useSyncExternalStore(subscribeFrozen, () => frozen.get(handle));
    const left = useSyncExternalStore(subscribeFrozen, () => parkedIslands.has(handle) || depth >= parkedScreens.get(screen));
    if (!route) seenRoutes.set(handle, inherited);
    if (typeof handle === "string") { let on = nestedScreens.get(handle); if (!on) nestedScreens.set(handle, (on = new Set())); on.add(screen); }
    // the mount (route.js MountContext): renewing an island renews the islands nested in it too
    const outer = useContext(MountContext);
    const times = useSyncExternalStore(subscribeFrozen, () => renewed.get(handle) || 0);
    const token = (outer ? outer.token + "/" : "") + handle + "." + times;
    const mount = useMemo(() => ({ keys: outer ? [...outer.keys, handle] : [handle], token, bfcache: bfcacheNumber(token) }), [outer, token]);
    const over = useSyncExternalStore(subscribeFrozen, () => startedOver.get(handle) || 0);
    return createElement(MountContext.Provider, { value: mount }, createElement(ParkedContext.Provider, { value: parked || !!route },
      createElement(RouteContext.Provider, { value: route || inherited },
        createElement(ActivityType, { key: PARK, mode: left ? "hidden" : "visible" }, createElement(Fragment, { key: over }, children)))));
  }
  // The effects of a page the user left clean up (its refs detach), and run again when it is shown again, its state kept:
  // Next's bfcache (layout-router.js renders the segments it keeps in hidden <Activity>s; without Cache Components it
  // unmounts them, whose effects run on a revisit too). A page natively in the stack, in another tab or kept for
  // forward is one of those, whatever Next's count of 3. Its views stay (host-config.js: a parked Activity hides no
  // instance; native takes them out of the document itself, after the slide that shows them leaving). Not parked: a page
  // still seen under a presented route. While a back swipe may still be cancelled (`routeHeld`) nothing changes; then
  // both pages change in one commit (Chrome's order: the cleanups of the page left, then the effects of the one shown).
  // A page left (parked, or unmounted: popped, replaced) cleans up while another page is shown: what its cleanups call
  // is its own, not the shown page's (`__nnLeaving`: screen.orientation.unlock(), web/window.js). Its commits are sync,
  // so its passive effects' cleanups run inside these calls.
  const leaving = (fn) => { g.__nnLeaving = (g.__nnLeaving || 0) + 1; try { return fn(); } finally { g.__nnLeaving--; } };
  const parkedIslands = new Set(); // keys (as __nnFreezeRoute's)
  const parkedScreens = new Map(); // screenId -> its islands of segments this deep (the ones its cover does not share)
  const parkLater = [];
  const tellFrozen = () => reconciler.flushSyncFromReconciler(() => frozenListeners.forEach((l) => l()));
  const park = (change, leaves = true) => { change.leaves = leaves; parkLater.push(change); applyParks(); };
  // Parks that show a page again run its effects at the page left's scroll (a back swipe's, route.js takeHeldScroll):
  // Chrome's order on back, its scroll restored after them.
  const applyParks = () => {
    if (routeHeld() || !parkLater.length) return;
    const changes = parkLater.splice(0);
    const apply = () => {
      changes.forEach((change) => change());
      if (changes.some((change) => change.leaves)) leaving(tellFrozen); else tellFrozen();
    };
    if (changes.some((change) => !change.leaves)) scrollFrom(takeHeldScroll(), apply); else apply();
  };
  subscribeRoute(applyParks); // (the swipe ended)
  const keyList = (keys) => { if (typeof keys === "string" && keys[0] === "[") keys = JSON.parse(keys); return Array.isArray(keys) ? keys : [keys]; }; // (Android passes JSON)
  g.__nnParkIslands = (keys) => park(() => { for (const key of keyList(keys)) parkedIslands.add(key); });
  g.__nnParkScreen = (screenId, depth) => park(() => { if (depth == null) parkedScreens.delete(screenId); else parkedScreens.set(screenId, depth); }, depth != null);
  // The outermost islands of a segment (their keys, as __nnFreezeRoute's) start over, but the one at `at` (an island's
  // placeholder, IslandBoundary `redirected`: it did itself).
  const startedOver = new Map(); // key -> times
  g.__nnRemount = function (keys, at) {
    for (const key of keyList(keys)) {
      const rec = islands.get(key);
      if (!at || (rec ? rec.rootId !== at : key !== "n" + at)) startedOver.set(key, (startedOver.get(key) || 0) + 1);
    }
    tellFrozen();
  };
  // router.bfcacheId (Next: new when a push / replace shows a segment, kept on back / forward, refresh, search-only): one
  // per island mount, which natively lives that long (a new page mounts its islands afresh, a parked page and a refresh
  // keep them); a fresh push to a page the back/forward cache kept shows its mounted islands, so native renews them
  // (`__nnRenewBfcache`, their keys as __nnFreezeRoute's), as Next gives a pushed segment a new id
  const renewed = new Map(); // key -> times renewed
  const bfcacheNumbers = new Map(); // mount token -> its number
  let bfcacheCount = 0;
  const bfcacheNumber = (token) => { let n = bfcacheNumbers.get(token); if (n == null) bfcacheNumbers.set(token, (n = ++bfcacheCount)); return n; };
  g.__nnRenewBfcache = function (keys) {
    if (typeof keys === "string") keys = JSON.parse(keys); // (Android passes JSON)
    for (const key of Array.isArray(keys) ? keys : [keys]) renewed.set(key, (renewed.get(key) || 0) + 1);
    reconciler.flushSyncFromReconciler(() => frozenListeners.forEach((l) => l()));
  };

  g.__nnFreezeRoute = function (keys, routeJSON) {
    keys = keyList(keys);
    let changed = false;
    const route = routeJSON == null ? null : JSON.parse(routeJSON);
    const back = !route && (parkLater.length || keys.some((key) => parkedIslands.has(key)));
    if (back) parkLater.push(() => { for (const key of keys) parkedIslands.delete(key); });
    for (const key of keys) {
      if (!route) { changed = frozen.delete(key) || changed; continue; }
      const seen = seenRoutes.get(key);
      const same = seen && seen.pathname === route.pathname && seen.search === route.search;
      frozen.set(key, same ? seen : route);
      changed = true;
    }
    if (back && !routeHeld()) applyParks(); // (in one commit with the route)
    else if (changed) tellFrozen();
  };

  function renderIsland(handle, rec, propsJSON) {
    promiseScope = rec.screenId ?? "r" + rec.rootId; // a `$@` row is a promise of the screen's payloads (promises.js)
    const props = propsJSON ? JSON.parse(propsJSON) : {};
    const element = createElement(IslandContext.Provider, { value: handle },
      createElement(FrozenRoute, { handle, screen: rec.screenId, depth: props.$nnDepth }, island(rec.moduleRef, rec.exportName, props, undefined, rec.rootId)));
    cycles.clear();
    if (rec.screenId == null) return renderSync(createElement(NavigationWait, null, element), (rec.fiberRoot ??= createRoot(rec.rootId)));
    const s = getScreen(rec.screenId);
    const portal = reconciler.createPortal(element, containerFor(rec.rootId), null, "h" + handle);
    if (rec.held) return reconciler.updateContainer(createElement(HeldIsland, { screenId: rec.screenId, handle }, portal), rec.held, null, null);
    const first = !s.entries.has(handle);
    s.entries.set(handle, portal);
    heldModule = false;
    reconciler.flushSyncFromReconciler(() => s.bump());
    if (!first || s.committed === s.getVersion() || reconciler.isAlreadyRendering() || heldModule) return;
    // Its first render suspended outside every Suspense boundary (a page that use()s data without a boundary or a
    // loading.tsx): nothing of the screen committed. Next's navigation is a transition that commits nothing until the
    // page renders; here the rest of the screen commits without it, it waits in a root of its own (HeldIsland), and
    // native holds the navigation that showed it until it commits.
    s.entries.delete(handle);
    reconciler.flushSyncFromReconciler(() => s.bump());
    rec.held = reconciler.createContainer({ rootId: rec.screenId }, 1, null, strict, null, "nn" + rec.screenId + "h" + handle + "-",
      onUncaughtError, onCaughtError, onRecoverableError, () => {});
    reportHeld(handle, true);
    reconciler.updateContainer(createElement(HeldIsland, { screenId: rec.screenId, handle }, portal), rec.held, null, null);
  }
  // native: whether a screen island's first commit waits (its placeholder's id), and when it no longer does
  const reportHeld = (handle, waits) => {
    const rec = islands.get(handle);
    if (!rec || rec.waits === waits || (!waits && rec.waits === undefined)) return;
    rec.waits = waits;
    if (g.__nn.islandHeld) g.__nn.islandHeld(rec.rootId, waits, rec.screenId);
  };

  // next/script's beforeInteractive scripts, as Next's app-bootstrap (loadScriptsInSequence) runs them (`self.__next_s`)
  // before it hydrates: once, before the first island renders, in their order in the shown page's head (native keeps
  // them inert there: FlightTreeBuilder keepNextScript): inline text and a src (fetched from the app's server, its
  // integrity checked) run as the other strategies' (shims/next-script.js evaluate: the global scope, `document` the
  // islands' document-lite). While a src loads, the islands' first render waits for it (use(): the screen shows its
  // server children). A script that throws is logged and the rest runs (the browser reports it, the load still
  // succeeds); a src that fails to load (HTTP or network error, an integrity mismatch) stops every later script, then
  // the islands render (Next: one .catch after the sequence, then hydrate). A type the browser does not run as a classic
  // script (text/plain, application/ld+json, nomodule) is not run: inline it is skipped, a src stops the sequence (no
  // load / error event: Chrome never resolves it, nor hydrates). `module` scripts are not run natively (a warning).
  // Later pages' beforeInteractive scripts never run (on the web they only run in the document's first HTML), unless the
  // later page is another document: below.
  // afterInteractive / lazyOnload scripts are islands of the shim (FlightTreeBuilder nextScript).
  let boot; // undefined: not run yet; a promise while a src loads; null: done
  let bootLoad = null; // the last boot's promise, kept once settled with its status set (Island reads it with use())
  // An interactive Back preview can still be cancelled. Keep the promise pending until
  // the final document has been installed, then let the ordinary list identity check decide.
  function afterTraversal(run) {
    return function resume(value) {
      if (!routeHeld()) return run(value);
      return new Promise((resolve) => {
        const stop = subscribeRoute(() => { if (!routeHeld()) { stop(); resolve(); } });
      }).then(() => resume(value));
    };
  }
  function beforeInteractive(items, from, list) {
    for (let i = from; i < items.length; i++) {
      const attrs = items[i].attrs, text = items[i].text;
      const what = "next-native: next/script " + (attrs.id || attrs.src || "inline") + " (beforeInteractive)";
      const kind = scriptKind(attrs);
      if (kind === "module") { console.warn(what + ": module scripts do not run natively"); continue; }
      if (kind !== "classic") {
        if (!attrs.src) continue;
        console.warn(what + ": a src of type " + JSON.stringify(attrs.type || "") + " never loads; later beforeInteractive scripts do not run");
        break;
      }
      const el = scriptElement(attrs, text || "");
      const key = scriptKey(items[i]);
      const first = !ran.has(key);
      if (!attrs.src) {
        if (text) {
          list.push({ attrs, text });
          if (first) { running.add(key); evaluate(text, el, what); }
        }
        continue;
      }
      list.push({ attrs, text: "" });
      if (!first) continue;
      return fetchScript(el.src || attrs.src, attrs.integrity)
        .then(afterTraversal((code) => {
          // A different document may have mounted during the fetch. Only executed
          // scripts count as already run when the user returns to this document.
          if (list !== g.__nnBootScripts) return;
          running.add(key);
          evaluate(code, el, what);
          return beforeInteractive(items, i + 1, list);
        }))
        .catch(afterTraversal((e) => {
          if (list !== g.__nnBootScripts) return;
          console.warn(what + " did not load, later beforeInteractive scripts do not run:", e);
          boot = null;
        }));
    }
    boot = null;
  }

  // An inline <script> in the server markup (the docs' theme script: localStorage -> <html data-theme> / .dark; a body
  // script setting a window flag) runs once per document as the browser's parser runs it: the shown page's head ones,
  // then its <body> ones, in order, before next/script's beforeInteractive ones (Chrome 157: head, body, then
  // app-bootstrap's), as classic scripts in the global scope with document-lite (a theme on <html> restyles every native
  // document: setRootTheme). A throw is logged and the rest run. Not run: a src (Next's own chunks are such head
  // scripts; one the app wrote is a `next-native check` finding), a type the browser does not run (JSON-LD, text/plain),
  // modules (a warning), and later pages' scripts (React never runs the scripts a client navigation inserts). `check`
  // also lists inline scripts that write page elements (document-lite has no server element text).
  function inlineScripts(items, list) {
    for (const n of items) {
      if (n.tag !== "script" || !n.attrs || "data-nscript" in n.attrs) continue;
      const what = "next-native: inline <script" + (n.attrs.id ? " id=" + JSON.stringify(n.attrs.id) : "") + ">";
      const kind = scriptKind(n.attrs);
      if ("src" in n.attrs) continue;
      if (kind === "module") { console.warn(what + ": module scripts do not run natively"); continue; }
      if (kind !== "classic" || !n.text) continue;
      // The HTML includes these server elements too. Consume their copies before client placement.
      const copy = initialScripts && countsAsInlineScript(n.attrs) ? initialScripts.indexOf(n.text) : -1;
      if (copy >= 0) initialScripts.splice(copy, 1);
      list.push({ attrs: n.attrs, text: n.text });
      if (ran.has(scriptKey(n))) continue;
      running.add(scriptKey(n));
      evaluate(n.text, scriptElement(n.attrs, n.text), what);
    }
  }

  // Placement precedes layout and passive effects in this island's commit. An earlier
  // independent root may already have run its effects by the time this island mounts.
  let initialScripts, initialRoute;
  function mountScript({ props, fiber }) {
    const text = props.dangerouslySetInnerHTML?.__html ?? props.children;
    // Mirror prerenderedScripts before taking a matching occurrence, including when
    // an inert copy and a classic script have byte-identical bodies.
    if (!text || typeof text !== "string" || props.noModule || props.nomodule != null || props.src != null ||
        props.language != null || props["data-nscript"] != null) return;
    const attrs = {};
    for (const [k, v] of Object.entries(props)) {
      if (typeof v === "string" && k !== "children") attrs[k.toLowerCase()] = v;
    }
    if (!countsAsInlineScript(attrs)) return;
    let boundary;
    for (let f = fiber.return; f; f = f.return) {
      if (f.type === "template" || f.type === "noscript" || f.type === "svg") return;
      if (!boundary && f.stateNode instanceof IslandBoundary) boundary = f.stateNode;
    }
    if (!boundary || boundary.shown) return;
    const i = initialScripts?.indexOf(text) ?? -1;
    if (i >= 0) {
      initialScripts.splice(i, 1);
      if (evaluate(text, scriptElement(attrs, text), "next-native: client inline script")) return;
    }
    // Only claim a direct assignment, never an arbitrary mention of a global in script text.
    const assignment = /^\s*(?:window|globalThis|self)\s*\.\s*([\w$]+)\s*=(?![=>])/.exec(text);
    if (!assignment || assignment[1] in g) return;
    if (!boundary.missingGlobals) {
      boundary.missingGlobals = new Set();
      queueMicrotask(() => { boundary.missingGlobals = null; });
    }
    boundary.missingGlobals.add(assignment[1]);
  }

  // Another root layout is another document (Chrome loads it as a new page, running its scripts in a new realm).
  // Next requires beforeInteractive scripts in
  // the root layout, so a document is known by them: a page whose head holds other beforeInteractive scripts than the
  // document booted last is another document, whose scripts run when its first island mounts (the
  // islands wait for a src as at the first boot). The JS context outlives documents, so a script it already ran (the
  // same script and id) in an earlier document does not run again (a second fetch hook around the first), and the
  // previous document's globals stay. Inside one document every script runs, repeats too (an embed snippet per slot),
  // as Chrome's parser runs each element: `running` holds the shown document's keys until another document boots. Root layouts that differ only in their inline scripts, or have no beforeInteractive ones, are one
  // document here: their inline scripts run at the first boot only.
  const ran = new Set(), running = new Set();
  // Script IDs are local to a document. Two roots can call their different startup scripts "init".
  const scriptKey = ({ attrs, text }) => JSON.stringify([attrs.id, attrs.src, attrs.src ? attrs.integrity : text, scriptKind(attrs)]);
  let documentKey = null;
  let routeMoved = false; // a route was set since the shown head was last looked at (another root layout swaps in place)
  let heldBoot = false;
  subscribeRoute(() => {
    routeMoved = true;
    if (initialScripts && getRoute() !== initialRoute) initialScripts = initialRoute = undefined;
    if (heldBoot && !routeHeld()) bootDocument();
  });

  // What the document's boot ran (inline head / body scripts, then the beforeInteractive ones, in order, up to a src that
  // failed to load): every web island page runs the same before its first render (web-proxy.js `$nnBoot`,
  // webview/boot.js), as they set up the document every client component of the page runs in: in Chrome one realm has
  // them all (a bot-protection SDK's fetch hook, its challenge UI, a polyfill). Classic scripts only, their attributes
  // and inline text; a src is loaded by the page itself.
  g.__nnBootScripts = [];
  let hadStyles = false;
  function bootDocument(runsScripts = true) {
    if (routeHeld()) { heldBoot = true; return; }
    heldBoot = false;
    if (htmlScripts) {
      initialRoute = getRoute();
      initialScripts = htmlScripts[initialRoute.pathname];
      htmlScripts = undefined;
    }
    // No bridge read for a scriptless page when there is no previous script list to retire.
    if (!runsScripts && !hadStyles && (documentKey === null || documentKey === "[]")) return;
    const page = op("head", 0) || {}, head = page.head || [];
    // Route styles can change even when both pages have identical boot scripts.
    const styles = head.concat(page.body || []).filter((n) => n.tag === "style" && n.text &&
      (!n.attrs?.type?.trim() || n.attrs.type.trim().toLowerCase() === "text/css"));
    if (styles.length || hadStyles) {
      require("./web/document.js").setServerStyles(styles);
      hadStyles = styles.length > 0;
    }
    const scripts = head.filter((n) => n.tag === "script" && n.attrs && n.attrs["data-nscript"] === "beforeInteractive");
    const key = JSON.stringify(scripts.map(scriptKey));
    if (key === documentKey) return;
    documentKey = key;
    for (const k of running) ran.add(k); // (the previous document's: skipped from now on)
    running.clear();
    const list = g.__nnBootScripts = [];
    bootLoad = null; // a new document without external scripts starts synchronously
    boot = null; // (a script that mounts an island does not run them twice)
    inlineScripts(head.concat(page.body || []), list);
    boot = beforeInteractive(scripts, 0, list) || null;
    if (boot) { const load = bootLoad = boot; load.then(() => Object.assign(load, { status: "fulfilled", value: undefined })); } // (never rejects)
  }

  // An installed document without islands has no first mount. Native signals it here,
  // even when its head has no scripts: that commit retires the previous document's list.
  g.__nnBoot = bootDocument;

  g.__nnMountIsland = function (rootId, moduleRef, exportName, propsJSON, screenId) {
    if (boot === undefined || routeMoved) { routeMoved = false; bootDocument(); }
    // run-time sheets inserted while the bundle loaded, before the natives had a style table (web/document.js)
    if (g.__nnSheetsRetry) { const retry = g.__nnSheetsRetry; g.__nnSheetsRetry = undefined; retry(); }
    const handle = nextHandle++;
    const rec = { rootId, moduleRef, exportName, screenId: screenId ?? null };
    islands.set(handle, rec);
    renderIsland(handle, rec, propsJSON);
    return handle;
  };

  g.__nnUpdateIsland = function (handle, propsJSON) {
    const rec = islands.get(handle);
    if (rec) renderIsland(handle, rec, propsJSON);
  };

  // A render probe can observe a complete Flight response while a lazy client
  // import still shows its Suspense fallback. Inspect the committed trees only
  // on demand. A parked Activity is not part of the visible document.
  g.__nnHasVisibleLoadingBoundary = function () {
    function pending(f) {
      for (let c = f.child; c; c = c.sibling) {
        if (c.tag === 22 && c.memoizedState !== null) continue; // hidden Offscreen
        if (c.tag === 13 && c.memoizedState !== null) return true; // Suspense
        // The standalone next/dynamic entry uses Next's loadable.shared-runtime
        // instead of React.lazy. Its forwardRef renders the loading component
        // with isLoading until the module settles (including a failed import).
        if (c.tag === 11 && c.type?.render?.displayName === "LoadableComponent" &&
            typeof c.type.render.preload === "function" && c.child?.memoizedProps?.isLoading === true) return true;
        if (pending(c)) return true;
      }
      return false;
    }
    for (const s of screens.values()) if (s.fiberRoot && pending(s.fiberRoot.current)) return true;
    for (const r of islands.values()) if (r.fiberRoot && pending(r.fiberRoot.current)) return true;
    return false;
  };

  // The named <ViewTransition>s mounted in the islands, with their host instances' view ids: a navigation pairs them
  // with the boundaries of the page it shows (Render/NNViewTransition), as React pairs a deleted and an inserted one.
  g.__nnViewTransitionBoundaries = function () {
    const out = [];
    const hidden = (f) => f.tag === 22 && f.memoizedState !== null && f.return.key !== PARK; // a hidden Activity / Suspense fallback's content
    const hosts = (f, ids) => {
      for (let c = f.child; c; c = c.sibling) {
        if (c.tag === 5) { if (c.stateNode && c.stateNode.nnId) ids.push(c.stateNode.nnId); } else if (!hidden(c)) hosts(c, ids);
      }
    };
    const visit = (f) => {
      for (let c = f.child; c; c = c.sibling) {
        if (hidden(c)) continue;
        const p = c.tag === 30 ? c.memoizedProps || {} : null;
        if (p && typeof p.name === "string" && p.name !== "auto") {
          const ids = [];
          hosts(c, ids);
          out.push({ name: p.name, ids, share: p.share ?? null, default: p.default ?? null });
        }
        visit(c);
      }
    };
    for (const s of screens.values()) if (s.fiberRoot) visit(s.fiberRoot.current);
    for (const r of islands.values()) if (r.fiberRoot || r.held) visit((r.fiberRoot || r.held).current);
    return JSON.stringify(out);
  };

  // What is kept by an island's key (its route, parking, mounts), once it is unmounted: alone, or with its screen. A
  // nested island's ("n<placeholder id>": a document's id, which another screen's page has again) goes with the last
  // screen that rendered it: a live screen's island at the same placeholder keeps its route, parking and mounts.
  function forget(handles) {
    for (const h of handles) { frozen.delete(h); parkedIslands.delete(h); seenRoutes.delete(h); startedOver.delete(h); renewed.delete(h); }
    for (const token of bfcacheNumbers.keys()) {
      const k = token.slice(0, token.indexOf("."));
      if (handles.has(k) || handles.has(+k)) bfcacheNumbers.delete(token); // ("<handle>.<n>/…" or "n<id>.<n>/…")
    }
  }

  /** Drops portal containerInfo entries no longer referenced by any live screen, island, or nested island. */
  function pruneContainers(ids) {
    if (!ids.size) return;
    for (const sId of screens.keys()) ids.delete(sId);
    for (const rec of islands.values()) ids.delete(rec.rootId);
    for (const key of nestedScreens.keys()) ids.delete(+key.slice(1));
    for (const id of ids) containers.delete(id);
  }

  g.__nnUnmountIsland = (handle) => leaving(() => unmountIsland(handle));
  function unmountIsland(handle) {
    const rec = islands.get(handle);
    if (!rec) return;
    islands.delete(handle);
    forget(new Set([handle]));
    pruneContainers(new Set([rec.rootId]));
    if (rec.fiberRoot) return renderSync(null, rec.fiberRoot);
    if (rec.held) { // (its root: nothing of it stays; native hears it no longer waits)
      if (rec.waits && g.__nn.islandHeld) g.__nn.islandHeld(rec.rootId, false, rec.screenId);
      return renderSync(null, rec.held);
    }
    const s = screens.get(rec.screenId);
    if (s && s.entries.delete(handle)) reconciler.flushSyncFromReconciler(() => s.bump());
  }

  // (native prunes every screen it attached, with islands or not: its route and history go too)
  g.__nnUnmountScreen = (screenId) => leaving(() => unmountScreen(screenId));
  function unmountScreen(screenId) {
    const s = screens.get(screenId);
    if (s) {
      renderSync(null, s.fiberRoot);
      for (const [h, rec] of islands) if (rec.screenId === screenId && rec.held) g.__nnUnmountIsland(h);
      screens.delete(screenId);
      const gone = new Set(), dropIds = new Set([screenId]);
      for (const [h, rec] of islands) if (rec.screenId === screenId) { islands.delete(h); gone.add(h); dropIds.add(rec.rootId); }
      for (const [key, on] of nestedScreens) if (on.delete(screenId) && !on.size) { nestedScreens.delete(key); gone.add(key); dropIds.add(+key.slice(1)); } // (the last screen that renders it)
      forget(gone);
      pruneContainers(dropIds);
    }
    parkedScreens.delete(screenId);
    forgetScreenRoute(screenId);
    forgetPromises(screenId);
  }

  // Native bubbles an event by calling this once per element whose `$events` name it, with the same payload:
  // `$nnTarget` (the element the event happened on), `$nnEvent` (one serial per native dispatch) and `$nnPrevented`
  // (an earlier call prevented it). The first call runs the event along the island's element path in DOM order: React's
  // capture handlers, DOM listeners, React's handlers (dom-element.js).
  const targetOf = (id, inst) => (id == null || id === inst.nnId ? inst : host.instances.get(id) || { nnId: id });
  // discreteUpdates clears an enclosing transition and restores the previous priority on exit.
  // Its initial SyncLane overrides withEvent, so set the movement priority inside that scope.
  const continuous = (handler, evt) => {
    host.config.setCurrentUpdatePriority(ContinuousEventPriority);
    return handler(evt);
  };
  const react = (handler, evt) => {
    const priority = CONTINUOUS_EVENTS[evt.$nnName] ? ContinuousEventPriority : host.DiscreteEventPriority;
    const r = host.withEvent(priority, evt.type, () => priority === ContinuousEventPriority
      ? reconciler.discreteUpdates(continuous, handler, evt)
      : reconciler.discreteUpdates(handler, evt));
    // dev, JavaScriptCore: an async handler's promise has no one else to handle its rejection (dev/rejections.js)
    if (process.env.NODE_ENV !== "production" && g.__nnWatchRejection) g.__nnWatchRejection(r);
  };
  g.__nnDispatch = function (viewId, eventName, payloadJSON) {
    // Native can change pseudo-classes between synchronous events, e.g. :checked between click and input.
    stylesChanged();
    // id 0: the document, native's last call of an event its listeners take (dom-element.js dispatchDocument)
    if (viewId === 0) {
      // (with the event's priority, as React DOM reads window.event: a listener's setState commits in this call)
      const priority = CONTINUOUS_EVENTS[eventName] ? ContinuousEventPriority : host.DiscreteEventPriority;
      const payload = payloadJSON ? JSON.parse(payloadJSON) : {};
      try { return host.withEvent(priority, eventName.slice(2).toLowerCase(), () => dispatchDocument(eventName, payload, targetOf, tree)); } finally { reconciler.flushSyncWork(); }
    }
    const inst = host.instances.get(viewId);
    if (eventName === "$actionNotFound") {
      const target = slotActions.get(inst);
      if (!target) return 0;
      target.setState({ error: unrecognizedAction(JSON.parse(payloadJSON).id) });
      return 1;
    }
    // (a video's fullscreenchange also runs the document's listeners: dom-element.js TO_WINDOW)
    if (!inst || (!inst.handlers && !inst.dom && eventName !== FULLSCREEN)) return 0;
    const payload = payloadJSON ? JSON.parse(payloadJSON) : {};
    if (payload.submitter) payload.$submitter = host.instances.get(payload.submitter) || null; // a submit's button (dom-element.js)
    // The first element dispatch also runs window and document capture listeners. Their updates need
    // the input's priority here. By the time native reaches id 0, capture has already finished.
    const dispatch = () => dispatchNative(inst, eventName, payload, targetOf, tree, (h, evt) => react(h, Object.defineProperty(evt, "$nnName", { value: eventName })));
    try {
      const priority = CONTINUOUS_EVENTS[eventName] ? ContinuousEventPriority : DISCRETE_INPUTS.has(eventName) ? host.DiscreteEventPriority : null;
      return priority === null ? dispatch() : host.withEvent(priority, eventName.slice(2).toLowerCase(), dispatch);
    } finally {
      // discrete updates are on the SyncLane: flush now so the commit reaches native inside this same call
      reconciler.flushSyncWork();
    }
  };

  // Client modules about to be used: a screen's when JS starts (on the JS thread, before its islands mount), a page's
  // when a link to it is pressed. A module that throws is left for its island's error boundary to report.
  g.__nnPreload = function (refsJSON) {
    for (const ref of JSON.parse(refsJSON)) {
      try { load(ref); } catch {}
    }
  };

  // Dev, before a screen's islands mount (the dev shells only): true when one of their modules is held (load), so
  // native keeps them pending and the islands reload mounts the screen once, rather than a part of it now and all of
  // it again then. Asks native about each missing module (its rebuild starts or is awaited now).
  g.__nnHolds = function (refsJSON) {
    if (!g.__nn.missingModule) return false;
    let held = false;
    for (const ref of JSON.parse(refsJSON)) {
      const key = keyFor(ref);
      if (!loaderFor(ref, key) && g.__nn.missingModule(String(key ?? ref)) === "") held = true;
    }
    return held;
  };

  // dev: the sizes of the runtime's tables, which navigations must not grow (leaks.test.ts)
  if (process.env.NODE_ENV !== "production") (g.__nnSizes ||= {}).islands = () => ({ islands: islands.size, screens: screens.size,
    cycles: cycles.size, frozen: frozen.size, seenRoutes: seenRoutes.size, nestedScreens: nestedScreens.size, parkedIslands: parkedIslands.size, parkedScreens: parkedScreens.size,
    startedOver: startedOver.size, renewed: renewed.size, bfcacheNumbers: bfcacheNumbers.size, containers: containers.size });
  g.__nnRuntimeInfo = () => JSON.stringify({ modules: Object.keys(modules), idMap, chunks: g.__nnRequire ? g.__nnRequire.loaded() : null });
  if (g.__nnArmDomTrap) g.__nnArmDomTrap(); // dev (one eager bundle): every module has evaluated (dev/dom-trap.js)
}
