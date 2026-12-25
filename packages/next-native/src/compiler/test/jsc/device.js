function posture(value) {
  __nnWebEvent("env", JSON.stringify({ width: 400, height: 800, device: { kind: "foldable", posture: value } }));
}
function expectDevice(value) {
  const node = nn.find(-1, (x) => x.props["data-testid"] === "out");
  nn.check(node && nn.text(node) === value, "expected " + value + ", saw " + (node && nn.text(node)));
}
globalThis.__scenario = [
  { name: "mount", run() { __nnMountIsland(-1, "[project]/app/probe.tsx [app-client] (ecmascript)", "default", "{}"); } },
  { name: "old host", run() { expectDevice("unknown/undefined/undefined"); posture("closed"); } },
  { name: "closed", run() { expectDevice("foldable/closed/closed"); posture("open"); } },
  { name: "open at the same width", run() { expectDevice("foldable/open/open"); } },
];
