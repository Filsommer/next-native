// compression.test.ts: compression-probe.js's answer in JavaScriptCore with the iOS natives (NNWebZlib.swift), printed
// as one "CS {json}" line the test compares with Chrome 157's (compression-chrome.json).
globalThis.__scenario = [
  { name: "probe", run() { __csProbe().then(function (r) { globalThis.__cs = r; }, function (e) { globalThis.__cs = { error: String(e && e.stack || e) }; }); } },
  { name: "answer", run() { nn.check(!!globalThis.__cs, "CS " + JSON.stringify(globalThis.__cs || null)); } },
];
