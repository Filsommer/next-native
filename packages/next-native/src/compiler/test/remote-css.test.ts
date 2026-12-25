// A remote @import (`@import url("https://fonts.googleapis.com/css2?family=Poppins…")` in globals.css, kept by Next at the
// top of the chunk) is fetched and its @font-face files bundled: remote-css.ts. A local server stands in for the font
// service (it answers Chrome's user agent only, as Google answers it per browser).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DevStyles } from '../../cli/dev/styles.ts';
import { bundleStyles } from '../bundle.ts';
import { resolveRemoteImports, remoteFontName } from '../remote-css.ts';
import { convertStyles } from '../styles/index.ts';
import { webIslandsCss } from '../web-islands.ts';
process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; // (review-2 #12: this test's local server stands in for a font service)

// a 612-byte WOFF2 (packages/next-native/ios/Tests/DOM/fonts/IcTestHalfWidth.woff2)
const WOFF2 = Buffer.from('d09GMgABAAAAAAJkAA4AAAAABiAAAAINAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP0ZGVE0cGhwGYACCQggEEQgKcHwLCgABNgIkAxAEIAWEDQcyGyoFAJ6DcUNfylJaiBJKXS7vxQ+L9fHw/di3c+97XyXuejM8miexRLO0QyN0Gr8yhCbWMmwoFknq963tz1nJ88jcHmbNpJlIIlUyCUreGJEupNUFlgCTzz7vrekBNIEP4Lt0vhdGN9A8TCEfBXaDjHpRgBcBpd5CEjF17/ojElNCCPghWwH79eew37zlQYC+OQ2JQKCmWNDJdynxFieNQ2ejQ2p0AGgD4N7L+AD3vXMLj3r2/1mN4gMEANYQCgqWEDhPFViiWQNVFeyd+/8v/3JaANEkAJFIAEDoDriRb0D8/y9BBW0U9DECVJyggKi19hqD+qSnd3utQXPjw/jD8bocSTHw2X0AvgdOnn+3NMeuV1P/ef5dFMcuvMoUa0gDb8SfxuPOhOD97wPao8ivdq86beNsEIviA20JAp17mvdbIABATTaARPIcoa6STCIELhMAhr4gAClAGNlEILVcQ6DY8gBUI0doGMdKvGkUd6midoCEsEJFGjqL4pEsqhUSDWs+EzatxEngjr6Cob2DlK6FkbKpgYMJ3HlGbNSUQkMgjAMPDI0dLXTt4COyELhpbeUgf8nO2BBzERxYCPuydqWfKTgKF0fmBGYluWg3HrJLODjEESlt7jeD5jXc8Wbok3pnbxp8yBwcnITcOjC8owqHwykctV92cyMk8F9uEKCoCMuByNbrV1Nf1O0BAAAA', 'base64');
let server: http.Server, origin = '', hits: string[] = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-remote-css-'));

before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url!);
    if (req.url?.startsWith('/?_rsc')) return res.end('0:{}\n');
    const chrome = /Chrome\/\d+/.test(req.headers['user-agent'] ?? '');
    if (req.url === '/app.css') return res.end('@import url("' + origin + '/css2?family=Poppins:wght@400;700&display=swap");\nbody{font-family:Poppins,system-ui,sans-serif}');
    if (req.url!.startsWith('/css2')) {
      if (!chrome) return res.end("@font-face{font-family:'Poppins';src:url(" + origin + '/whole.ttf) format("truetype")}');
      return res.end(['latin-ext', 'latin'].flatMap((subset) => [400, 700].map((w) =>
        `/* ${subset} */@font-face{font-family:'Poppins';font-style:normal;font-weight:${w};font-display:swap;src:url(${origin}/s/${subset}-${w}.woff2) format('woff2');unicode-range:${subset === 'latin' ? 'U+0000-00FF, U+0131' : 'U+0100-02BA'}}`)).join('\n'));
    }
    if (req.url === '/layered.css') return res.end('@import url(' + origin + '/css2?family=X) layer(fonts) supports(display: grid) screen;\n.a{color:red}');
    if (req.url === '/gone.css') return res.end('@import "' + origin + '/missing.css";\n.a{color:red}');
    if (req.url!.startsWith('/s/')) return res.end(WOFF2);
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('dev web islands use the resolved sheet without a second blocking @import', async () => {
  const project = path.join(tmp, 'dev-web');
  fs.mkdirSync(path.join(project, 'node_modules'), { recursive: true });
  const styles = new DevStyles(origin, { cssHrefs: () => ['/app.css'], convertStyles, webIslandsCss }, Promise.resolve(null), project);
  await styles.json('/');
  const before = hits.length;
  const css = await styles.css();
  assert.equal(hits.length, before);
  assert.doesNotMatch(css, /@import/);
  assert.match(css, /@font-face[^]*body\{font-family:Poppins/);
  assert.match(styles.sheets()[0].css, /@import/); // DevTools still sees the source
  await styles.refresh();
  assert.equal(await styles.css(), css);
});

test('an imported sheet resolves assets at its own origin, a Next CDN chunk at the app', () => {
  const css = 'a{background:url(../tile.png) url("/root.png") url(#mask)}';
  assert.equal(webIslandsCss([{ href: 'https://assets.example/styles/a.css', css }]),
    'a{background:url(https://assets.example/tile.png) url("https://assets.example/root.png") url(#mask)}');
  assert.equal(webIslandsCss([{ href: 'https://cdn.example/_next/static/chunks/a.css', css }]),
    'a{background:url(/_next/static/tile.png) url("/root.png") url(#mask)}');
});

test('a remote @import goes in before its importer, the faces come from its @font-face rules (Chrome\'s answer)', async () => {
  const own = { href: '/_next/static/chunks/a.css', css: '@import url("' + origin + '/css2?family=Poppins:wght@400;700&display=swap");\nbody{font-family:Poppins,system-ui,sans-serif}' };
  const r = await resolveRemoteImports([own], path.join(tmp, 'cache1'));
  assert.deepEqual(r.inputs.map((i) => i.href), [`${origin}/css2?family=Poppins:wght@400;700&display=swap`, own.href]);
  assert.equal(r.inputs[1].css.length, own.css.length); // blanked, same length
  assert.doesNotMatch(r.inputs[1].css, /@import/);
  const { table, warnings } = convertStyles(r.inputs);
  assert.deepEqual(warnings.filter((w) => /import/.test(w)), []);
  const faces = table.fonts.Poppins.faces;
  assert.deepEqual(faces.map((f) => f.weight), [[400, 400], [700, 700]]);
  assert.equal(faces[0].files.length, 2);
  assert.match(faces[0].files[0].range!, /^U\+0-FF/); // latin first
  // the second time from the cache (no request)
  const before = hits.length;
  await resolveRemoteImports([own], path.join(tmp, 'cache1'));
  assert.equal(hits.length, before);
});

test('layer / supports() / media conditions of a remote @import wrap its rules', async () => {
  const css = '@import url(' + origin + '/css2?family=X) layer(fonts) supports(display: grid) screen;\n.a{color:red}';
  const r = await resolveRemoteImports([{ href: '/x.css', css }], path.join(tmp, 'cache2'));
  assert.match(r.inputs[0].css, /^@layer fonts \{@supports \(display: grid\)\{@media screen\{/);
});

test('plain http sheets are not fetched: changed on the way, they would be cached and embedded (antigravity-security L5)', async () => {
  delete process.env.NN_REMOTE_ALLOW_PRIVATE;
  try {
    const r = await resolveRemoteImports([{ href: '/h.css', css: '@import "http://fonts.example.invalid/a.css";\n.a{color:red}' }], path.join(tmp, 'cache-http'));
    assert.match(r.warnings[0] ?? '', /not fetched \(plain http/);
  } finally { process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; }
});

test('a remote sheet that cannot be fetched keeps its @import and says so', async () => {
  const r = await resolveRemoteImports([{ href: '/g.css', css: '@import "' + origin + '/missing.css";\n.a{color:red}' }], path.join(tmp, 'cache3'));
  assert.equal(r.inputs.length, 1);
  assert.match(r.warnings[0], /missing\.css\): not fetched \(HTTP 404\)/);
});

test('bundleStyles embeds the remote fonts (Android: TTF by their bytes) and reports their size', async () => {
  const projectDir = path.join(tmp, 'app'), outDir = path.join(tmp, 'out');
  fs.mkdirSync(path.join(projectDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"remote-css-probe"}');
  fs.mkdirSync(outDir, { recursive: true });
  const r = await bundleStyles({ projectDir, outDir, hrefs: ['/app.css'], devServer: origin, release: false, platform: 'android' });
  const table = JSON.parse(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'));
  const url = table.fonts.Poppins.faces[0].files[0].url;
  assert.equal(url, `fonts/${remoteFontName(`${origin}/s/latin-400.woff2`).replace('.woff2', '.ttf')}`);
  const ttf = fs.readFileSync(path.join(outDir, url));
  assert.equal(ttf.readUInt32BE(0), 0x00010000);
  assert.match(r.remoteFonts!, /^remote CSS \(127\.0\.0\.1:\d+\): Poppins: 4 font files, \d+ KB embedded$/);
  assert.ok(fs.existsSync(path.join(projectDir, 'node_modules', '.cache', 'next-native', 'remote')));
});

test('a remote <link rel=stylesheet> (no @import) is in the size line too', async () => {
  // a layout's <link rel="stylesheet" href="https://fonts.bunny.net/css?family=lato:400,700"> with no remote @import: its
  // fonts were embedded but the build printed no 'remote CSS' line (skeptic, remote-font-import)
  const projectDir = path.join(tmp, 'app-link'), outDir = path.join(tmp, 'out-link');
  fs.mkdirSync(path.join(projectDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"remote-css-link"}');
  fs.mkdirSync(outDir, { recursive: true });
  const r = await bundleStyles({ projectDir, outDir, hrefs: [`${origin}/css2?family=Poppins:wght@400;700`], devServer: origin, release: false, platform: 'ios' });
  assert.equal(r.fonts, 4);
  assert.match(r.remoteFonts ?? '', /^remote CSS \(127\.0\.0\.1:\d+\): Poppins: 4 font files, \d+ KB embedded$/);
});
