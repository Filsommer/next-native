// navigator.share / canShare with files (src/runtime/web/share.js) over the harness's share sheet (web-platform.swift:
// it records the share and the staged files NNShareFiles.swift linked, "<index>/<name>:<bytes>", and resolves). Runs
// share-probe.js' cases one per step (a share settles before the next starts), a tap on the counter fixture before each
// `gesture` case, a `via` one's input as native sends it; web.test.ts compares the answers with Chrome on Android's
// (share-chrome.json) and the staged files.
var M = "[project]/app/counter.tsx [app-client] (ecmascript)";
var steps = [{ name: "mount", run() { __nnMountIsland(-1, M, "default", JSON.stringify({ label: "Taps" })); __nnMountIsland(-2, M, "ShareForm", "{}"); } }];
// a `via` case's input as native sends it: a tap on the submit button submits the form (NNForms.submit: "submit" at the
// form, its only listener), a tap on the checkbox toggles it ("change" at the box); serials as NNDocument.dispatch's
var serial = 800000;
var tag = function (t) { return nn.find(-2, function (n) { return n.tag === t; }).id; };
var native = function (id, name, payload) { payload.$nnTarget = id; payload.$nnEvent = ++serial; __nnDispatch(id, name, JSON.stringify(payload)); };
var shares = function () { return __webTest.calls().filter(function (c) { return /^share /.test(c); }); };
var seen = 0, calls = {};
var mark = function (i) { var all = shares(); if (i >= 0) calls[i] = all.slice(seen); seen = all.length; };
__shareCases.forEach(function (c, i) {
  steps.push({ name: "case " + i + ": " + c.code.slice(0, 60), run() {
    mark(i - 1);
    if (c.gesture) nn.tap(nn.byText(-1, "Taps"));
    if (c.via === "submit") { __shareNext = i; native(tag("form"), "onSubmit", { submitter: tag("button") }); }
    else if (c.via === "change") { __shareNext = i; native(tag("input"), "onChange", { checked: true }); }
    else if (c.via) __shareScripted(i);
    else __shareCase(i);
  } });
});
steps.push({ name: "answer", run() { mark(__shareCases.length - 1); nn.check(true, "SHARE " + JSON.stringify({ out: __shareOut, calls: calls })); } });
globalThis.__scenario = steps;
