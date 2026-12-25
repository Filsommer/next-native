// A Promise a Server Component passes unawaited (Flight `$@`) reaches islands as {"$nnPromise": row, status, value |
// reason} (FlightTreeBuilder promise), keyed here by the screen whose payload has it (islands.js); web islands get the
// same marker, with that key, from web-proxy.js for
// any promise in their props or context. It revives as a real Promise that React's use() reads without suspending once
// settled (`status`/`value`/`reason`, as React instruments thenables): a pending one is kept by key until a later
// snapshot of the stream (native) or a props update (web) settles it, so what suspended on it resumes.
const pending = new Map(); // key -> thenable not settled yet
if (process.env.NODE_ENV !== "production") (globalThis.__nnSizes ||= {}).promises = () => ({ pending: pending.size }); // (leaks.test.ts)

export function revivePromise(marker, revive, scope) {
  const key = scope == null ? marker.$nnPromise : scope + ":" + marker.$nnPromise;
  let t = pending.get(key);
  if (marker.status === "pending") {
    if (!t) pending.set(key, (t = thenable(key)));
    return t;
  }
  if (t) pending.delete(key);
  else t = thenable(key);
  if (marker.status === "rejected") {
    const r = marker.reason || {};
    t.$nnSettle(false, Object.assign(new Error(r.message || "Promise rejected"), r.digest ? { digest: r.digest } : {}));
  } else {
    t.$nnSettle(true, revive(marker.value));
  }
  return t;
}

function thenable(key) {
  let settle;
  const t = new Promise((resolve, reject) => { settle = (ok, v) => (ok ? resolve(v) : reject(v)); });
  t.catch(() => {}); // what reads it handles the rejection (use() throws it to the nearest error boundary)
  t.status = "pending";
  t.$nnKey = key;
  t.$nnSettle = (ok, v) => {
    if (t.status !== "pending") return;
    if (ok) { t.status = "fulfilled"; t.value = v; } else { t.status = "rejected"; t.reason = v; }
    settle(ok, v);
  };
  return t;
}

/** A screen's islands are gone (islands.js __nnUnmountScreen): its promises no later snapshot settles. */
export function forgetPromises(scope) {
  const prefix = scope + ":";
  for (const key of pending.keys()) if (key.startsWith(prefix)) pending.delete(key);
}

// web-proxy.js: a promise in a web island's props or context as its marker; a pending one calls `settled` once it is
// (the island re-sends its props). Promises made natively get a key of their own.
const keys = new WeakMap();
let nextKey = 0;
export function promiseMarker(p, settled) {
  if (typeof p.status !== "string") { // not one React or revivePromise instrumented yet: as React does
    p.status = "pending";
    p.then((v) => { if (p.status === "pending") { p.status = "fulfilled"; p.value = v; } }, (e) => { if (p.status === "pending") { p.status = "rejected"; p.reason = e; } });
  }
  let key = p.$nnKey || keys.get(p);
  if (!key) keys.set(p, (key = "n:" + ++nextKey));
  if (p.status === "fulfilled") return { $nnPromise: key, status: "fulfilled", value: p.value };
  if (p.status === "rejected") {
    const e = p.reason;
    return { $nnPromise: key, status: "rejected", reason: { message: String((e && e.message) || e), ...(e && e.digest ? { digest: e.digest } : {}) } };
  }
  p.then(settled, settled);
  return { $nnPromise: key, status: "pending" };
}
