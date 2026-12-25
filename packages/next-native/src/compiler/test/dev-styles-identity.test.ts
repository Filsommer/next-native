// Dev styles identity (contrarian-review-merge styles): after every edit, the style table a device holds in a
// `next-native dev` session (what DevStyles serves, plus any patch the companion would send, merged the way the
// runtimes merge it) must be the table a full conversion of the same CSS gives, byte for byte as canonical JSON.
// The CSS is Tailwind 4's for the demo's and Halo's real globals.css and sources (@tailwindcss/node + oxide, printed by
// lightningcss as Turbopack prints a dev chunk), edited in memory: utilities added / removed / changed, state,
// responsive, dark, group/peer variants, arbitrary selectors and values, an element var, @layer and @theme edits, a
// class in a new file. The outside track 1 (convertUtilityDelta + `styles` patches) failed this from the first edit:
// a patch appended its utilities after every rule (order = rule count), while the cascade order sorts them among the
// other utilities: a base utility added under `hover:` / `md:` / `dark:` variants then beat them on the device.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/dev-styles-identity.test.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { transform } from 'lightningcss';
import { convertStyles } from '../index.ts';
import { DevStyles, rewriteFontUrl } from '../../cli/dev/styles.ts';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const HREF = '/_next/static/chunks/%5Broot-of-the-server%5D__app._.css';

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
const cj = (v: unknown) => JSON.stringify(canon(v));

type Edit = { label: string; cls?: string; uncls?: string; css?: string; file?: string };
const EDITS: Edit[] = [
  { label: 'add a utility', cls: 'mt-13' },
  { label: 'add a hover: variant', cls: 'hover:bg-sky-600' },
  { label: 'add the base utility under it', cls: 'bg-sky-700' },
  { label: 'add a responsive md: variant', cls: 'md:mt-17' },
  { label: 'add the base utility under it', cls: 'mt-17' },
  { label: 'add a dark: variant', cls: 'dark:bg-fuchsia-950' },
  { label: 'group / group-hover:', cls: 'group group-hover:underline' },
  { label: 'peer / peer-checked:', cls: 'peer peer-checked:bg-lime-500' },
  { label: 'arbitrary selector', cls: '[&>*]:p-2' },
  { label: 'arbitrary value', cls: 'w-[37px]' },
  { label: 'arbitrary var()', cls: 'bg-[var(--nn-x)]' },
  { label: 'an element var (scriptVars)', cls: '[--nn-x:#123456]' },
  { label: 'remove a utility', uncls: 'mt-13' },
  { label: 'change a utility', uncls: 'w-[37px]', cls: 'w-[38px]' },
  { label: '@layer utilities rule', css: '@layer utilities { .nn-util { padding: 3px; } }' },
  { label: '@layer components rule', css: '@layer components { .nn-card { margin: 5px; } }' },
  { label: 'a class in a new file', file: 'export const x = "ml-21 hover:ml-22";' },
  { label: '@theme token + its utility', css: '@theme { --color-nn: #abcdef; }', cls: 'bg-nn' },
  { label: 'add a utility again', cls: 'pt-23' },
];

/** Tailwind 4 as next dev runs it for `app` (its globals.css and sources), printed as Turbopack prints a dev chunk */
async function tailwind(app: string) {
  const { compile } = await import('@tailwindcss/node');
  const { Scanner } = await import('@tailwindcss/oxide');
  const dir = path.join(ROOT, app, 'app');
  const layout = fs.readFileSync(path.join(dir, 'layout.tsx'), 'utf8');
  let globals = fs.readFileSync(path.join(dir, 'globals.css'), 'utf8');
  const base = new Set(new Scanner({ sources: [{ base: path.join(ROOT, app), pattern: '**/*', negated: false }] }).scan());
  const scanner = new Scanner({ sources: [] });
  const words = (content: string) => scanner.getCandidatesWithPositions({ content, extension: 'tsx' }).map((c) => c.candidate);
  let classes: string[] = [];
  let extraFile = '';
  return {
    async css(e?: Edit): Promise<string> {
      if (e?.uncls) classes = classes.filter((c) => !e.uncls!.split(' ').includes(c));
      if (e?.cls) classes.push(...e.cls.split(' '));
      if (e?.css) globals += `\n${e.css}\n`;
      if (e?.file) extraFile = e.file;
      const edited = `${layout}\nconst nnEdit = ${JSON.stringify(classes.join(' '))};\n`;
      const candidates = new Set([...base, ...words(edited), ...words(extraFile)]);
      const compiler = await compile(globals, { base: dir, onDependency: () => {} });
      const css = compiler.build([...candidates]);
      const printed = transform({ filename: 'globals.css', code: Buffer.from(css), minify: false,
        targets: { safari: (16 << 16) | (4 << 8), chrome: 111 << 16, firefox: 128 << 16 } }).code.toString();
      return `/* [project]/${app}/app/globals.css [app-client] (css) */\n${printed}`;
    },
  };
}

/** next dev as DevStyles sees it: one route whose payload links the chunk, the chunk with an ETag */
async function fakeNext(): Promise<{ origin: string; set(css: string): void }> {
  let css = '';
  const server = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/static/')) {
      const etag = `"${Buffer.from(css).length}-${css.length ? css.charCodeAt(css.length >> 1) : 0}-${Date.now()}"`;
      res.setHeader('ETag', etag);
      return res.end(css);
    }
    res.setHeader('Content-Type', 'text/x-component');
    res.end(`:HL["${HREF}","style"]\n0:{}\n`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  after(() => server.close());
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, set: (c) => { css = c; } };
}

/** the runtimes' patch merge (NNStyleTable.applyPatch) on the JSON form: entries appended per key, sorted by order */
function applyPatch(prev: Record<string, any>, patch: Record<string, any>) {
  const t = structuredClone(prev);
  for (const k of ['classes', 'children', 'descendants']) {
    for (const [name, list] of Object.entries<unknown[][]>(patch[k] ?? {})) {
      t[k] ??= {};
      t[k][name] = [...(t[k][name] ?? []), ...list].sort((a, b) => (a[0] as number) - (b[0] as number));
    }
  }
  if (patch.lightDark) t.lightDark = true;
  return t;
}

for (const app of ['apps/demo', 'examples/demo-app']) {
  // the working repository's demo apps; absent in the public export (scripts/public-export)
  test(`dev styles after each edit of ${app} = a full conversion, byte for byte`, { timeout: 1_800_000, skip: !fs.existsSync(new URL(`../../../../../${app}/`, import.meta.url)) && `${app} is not here` }, async () => {
    const tw = await tailwind(app);
    const next = await fakeNext();
    const compiler = await import('../index.ts');
    const s = new DevStyles(next.origin, {
      ...compiler, cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), htmlClasses: () => [], webIslandsCss: () => '',
    } as never);
    const any = s as unknown as { lastPatch?: () => { key: string; prevKey: string; patch: Record<string, unknown> } | null; currentKey?: () => string | null };
    const full = (css: string) => convertStyles([{ href: HREF, css }], { rewriteUrl: rewriteFontUrl, rootClasses: [] }).table;
    let css = await tw.css();
    next.set(css);
    let device = JSON.parse(await s.json('/'));
    let deviceKey = any.currentKey?.() ?? null;
    assert.equal(cj(device), cj(full(css)), 'the first table');
    const failures: string[] = [];
    let changes = 0;
    for (const [i, e] of EDITS.entries()) {
      css = await tw.css(e);
      next.set(css);
      s.edited();
      const changed = await s.refresh();
      if (changed) changes++;
      const patch = changed ? any.lastPatch?.() ?? null : null;
      // the device: a patch on top of the table it holds when the patch says so, else it fetches the table again
      if (patch && patch.prevKey === deviceKey) { device = applyPatch(device, patch.patch); deviceKey = patch.key; }
      else if (changed) { device = JSON.parse(await s.json('/')); deviceKey = any.currentKey?.() ?? null; }
      const want = cj(full(css));
      const served = cj(JSON.parse(await s.json('/')));
      if (served !== want) failures.push(`edit ${i + 1} (${e.label}): the served table differs from a full conversion`);
      if (cj(device) !== want) failures.push(`edit ${i + 1} (${e.label}): the device's table differs from a full conversion${patch ? ' (patched)' : ''}`);
    }
    assert.deepEqual(failures, []);
    assert.equal(changes, EDITS.length, 'every edit changes the CSS (none was in the app already)');
  });
}

test('convertStyles gives the same table for the same CSS after other conversions as in a fresh process (no state kept)', { skip: !fs.existsSync(new URL('../../../../../apps/demo/', import.meta.url)) && 'apps/demo is not here' }, async () => {
  const a = await (await tailwind('apps/demo')).css();
  const b = fs.readFileSync(fileURLToPath(new URL('../test-fixtures/styles/boilerplate.css', import.meta.url)), 'utf8');
  convertStyles([{ href: 'b.css', css: b }]);
  convertStyles([{ href: 'c.css', css: '.x { color: red } :root { --q: 1px } .y { width: var(--q) }' }]);
  const later = JSON.stringify(convertStyles([{ href: HREF, css: a }]).table);
  // a fresh process: nothing converted before
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ua-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'a.css'), a);
  const script = `import { convertStyles } from ${JSON.stringify(new URL('../index.ts', import.meta.url).href)}; import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
    process.stdout.write(JSON.stringify(convertStyles([{ href: ${JSON.stringify(HREF)}, css: fs.readFileSync(${JSON.stringify(path.join(dir, 'a.css'))}, 'utf8') }]).table));`;
  const fresh = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { maxBuffer: 1 << 28 }).toString();
  assert.equal(later, fresh);
});
