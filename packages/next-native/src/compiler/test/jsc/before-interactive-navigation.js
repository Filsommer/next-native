// Hold the network response across a change of root layout. The next document has
// no external scripts. A late response belongs only to the document that requested it.
var pending = [], events = [], first;
var errors = [], error = console.error;
console.error = function () {
  errors.push(Array.prototype.map.call(arguments, String).join(" "));
  error.apply(console, arguments);
};
var realFetch = globalThis.fetch;
globalThis.fetch = function (url) {
  if (!/^https:\/\/scripts\.example\/(start|other)\.js$/.test(String(url))) return realFetch.apply(this, arguments);
  return new Promise(function (resolve) {
    pending.push(function (value) { resolve(new Response("events.push(" + JSON.stringify(value) + ")")); });
  });
};
var scripts = [
  { tag: "script", attrs: { id: "init", src: "https://scripts.example/start.js", "data-nscript": "beforeInteractive" }, text: "" },
  { tag: "script", attrs: { id: "after-start", "data-nscript": "beforeInteractive" }, text: "events.push('after')" }
];
function mount(path, head, id) {
  __test.setHead(JSON.stringify({ head: head, body: [] }));
  __nnSetRoute(JSON.stringify({ pathname: path, search: "", params: {}, segments: [] }));
  return __nnMountIsland(id, "[project]/app/counter.tsx", "default", "{}", -id);
}
globalThis.__scenario = [
  { name: "the first document waits for its own script", run: function () {
    first = mount("/first", scripts, -90);
    nn.check(pending.length === 1 && nn.text(-90) === "", "script must precede the island");
  } },
  { name: "a different document can render immediately", run: function () {
    var child = mount("/first/child", scripts, -93);
    nn.check(pending.length === 1 && nn.text(-93) === "", "routes in one document share the pending script");
    __nnUnmountIsland(first);
    __nnUnmountIsland(child);
    mount("/second", [], -91);
    nn.check(nn.text(-91).includes("Count: 0"), "the previous document must not block this one");
    pending[0]("stale");
  } },
  { name: "the stale script and its successors do not run", run: function () {
    nn.check(events.length === 0 && __nnBootScripts.length === 0, "stale execution: " + events.join());
    mount("/first", scripts, -92);
    nn.check(pending.length === 2 && nn.text(-92) === "", "the interrupted script must retry");
    if (pending[1]) pending[1]("new");
  } },
  { name: "the new document runs its scripts once and in order", run: function () {
    nn.check(events.join() === "new,after" && nn.text(-92).includes("Count: 0"), "revisit: " + events.join());
    var other = JSON.parse(JSON.stringify(scripts));
    other[0].attrs.src = "https://scripts.example/other.js";
    other[1].text = "events.push('other inline')";
    mount("/third", other, -94);
    nn.check(pending.length === 3 && nn.text(-94) === "", "script IDs can repeat with different sources");
    if (pending[2]) pending[2]("other");
  } },
  { name: "changed sources and inline text both execute", run: function () {
    nn.check(events.join() === "new,after,other,other inline" && nn.text(-94).includes("Count: 0"), "updated scripts: " + events.join());
    nn.check(!errors.length, "no React errors: " + errors.join());
  } },
];
