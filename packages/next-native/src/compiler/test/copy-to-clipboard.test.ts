import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

test('copy-to-clipboard v4 resolves success and failure alongside a nested synchronous v3', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-copy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('package.json', '{"name":"copy-lab","private":true}');
  for (const [prefix, version] of [['app', '4.0.2'], ['app/legacy', '3.3.3']]) {
    const pkg = prefix + '/node_modules/copy-to-clipboard';
    write(pkg + '/package.json', JSON.stringify({ name: 'copy-to-clipboard', version, exports: './index.js' }));
    write(pkg + '/index.js', 'export default () => document.execCommand("copy");');
  }
  write('app/legacy/copy.js', 'export { default } from "copy-to-clipboard";');
  write('app/lab.jsx', `"use client";
    import copy from "copy-to-clipboard";
    import legacy from "./legacy/copy";
    export default function Lab() { globalThis.copies = { copy, legacy, required: require("copy-to-clipboard").default }; return null; }`);
  write('scenario.js', `globalThis.__scenario = [
    { name: "both majors", run() {
      __nnMountIsland(-1, "[project]/app/lab.jsx [app-client] (ecmascript)", "default", "{}");
      const writes = [];
      navigator.clipboard.writeText = async text => { if (text === "deny") throw Error("denied"); writes.push(text); };
      nn.check(copies.legacy("old") === true, "v3 sync");
      nn.check(typeof copies.required === "function", "require default is callable");
      const result = copies.copy("new");
      nn.check(typeof result?.then === "function", "v4 promise");
      Promise.all([result, copies.required?.("required"), copies.required?.("deny")]).then(flags => { globalThis.record = [writes, flags].join(); });
    }},
    { name: "settled", run() { nn.check(globalThis.record === "old,new,required,true,true,false", "write results " + globalThis.record); }}
  ];`);
  for (const mode of ['dev', 'release'] as const) {
    await t.test(mode, async () => {
      const outFile = path.join(dir, mode + '.js');
      const bundle = await buildIslands({ projectDir: dir, outFile, mode });
      assert.ok(bundle.ok, bundle.error);
      assert.deepEqual(bundle.web, []);
      const result = runScenario(outFile, path.join(dir, 'scenario.js'));
      assert.ok(result.ok, result.output);
    });
  }
});
