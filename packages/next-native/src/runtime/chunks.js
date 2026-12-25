// Chunk loader of split release bundles (compiler/islands.ts). islands.js holds the runtime and the registry; each
// client module and each library shared between chunks is a CommonJS chunk under islands/, wrapped in a function
// expression. A chunk evaluates on its first require: native reads and evaluates the file
// (`__nnHost.loadScript(path) -> function`, path relative to islands.js) and the function runs once, so a module
// shared by several chunks has one instance. Prepended to islands.js as is (not transformed by the bundler).
(function (g) {
  const cache = new Map();
  const resolve = (from, spec) => {
    const parts = from.split("/").slice(0, -1);
    for (const p of spec.split("/")) if (p === "..") parts.pop(); else if (p !== ".") parts.push(p);
    return parts.join("/");
  };
  const run = (path, factory) => {
    const module = { exports: {} };
    cache.set(path, module);
    try {
      factory(module.exports, (spec) => load(resolve(path, spec)), module);
    } catch (e) {
      cache.delete(path); // a later require evaluates it again (and reports the error again)
      throw e;
    }
    return module.exports;
  };
  const load = (path) => (cache.has(path) ? cache.get(path).exports : run(path, g.__nnHost.loadScript(path)));
  g.__nnRequire = load;
  g.__nnRequire.run = run;
  g.__nnRequire.loaded = () => [...cache.keys()];
})(globalThis);
