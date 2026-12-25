// Server references for islands, evaluated at start: action props (`{"$nnAction": id, "bound"}`, islands.js revive)
// become functions, and client references inside action responses resolve through the registry. `actions()` loads
// the Flight client runtime (actions.js) the first time an action prop is revived.
const g = globalThis;
const LAYER_SUFFIX = / \[[^\]]+\] \([^)]+\)$/;

export function startActions({ modules, idMap }, actions) {
  const load = (id) => modules[id] || modules[idMap[id]] || modules[String(id).replace(LAYER_SUFFIX, "")];
  g.__turbopack_require__ = (id) => { const l = load(id); return l ? l() : {}; };
  g.__turbopack_load_by_url__ = () => Promise.resolve();
  g.__nnServerReference = (id, bound) => {
    const action = actions().createServerReference(id);
    if (!bound || !bound.length) return action;
    const args = bound.map(fromReply);
    return (...rest) => action(...args, ...rest);
  };
}

/** A plain value in React's reply encoding (how native passes bound arguments) back to JS. */
function fromReply(v) {
  if (Array.isArray(v)) return v.map(fromReply);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromReply(x)]));
  if (typeof v !== "string" || v[0] !== "$") return v;
  switch (v[1]) {
    case "$": return v.slice(1);
    case "D": return new Date(v.slice(2));
    case "n": return BigInt(v.slice(2));
    case "u": return undefined;
    default: return v === "$NaN" ? NaN : v === "$Infinity" ? Infinity : v === "$-Infinity" ? -Infinity : v === "$-0" ? -0 : v;
  }
}
