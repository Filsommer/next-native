// Server Actions from islands, as Next's app router calls them (client/components/router-reducer/reducers/
// server-action-reducer.ts): arguments encoded by React's encodeReply, POSTed one at a time with `Next-Action`, the
// Flight response decoded by React's client for the return value. Native does the HTTP request and applies what the
// response does to the page (revalidated tree, redirect) BEFORE the action settles here, so optimistic state
// (useOptimistic) hands over to the new server props without a flicker. Only bundled when the app has actions, and
// loaded like a client module: with the first module that imports an action, or the first action prop
// (server-refs.js).
//
// JS -> native: __nn.callServer(callId, requestJSON), settled by __nnServerDone(callId, ok, resultJSON)
//   {resolve: "<module key>#<export>"} -> {id}                     dev builds name actions by module and export
//   {id, body: string | [[name, string | {base64, type, name}]]}  -> {status, rsc, type, body, redirect?, redirectType?, notFound?,
//                                                                    discardedRevalidation?}
// A request that got no answer (no server reachable, no serverUrl in a release build, the connection dropped before a
// response) fails as `{network: "fetch"}`, one whose body broke off where the HTTP stack noticed as `{network: "body"}`:
// the call rejects as fetch() and the body's reader do in Chrome, TypeError "Failed to fetch" / "network error", which
// Next's fetchServerAction passes on as they are (a body that ended cleanly but short: React's "Connection closed.").
// Release builds updated by deployment (compiler/ota.ts) name actions by key: the id is the current deployment's
// (`__nnHost.deployment().actions`). A server that does not know it (another deployment answered) fails the call as
// Next does (UnrecognizedActionError, which next/navigation's unstable_isUnrecognizedActionError tells), and native
// makes that deployment pending for its next safe point; the page stays as it is (SPEC §15).
import { createFromReadableStream, createServerReference as createReference, createTemporaryReferenceSet, encodeReply } from "react-server-dom-turbopack/client";
import { blobBytes } from "./web/form-data.js";

import { unrecognizedAction } from "./action-error.js";

const g = globalThis;
const ACTION_ID = /^[0-9a-f]{42}$/;

const calls = new Map();
let nextCall = 1;
g.__nnServerDone = (callId, ok, json) => {
  const c = calls.get(callId);
  if (!c) return;
  calls.delete(callId);
  let result;
  try { result = json ? JSON.parse(json) : {}; } catch (e) { return c.reject(e); } // (else the call would wait forever)
  if (ok) c.resolve(result);
  else c.reject(result.network ? new TypeError(result.network === "body" ? "network error" : "Failed to fetch") : new Error(result.message || "Server Action request failed"));
};

function nativeCall(request) {
  return new Promise((resolve, reject) => {
    const callId = nextCall++;
    calls.set(callId, { resolve, reject });
    try { g.__nn.callServer(callId, JSON.stringify(request)); } catch (e) { calls.delete(callId); throw e; }
  });
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return s;
}

const encodeBody = (body) => (typeof body === "string" ? body
  : Array.from(body, ([name, v]) => [name, typeof v === "string" ? v : { base64: base64(blobBytes(v)), type: v.type, name: v.name }]));

/** Next's arg mask: the id's first byte says which arguments the action reads (shared/lib/server-reference-info). */
function omitUnusedArgs(id, args) {
  if (!ACTION_ID.test(id)) return args;
  const info = parseInt(id.slice(0, 2), 16);
  const out = new Array(args.length);
  let length = 0;
  for (let i = 0; i < args.length; i++) {
    if (i < 6 ? (info >> (6 - i)) & 1 : info & 1) { out[i] = args[i]; length = i + 1; }
  }
  out.length = length;
  return out;
}

const resolved = new Map();
async function actionId(ref) {
  if (ACTION_ID.test(ref)) return ref;
  const deployment = g.__nnHost && g.__nnHost.deployment ? g.__nnHost.deployment() : null;
  if (deployment && deployment.actions[ref]) return deployment.actions[ref];
  // a failed lookup (dev server restarting, route not compiled yet) is not kept: the next call asks again
  if (!resolved.has(ref)) resolved.set(ref, nativeCall({ resolve: ref }).then((r) => r.id, (e) => { resolved.delete(ref); throw e; }));
  return resolved.get(ref);
}

/** A one-chunk byte stream for createFromReadableStream (JavaScriptCore has no ReadableStream). */
function streamOf(text) {
  let done = false;
  return {
    getReader: () => ({
      read: () => Promise.resolve(done ? { done: true, value: undefined } : ((done = true), { done: false, value: new TextEncoder().encode(text) })),
      releaseLock() {},
      cancel: () => Promise.resolve(),
    }),
  };
}

function redirectError(url, type) {
  const e = new Error("NEXT_REDIRECT");
  e.digest = `NEXT_REDIRECT;${type};${url};303;`;
  e.handled = true; // native already navigated
  return e;
}

async function send(ref, args, call) {
  const id = await actionId(ref);
  const temporaryReferences = createTemporaryReferenceSet();
  const body = await encodeReply(omitUnusedArgs(id, args), { temporaryReferences });
  // native holds prefetch requests from here until the call settled (callServer), then Next's revalidation cooldown
  // after one that revalidated: none carries cookies from before its answer (nav/NNActionHold; vela-login-hang)
  if (g.__nn.formOp) { g.__nn.formOp("actionStarted", 0, ""); call.started = true; }
  const r = await nativeCall({ id, body: encodeBody(body) });
  call.revalidated = !!r.revalidated;
  if (r.notFound) throw unrecognizedAction(id);
  if (r.redirect) {
    if (r.discardedRevalidation) needsRefresh = true;
    throw redirectError(r.redirect, r.redirectType || "push");
  }
  // not a Flight answer (a proxy's error page, a 5xx of the host): Next's words, a text/plain error's own text
  if (!r.rsc) throw new Error(r.status >= 400 && r.type === "text/plain" ? r.body : "An unexpected response was received from the server.");
  const response = await createFromReadableStream(streamOf(r.body), { callServer, temporaryReferences });
  return { value: response.a, discarded: !!r.discardedRevalidation };
}

let queue = Promise.resolve();
// Next's action queue (app-router-instance.js): an action a navigation discarded whose answer revalidated asks for a
// refresh once the queue is idle (`needsRefresh`), so what it wrote shows without the navigation being undone; native
// tells (`discardedRevalidation`: a navigation started while it ran)
let queued = 0, needsRefresh = false;
/** Next dispatches actions one at a time per client: the next starts when the previous settled. */
function callServer(id, args) {
  queued++;
  const call = { started: false, revalidated: false };
  const run = () => send(id, args, call).then((r) => { if (r.discarded) needsRefresh = true; return r.value; });
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  const settled = () => {
    // the prefetch hold ends here, before the caller's `await` goes on (Next's cooldown starts when its reducer has the
    // answer, and the next action of a chain is sent at once, inside it)
    if (call.started) g.__nn.formOp("actionSettled", call.revalidated ? 1 : 0, "");
    if (--queued === 0 && needsRefresh) { needsRefresh = false; g.__nn.refresh && g.__nn.refresh(); }
  };
  p.then(settled, settled);
  return p;
}

export const createServerReference = (id) => createReference(id, callServer);
