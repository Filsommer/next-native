// edge-blockers-8-12 (Edge blocker 10): the first island waits for a beforeInteractive src (React's use() on the load);
// when it renders again after the load it must call use() again, or React's dev build logs "This library called use()
// to suspend in a previous render but did not call use() when it finished" (Edge: at a reload of /login, from the
// runtime's own Island). MAIN: Island called use() only while the load was pending (`if (boot) use(boot)`), and the
// load's end set `boot = null`. Islands mounted after the load read the settled load without suspending.
var K = "[project]/app/counter.tsx";
// the src loads when the scenario says (a network script: DataDome's tags.js), so the island waits in its own root first
var release;
var realFetch = globalThis.fetch;
globalThis.fetch = function (url) {
  if (String(url) !== "https://tags.example/tags.js") return realFetch.apply(this, arguments);
  return new Promise(function (resolve) { release = function () { resolve(new Response("window.__loaded = 1;")); }; });
};
var errors = [];
var error = console.error;
console.error = function () { errors.push(Array.prototype.map.call(arguments, String).join(" ")); error.apply(console, arguments); };
globalThis.__scenario = [
  { name: "the first island waits for the src", run: function () {
    __test.setHead(JSON.stringify({ head: [{ tag: "script", attrs: { id: "dd-tags", src: "https://tags.example/tags.js", "data-nscript": "beforeInteractive" }, text: "" }], body: [] }));
    __nnMountIsland(-80, K, "default", "{}", 9);
    nn.check(nn.text(-80) === "", "the island waits: " + JSON.stringify(nn.text(-80)));
  } },
  { name: "still waiting while the src loads", run: function () {
    nn.check(nn.text(-80) === "" && typeof release === "function", "the island still waits: " + JSON.stringify(nn.text(-80)));
    release();
  } },
  { name: "it renders after the load, with no use() error", run: function () {
    nn.check(window.__loaded === 1, "the src ran");
    nn.check(nn.text(-80).indexOf("Count: 0") >= 0, "the island rendered: " + JSON.stringify(nn.text(-80)));
    __nnMountIsland(-81, K, "default", "{}", 10);
    nn.check(nn.text(-81).indexOf("Count: 0") >= 0, "an island mounted after the load renders at once: " + JSON.stringify(nn.text(-81)));
    nn.check(!errors.some(function (e) { return /use\(\)/.test(e); }), "no use() error: " + JSON.stringify(errors));
  } },
];
