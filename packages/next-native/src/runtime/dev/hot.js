// Runtime of the dev islands bundle: Rolldown's dev engine prepends its DevRuntime (module cache, factories, import
// graph) and then this script (`devMode.implement`, compiler/islands-dev.ts). A Fast Refresh patch only registers the
// factories of the changed modules and their importers; native evaluates it and then calls
// __nnHotApply(changedIdsJSON) -> JSON {status, message?, remounted?}:
//   "ok"      every module between a changed one and the nearest React refresh boundaries (dev/refresh.js) re-ran and
//             React re-rendered the changed components in place: state is kept, a changed hook signature remounts;
//             `added`: new client modules joined the registry (the entry's `added` module ran again: compiler/islands-dev.ts),
//             so native mounts the screens it held for them
//   (`added` imports every client module for its loader, an importer the web has not: the walk does not follow that
//   edge, and a stale client module's loader is registered again below. A client module that exports something other
//   than components (helpers, cva variants, useX + XProvider) re-runs with the boundaries importing it, as on the web
//   when only client modules render it. Where a server component also renders it, Next reloads the page; native
//   applies in place there, state kept. An importer that has not run (behind lazy() / next/dynamic) is no path: with
//   no other importer the islands reload)
//   "reload"  the change reached the islands entry without passing a boundary (a non-component export changed):
//             native reloads the whole bundle, as Next reloads the page on the web
//   "error"   a module threw while re-running, or a component while rendering; the next good save retries
class NNDevRuntime extends DevRuntime {
  /** module id -> boundary signature (or null) of its last good run */
  accepts = new Map();
  /** modules of a failed update, retried with the next patch */
  failed = new Set();

  // no import.meta.hot API: Next apps do not use it
  createModuleHotContext() {}

  boundary(id) {
    if (!this.accepts.has(id)) {
      const exports = this.loadExports(id);
      // the entry's module of added client modules accepts its own updates: running again, it registers them
      this.accepts.set(id, exports && exports.__nnAdded ? "added" : __nnRefresh.boundary(id, exports));
    }
    return this.accepts.get(id);
  }

  apply(changed) {
    const stale = new Set();
    const boundaries = [];
    const failed = this.failed;
    const stack = [...changed, ...failed];
    const own = new Set(stack);
    while (stack.length) {
      const id = stack.pop();
      if (stale.has(id) || !(this.isExecuted(id) || failed.has(id))) continue;
      const boundary = this.boundary(id);
      stale.add(id);
      if (boundary != null) {
        boundaries.push(id);
        continue;
      }
      // every importer path must end at a boundary; `added` is none of them (a change of `added` itself is own), and
      // an importer that has not run is no path (nothing of it to re-run: it would leave the change unapplied)
      const importers = this.getImporters(id).filter((imp) => own.has(imp) || (this.isExecuted(imp) && this.boundary(imp) !== "added"));
      if (importers.length === 0) return { status: "reload", message: id + " exports something other than React components" };
      stack.push(...importers);
    }
    if (stale.size === 0) return { status: "ok", remounted: 0 };

    const had = new Set(globalThis.__nnAddedKeys || []); // the added client modules before (compiler/islands-dev.ts)
    try {
      stale.forEach((id) => this.removeModuleCache(id));
      boundaries.forEach((id) => this.initModule(id));
    } catch (e) {
      this.failed = stale;
      return { status: "error", message: describe(e) };
    }
    this.failed = new Set();
    const before = new Map(boundaries.map((id) => [id, this.accepts.get(id)]));
    stale.forEach((id) => this.accepts.delete(id));
    for (const id of boundaries) if (this.boundary(id) !== before.get(id)) return { status: "reload", message: id + " changed its exports" };

    const registry = globalThis.__nnRegistry; // islands.js: registry key "[project]/<id>" -> module namespace
    for (const id of stale) if (registry["[project]/" + id]) registry["[project]/" + id] = () => this.loadExports(id);

    // the island roots report render errors here (islands.js `failed`: onUncaughtError, an island's own boundary); one
    // the app's own boundary caught (`[caught <Boundary>]`) is the app's handled error, not a failed patch (Chrome: the
    // badge only), and a dev warning's console.error (React DOM's unknown event prop, a missing key) is none either
    const errors = [];
    globalThis.__nnPatchErrors = errors;
    const added = (globalThis.__nnAddedKeys || []).some((key) => !had.has(key));
    try {
      const remounted = __nnRefresh.perform();
      return errors.length ? { status: "error", message: errors[0].map(describe).join(" ") } : { status: "ok", remounted, ...(added ? { added } : {}) };
    } catch (e) {
      return { status: "error", message: describe(e) };
    } finally {
      globalThis.__nnPatchErrors = null;
    }
  }
}

function describe(value) {
  return value instanceof Error ? value.name + ": " + value.message : String(value);
}

globalThis.__rolldown_runtime__ ??= new NNDevRuntime("next-native");
globalThis.__nnHotApply = (changedIdsJSON) => JSON.stringify(__rolldown_runtime__.apply(JSON.parse(changedIdsJSON)));
