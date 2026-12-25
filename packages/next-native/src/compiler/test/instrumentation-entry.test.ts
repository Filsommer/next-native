// A server-only app can start client instrumentation without registering a React component.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildBundle } from '../bundle.ts';
import { buildIslands } from '../islands.ts';
import { islandsManifest } from '../islands-manifest.ts';
import { publishDeployment } from '../ota.ts';
import { runScenario } from './jsc.ts';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));

for (const variant of ['plain', 'startup', 'retry'] as const) test('server-only entry: ' + variant, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-instrumentation-entry-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('package.json', '{"name":"instrumentation-entry","private":true}');
  write('app/page.tsx', 'export default function Page(){return <h1>Server only</h1>}');
  write('.next/BUILD_ID', 'startup');
  write('.next/server/app/page_client-reference-manifest.js', 'globalThis.__RSC_MANIFEST={};globalThis.__RSC_MANIFEST["/page"]={"clientModules":{}};');
  write('.next/server/app-paths-manifest.json', '{"/page":"app/page.js"}');
  write('.next/app-path-routes-manifest.json', '{"/page":"/"}');
  write('.next/routes-manifest.json', '{"basePath":"","redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}');
  write('.next/prerender-manifest.json', '{"version":4,"routes":{"/":{"srcRoute":null,"dataRoute":"/index.rsc"}},"dynamicRoutes":{},"notFoundRoutes":[],"preview":{}}');
  write('.next/server/app/index.rsc', '0:{"b":"startup","f":[]}\n');

  const expected = variant === 'plain' ? { islands: null } : { islands: 'islands.js', instrumentation: true };
  const entry = ({ islands, instrumentation }: { islands: string | null; instrumentation?: true }) =>
    ({ islands, ...(instrumentation && { instrumentation }) });
  if (variant !== 'plain') {
    write('src/instrumentation-client.ts', 'import "./analytics"; globalThis.__startup = (globalThis.__startup || 0) + 1;' +
      'export function onRouterTransitionStart(){globalThis.__transition = true;}');
    write('src/analytics.ts', (variant === 'retry' ? '"use client";' : '') +
      'globalThis.__analytics = (globalThis.__analytics || 0) + 1;' +
      'globalThis.__startURL = window.location.pathname + location.search + location.hash;');
    if (variant === 'retry') write('app/orphan.tsx', '"use client"; import {missing} from "missing-entry-fixture"; export default () => missing();');
  }
  // Each check gets a fresh context. A preserving reload must use the installed URL, not the initial route.
  const check = (root: string, pathname: string, screen: number) => {
    if (variant === 'plain') return assert.equal(fs.existsSync(path.join(root, 'islands.js')), false);
    const search = '?source=app%20link';
    const url = pathname + search + '#today';
    const startupRoute = JSON.stringify({ pathname, search, params: {}, segments: [], screen, urls: [url], index: 0 });
    write('check.js', 'globalThis.__scenario = [{name:"startup", run:function(){' +
      'nn.check(globalThis.__startURL === ' + JSON.stringify(url) + ', "import observed " + globalThis.__startURL);' +
      'nn.check(!globalThis.__transition, "no synthetic navigation");' +
      '__nnSetRoute(JSON.stringify({pathname:"/later",search:"",params:{},segments:[],screen:91}),91);' +
      'nn.check(location.pathname === "/later", "later route updates normally");' +
      'nn.check(globalThis.__analytics === 1, "dependency ran once");nn.check(globalThis.__startup === 1, "entry ran once");}}];');
    const s = runScenario(path.join(root, 'islands.js'), path.join(dir, 'check.js'), { NN_TEST_NATIVE: JSON.stringify({ startupRoute }) });
    assert.ok(s.ok, s.output);
  };
  const outDir = path.join(dir, '.next-native/embedded');
  const bundle = await buildBundle({ projectDir: dir, outDir, mode: 'release' });
  assert.deepEqual(entry(bundle.manifest), expected);
  if (variant === 'plain') {
    assert.doesNotMatch(bundle.warnings.join('\n'), /ota keygen/);
    assert.deepEqual(bundle.manifest.signing, { keys: [], unsigned: false });
    const online = await buildBundle({ projectDir: dir, outDir, mode: 'release', serverUrl: 'https://example.invalid' });
    assert.match(online.warnings.join('\n'), /ota keygen/);
  }
  if (variant === 'retry') {
    const warning = bundle.warnings.find((w) => w.includes('orphan.tsx'));
    assert.ok(warning && !warning.includes('analytics.ts'), 'the startup import survived the retry');
  }
  check(outDir, '/login', 1);
  check(outDir, '/retained', 17);

  // The publisher writes only the scratch project's static files. Materialize them by manifest path for JSC.
  const { manifest } = await publishDeployment({ projectDir: dir, key: 'startup' });
  assert.deepEqual(entry(manifest), expected);
  const deployed = '.next-native/adopted/';
  for (const [file, blob] of Object.entries(manifest.files)) {
    const dest = path.join(dir, deployed, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(dir, '.next/static/nn/b', blob), dest);
  }
  write(deployed + 'manifest.json', JSON.stringify(manifest));
  check(path.join(dir, deployed), '/adopted', 21);

  if (variant === 'retry') return; // dev surfaces broken imports directly
  const outFile = path.join(dir, '.next-native/dev/islands.js');
  const dev = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(dev.ok, dev.error);
  assert.deepEqual(islandsManifest(dev), expected);
  if (variant === 'startup') check(path.dirname(outFile), '/dev', 3);
});
