// dev-fast-refresh-fidelity.test.ts' lazy case: components/chip.tsx ("use client", chipText() + Chip with a counter)
// mounted directly (a server page renders it), its only other importer lib/heavy.tsx behind lazy(() => import()) and not
// loaded yet. Saving chipText must reload the islands (no importer that ran ends at a boundary), not answer "ok" with
// nothing re-run (the mounted Chip and, later, heavy.tsx would keep the old text).
var CHIP = "[project]/components/chip.tsx";
var HOST = "[project]/app/lazy/host.tsx";
function chip() { return nn.find(-2, function (n) { return n.tag === "button"; }); }
var result;
globalThis.__scenario = [
  { name: "mount the host (heavy not loaded) and the chip, tap the chip twice", run: function () {
    __nnMountIsland(-1, HOST, "default", "{}", 1);
    __nnMountIsland(-2, CHIP, "Chip", "{}", 1);
    __nnDispatch(chip().id, "onClick", "{}");
  } },
  { name: "tap again", run: function () {
    __nnDispatch(chip().id, "onClick", "{}");
  } },
  { name: "save chipText", run: function () {
    nn.check(/^chip one:2$/.test(nn.text(-2)), "before: " + JSON.stringify(nn.text(-2)));
    var p = __patches.chip;
    (0, eval)(p.code);
    result = JSON.parse(__nnHotApply(JSON.stringify(p.modules)));
    nn.check(result.status === "reload", "no importer that ran ends at a boundary: the islands reload: " + JSON.stringify(result) + " " + JSON.stringify(nn.text(-2)));
  } },
];
