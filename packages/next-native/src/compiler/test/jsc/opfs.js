// The Origin Private File System in JavaScriptCore over the real iOS natives (NNWebFileSystem.swift); opfs.test.ts runs
// it twice with one NN_WEB_STORAGE: the second JS context finds the files the first one wrote (a kill + relaunch).
globalThis.__scenario = [
  {
    name: "previous run",
    run() {
      navigator.storage.getDirectory().then(async function (root) {
        var names = [];
        for await (var [name, handle] of root) names.push(name + (handle.kind === "directory" ? "/" : ""));
        var note = "";
        try { note = await (await (await (await root.getDirectoryHandle("notes")).getFileHandle("Hello World.txt")).getFile()).text(); } catch (e) { note = e.name; }
        nn.check(true, "previous run: " + JSON.stringify(names.sort()) + " " + note);
      }).catch(function (e) { nn.check(false, "previous run: " + e); });
    },
  },
  {
    name: "write",
    run() {
      navigator.storage.getDirectory().then(async function (root) {
        var dir = await root.getDirectoryHandle("notes", { create: true });
        var file = await dir.getFileHandle("Hello World.txt", { create: true });
        var w = await file.createWritable({ keepExistingData: true });
        var before = (await file.getFile()).size;
        await w.seek(before);
        await w.write("run " + (before / 6 + 1) + "\n");
        nn.check((await file.getFile()).size === before, "unchanged until close");
        await w.close();
        nn.check((await file.getFile()).size === before + 6, "appended on close");
        var est = await navigator.storage.estimate();
        nn.check(est.usage >= before + 6, "estimate counts the file: " + est.usage);
      }).catch(function (e) { nn.check(false, "write: " + e); });
    },
  },
];
