// React host config for react-reconciler@0.34.0 (React 19.3.x), mutation mode. Every field is one the 0.34.0
// production or development build reads; hydration/persistence/resources/singletons
// fields are omitted because their supports* flags are false.
//
// Bridge: JS allocates view ids and queues ops; resetAfterCommit sends the whole commit as ONE native call,
// __nn.commit(JSON.stringify(ops), rootId), which native applies atomically to the document of that root (with one
// React root per screen, rootId is the screen id). Flat op encoding [OP, ...args, OP, ...args]:
//   1 CREATE_VIEW id tag props     2 CREATE_TEXT id text      3 APPEND parent child    4 INSERT_BEFORE parent child before
//   5 REMOVE parent child          6 UPDATE_PROPS id changed  7 UPDATE_TEXT id text    8 SET_HIDDEN id 0|1
//   10 TARGET id htmlId            (id: a portal container's, react-dom createPortal into a page element: native
//                                   resolves it to the element with that id attribute in the root's document;
//                                   ":root" / ":body": the document's own <html> / <body>, React DOM's singletons)
//   9 VIEW_TRANSITION phase types  (phase 1: capture the old state of the named elements, before the ops that follow;
//                                   phase 2: the commit is laid out: animate. Render/NNViewTransition)
// There is no RELEASE op: React never references a removed instance again, so native drops the whole subtree's ids
// when it applies REMOVE. JS ids are positive; native-owned views (island placeholders, server slots) are negative.
// Instances created in the render phase send nothing: their CREATE and initial APPEND ops are emitted when the commit
// places them (`place`). A render React discards (an interrupted transition) leaves no ops behind, and a commit never
// carries another root's render in progress.
import { stylesChanged } from "./web/style-epoch.js";
import { createContext } from "react";
import { DefaultEventPriority, DiscreteEventPriority, NoEventPriority } from "react-reconciler/constants";
import { hostInstance, op as formOp, runtime } from "./forms.js";
import { domChanged, dropSignals, nativeEvents, reconcileJsProps, styleText, TextNode } from "./dom-element.js";
import { NATIVE_EVENT_PROPS, REACT_EVENT_PROPS } from "./event-names.js";
import { characterDataChanged, detachObserved, inserted, observing, propsChanged, removed } from "./web/mutation-observer.js";
// an island's <style>: a run-time sheet of document-lite (web/document.js islandStyle), loaded only when one renders
// (`__nnDocument` is a lazy global: document-lite stays out of the startup chunks)
const islandStyle = (inst, gone) => globalThis.__nnDocument.$nnIslandStyle(inst, gone);

/** The key of the <Activity> around an island (islands.js FrozenRoute). */
export const PARK = "$nnPark";
const NOT_PENDING = Object.freeze({ pending: false, data: null, method: null, action: null });
const OP = { CREATE_VIEW: 1, CREATE_TEXT: 2, APPEND: 3, INSERT_BEFORE: 4, REMOVE: 5, UPDATE_PROPS: 6, UPDATE_TEXT: 7, SET_HIDDEN: 8, VIEW_TRANSITION: 9, TARGET: 10 };

function createBridge(commit) {
  let ops = [];
  let nextId = 1;
  return {
    allocate() { return nextId++; },
    createView(id, tag, props) { ops.push(OP.CREATE_VIEW, id, tag, props); },
    createText(id, text) { ops.push(OP.CREATE_TEXT, id, text); },
    appendChild(p, c) { ops.push(OP.APPEND, p, c); },
    insertBefore(p, c, b) { ops.push(OP.INSERT_BEFORE, p, c, b); },
    removeChild(p, c) { ops.push(OP.REMOVE, p, c); },
    updateProps(id, changed) { ops.push(OP.UPDATE_PROPS, id, changed); },
    updateText(id, text) { ops.push(OP.UPDATE_TEXT, id, text); },
    setHidden(id, hidden) { ops.push(OP.SET_HIDDEN, id, hidden ? 1 : 0); },
    viewTransition(phase, types) { ops.push(OP.VIEW_TRANSITION, phase, types || []); },
    target(id, htmlId) { ops.push(OP.TARGET, id, htmlId); },
    flush(rootId) {
      if (ops.length === 0) return;
      const payload = JSON.stringify(ops);
      ops = [];
      // Native can lay out immediately in commit. Include rules written during
      // render and insertion effects before exposing their new class names.
      runtime.flushSheets?.();
      commit(payload, rootId);
      return true;
    },
  };
}

// Functions never cross the bridge. Native only learns WHICH events are listened to ($events) so it can attach
// gesture recognizers, and later calls __nnDispatch(viewId, "onClick", payloadJSON).
// exact-rules: an event prop is one React DOM knows or a native event of next-native's own components (event-names.js).
// A function prop of any other name (`onSaveDraft`, which `/^on[A-Z]/` took for an event before) is a plain prop, as React
// DOM ignores it on a built-in element: not serializable, so dropped (dev warns as React DOM: dev/event-props.js). A
// custom element (a tag with "-": `my-el`, next-native's `nn-*`) takes any `on*` function, as React DOM's
// setPropOnCustomElement does.
export { NATIVE_EVENT_PROPS, REACT_EVENT_PROPS };
const CUSTOM_EVENT = /^on[A-Z]/;
export const isEventProp = (key, tag) => REACT_EVENT_PROPS.has(key) || NATIVE_EVENT_PROPS.has(key)
  || (typeof tag === "string" && tag.includes("-") && CUSTOM_EVENT.test(key));
// dangerouslySetInnerHTML crosses as {__html}: native builds its elements (NNHTMLFragment, as for server-rendered ones)
const SKIP = { children: 1, key: 1, ref: 1, suppressHydrationWarning: 1, suppressContentEditableWarning: 1 };

function splitProps(props, tag) {
  const out = {};
  let handlers = null;
  for (const k in props) {
    if (SKIP[k] === 1) continue;
    const v = props[k];
    if (typeof v === "function") {
      if (isEventProp(k, tag)) (handlers || (handlers = {}))[k] = v;
      continue; // non-event functions are not serializable
    }
    if (v === undefined || typeof v === "symbol") continue;
    out[k] = v;
  }
  if (handlers || tag === "video") out.$events = nativeEvents(handlers, null, tag);
  return { out, handlers };
}

// React DOM's singletons: the <html> and <body> a client component renders (a 'use client' root layout, global-error)
// are the document's own elements, not new ones (react-dom's acquireSingletonInstance). Natively the island's are
// `nn-singleton` wrappers (display: contents and invisible to selectors, as `nn-island`: their children stay where React
// put them) and their attributes go onto the document's own root / body (TARGET ":root" / ":body", merged with what is
// there: a key React never set is left alone). A <head> stays the inert element it is (UA display: none; native's
// `document.head` reads find it by its tag).
const SINGLETONS = { html: ":root", body: ":body" };
const SINGLETON_TAG = "nn-singleton";

/** A singleton's props split for its wrapper (its events) and for the document's element (the rest). */
function singletonProps(out) {
  const { $events, ...attrs } = out;
  return { wrapper: $events ? { $events } : {}, attrs };
}

// A child-only render can skip this instance forever (sameProps). Keeping the
// original React elements here would also keep their old callbacks and data.
// The DOM walks host children. Only <style> reads React children for its sheet.
function hostProps(type, props) {
  if (type === "style" || props.children == null || typeof props.children !== "object") return props;
  const { children, ...own } = props;
  return own;
}

function shallowEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

// Values that splitProps leaves out of native attributes. An event function
// has a separate entry in the handler map.
function omittedAttribute(value) {
  return value === undefined || typeof value === "function" || typeof value === "symbol";
}

/** Diff attributes and refresh the JS handlers in the same two walks. A replaced
 *  closure needs no native event update. A removed name does, even when a new
 *  one takes its place and the total count stays the same. */
function diffProps(instance, type, oldProps, newProps) {
  const previous = instance.handlers;
  let changed = null, handlers = null, eventsChanged = false;
  for (const k in oldProps) {
    if (SKIP[k] === 1) continue;
    const before = oldProps[k], after = newProps[k];
    if (before === after) continue;
    if (typeof before === "function") {
      if (typeof after !== "function" && previous && Object.hasOwn(previous, k)) eventsChanged = true;
    } else if (omittedAttribute(after) && !omittedAttribute(before)) {
      // Only clear attributes React supplied. A second removal could undo a native change.
      (changed || (changed = {}))[k] = null;
    }
  }
  for (const k in newProps) {
    if (SKIP[k] === 1) continue;
    const v = newProps[k];
    if (typeof v === "function") {
      if (!previous || !Object.hasOwn(previous, k)) {
        if (!isEventProp(k, type)) continue;
        eventsChanged = true;
      }
      (handlers || (handlers = {}))[k] = v;
      continue;
    }
    if (v === undefined || typeof v === "symbol") continue;
    const o = oldProps[k];
    if (o === v || (k === "style" && shallowEqual(o, v)) || (k === "dangerouslySetInnerHTML" && o && v && o.__html === v.__html)) continue;
    (changed || (changed = {}))[k] = v;
  }
  instance.handlers = handlers;
  if (eventsChanged) {
    const ev = ((changed || (changed = {})).$events = nativeEvents(handlers, instance));
    // A listener removed here must be sent again when it comes back.
    const sent = instance.dom && instance.dom.sent;
    if (sent) for (const n of sent) if (!ev.includes(n)) sent.delete(n);
  }
  return changed;
}

/** Whether an element rendered again from props `a` to `b` has nothing to commit: every prop but its children (React's own
 *  fibers) is the same value, handlers included (islands.ts RECONCILER_EDITS: asked in the render, which yields to frames;
 *  the commit, which does not, then passes it by). */
function sameProps(a, b, type) {
  // A <style> also feeds a native stylesheet. Updating its text fiber alone leaves that sheet stale.
  if (type === "style" && a.children !== b.children) return false;
  for (const k in b) if (a[k] !== b[k] && k !== "children" && !(k === "style" && shallowEqual(a[k], b[k]))) return false;
  for (const k in a) if (a[k] !== undefined && b[k] === undefined && k !== "children") return false;
  return true;
}

// the children a script moved to their parent's end (`parent.appendChild(child)`, forms.js) are `parent.$moved`, in
// the DOM's order after React's own (movedOrder). React's later ops keep that list the DOM's: an append lands after
// them, an insert before a moved child among them, an insert before one of React's or a removal back in React's order.
function unmove(parent, child, before) {
  const m = parent.$moved;
  if (!m) return;
  const i = m.indexOf(child);
  if (i >= 0) m.splice(i, 1);
  if (before === null && m.length) m.push(child);
  else if (before) { const j = m.indexOf(before); if (j >= 0) m.splice(j, 0, child); }
}

export function createHostConfig(native, mountScript) {
  function commit(payload, rootId) {
    stylesChanged();
    native.commit(payload, rootId);
  }
  const bridge = createBridge(commit);
  const titles = new Set(); // placement order, across roots (web/document.js filters to the shown page)
  const instances = new Map(); // id -> placed element instance (event dispatch and forms look them up by view id)
  // instances not placed by a commit yet -> {tag, props, children, hidden} (text: {hidden}); a discarded render's go
  // with their instances
  const unplaced = new WeakMap();

  /** Emits the CREATE ops of `inst` and its initial children (once, when a commit first needs it); true: it was not
   *  placed before (a node new to the tree, not a move). */
  function place(inst) {
    const p = unplaced.get(inst);
    if (!p) return false;
    unplaced.delete(inst);
    if (p.children) inst.$kids = p.children; // its node children in the DOM's order (web/mutation-observer.js)
    if (p.tag === undefined) {
      bridge.createText(inst.nnId, inst.text);
    } else if (inst.singleton !== undefined) {
      const { wrapper, attrs } = singletonProps(p.props);
      bridge.createView(inst.nnId, SINGLETON_TAG, wrapper);
      instances.set(inst.nnId, inst);
      singletonAttrs(inst, attrs);
      (globalThis.__nnSingletons ||= {})[inst.localName] = inst; // document.documentElement reads them (web/document.js)
      for (const c of p.children) { place(c); bridge.appendChild(inst.nnId, c.nnId); }
    } else {
      bridge.createView(inst.nnId, p.tag, p.props);
      instances.set(inst.nnId, inst);
      if (p.tag === "title") titles.add(inst);
      if (p.tag === "script") mountScript?.(inst);
      if (p.tag === "style") islandStyle(inst); // its CSS applies natively (web/document.js)
      for (const c of p.children) { place(c); bridge.appendChild(inst.nnId, c.nnId); }
    }
    if (p.hidden) bridge.setHidden(inst.nnId, true);
    return true;
  }
  // react-dom createPortal's containers (shims/react-dom.js): an element an island rendered (its view id), or a page
  // element by its id attribute (web/document.js getElementById), whose view id is a JS one native binds to the element
  // with that id in the committing root's document (TARGET, sent before every op into it: the page may have re-rendered)
  const portals = new Map();
  if (process.env.NODE_ENV !== "production") (globalThis.__nnSizes ||= {}).host = () => ({ instances: instances.size, portals: portals.size,
    deadSingletons: Object.values(globalThis.__nnSingletons || {}).filter((i) => instances.get(i.nnId) !== i).length }); // (leaks.test.ts)
  // document-lite's <body> (`createPortal(tooltip, document.body)`: the chart library's tooltips, most modals' default) is the
  // document's own <body> (TARGET ":body", as React DOM's <body> singleton): the content is the page's last children
  function portalContainer(el) {
    if (!el || typeof el !== "object") return null;
    const htmlId = el.$nnLite === "body" ? ":body" : el.$nnLite ? undefined : el.__nnDomId ?? el.$nnPortalId; // (lite's proxies throw on other keys)
    const key = typeof htmlId === "string" ? "#" + htmlId : instances.get(el.nnId) === el ? el.nnId : null;
    if (key === null) return null;
    let c = portals.get(key);
    if (!c) portals.set(key, (c = typeof key === "string" ? { rootId: bridge.allocate(), htmlId } : { rootId: key, el }));
    return c;
  }
  function target(container) { if (container.htmlId !== undefined) bridge.target(container.rootId, container.htmlId); }
  // a singleton's attributes onto the document's element (its own JS id, bound before every use: TARGET)
  function singletonAttrs(inst, attrs) {
    if (!Object.keys(attrs).length) return;
    bridge.target(inst.singleton.id, inst.singleton.target);
    bridge.updateProps(inst.singleton.id, attrs);
  }
  // Whether what hides `inst` is the <Activity> of a page the user left (islands.js FrozenRoute): its effects disconnect,
  // its views stay as they are. React hides an Activity's topmost instances (not those inside an Activity or a Suspense
  // boundary hidden already), so the nearest hidden Offscreen fiber is the one hiding it; `_visibility` is the fiber
  // pair's own state, current before React hides.
  function parked(inst) {
    for (let f = inst.fiber; f; f = f.return) if (f.tag === 22 && !(f.stateNode._visibility & 1)) return f.return.key === PARK;
    return false;
  }
  const hiddenNow = new WeakSet();
  function setHidden(inst, hidden) {
    if (hidden) hiddenNow.add(inst); else if (!hiddenNow.delete(inst)) return; // (shown again with its page: never hidden)
    const p = unplaced.get(inst);
    if (p) p.hidden = hidden; else bridge.setHidden(inst.nnId, hidden);
  }
  let currentUpdatePriority = NoEventPriority;
  let currentEventPriority = DefaultEventPriority; // set while dispatching a native event
  let currentEventType = null;
  const ROOT_CONTEXT = {};

  const config = {
    rendererPackageName: "next-native",
    rendererVersion: "0.1.0",
    extraDevToolsConfig: null,
    isPrimaryRenderer: true, // the only renderer in this JSContext
    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,
    supportsResources: false,
    supportsSingletons: false,
    supportsTestSelectors: false,
    supportsMicrotasks: true,
    warnsIfNotActing: false,

    getRootHostContext() { return ROOT_CONTEXT; },
    getChildHostContext(parentContext) { return parentContext; }, // same object = no context push
    getPublicInstance(instance) { return instance; },

    // render phase: queues nothing (`place` emits a new subtree's ops in the commit that inserts it)
    // `props` and `fiber` serve form actions (forms.js: the form's `action`, startHostTransition on its fiber)
    createInstance(type, props, rootContainer, hostContext, fiber) {
      if (process.env.NODE_ENV !== "production" && globalThis.__nnCheckEventProps) globalThis.__nnCheckEventProps(type, props, null, fiber); // (dev/event-props.js)
      const { out, handlers } = splitProps(props, type);
      const inst = hostInstance(type, bridge.allocate(), handlers, hostProps(type, props), fiber);
      if (type === "html" || type === "body") inst.singleton = { id: bridge.allocate(), target: SINGLETONS[type] };
      unplaced.set(inst, { tag: type, props: out, children: [], hidden: false });
      return inst;
    },
    createTextInstance(text, rootContainer, hostContext, fiber) {
      const inst = new TextNode(bridge.allocate(), text, fiber);
      unplaced.set(inst, { tag: undefined, hidden: false });
      return inst;
    },
    appendInitialChild(parent, child) { unplaced.get(parent).children.push(child); },
    finalizeInitialChildren() { return false; }, // true would request commitMount (autoFocus)
    shouldSetTextContent() { return false; }, // every string becomes a text instance; native merges adjacent ones
    resetTextContent() {},

    prepareForCommit() { domChanged(); return null; },
    resetAfterCommit(containerInfo) {
      domChanged();
      const sent = bridge.flush(containerInfo.rootId);
      if (process.env.NODE_ENV !== "production" && sent) globalThis.__nnHostCommit?.(containerInfo);
    },
    preparePortalMount() {},
    // (each keeps the parent's `$kids` and queues its MutationObserver records; an island's own container is the page's)
    appendChild(parent, child) { place(parent); inserted(parent, child, null, place(child)); unmove(parent, child, null); bridge.appendChild(parent.nnId, child.nnId); },
    appendChildToContainer(container, child) {
      const fresh = place(child), el = instances.get(container.rootId);
      if (el) inserted(el, child, null, fresh);
      target(container); bridge.appendChild(container.rootId, child.nnId);
    },
    insertBefore(parent, child, before) { place(parent); inserted(parent, child, before, place(child)); unmove(parent, child, before); bridge.insertBefore(parent.nnId, child.nnId, before.nnId); },
    insertInContainerBefore(container, child, before) {
      const fresh = place(child), el = instances.get(container.rootId);
      if (el) inserted(el, child, before, fresh);
      target(container); bridge.insertBefore(container.rootId, child.nnId, before.nnId);
    },
    removeChild(parent, child) { removed(parent, child); unmove(parent, child); bridge.removeChild(parent.nnId, child.nnId); },
    removeChildFromContainer(container, child) { const el = instances.get(container.rootId); if (el) removed(el, child); target(container); bridge.removeChild(container.rootId, child.nnId); },
    clearContainer() {}, // island containers are created empty by native

    // React 19: no prepareUpdate/updatePayload, the diff happens here (elements whose props stayed the same never get here)
    sameProps,
    commitUpdate(instance, type, oldProps, newProps, fiber) {
      if (fiber) instance.fiber = fiber; // the committed fiber: forms.js walks the tree from it
      if (process.env.NODE_ENV !== "production" && globalThis.__nnCheckEventProps) globalThis.__nnCheckEventProps(type, newProps, oldProps, fiber || instance.fiber);
      let changed = diffProps(instance, type, oldProps, newProps);
      if (observing()) propsChanged(instance, oldProps, newProps, styleText);
      instance.props = hostProps(type, newProps);
      if (instance.localName === "style") islandStyle(instance);
      if (changed && (instance.attrs || instance.dom)) changed = reconcileJsProps(instance, oldProps, newProps, changed);
      if (changed && instance.singleton !== undefined) {
        const { wrapper, attrs } = singletonProps(changed);
        singletonAttrs(instance, attrs);
        changed = Object.keys(wrapper).length ? wrapper : null;
      }
      if (changed) bridge.updateProps(instance.nnId, changed);
    },
    commitTextUpdate(textInstance, oldText, newText) {
      if (observing()) characterDataChanged(textInstance, oldText);
      textInstance.text = newText;
      if (!textInstance.$gone) bridge.updateText(textInstance.nnId, newText); // gone: a script's text replaced it (forms.js setText)
    },
    commitMount() {},

    hideInstance(instance) { if (!parked(instance)) setHidden(instance, true); },
    unhideInstance(instance) { setHidden(instance, false); },
    hideTextInstance(t) { if (!parked(t)) setHidden(t, true); },
    unhideTextInstance(t) { setHidden(t, false); },

    // passive phase, for every deleted host component fiber (descendants included; never text, which `instances`
    // does not hold): JS-side cleanup only
    // (`$deleted`: never placed again; observers drop it, web/observers.js); a portal into it, React DOM's <html> / <body>
    // and its listeners' signals let go of it
    detachDeletedInstance(instance) {
      instances.delete(instance.nnId);
      if (instance.localName === "title") titles.delete(instance);
      instance.handlers = null;
      instance.$deleted = true;
      if (instance.$sheet) islandStyle(instance, true);
      if (instance.$observed) instance.$observed(instance);
      detachObserved(instance); // (its MutationObserver registrations stop counting: web/mutation-observer.js)
      portals.delete(instance.nnId);
      if (instance.dom) dropSignals(instance);
      const singletons = globalThis.__nnSingletons, name = instance.localName;
      if (instance.singleton !== undefined && singletons && singletons[name] === instance) {
        delete singletons[name]; // (another screen's, if one is left)
        for (const i of instances.values()) if (i.singleton !== undefined && i.localName === name) singletons[name] = i;
      }
    },

    scheduleTimeout: (fn, ms) => setTimeout(fn, ms),
    cancelTimeout: (id) => clearTimeout(id),
    noTimeout: -1,
    scheduleMicrotask: queueMicrotask,

    setCurrentUpdatePriority(p) { currentUpdatePriority = p; },
    getCurrentUpdatePriority() { return currentUpdatePriority; },
    resolveUpdatePriority() { return currentUpdatePriority !== NoEventPriority ? currentUpdatePriority : currentEventPriority; },
    trackSchedulerEvent() {}, // dev/profiling builds only
    resolveEventType() { return currentEventType; },
    resolveEventTimeStamp() { return -1.1; },
    shouldAttemptEagerTransition() { return false; },
    requestPostPaintCallback() {},

    // suspensey commits (images/stylesheets blocking a commit): opted out. startSuspendingCommit and
    // waitForCommitToBeReady are still called whenever a Suspense boundary toggles.
    maySuspendCommit() { return false; },
    maySuspendCommitOnUpdate() { return false; },
    maySuspendCommitInSyncRender() { return false; },
    preloadInstance() { return true; },
    startSuspendingCommit() { return null; },
    suspendInstance() {},
    suspendOnActiveViewTransition() {},
    waitForCommitToBeReady() { return null; },
    getSuspendedCommitReason() { return null; },

    // <ViewTransition> (React 19.3), as react-dom drives document.startViewTransition: React names the host instances
    // of the boundaries a transition animates (the reserved props $nnVTName / $nnVTClass: the element's
    // view-transition-name and -class, natively), then calls startViewTransition: phase 1 makes native capture the old
    // state of the named elements (before the mutations that follow in the same ops), phase 2 (after the mutations and
    // the names of the new state) animates (Render/NNViewTransition). The root is never captured (React cancels its
    // name; natively there is no root picture at all).
    applyViewTransitionName(instance, name, className) {
      bridge.updateProps(instance.nnId, { $nnVTName: name, $nnVTClass: className || null });
    },
    restoreViewTransitionName(instance) { bridge.updateProps(instance.nnId, { $nnVTName: null, $nnVTClass: null }); },
    cancelViewTransitionName(instance) { bridge.updateProps(instance.nnId, { $nnVTName: null, $nnVTClass: null }); },
    cancelRootViewTransitionName() {},
    restoreRootViewTransitionName() {},
    createViewTransitionInstance(name) { return { name }; }, // what a ref on <ViewTransition> receives
    // the element's border box in the viewport (a forced layout: React measures before and after the mutations, to
    // animate the boundaries that moved or resized); `view`: some of it is on screen
    measureInstance(instance) {
      const r = formOp("rect", instance.nnId);
      if (!r || !r.connected) return { rect: { x: 0, y: 0, width: 0, height: 0 }, abs: false, clip: false, view: false };
      const v = r.visible;
      return { rect: { x: r.x, y: r.y, width: r.width, height: r.height }, abs: false, clip: false, view: !!v && v[2] > 0 && v[3] > 0 };
    },
    wasInstanceInViewport(m) { return m.view; },
    hasInstanceChanged(o, n) { return o.rect.x !== n.rect.x || o.rect.y !== n.rect.y || o.rect.width !== n.rect.width || o.rect.height !== n.rect.height; },
    hasInstanceAffectedParent(o, n) { return o.rect.width !== n.rect.width || o.rect.height !== n.rect.height; },
    startViewTransition(suspendedState, container, types, mutationCallback, layoutCallback, afterMutationCallback, spawnedWorkCallback,
                        passiveCallback, errorCallback, blockedCallback, finishedAnimation) {
      bridge.viewTransition(1, types);
      mutationCallback(); // (its resetAfterCommit sends the names, the capture and the mutations)
      layoutCallback();
      afterMutationCallback(); // the new state's names
      bridge.viewTransition(2, types);
      bridge.flush(container.rootId);
      spawnedWorkCallback();
      if (finishedAnimation) finishedAnimation(); // the animation runs natively; React need not wait for it
      return null;
    },
    stopViewTransition() {},
    addViewTransitionFinishedListener(transition, callback) { callback(); },

    // <Fragment ref> (stable since React 19.3): the ref gets an empty instance, there are no DOM methods to offer
    createFragmentInstance() { return {}; },
    updateFragmentInstanceFiber() {},
    commitNewChildToFragmentInstance() {},
    deleteChildFromFragmentInstance() {},

    // useFormStatus() reads HostTransitionContext; react-dom's idle status is this object, not null
    NotPendingTransition: NOT_PENDING,
    HostTransitionContext: createContext(NOT_PENDING),
    resetFormInstance(form) { form.reset(); }, // after a form action: uncontrolled fields back to their defaults

    getInstanceFromNode() { return null; },
    beforeActiveInstanceBlur() {},
    afterActiveInstanceBlur() {},
    prepareScopeUpdate() {},
    getInstanceFromScope() { return null; },
    // dev only: defaultOnCaughtError uses it for errors replayed from the server
    bindToConsole(methodName, args) { return console[methodName].bind(console, ...args); },
  };

  return {
    config,
    instances,
    titles,
    isHidden(id) { return hiddenNow.has(instances.get(id)); },
    portalContainer,
    /** Props an element's own JS changed outside a commit (forms.js setAttribute): sent to its root's document now. */
    updateProps(inst, changed) {
      let f = inst.fiber;
      while (f && f.tag !== 3) f = f.return;
      const container = f && f.stateNode && f.stateNode.containerInfo;
      if (container) commit(JSON.stringify([OP.UPDATE_PROPS, inst.nnId, changed]), container.rootId);
    },
    /** A script set the text of `text` (a text instance of `inst`'s root: an output's value): sent to native now. */
    updateText(inst, text, value) {
      let f = inst.fiber;
      while (f && f.tag !== 3) f = f.return;
      const container = f && f.stateNode && f.stateNode.containerInfo;
      text.text = value;
      if (container) commit(JSON.stringify([OP.UPDATE_TEXT, text.nnId, value]), container.rootId);
    },
    /** A script set the text of `inst`, an element without children (react-type-animation's typing): a text node of
     *  its own, as the DOM's textContent setter adds one, created in its root's native document now (forms.js setText). */
    appendText(inst, value) {
      let f = inst.fiber;
      while (f && f.tag !== 3) f = f.return;
      const container = f && f.stateNode && f.stateNode.containerInfo;
      const text = new TextNode(bridge.allocate(), value, null);
      if (container) commit(JSON.stringify([OP.CREATE_TEXT, text.nnId, value, OP.APPEND, inst.nnId, text.nnId]), container.rootId);
      return text;
    },
    /** A script replaced `inst`'s children (forms.js setText: `textContent` / `innerHTML` = text): React's `node` (a child
     *  element of it) is hidden natively; React may still update it, unseen, as a DOM's detached node. */
    hideChild(inst, node) {
      let f = inst.fiber;
      while (f && f.tag !== 3) f = f.return;
      const container = f && f.stateNode && f.stateNode.containerInfo;
      if (container) commit(JSON.stringify([OP.SET_HIDDEN, node.nnId, 1]), container.rootId);
    },
    /** A script moved `child` (an element of the same root) to the end of `parent`'s children: native moves its view. */
    moveChild(parent, child) {
      let f = parent.fiber;
      while (f && f.tag !== 3) f = f.return;
      const container = f && f.stateNode && f.stateNode.containerInfo;
      if (container) commit(JSON.stringify([OP.APPEND, parent.nnId, child.nnId]), container.rootId);
    },
    /** run `fn` with the priority/type of the native event being dispatched */
    withEvent(priority, type, fn) {
      const prev = [currentEventPriority, currentEventType];
      currentEventPriority = priority;
      currentEventType = type;
      try { return fn(); } finally { [currentEventPriority, currentEventType] = prev; }
    },
    DiscreteEventPriority,
  };
}
