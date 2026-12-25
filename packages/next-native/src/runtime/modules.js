// Native modules from JS (SPEC §4.4):
//   __nnModules.call(module, method, ...args) -> Promise    via __nnHost.callModule(module, method, argsJSON, callbackId)
//   __nnModules.callSync(module, method, ...args) -> value  via __nnHost.callModuleSync(module, method, argsJSON) -> resultJSON
// Native settles async calls later with __nnResolve(callbackId, ok, resultJSON); on failure resultJSON is
// {"code": "...", "message": "..."}. A failing sync call throws a JS exception from native.
const g = globalThis;
const pending = new Map();
let nextCallbackId = 1;

const parse = (json) => (json == null || json === "" ? undefined : JSON.parse(json));

function moduleError(module, method, json) {
  let { code = "E_MODULE", message = "native module call failed" } = parse(json) || {};
  if (code === "E_NO_MODULE") message += " in this build of the app: ship a new one (hasNative() tells)";
  return Object.assign(new Error(`${module}.${method}: ${message}`), { code });
}

g.__nnModules = {
  call(module, method, ...args) {
    return new Promise((resolve, reject) => {
      const id = nextCallbackId++;
      pending.set(id, { resolve, reject, module, method });
      try { g.__nnHost.callModule(module, method, JSON.stringify(args), id); } catch (e) { pending.delete(id); throw e; }
    });
  },
  callSync(module, method, ...args) {
    return parse(g.__nnHost.callModuleSync(module, method, JSON.stringify(args)));
  },
};

g.__nnResolve = (callbackId, ok, resultJSON) => {
  const p = pending.get(callbackId);
  if (!p) return;
  pending.delete(callbackId);
  // an answer that is not JSON rejects (the call would wait forever)
  try { if (ok) p.resolve(parse(resultJSON)); else p.reject(moduleError(p.module, p.method, resultJSON)); } catch (e) { p.reject(e); }
};
