// juno-native-apis: what the RecoTravels port needed natively and had no API for.
// app-version-api: @next-native/core/platform appVersion / appBuild (the binary's, from __nnHost.native.runtime);
// system-sign-in-cancel-signal: @next-native/core/auth onSystemSignInEnd and the page's visibilitychange / pagehide / pageshow
// around the system browser's sheet. MAIN: appVersion / onSystemSignInEnd do not exist (the probe shows undefined and
// throws calling the listener API).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/juno-native-apis.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { readConfigFile, appVersion } from '../../cli/project.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-juno-native-apis-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const PROBE = '"use client";\nimport { useEffect, useState } from "react";\nimport { appVersion, appBuild } from "@next-native/core/platform";\n' +
  'import { onSystemSignInEnd } from "@next-native/core/auth";\n' +
  'export default function Probe() {\n  const [s, setS] = useState("pending");\n' +
  '  useEffect(() => {\n    const add = (t: string) => setS((p) => p + " " + t);\n' +
  '    const vis = () => add("vis:" + document.visibilityState);\n' +
  '    const hide = (e: PageTransitionEvent) => add("hide:" + e.persisted);\n    const show = (e: PageTransitionEvent) => add("show:" + e.persisted);\n' +
  '    document.addEventListener("visibilitychange", vis); window.addEventListener("pagehide", hide); window.addEventListener("pageshow", show);\n' +
  '    const stop = onSystemSignInEnd((r) => add("end:" + r.type + (r.message ? ":" + r.message : "")));\n' +
  '    return () => { stop(); document.removeEventListener("visibilitychange", vis); window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", show); };\n' +
  '  }, []);\n  return <p data-testid="out">{`v:${appVersion} b:${appBuild}|${s}`}</p>;\n}\n';

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: appVersion / appBuild and a cancelled system sign-in as the page sees it`, async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"lab","private":true}');
    fs.mkdirSync(path.join(dir, 'app'));
    fs.writeFileSync(path.join(dir, 'app/probe.tsx'), PROBE);
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    await r.close?.();
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island');
    const s = runScenario(outFile, 'juno-native-apis.js', { NN_TEST_NATIVE: JSON.stringify({ features: [], runtime: { platform: 'ios', abi: 1, build: 42, version: '1.4.2' } }) });
    assert.ok(s.ok, s.output);
  });
}

test('next-native.config.json version / build: checked, defaults 1.0 (1)', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'config-'));
  const file = path.join(dir, 'next-native.config.json');
  const read = (c: object) => { fs.writeFileSync(file, JSON.stringify(c)); const warns: string[] = []; const r = readConfigFile(file, (m) => warns.push(m)); return { r, warns }; };
  const ok = read({ name: 'A', version: '1.4.2', build: 42 });
  assert.deepEqual(ok.warns, [], 'known fields');
  assert.deepEqual(appVersion({ ...ok.r } as never), { version: '1.4.2', build: 42 });
  assert.deepEqual(appVersion({} as never), { version: '1.0', build: 1 });
  assert.throws(() => read({ version: '1.4.2-beta' }), /"version" must be one to three numbers/);
  assert.throws(() => read({ version: 1.4 }), /"version" must be/);
  assert.throws(() => read({ build: '42' }), /"build" must be a whole number/);
  assert.throws(() => read({ build: 0 }), /"build" must be a whole number/);
});
