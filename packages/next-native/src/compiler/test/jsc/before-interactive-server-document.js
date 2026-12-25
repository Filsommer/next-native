// A server-only document has no __nnMountIsland call. Native rechecks its head on
// commit (__nnBoot), including when it has no scripts at all. Route events may
// precede the head change or represent a Back preview which is later cancelled.
var requests = [], executed = [], warnings = [];
var originalWarn = console.warn;
console.warn = function (message) {
  if (String(message).indexOf("did not load") >= 0) warnings.push(message);
  else originalWarn.apply(console, arguments);
};
globalThis.fetch = function () {
  return new Promise(function (resolve, reject) {
    requests.push({ fail: reject, finish: function (name) {
      resolve(new Response("executed.push(" + JSON.stringify(name) + ")"));
    } });
  });
};
function announce(path) {
  __nnSetRoute(JSON.stringify({ pathname: path, search: "", params: {}, segments: [] }));
}
function commit(name) {
  var head = name ? [
    { tag: "script", attrs: { src: "https://scripts.example/" + name + ".js", "data-nscript": "beforeInteractive" } },
    { tag: "script", attrs: { "data-nscript": "beforeInteractive" }, text: "executed.push('" + name + "-after')" }
  ] : [];
  __test.setHead(JSON.stringify({ head: head, body: [] }));
  __nnBoot(!!name);
}
globalThis.__scenario = [
  { name: "no script on the new page, no island to trigger a recheck", run: function () {
    announce("/first"); commit("first");
    var first = __nnMountIsland(-96, "[project]/app/counter.tsx", "default", "{}", 96);
    nn.check(requests.length === 1 && nn.text(-96) === "", "script must precede the island");
    __nnUnmountIsland(first);
    announce("/empty"); commit(null);
    requests[0].finish("stale");
  } },
  { name: "an interrupted script retries on return, but not on an ordinary child change", run: function () {
    nn.check(!executed.length && !__nnBootScripts.length, "stale execution: " + executed);
    announce("/first"); commit("first");
    announce("/first/child"); commit("first");
    nn.check(requests.length === 2, "one retry, shared by children");
    if (requests[1]) requests[1].finish("first");
  } },
  { name: "a server-only route can have its own script", run: function () {
    nn.check(executed.join() === "first,first-after", "retry: " + executed);
    announce("/second"); commit("second");
    announce("/third"); commit("third");
    nn.check(requests.length === 4, "both new documents started their own load");
    if (requests[2]) requests[2].fail(new Error("left"));
    __nnHoldRoute(true);
    announce("/preview"); commit("preview");
    nn.check(requests.length === 4, "a preview must not start a new script");
    if (requests[3]) requests[3].finish("third");
  } },
  { name: "a cancelled preview keeps the original pending script", run: function () {
    nn.check(!warnings.length && executed.join() === "first,first-after", "a pending preview ran scripts or logged an old failure");
    announce("/third"); commit("third");
    __nnHoldRoute(false);
  } },
  { name: "committing Back discards the old load", run: function () {
    nn.check(requests.length === 4 && executed.join() === "first,first-after,third,third-after", "cancel: " + executed);
    announce("/last"); commit("last");
    __nnHoldRoute(true);
    announce("/empty"); commit(null);
    if (requests[4]) requests[4].finish("stale");
  } },
  { name: "only the final head counts", run: function () {
    __nnHoldRoute(false);
  } },
  { name: "the final scriptless page is ready immediately", run: function () {
    nn.check(!__nnBootScripts.length && executed.join() === "first,first-after,third,third-after", "commit: " + executed);
    __nnMountIsland(-97, "[project]/app/counter.tsx", "default", "{}", 97);
    nn.check(nn.text(-97).includes("Count: 0"), "a later island rendered");
  } }
];
