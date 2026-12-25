// guard-fold-rescan.test.ts: the shell renders natively; its fullscreen feature test says "not supported" (no document
// natively) and the toggle does nothing, without a throw.
globalThis.__scenario = [
  {
    name: "the shell renders natively and its toggle is a no-op",
    run: function () {
      __nnMountIsland(-1, "[project]/app/app-shell.tsx", "AppShell", "{}");
      var t = nn.text(-1);
      nn.check(t.indexOf("shell-native-code supported=false active=false") >= 0, "shell text: " + t);
      nn.check(nn.find(-1, function (n) { return n.tag === "nn-web"; }) === null, "no web island: " + JSON.stringify(nn.tree(-1)));
      nn.tap(nn.byText(-1, "full screen"));
      nn.check(nn.text(-1).indexOf("supported=false") >= 0, "after the tap: " + nn.text(-1));
    },
  },
];
