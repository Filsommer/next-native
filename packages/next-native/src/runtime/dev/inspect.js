// Dev inspector (SPEC §13): where each element an island renders comes from. Dev bundles route `react/jsx-dev-runtime`
// through a wrapper (compiler: islands.ts `jsxSources`) that hands every JSX call's source location ({fileName,
// lineNumber, columnNumber}, from Oxc's development JSX transform) to `recordSource`, keyed by the element's
// `_debugStack`: React 19 copies that object onto the fiber, so a host instance's fiber leads back to its JSX, and
// `fiber._debugOwner` to the components that rendered it. Native calls __nnInspectNode(viewId) only while inspecting.
import { runtime } from "../forms.js";

const sources = new WeakMap(); // element._debugStack -> {file, line, column}
// React stops capturing a stack per element after 10,000 in one render and shares one object then: no source for those
const shared = new WeakSet();
const INTERNAL = Symbol.for("next-native.internal"); // the islands runtime's own components (islands.js)

export function recordSource(element, source, root) {
  const stack = element && element._debugStack;
  if (!stack || typeof stack !== "object" || shared.has(stack)) return;
  if (sources.has(stack)) {
    sources.delete(stack);
    shared.add(stack);
    return;
  }
  const file = String(source.fileName);
  sources.set(stack, { file: file.startsWith(root) ? file.slice(root.length) : file, line: source.lineNumber, column: source.columnNumber });
}

const sourceOf = (fiber) => (fiber && fiber._debugStack && sources.get(fiber._debugStack)) || null;

// A dev bundle is one scope: Rolldown renames a top-level function that collides with another module's (`Label` beside
// a Base UI shim's `Label` becomes `Label$1`). displayName is the author's own and stays as given.
const undeconflict = (name) => name && name.replace(/\$\d+$/, "");

function nameOf(type) {
  if (!type) return null;
  if (typeof type === "string") return type;
  return type.displayName || undeconflict(type.name) || (type.render && (type.render.displayName || undeconflict(type.render.name))) ||
    (type.type && nameOf(type.type)) || null;
}

/**
 * {source, owners}: the JSX that created the element, and its owner components from the nearest out to the island's
 * root component, each with the file it is written in (where its elements come from) and where it was rendered.
 */
globalThis.__nnInspectNode = function (id) {
  const inst = runtime.host && runtime.host.instances.get(id);
  const fiber = inst && inst.fiber;
  if (!fiber) return null;
  const owners = [];
  let child = fiber;
  for (let owner = fiber._debugOwner; owner && typeof owner.tag === "number"; owner = owner._debugOwner) {
    if (owner.type && owner.type[INTERNAL]) break;
    owners.push({ name: nameOf(owner.type) || "Anonymous", file: (sourceOf(child) || {}).file || null, rendered: sourceOf(owner) });
    child = owner;
  }
  return JSON.stringify({ source: sourceOf(fiber), owners });
};

// Dev highlight (SPEC §4.5): which elements a Base UI / Radix shim drew. Dev bundles register each shim module's
// exports (compiler: islands.ts `shimMarks`); the module that defines a component registers it first.
const shimTypes = new WeakMap(); // component (function, forwardRef/memo object) -> "base-ui/dialog.js"
export function registerShim(file, exports) {
  const add = (v, nested) => {
    if (!v || (typeof v !== "function" && typeof v !== "object")) return;
    if (typeof v === "function" || v.$$typeof) {
      if (!shimTypes.has(v)) shimTypes.set(v, file);
    } else if (!nested) for (const k in v) add(v[k], true); // part namespaces: `Dialog.Popup`
  };
  for (const k in exports) add(exports[k], false);
}

const shimOf = (type) => type && (shimTypes.get(type) || (type.type && shimTypes.get(type.type)));

/** The shim that drew a host element: its JSX is not the app's (no source) and an owner is a shim's component, before
 *  the first owner the app's JSX created (a `render={<button/>}` element is the app's). */
function shimDrawn(fiber) {
  if (!fiber || sourceOf(fiber)) return null;
  for (let o = fiber._debugOwner; o && typeof o.tag === "number"; o = o._debugOwner) {
    const file = shimOf(o.type) || shimOf(o.elementType);
    if (file) return file + " › " + (nameOf(o.type) || "Anonymous");
    if (sourceOf(o) || (o.type && o.type[INTERNAL])) return null;
  }
  return null;
}

/** {viewId: "base-ui/dialog.js › Popup"} for every mounted element a shim drew. Native calls it while highlighting. */
globalThis.__nnHighlightShims = function () {
  const out = {};
  const instances = runtime.host && runtime.host.instances;
  if (instances) for (const [id, inst] of instances) {
    const shim = inst && inst.fiber && shimDrawn(inst.fiber);
    if (shim) out[id] = shim;
  }
  return JSON.stringify(out);
};

// The layout push hint (iOS Inspector/NNPushHint.swift, push-screen-hint): the first app client component, among those
// drawing the elements `ids` (a layout's own), that holds state of its own: {component, hook, file}, else null. From
// React's dev list of each component's hooks, which also holds the hooks a package's hook runs inside it (next/navigation's
// useRouter keeps a ref): only one the component's own code calls counts (its function's source, the dev bundle's);
// a package's component (next/link keeps refs) is not the layout's state.
const STATE_HOOKS = new Set(["useState", "useReducer", "useRef", "useActionState", "useOptimistic", "useFormState"]);
const appFile = (file) => !!file && !file.startsWith("/") && !file.includes("node_modules/");
const callsItself = (type, hook) => {
  const fn = type && (typeof type === "function" ? type : type.render || (type.type && (type.type.render || type.type)));
  let code = "";
  try { code = typeof fn === "function" ? Function.prototype.toString.call(fn) : ""; } catch { return false; }
  return new RegExp("\\b" + hook + "(?:\\$\\d+)?\\b\\)?\\s*\\(").test(code);
};
globalThis.__nnLayoutState = function (ids) {
  const instances = runtime.host && runtime.host.instances;
  if (!instances) return null;
  const seen = new Set();
  for (const id of ids) {
    const inst = instances.get(id);
    const path = [];
    for (let f = inst && inst.fiber; f; f = f.return) {
      if ((f.type && f.type[INTERNAL]) || seen.has(f)) break; // (above: checked from an earlier id)
      seen.add(f);
      path.push(f);
      const hook = typeof f.type !== "string" && f._debugHookTypes && f._debugHookTypes.find((h) => STATE_HOOKS.has(h) && callsItself(f.type, h));
      if (!hook) continue;
      // the component's own JSX on the way here: its file
      const made = path.find((c) => c._debugOwner === f || (f.alternate && c._debugOwner === f.alternate));
      const file = made && (sourceOf(made) || {}).file;
      if (appFile(file)) return JSON.stringify({ component: nameOf(f.type) || "Anonymous", hook, file });
    }
  }
  return null;
};
