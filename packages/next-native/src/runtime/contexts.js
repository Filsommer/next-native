// The registry of React contexts by id (SPEC §12 "React context in web islands"), in the native islands bundle and in
// the web islands page: compiler/context-ids.ts wraps every createContext call as `__nnCtx(context, "<file>:<n>")`.
// Must evaluate before the modules that create contexts (the bundles' entries import it first). A call site that
// creates a second context (a helper's createContext) makes its id ambiguous: it maps to null and is never bridged.
import { createContext } from "react";
import "./stores.js"; // the same for zustand stores (context-ids.ts tags their calls too)

const g = globalThis;
const byId = new Map(); // id -> context | null
const early = new Map(); // id -> what to call once its module made it (contextOf)

g.__nnCtx = (context, id) => {
  if (context && typeof context === "object") {
    const made = early.get(id);
    if (made) { // the page has its provider already: that context, with this default
      early.delete(id);
      const c = byId.get(id);
      c._currentValue = c._currentValue2 = c.$nnDefault = context._currentValue;
      made();
      return c;
    }
    byId.set(id, byId.has(id) && byId.get(id) !== context ? null : context);
    context.$nnId = id;
    context.$nnDefault = context._currentValue; // the default value (nothing pushed a provider yet)
  }
  return context;
};

/** The context of `id` in this bundle (undefined: not created yet or ambiguous). */
export const contextById = (id) => byId.get(id) || undefined;
/** The same for the web islands page, made here when its module has not evaluated yet (an import() in the island):
 *  `made` is called once it has. */
export function contextOf(id, made) {
  if (!byId.has(id)) {
    const c = createContext(undefined);
    c.$nnId = id;
    byId.set(id, c);
    early.set(id, made);
  }
  return contextById(id);
}
/** [id, context] of every bridgeable context created so far. */
export function* contexts() {
  for (const [id, c] of byId) if (c) yield [id, c];
}
