// The compiler's platform 'android': zlib payload blocks, WOFF2 → TTF fonts,
// `@next-native/core/platform` and the `android` resolve condition. No `next build` needed.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/android.test.ts
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bundleStyles, COMPRESS_FROM, readZlibBlocks, zlibBlocks } from '../bundle.ts';
import { buildIslands, islandsInput } from '../islands.ts';
import { platformHints, platformStylingChecks } from '../platform-hint.ts';
process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; // (review-2 #12: this test's local server stands in for a font service)

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function tempProject(files: Record<string, string | Buffer>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('zlib blocks: "pbzz" layout, 64 KiB blocks, round trip, stored when zlib does not help', () => {
  const text = Buffer.from('1:["$","div",null,{"className":"flex gap-2","children":"row"}]\n'.repeat(4000)); // 252 KB
  const noise = crypto.randomBytes(COMPRESS_FROM + 100);
  for (const data of [text, noise, Buffer.concat([text, noise]), Buffer.alloc(0), text.subarray(0, COMPRESS_FROM)]) {
    const file = zlibBlocks(data);
    assert.equal(file.toString('ascii', 0, 4), 'pbzz');
    assert.equal(Number(file.readBigUInt64BE(4)), COMPRESS_FROM);
    let at = 12, total = 0, blocks = 0;
    while (at < file.length) {
      const raw = Number(file.readBigUInt64BE(at)), size = Number(file.readBigUInt64BE(at + 8));
      assert.ok(total % COMPRESS_FROM === 0 && raw <= COMPRESS_FROM && size <= raw, 'every block but the last is full; none grows');
      if (size === raw) assert.ok(file.subarray(at + 16, at + 16 + size).equals(data.subarray(total, total + raw)), 'stored block');
      total += raw; at += 16 + size; blocks++;
    }
    assert.equal(at, file.length);
    assert.equal(total, data.length);
    assert.equal(blocks, Math.ceil(data.length / COMPRESS_FROM));
    assert.ok(readZlibBlocks(file).equals(data));
  }
  assert.ok(zlibBlocks(text).length < text.length / 10, 'Flight text compresses');
  assert.equal(zlibBlocks(noise).length, 12 + 2 * 16 + noise.length, 'random bytes are stored');
});

// Vercel's Turbopack builds put the assets below static/immutable/ (Halo's production drew in the system font)
for (const base of ['static', 'static/immutable']) test(`fonts: WOFF2 → TTF on Android, unchanged on iOS (${base})`, async (t) => {
  const source = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Andale Mono.ttf'].find((f) => fs.existsSync(f));
  if (!source) return t.skip('no system TrueType font to make a WOFF2 from');
  const { default: wawoff2 } = await import('wawoff2');
  const woff2 = Buffer.from(await wawoff2.compress(fs.readFileSync(source)));
  const css = '@font-face{font-family:Test;src:url(../media/test-font.abc.woff2) format("woff2");font-weight:400}\n.t{font-family:Test}';
  const dir = tempProject({ [`.next/${base}/media/test-font.abc.woff2`]: woff2, [`.next/${base}/chunks/a.css`]: css });
  for (const platform of ['ios', 'android'] as const) {
    const outDir = path.join(dir, `out-${platform}`);
    fs.mkdirSync(outDir, { recursive: true });
    const r = await bundleStyles({ projectDir: dir, outDir, hrefs: [`/_next/${base}/chunks/a.css`], release: true, platform });
    assert.equal(r.fonts, 1);
    const table = JSON.parse(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'));
    const url: string = table.fonts.Test.faces[0].files[0].url;
    const file = fs.readFileSync(path.join(outDir, url));
    if (platform === 'ios') {
      assert.equal(url, 'fonts/test-font.abc.woff2');
      assert.ok(file.equals(woff2));
    } else {
      assert.equal(url, 'fonts/test-font.abc.ttf');
      assert.equal(file.readUInt32BE(0), 0x00010000, 'a TrueType sfnt');
      assert.ok(!fs.existsSync(path.join(outDir, 'fonts/test-font.abc.woff2')));
    }
  }
});

test('fonts: an @font-face file from public/ (url(/fonts/x.woff2)) is bundled as next/font\'s are', async (t) => {
  const source = ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Andale Mono.ttf'].find((f) => fs.existsSync(f));
  if (!source) return t.skip('no system TrueType font to make a WOFF2 from');
  const { default: wawoff2 } = await import('wawoff2');
  const woff2 = Buffer.from(await wawoff2.compress(fs.readFileSync(source)));
  const css = '@font-face{font-family:Pixel;src:url(/fonts/Pixel%20Square.woff2) format("woff2")}@font-face{font-family:Gone;src:url(/fonts/gone.woff2)}\n.t{font-family:Pixel}';
  const dir = tempProject({ 'public/fonts/Pixel Square.woff2': woff2, '.next/static/chunks/a.css': css });
  for (const platform of ['ios', 'android'] as const) {
    const outDir = path.join(dir, `out-${platform}`);
    fs.mkdirSync(outDir, { recursive: true });
    const r = await bundleStyles({ projectDir: dir, outDir, hrefs: ['/_next/static/chunks/a.css'], release: true, platform });
    assert.equal(r.fonts, 1);
    const table = JSON.parse(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'));
    const url: string = table.fonts.Pixel.faces[0].files[0].url;
    assert.equal(url, platform === 'ios' ? 'fonts/Pixel Square.woff2' : 'fonts/Pixel Square.ttf');
    const file = fs.readFileSync(path.join(outDir, url));
    assert.ok(platform === 'ios' ? file.equals(woff2) : file.readUInt32BE(0) === 0x00010000);
    assert.equal(table.fonts.Gone.faces[0].files[0].url, '/fonts/gone.woff2', 'a file public/ does not have stays as it is');
  }
});

test('styles: another origin\'s stylesheet is fetched (saas-stripe\'s fontshare link: remote-css.ts), one that cannot be is left out with a warning, an assetPrefix URL reads the build\'s file', async () => {
  const dir = tempProject({ '.next/static/chunks/a.css': '.t{color:red}' });
  const outDir = path.join(dir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const server = http.createServer((_, res) => res.end('.fontshare{color:blue}'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const sheet = `http://127.0.0.1:${(server.address() as { port: number }).port}/v2/css?f[]=satoshi@500&display=swap`;
  const r = await bundleStyles({ projectDir: dir, outDir, release: true, platform: 'ios',
    hrefs: [sheet, '//fonts.invalid/css2', 'https://cdn.example.com/_next/static/chunks/a.css'] }).finally(() => server.close());
  assert.deepEqual(r.warnings.filter((w) => w.includes('not fetched')).length, 1, r.warnings.join('\n'));
  assert.match(r.warnings.join('\n'), /stylesheet https:\/\/fonts\.invalid\/css2: not fetched/);
  assert.match(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'), /"t"/, 'the assetPrefix sheet was read');
  assert.match(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'), /"fontshare"/, 'the other origin\'s sheet was fetched');
  // an assetPrefix with a path, relative or behind an origin (next-docs-feature-audit: ENOENT public/demo-assets/…, or
  // left out as another origin's)
  for (const href of ['/demo-assets/_next/static/chunks/a.css', 'https://cdn.example.com/app/_next/static/chunks/a.css']) {
    fs.rmSync(path.join(outDir, 'styles.json'), { force: true });
    const p = await bundleStyles({ projectDir: dir, outDir, release: true, platform: 'ios', hrefs: [href] });
    assert.deepEqual(p.warnings.filter((w) => w.includes('another origin')), [], href);
    assert.match(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'), /"t"/, `${href}: the build's sheet was read`);
  }
});

test('islands: @next-native/core/platform is the shell; Android resolves the `android` condition first', async () => {
  const dir = tempProject({
    'package.json': '{"name":"p","private":true}',
    'app/badge.tsx': '"use client";\nimport { isNative, platform } from "@next-native/core/platform";\nexport default function Badge() { return <span>{platform === "android" ? "on android" : "elsewhere " + platform}{isNative ? null : "web-only branch"}</span>; }\n',
    'app/page.tsx': 'import Badge from "./badge";\nexport default function Page() { return <Badge />; }\n',
  });
  const base = { projectDir: dir, mode: 'release' as const, loading: 'lazy' as const };
  assert.deepEqual(islandsInput({ ...base, outFile: 'x.js', platform: 'android' }, '').resolve?.conditionNames, ['android', 'next-native', 'browser', 'module', 'production', 'default']); // import / require: Rolldown's, per import kind
  assert.deepEqual(islandsInput({ ...base, outFile: 'x.js' }, '').resolve?.conditionNames, ['next-native', 'browser', 'module', 'production', 'default']);
  for (const platform of ['ios', 'android'] as const) {
    const outFile = path.join(dir, `islands-${platform}.js`);
    const r = await buildIslands({ ...base, outFile, platform });
    assert.ok(r.ok, r.error);
    const js = fs.readFileSync(outFile, 'utf8');
    // the constant folds: each shell's bundle keeps only its own branch
    assert.equal(js.includes('on android'), platform === 'android', `${platform}: android branch`);
    assert.equal(js.includes('elsewhere'), platform === 'ios', `${platform}: other branch`);
    assert.ok(!js.includes('web-only branch'), `${platform}: isNative folds`);
  }
});

// import-name-core: the framework's imports resolve to this package under its npm name and the deprecated alias,
// whichever of the two the app has installed (a native package may import the other)
test('islands: next-native/… and @next-native/core/… are one module, with either name installed', async () => {
  const source = (name: string) => `"use client";\nimport { useEffect } from "react";\nimport { isNative, platform } from "${name}/platform";\nimport { impact } from "${name}/haptics";\n`
    + 'export default function Badge() { useEffect(() => { impact(); }, []); return <span>{platform === "android" ? "on android" : "elsewhere"}{isNative ? null : "web-only branch"}</span>; }\n';
  const outputs = new Set<string>();
  for (const installed of ['@next-native/core', 'next-native']) for (const name of ['@next-native/core', 'next-native']) {
    const dir = tempProject({ 'package.json': JSON.stringify({ name: 'p', private: true, dependencies: { [installed]: '*' } }), 'app/badge.tsx': source(name) });
    fs.unlinkSync(path.join(dir, 'node_modules'));
    fs.mkdirSync(path.join(dir, 'node_modules/@next-native'), { recursive: true });
    for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) {
      if (e !== 'next-native' && e !== '@next-native') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
    }
    fs.symlinkSync(path.join(REPO, 'packages/next-native'), path.join(dir, 'node_modules', installed));
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, mode: 'release', loading: 'lazy', outFile, platform: 'android' });
    assert.ok(r.ok, `${name} with ${installed} installed: ${r.error}`);
    const js = fs.readFileSync(outFile, 'utf8');
    assert.ok(js.includes('on android') && !js.includes('web-only branch'), `${name} with ${installed} installed`);
    outputs.add(js);
  }
  assert.equal(outputs.size, 1, 'the same bundle for both names');
});

test('@next-native/core/platform: export conditions give the web build "web" and each islands bundle its shell', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'packages/next-native/package.json'), 'utf8'));
  const conditions = pkg.exports['./platform'];
  assert.deepEqual(Object.keys(conditions), ['types', 'android', 'next-native', 'default']); // order decides
  const load = async (file: string) => import(path.join(REPO, 'packages/next-native', file));
  for (const [cond, platform, isNative] of [['default', 'web', false], ['next-native', 'ios', true], ['android', 'android', true]] as const) {
    const m = await load(conditions[cond]);
    assert.deepEqual([m.platform, m.isNative, m.default], [platform, isNative, platform], cond);
  }
});

test('platform dev hint: a check that only picks a className or a style', () => {
  const code = [
    '"use client";',
    'import { platform, isNative as app } from "@next-native/core/platform";',
    'import { cn } from "@/lib/utils";',
    'export function A({ buy }) {',
    '  const headerClass = app ? "pt-12" : "pt-4";', // 5: a class variable
    '  if (platform === "ios") buy();', // logic: fine
    '  return <div className={platform === "ios" ? "rounded-xl" : "rounded"}>', // 7
    '    <p style={{ color: app ? "red" : "blue" }} />', // 8
    '    <p className={cn("p-2", app && "p-4")} />', // 9
    '    {app ? null : <a href="/get">Get the app</a>}', // content: fine
    '    {platform === "ios" ? "App Store" : "Google Play"}', // content: fine
    '  </div>;',
    '}',
  ].join('\n');
  assert.deepEqual(platformStylingChecks(code, 'a.tsx'), [5, 7, 8, 9]);
  assert.deepEqual(platformStylingChecks('const className = x ? "a" : "b";', 'b.tsx'), []); // no platform import
  // once per place and process, though a dev session builds the islands with more than one plugin instance
  const warnings: string[] = [];
  for (let i = 0; i < 2; i++) {
    const { handler } = (platformHints('/app', (m) => warnings.push(m)) as unknown as { transform: { handler: (code: string, id: string) => unknown } }).transform;
    handler(code, '/app/hint-once.tsx');
  }
  assert.deepEqual(warnings.map((w) => w.split(': ')[1]), [5, 7, 8, 9].map((n) => `hint-once.tsx:${n}`));
});

test('orientation from the Web App Manifest: next build output, static files, portrait by default', async () => {
  const { appOrientation, androidScreenOrientation, iosOrientations } = await import('../web-manifest.ts');
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assert.equal(appOrientation(tempProject({ 'app/page.tsx': '' }), warn), 'portrait');
  assert.equal(appOrientation(tempProject({ 'app/manifest.json': '{"name":"x","orientation":"landscape"}' }), warn), 'landscape');
  assert.equal(appOrientation(tempProject({ 'src/app/manifest.webmanifest': '{"orientation":"any"}' }), warn), 'any');
  // a generated app/manifest.ts is known from next build's output
  const built = tempProject({ '.next/server/app/manifest.webmanifest.body': '{"orientation":"portrait-primary"}', 'app/manifest.json': '{"orientation":"any"}' });
  assert.equal(appOrientation(built, warn), 'portrait-primary');
  assert.equal(appOrientation(tempProject({ 'app/manifest.json': '{"orientation":"sideways"}' }), warn), 'portrait');
  assert.equal(warnings.length, 1);
  assert.equal(androidScreenOrientation('portrait'), 'portrait');
  assert.equal(androidScreenOrientation('landscape'), 'sensorLandscape');
  assert.equal(androidScreenOrientation('any'), 'fullSensor');
  assert.deepEqual(iosOrientations('portrait'), ['UIInterfaceOrientationPortrait']);
  assert.deepEqual(iosOrientations('landscape'), ['UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight']);
});

test('R8 keeps the static upcalls libnn.so finds by name: each keep rule matches the JNI descriptors of runtime/jni', () => {
  const pkg = path.join(REPO, 'packages/next-native/android/runtime');
  const rules = fs.readFileSync(path.join(pkg, 'proguard-rules.pro'), 'utf8');
  const java: Record<string, string> = { I: 'int', F: 'float', Z: 'boolean', J: 'long', D: 'double' };
  const type = (t: string) => (t.startsWith('[') ? `${java[t[1]]}[]` : java[t]);
  let lookups = 0;
  // nn_grid_jni.cpp: the C++ grid pilot's upcall (a release build without its rule aborts: "JNI DETECTED ERROR … mid == null")
  for (const file of ['nn_yoga.cpp', 'nn_grid_jni.cpp']) {
    const cpp = fs.readFileSync(path.join(pkg, 'jni', file), 'utf8');
    for (const [, name, params, ret] of cpp.matchAll(/GetStaticMethodID\(\w+, "(\w+)", "\(((?:\[?[IFZJD])*)\)([IFZJDV])"\)/g)) {
      lookups++;
      const kept = `public static ${ret === 'V' ? 'void' : java[ret]} ${name}(${(params.match(/\[?[IFZJD]/g) ?? []).map(type).join(', ')});`;
      assert.ok(rules.includes(kept), `proguard-rules.pro must keep "${kept}" (${file} looks it up by name)`);
    }
  }
  assert.ok(lookups >= 2);
});
