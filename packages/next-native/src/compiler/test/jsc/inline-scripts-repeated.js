// runtime-script-ui fix (skeptic §3 row 1): one document's repeated scripts each run, as Chrome's parser runs every
// <script> element (two with the same text, two with the same id and different text, the same text again in <body>; a
// beforeInteractive one twice); only another document skips what this JS context already ran. Fails on fc640f119f
// (`same,x1,root`: a dedupe by id / src / text inside the document).
var K = "[project]/app/counter.tsx";
var script = function (attrs, text) { return { tag: "script", attrs: attrs, text: text || "" }; };
var bi = function (id, text) { return script({ id: id, "data-nscript": "beforeInteractive" }, text); };
globalThis.__order = [];
globalThis.__scenario = [
  { name: "a document's repeated scripts each run", run: function () {
    __test.setHead(JSON.stringify({
      head: [script({}, '__order.push("same")'), script({}, '__order.push("same")'),
        script({ id: "x" }, '__order.push("x1")'), script({ id: "x" }, '__order.push("x2")'),
        bi("root", '__order.push("root")'), script({ "data-nscript": "beforeInteractive" }, '__order.push("bi")'),
        script({ "data-nscript": "beforeInteractive" }, '__order.push("bi")')],
      body: [script({}, '__order.push("same")')],
    }));
    __nnMountIsland(-70, K, "default", "{}", 8);
    nn.check(__order.join() === "same,same,x1,x2,same,root,bi,bi", "every one, in order: " + __order.join());
    nn.check(__nnBootScripts.length === 8, "web island pages get all of them: " + __nnBootScripts.length);
  } },
  { name: "another document skips what the first one ran, runs its own repeats", run: function () {
    __test.setHead(JSON.stringify({
      head: [script({}, '__order.push("same")'), script({}, '__order.push("o")'), script({}, '__order.push("o")'), bi("other", '__order.push("other")')],
      body: [],
    }));
    __nnSetRoute(JSON.stringify({ pathname: "/other", search: "", params: {}, segments: [] }));
    __nnMountIsland(-71, K, "default", "{}", 9);
    nn.check(__order.join() === "same,same,x1,x2,same,root,bi,bi,o,o,other", "its own scripts only: " + __order.join());
    nn.check(__nnBootScripts.length === 4, "its web island pages get its list: " + __nnBootScripts.length);
    // back to the first document: nothing runs again
    __test.setHead(JSON.stringify({ head: [script({}, '__order.push("same")'), bi("root", '__order.push("root")')], body: [] }));
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [] }));
    __nnMountIsland(-72, K, "default", "{}", 10);
    nn.check(__order.join() === "same,same,x1,x2,same,root,bi,bi,o,o,other", "nothing twice: " + __order.join());
  } },
];
