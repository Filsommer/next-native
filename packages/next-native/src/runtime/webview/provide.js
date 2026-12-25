// The native providers' contexts in the page (island.js render): each context native listed (`$nnCtx.values` and `held`)
// has one provider around the island from the first render that lists it on, its value native's once sent (`values`),
// until then what is above it (createContext's default, or a provider of `$nnCtx.wrap`). So a value that arrives after
// the page read the context updates the island: a provider added then was a new root type, and React mounted the whole
// tree again (effects twice, state lost). A context listed later (a provider native found after the mount) still does.
import { createElement } from "react";
import { contextById, contextOf } from "../contexts.js";

function Provided({ context, sent, value, children }) {
  // (Consumer: its read is not the island's, compiler/context-ids.ts READS)
  return createElement(context.Consumer, null, (above) => createElement(context, { value: sent ? value : above }, children));
}

/** (ctx, el, raw) → `el` in the providers; `again` renders once more: a context made here got its module's default.
 *  `raw`: ctx as native's JSON has it. Each props JSON is parsed anew: a value whose own JSON is the same stays the one the
 *  page has, so what reads it (or keys an effect on it) does not run when another context or the route changed. */
export function provider(again) {
  const provided = new Map(); // id -> its context, in the order listed (fixed: one listed is never dropped)
  const last = new Map(); // id -> {json, value}
  const same = (id, value, json) => {
    if (last.get(id)?.json !== json) last.set(id, { json, value });
    return last.get(id).value;
  };
  return ({ values = [], held = [] }, el, raw) => {
    const sent = new Map(values.map(([id, v], i) => [id, same(id, v, JSON.stringify(raw.values[i][1]))]));
    for (const id of [...sent.keys(), ...held]) {
      const context = provided.has(id) ? null : contextOf(id, again);
      if (context) provided.set(id, context);
    }
    // (contextById: its createContext ran twice since, the id is ambiguous)
    for (const [id, context] of provided) el = createElement(Provided, { context, sent: sent.has(id) && contextById(id) === context, value: sent.get(id) }, el);
    return el;
  };
}

/** An error boundary that caught an error a context native had not sent yet may explain: its children again, its state
 *  the one its constructor makes (React's constructors are pure: StrictMode runs them twice). Nothing outside it mounts. */
export function retry(boundary) {
  let initial;
  try { initial = new boundary.constructor(boundary.props, boundary.context).state; } catch { return; }
  const state = {};
  for (const key of Object.keys(boundary.state ?? {})) state[key] = undefined;
  boundary.setState({ ...state, ...initial });
}
