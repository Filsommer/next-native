// import-meta-url-in-web-islands (juno-gaps-triage §2.3): a web island module finds a file beside it by
// `new URL('./x-worker.js', import.meta.url)` (the workers / wasm of maplibre-gl, pdf.js, onnxruntime-web). Turbopack
// copies it to static/media; the islands page now has it in `web/assets/` and the URL points there, from the release
// page's chunks (islands/<chunk>.js: `../assets/…`) and from dev's one script (no import.meta: islands.js's URL).
// MAIN: the URL stayed `./x-worker.js` beside the chunk, a file the page never had (fetch "Load failed").
// juno-gap-import-meta-url: a template, `new URL(`./${n}-part.bin`, import.meta.url)` (a name known at run time):
// Turbopack ships a file the template matches; now every match is in web/assets (MAIN: none, the URL 404s).
// juno-gap-import-meta-url fix (skeptic §3): no dotfile (`.env.local`) matching a template is shipped (Turbopack ships
// none; 1ca87ad9 did), and a literal against a variable holding import.meta.url ships as Turbopack's (1ca87ad9: not).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-island-assets.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { readPack } from '../web-islands.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-assets-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const WORKER = 'self.onmessage = (e) => self.postMessage("worker-echo:" + e.data);\n';
const WASM = Buffer.from('0061736d01000000', 'hex'); // an empty module

function project(): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string | Buffer> = {
    'app/map/x-worker.js': WORKER,
    'app/map/core.wasm': WASM,
    'app/map/a-part.bin': 'A', 'app/map/b-part.bin': 'B', 'app/map/.secret-part.bin': 'SECRET',
    'app/map/var/v.txt': 'V', 'app/map/var/q-var.txt': 'Q', 'app/map/var/w.txt': 'W', 'app/map/var/r-tpl.txt': 'R',
    'app/map/var/via-var.ts': '// a base held in a variable — é, 😀 (offsets after non-ASCII)\n'
      + 'const base = import.meta.url;\n'
      + 'export const lit = () => new URL("./v.txt", base).href;\n'
      // maplibre-gl's minified shape: `let e` read elsewhere too, another function's `e` assigned
      + 'export function viaLet() { let e = import.meta.url; if (!/^[a-z-]+:/.test(e)) return ""; return new URL(`./q-var.txt`, e).href; }\n'
      + 'export function other() { let e = 1; e = 2; return e; }\n'
      + 'export const shadowed = (base: string) => new URL("./w.txt", base).href;\n' // a parameter: not import.meta.url
      + 'let moved = import.meta.url; moved = "x:/"; export const reassigned = () => new URL("./w.txt", moved).href;\n'
      + 'export const tpl = (t: string) => new URL(`./${t}-tpl.txt`, base).href;\n', // a template: left (check names it)
    'app/map/map.tsx': '"use client";\n"use web";\nimport { lit, viaLet, tpl, shadowed, reassigned } from "./var/via-var";\n'
      + 'export default function Map() {\n'
      + '  const worker = new Worker(new URL("./x-worker.js", import.meta.url), { type: "module" });\n'
      + '  const wasm = new URL("./core.wasm", import.meta.url).href;\n'
      + '  const part = (n: string) => new URL(`./${n}-part.bin`, import.meta.url).href;\n' // a template: each match
      + '  const named = (n: string) => new URL(`./${n}.txt`, import.meta.url);\n' // no file matches: left as it is
      + '  return <p>{String(worker) + wasm + part("a") + String(named) + lit() + viaLet() + tpl("r") + shadowed("x:/") + reassigned()}map-web-code</p>;\n}\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

/** The asset files of web/assets/ by their source name (`x-worker-<hash>.js` → x-worker.js). */
function assets(web: string): Map<string, string> {
  const dir = path.join(web, 'assets');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  return new Map(names.map((f) => [f.replace(/-[\w-]{8}(\.\w+)$/, '$1'), f]));
}

for (const mode of ['release', 'dev'] as const) {
  test(`new URL(literal or template, import.meta.url) in a web island: the files are in web/assets and the URLs resolve to them (${mode})`, async () => {
    const dir = project();
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/map/map.tsx']);
    const out = path.join(dir, 'out');
    await buildWebIslands({ projectDir: dir, outDir: out, mode, modules: r.web, css: '', platform: 'ios' });
    const web = path.join(out, 'web');
    // A snapshot library clones this link after replaceState changed the page to the native route.
    const href = /<link rel="stylesheet" href="([^"]+)"/.exec(fs.readFileSync(path.join(web, 'index.html'), 'utf8'))![1];
    assert.equal(new URL(href, 'https://app/trains/porto').pathname, '/__nn/web/islands.css');
    const files = assets(web);
    assert.deepEqual([...files.keys()].sort(), ['a-part.bin', 'b-part.bin', 'core.wasm', 'q-var.txt', 'v.txt', 'x-worker.js'], `web/assets: ${[...files.values()]}`);
    assert.equal(fs.readFileSync(path.join(web, 'assets', files.get('x-worker.js')!), 'utf8'), WORKER, 'copied as it is (not bundled), as Turbopack');
    assert.deepEqual(fs.readFileSync(path.join(web, 'assets', files.get('core.wasm')!)), WASM);
    // the page's URL of the script holding the module: the chunk in the pack (release), islands.js (dev)
    let code: string, base: string;
    if (mode === 'release') {
      const pack = readPack(web);
      const [name, chunk] = [...pack].find(([, c]) => c.toString('utf8').includes('map-web-code'))!;
      code = chunk.toString('utf8');
      base = `nn-web://app/__nn/web/islands/${name}`;
    } else {
      code = fs.readFileSync(path.join(web, 'islands.js'), 'utf8');
      base = 'nn-web://app/__nn/web/islands.js';
      assert.ok(code.includes(JSON.stringify(base)), 'dev: import.meta.url is islands.js\'s URL (an IIFE has no import.meta)');
    }
    for (const [source, file] of files) {
      const literal = [...code.matchAll(/new URL\((["`])([^"`]+)\1/g)].map((m) => m[2]).find((u) => u.endsWith(file));
      assert.ok(literal, `${source}: its URL in the code: ${code.match(/new URL\([^)]*\)/g)}`);
      assert.equal(new URL(literal, base).pathname, `/__nn/web/assets/${file}`, `${source}: resolved against the script's URL`);
    }
    assert.ok(/`\.\/\$\{\w+\}-part\.bin`/.test(code), 'the template picks its file at run time');
    assert.ok(!code.includes('secret-part'), 'no dotfile from the template');
    assert.ok(/new URL\(`\.\/\$\{\w+\}-tpl\.txt`,\s*\w+\)/.test(code), 'a template against the variable is left as it is');
    assert.equal(code.match(/new URL\((["`])\.\/w\.txt\1,\s*\w+\)/g)?.length, 2, `a shadowed / reassigned base is left as it is: ${code.match(/new URL\([^)]*w\.txt[^)]*\)/g)}`);
    assert.ok(/new URL\(`\.\/\$\{\w+\}\.txt`/.test(code), 'a template no file matches is left as it is');
  });
}

test('a rebuild leaves no stale assets', async () => {
  const dir = project();
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  const out = path.join(dir, 'out');
  await buildWebIslands({ projectDir: dir, outDir: out, mode: 'release', modules: r.web, css: '' });
  fs.writeFileSync(path.join(dir, 'app/map/x-worker.js'), WORKER + '// v2\n');
  await buildWebIslands({ projectDir: dir, outDir: out, mode: 'release', modules: r.web, css: '' });
  assert.equal(fs.readdirSync(path.join(out, 'web/assets')).length, 6);
});

test('WebKit allows only the exact bundled stylesheet in cloned frames', () => {
  const swift = fs.readFileSync(path.join(REPO, 'packages/next-native/ios/Runtime/WebIslands/NNWebKit.swift'), 'utf8');
  const [block, css] = JSON.parse(swift.match(/frameRulesJSON = #"(.*)"#/)![1]);
  assert.equal(block.action.type, 'block');
  assert.equal(css?.action.type, 'ignore-previous-rules');
  assert.deepEqual(css.trigger['resource-type'], ['style-sheet']);
  assert.deepEqual(css.trigger['load-context'], ['child-frame']);
  assert.equal(css.trigger['url-filter-is-case-sensitive'], true);
  const allow = new RegExp(css.trigger['url-filter']);
  assert.match('nn-web://app/__nn/web/islands.css', allow);
  for (const suffix of ['islandsXcss', 'islands.css?x', 'islands.css/x', 'islands.js', '../private'])
    assert.doesNotMatch('nn-web://app/__nn/web/' + suffix, allow);
});
