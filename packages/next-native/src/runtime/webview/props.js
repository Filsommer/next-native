// A web island's props from native (src/runtime/web-proxy.js encodes them): {"$nnFn": path} → a function calling
// native, {"$nnDate": iso} → a Date, {"$nnPromise": key, …} → a thenable (promises.js), {"$nnRef": {module, export}} → that
// export of the page's module, {"$nnEl": …} → a React element: a host element or fragment, or a component of
// the page's `modules` (a web island, a native island's component, a client module in server children), {"$nnHost": path}
// → a native element's stand-in (nativeElement).
import { Component, createElement, Fragment } from "react";
import { revivePromise } from "../promises.js";

/** `modules`: key → () => module namespace (evaluated on first use); `fn(path)`: the function calling native. */
/** An export of one of `modules`, or a member of one ("motion.div"); the module evaluates on first use. */
export function component(modules, module, name) {
  let value = modules[module] && modules[module]();
  for (const part of name.split(".")) value = value == null ? undefined : value[part];
  return value;
}

/** A module's export as Flight names it: "*" the namespace, "" CommonJS's default interop, else that export. */
function moduleValue(modules, module, name) {
  if (name !== "*" && name !== "") return component(modules, module, name);
  const mod = modules[module] && modules[module]();
  return name === "*" || !mod ? mod : mod.__esModule || mod.default ? mod.default : mod;
}

export function reviver(modules, fn, log) {
  const hosts = new Map(); // path -> its stand-in, the same one every render (an effect depending on it does not re-run)
  return (json) => JSON.parse(json, (k, v) => {
    if (v && typeof v.$nnFn === "string") return fn(v.$nnFn);
    if (v && typeof v.$nnHost === "string") {
      if (!hosts.has(v.$nnHost)) hosts.set(v.$nnHost, nativeElement(fn, v.$nnHost));
      return hosts.get(v.$nnHost);
    }
    if (v && typeof v.$nnDate === "string") return new Date(v.$nnDate);
    if (v && typeof v.$nnPromise === "string") return revivePromise(v, (x) => x);
    // a client module's export passed as a value (a theme object): the page's copy, as islands.js revives it natively
    if (v && v.$nnRef && typeof v.$nnRef.module === "string") {
      try { return moduleValue(modules, v.$nnRef.module, v.$nnRef.export); } catch (e) { log(2, "next-native: " + v.$nnRef.module + " cannot load in a web island:", e); return undefined; }
    }
    if (v && v.$nnEl) {
      const { tag, module, export: name, props: { children, ...props } = {}, key } = v.$nnEl;
      const kids = [].concat(children ?? []);
      if (!module) return createElement(tag === null ? Fragment : tag, key === undefined ? props : { ...props, key }, ...kids);
      let type;
      try { type = component(modules, module, name); } catch (e) { log(2, "next-native: " + module + " cannot load in a web island:", e); }
      // a component the page does not have shows what it was given (as a native island does)
      if (!type) return kids.length ? createElement(Fragment, key === undefined ? null : { key }, ...kids) : null;
      return createElement(guarded(type, module, log), key === undefined ? props : { ...props, key }, ...kids);
    }
    return v;
  });
}

// Around a component from a native island or server children: if its first render throws (it may need what only the
// app's own render has, a provider native did not send), its children show instead and the rest of the island renders.
// An error after it rendered once (an effect's state change, an update), or Next's redirect() / notFound(), is the app's:
// it goes on to the island's root (the error.tsx above the island, else global-error.js), as in Chrome. The wrapper is a component of
// its own (one per type) that takes the element's props, ref included, so that what clones the element (Radix's
// asChild, Base UI's render) reaches the component.
const wrappers = new Map();
export function guarded(type, module, log) {
  let Wrapper = wrappers.get(type);
  if (!Wrapper) {
    Wrapper = (props) => createElement(Guard, { module, log, fallback: [].concat(props.children ?? []) }, createElement(type, props));
    Wrapper.displayName = "NNGuard(" + ((type && (type.displayName || type.name)) || module) + ")";
    wrappers.set(type, Wrapper);
  }
  return Wrapper;
}

class Guard extends Component {
  constructor(props) { super(props); this.state = { failed: null }; }
  static getDerivedStateFromError(e) { return { failed: { e } }; }
  componentDidMount() { this.shown = !this.state.failed; }
  componentDidUpdate() { this.shown ||= !this.state.failed; } // (provide.js retry)
  componentDidCatch(e) { this.props.log(2, "next-native: " + this.props.module + " failed in a web island; its children show instead:", e); }
  render() {
    const failed = this.state.failed;
    if (!failed) return this.props.children;
    if (this.shown || /^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK)/.test(String(failed.e && failed.e.message))) throw failed.e;
    return createElement(Fragment, null, ...this.props.fallback);
  }
}

/** The island's element: its children as arguments, as JSX passes them. An array prop is a list to React, which wants
 *  keys on every element ("Each child in a list should have a unique key" from every island's component that renders
 *  its children; test/web-island-element.test.ts). */
export function islandElement(Component, props) {
  const { children } = props;
  return Array.isArray(children) ? createElement(Component, { ...props, children: undefined }, ...children) : createElement(Component, props);
}

// A native element in the props (web-proxy.js encode: a ref's <button>, base-ui's finalFocus={triggerRef}): an HTMLElement
// of the page's, not in its document, whose focus(), blur(), click() and scrollIntoView() run on the native element (the
// dialog's focus goes back to its trigger). Its other members are a detached element's (SPEC §12, LIMITS).
const HOST_METHODS = ["focus", "blur", "click", "scrollIntoView"];
function nativeElement(fn, path) {
  const el = document.createElement("nn-native-element");
  // as on the web, these never throw: an element native no longer has does nothing
  for (const m of HOST_METHODS) el[m] = (arg) => { fn("$nnHost")(path, m, arg).catch(() => {}); };
  return el;
}
