// OPFS names of any length and deep paths (opfs.test.ts, JavaScriptCore over the real iOS natives on the Mac's file
// system: 255 bytes per name, 1024 per path, as iOS). Chrome 157 accepts all of these (the web-device-apis skeptic's
// D2 / S1 / S8 probes); before the fix a name over 255 bytes once percent-encoded failed with InvalidModificationError.
var NAMES = [
  "Отчёт о проделанной работе за третий квартал 2026 года.docx",
  "二〇二六年度第三四半期業績報告書および来期事業計画概要（最終版）.pdf",
  "\u{1F639}".repeat(22),
  "A".repeat(100),
  "a".repeat(1000),
  "Readme", // short names keep their readable form on disk
];
function outcome(p) { return p.then(function () { return "ok"; }, function (e) { return e.name; }); }
globalThis.__scenario = [
  {
    name: "long names",
    run() {
      navigator.storage.getDirectory().then(async function (root) {
        for (var i = 0; i < NAMES.length; i++) {
          var n = NAMES[i], label = [...n].length + " chars";
          var r = await outcome(root.getFileHandle(n, { create: true }).then(async function (h) {
            var w = await h.createWritable(); await w.write("file " + n.length); await w.close();
          }));
          nn.check(r === "ok", "file " + label + ": " + r);
          nn.check(await outcome(root.getDirectoryHandle(n + "d", { create: true })) === "ok", "directory " + label);
          var text = await (await (await root.getFileHandle(n)).getFile()).text().catch(function (e) { return e.name; });
          nn.check(text === "file " + n.length, "read back " + label + ": " + text);
        }
        var seen = [];
        for await (var [name, h] of root) seen.push(name + (h.kind === "directory" ? "/" : ""));
        var want = NAMES.concat(NAMES.map(function (n) { return n + "d/"; })).sort();
        nn.check(JSON.stringify(seen.sort()) === JSON.stringify(want), "listed by their names: " + seen.length + " of " + want.length);
        // a long name moved into a directory under another long name, then removed
        var file = await root.getFileHandle(NAMES[0]);
        var dir = await root.getDirectoryHandle(NAMES[1] + "d");
        nn.check(await outcome(file.move(dir, NAMES[4])) === "ok", "move to a long name");
        var inner = [];
        for await (var k of dir.keys()) inner.push(k);
        nn.check(JSON.stringify(inner) === JSON.stringify([NAMES[4]]), "listed after the move: " + inner.map(function (s) { return s.length; }));
        nn.check(await outcome(root.getFileHandle(NAMES[0])) === "NotFoundError", "gone from the old name");
        nn.check(await outcome(dir.removeEntry(NAMES[4])) === "ok", "remove a long name");
        var after = [];
        for await (var k2 of dir.keys()) after.push(k2);
        nn.check(after.length === 0, "directory empty after the remove: " + after.length);
        nn.check(await outcome(root.removeEntry(NAMES[1] + "d")) === "ok", "an emptied directory that held a long name is removable");
        nn.check(await outcome(root.getFileHandle("a".repeat(1000), { create: false })) === "ok", "found again without create");
        nn.check(await outcome(root.getFileHandle("a".repeat(999))) === "NotFoundError", "a different long name is another entry");
      }).catch(function (e) { nn.check(false, "long names: " + e); });
    },
  },
  {
    name: "deep paths",
    run() {
      navigator.storage.getDirectory().then(async function (root) {
        // 12 levels of 100-character names: 1200+ characters, past the 1024-byte path limit of iOS
        var d = root, depth = 0, err = "";
        try { for (; depth < 12; depth++) d = await d.getDirectoryHandle(String.fromCharCode(97 + depth).repeat(100), { create: true }); } catch (e) { err = e.name; }
        nn.check(depth === 12, "12 levels: reached " + depth + " " + err);
        var r = await outcome(d.getFileHandle("leaf.txt", { create: true }).then(async function (h) {
          var w = await h.createWritable(); await w.write("deep"); await w.close();
          if ((await (await h.getFile()).text()) !== "deep") throw new Error("bad contents");
        }));
        nn.check(r === "ok", "a file at depth 12: " + r);
        nn.check(await outcome(root.removeEntry("a".repeat(100), { recursive: true })) === "ok", "recursive remove of the deep tree");
      }).catch(function (e) { nn.check(false, "deep paths: " + e); });
    },
  },
];
