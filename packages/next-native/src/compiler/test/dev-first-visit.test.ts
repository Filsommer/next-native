// dev-first-visit: a route's first visit races the islands rebuild next dev's new client manifest starts (a package's
// client component the dev bundle has not seen). The screen holds (islands.js `load`, JavaScriptCore) while the
// companion's `ensure` waits for the rebuild that adds the module; a module nothing names is refused with a reason.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/dev-first-visit.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dfv-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** `ownModules`: node_modules is a folder of links to the repo's packages, so a test package can be added to it */
function project(files: Record<string, string>, ownModules = false): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'project-')));
  if (!ownModules) fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  else {
    fs.mkdirSync(path.join(dir, 'node_modules'));
    for (const name of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', name), path.join(dir, 'node_modules', name));
  }
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}
const PAGE = '"use client";\nexport function Hello() { return <p>hello</p>; }\nexport function Render({ as: As }: { as: () => unknown }) { return <div><As /></div>; }\n';
const manifest = (page: string, keys: string[]) =>
  `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["${page}"] = ${JSON.stringify({ clientModules: Object.fromEntries(keys.map((k, i) => [`${k} [app-client] (ecmascript)`, { id: k, name: '*', chunks: [], async: false }])) })};`;

test('a client module the dev islands lack holds its screen (no error); a reason shows the module error', async () => {
  const dir = project({ 'app/page.tsx': PAGE, '.next/dev/server/app/page_client-reference-manifest.js': manifest('/page', ['[project]/app/page.tsx']) });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'missing-module.js');
  assert.ok(s.ok, s.output);
});

test("the companion's hold decision: ensure waits for the rebuild a new client manifest starts; unnamed modules are refused", async () => {
  // a package's client component (no "use client" of the app's own: only next dev's manifest names it)
  const dir = project({
    'app/page.tsx': PAGE,
    'node_modules/pkg-link/package.json': '{"name":"pkg-link","version":"1.0.0","main":"index.js"}',
    'node_modules/pkg-link/index.js': 'export default function PkgLink() { return "pkg"; }\n',
    '.next/dev/server/app/page_client-reference-manifest.js': manifest('/page', ['[project]/app/page.tsx']),
  }, true);
  const outFile = path.join(dir, '.next-native', 'islands.js');
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  const within = <T,>(p: Promise<T>, s: number, what: string) => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} within ${s} s`)), s * 1000)))])
      .finally(() => clearTimeout(timer));
  };
  try {
    assert.equal(typeof w.ensure, 'function', 'watch builds answer ensure');
    const key = '[project]/node_modules/pkg-link/index.js';
    assert.ok(!w.modules?.includes(key));
    // next dev compiled /todo and wrote its manifest; the shell asks at once (before the watcher's 300 ms debounce)
    fs.mkdirSync(path.join(dir, '.next/dev/server/app/todo'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.next/dev/server/app/todo/page_client-reference-manifest.js'), manifest('/todo/page', [key]));
    const t0 = performance.now();
    const answer = await within(w.ensure!(`${key} [app-client] (ecmascript)`), 180, 'no answer');
    console.log(`ensure: present after ${(performance.now() - t0).toFixed(0)} ms`);
    // it came as a patch (islands-dev-module-patch): the shells' islands have it; the bundle file once asked for
    assert.deepEqual(answer, { present: true, patch: true });
    await within(w.latest!(), 180, 'no bundle');
    assert.ok(fs.readFileSync(outFile, 'utf8').includes(JSON.stringify(key)), 'the bundle has it once asked for');
    const missing = await within(w.ensure!('[project]/node_modules/nothing/x.js [app-client] (ecmascript)'), 180, 'no answer');
    assert.equal(missing.present, false);
    assert.match(missing.error ?? '', /neither the app's "use client" files nor next dev's compiled routes name \[project\]\/node_modules\/nothing\/x\.js/);
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});
