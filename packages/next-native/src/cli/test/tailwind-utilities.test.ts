// init-tailwind-utilities: on a fresh shadcn app (`npx shadcn@4.24.0 init`,
// Tailwind v4) `next-native init` left app/globals.css without `@import "@next-native/core/tailwind.css"`, so
// `native-system`, `native-sheet`… were unknown classes (overlays kept `--native-presentation: auto`) and nothing said so.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setUpApp } from '../link.ts';
import { tailwindCheck } from '../commands/doctor.ts';
import { addUtilitiesImport, nativeClassUses, tailwindEntries, utilitiesWarning, utilityNames } from '../tailwind.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tw-utilities-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// the head of app/globals.css as `npx shadcn@4.24.0 init` writes it on create-next-app 16.4's app (shadcn-init/ in the report)
const SHADCN = '@import "tailwindcss";\n@import "tw-animate-css";\n@import "shadcn/tailwind.css";\n\n@custom-variant dark (&:is(.dark *));\n\n:root {\n  --radius: 0.625rem;\n}\n';

function app(name: string, files: Record<string, string>, dep = '@next-native/core'): string {
  const dir = path.join(tmp, name);
  const all = { 'package.json': JSON.stringify({ name, dependencies: { next: '16.4.0', [dep]: 'file:../x' } }), 'next.config.ts': 'export default {};\n', ...files };
  for (const [f, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, f), 'utf8');

test('init: a shadcn app gets the utilities\' import right after @import "tailwindcss", once', () => {
  const dir = app('shadcn', { 'app/globals.css': SHADCN, 'components/ui/popover.tsx': 'export const c = "native-system";\n' });
  const steps = setUpApp(dir, { agents: false });
  assert.ok(steps.includes('added @import "@next-native/core/tailwind.css"; to app/globals.css (the native-* utilities, ios: / android: variants)'), steps.join('\n'));
  assert.equal(read(dir, 'app/globals.css'), SHADCN.replace('@import "tailwindcss";\n', '@import "tailwindcss";\n@import "@next-native/core/tailwind.css";\n'));
  assert.deepEqual(setUpApp(dir, { agents: false }), [], 'nothing to do the second time');
  assert.equal(tailwindCheck(dir).status, 'ok');
  assert.equal(utilitiesWarning(dir), null);
});

test('init: the import as the app names the package, after options / split imports, CRLF kept; no Tailwind v4: untouched', () => {
  const alias = app('alias', { 'src/app/globals.css': "@import 'tailwindcss' prefix(tw);\n@import \"tw-animate-css\";\n" }, 'next-native');
  assert.deepEqual(addUtilitiesImport(alias), ['src/app/globals.css']);
  assert.equal(read(alias, 'src/app/globals.css'), "@import 'tailwindcss' prefix(tw);\n@import \"next-native/tailwind.css\";\n@import \"tw-animate-css\";\n");

  const split = '@layer theme, base, components, utilities;\r\n@import "tailwindcss/theme.css" layer(theme);\r\n@import "tailwindcss/preflight.css" layer(base);\r\n@import "tailwindcss/utilities.css" layer(utilities);\r\n.x{}\r\n';
  const s = app('split', { 'styles/main.css': split });
  assert.deepEqual(addUtilitiesImport(s), ['styles/main.css']);
  assert.equal(read(s, 'styles/main.css'), split.replace('layer(utilities);\r\n', 'layer(utilities);\r\n@import "@next-native/core/tailwind.css";\r\n'));

  const v3 = '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n';
  const plain = app('v3', { 'app/globals.css': v3, 'node_modules/x/a.css': '@import "tailwindcss";\n', '.next/a.css': '@import "tailwindcss";\n' });
  assert.deepEqual(addUtilitiesImport(plain), [], 'v3, node_modules, .next: nothing');
  assert.equal(read(plain, 'app/globals.css'), v3);

  const has = app('has', { 'app/globals.css': '@import "tailwindcss";\n@import "next-native/tailwind.css";\n' });
  assert.deepEqual(tailwindEntries(has).missing, [], 'the earlier name counts');
});

test('doctor: Tailwind is ✗ when native-* classes are used without the import, ! without uses, · without Tailwind v4', () => {
  const used = app('doctor-used', { 'app/globals.css': SHADCN, 'components/menu.tsx': '<DropdownMenuContent className="md:native-popover w-56">\n' });
  const c = tailwindCheck(used);
  assert.equal(c.status, 'fail');
  assert.match(c.detail, /app\/globals\.css does not import @next-native\/core\/tailwind\.css: native-\* classes have no rule \(used in components\/menu\.tsx: native-popover/);
  assert.match(c.fix!, /npx next-native init adds it, or add after @import "tailwindcss": @import "@next-native\/core\/tailwind\.css";/);
  assert.equal(tailwindCheck(app('doctor-unused', { 'app/globals.css': SHADCN, 'app/page.tsx': 'export default () => <p className="p-4" />;\n' })).status, 'warn');
  assert.equal(tailwindCheck(app('doctor-none', { 'app/globals.css': 'body{margin:0}\n' })).status, 'info');
});

test('dev: one warning naming the file, the class and the fix; none without uses or with the import', () => {
  const dir = app('dev', { 'app/globals.css': SHADCN, 'app/page.tsx': 'export default () => <div className="ios:hidden" />;\n' });
  assert.match(utilitiesWarning(dir) ?? '', /^app\/page\.tsx uses `ios:` but app\/globals\.css does not import @next-native\/core\/tailwind\.css: .*Add after @import "tailwindcss": @import "@next-native\/core\/tailwind\.css";/);
  // the custom properties and data attributes are not classes; a class of another name is not ours
  const near = app('dev-near', { 'app/globals.css': SHADCN, 'app/a.tsx': 'const s = { "--native-presentation": "sheet" };\n<a data-native-presentation="formSheet" className="native-sheets ios-x" />\n' });
  assert.deepEqual(nativeClassUses(near), []);
  assert.equal(utilitiesWarning(near), null);
  for (const cls of ['data-[open]:native-sheet', '!native-glass', 'native-haptic-medium', 'not-glass:bg-black', 'native:pt-0',
    'phone:block', 'tablet:hidden', 'foldable:dark:flex', 'not-desktop:hidden']) {
    assert.equal(nativeClassUses(app(`dev-${cls.replace(/\W/g, '')}`, { 'app/x.tsx': `<b className="${cls}" />` })).length, 1, cls);
  }
  addUtilitiesImport(dir);
  assert.equal(utilitiesWarning(dir), null);
});

test('the utilities and variants are read from the package\'s tailwind.css', () => {
  const { utilities, variants } = utilityNames();
  for (const u of ['native-system', 'native-sheet', 'native-popover', 'native-glass', 'native-tabbar', 'native-haptic-medium']) assert.ok(utilities.includes(u), u);
  assert.deepEqual(variants, ['ios', 'android', 'native', 'phone', 'tablet', 'foldable', 'desktop', 'glass']);
});

// skeptic (init-tailwind-utilities fix): the import was added after the `@import "tailwindcss"` *line*, so a statement
// whose options continue on the next line got the new import in its middle: `@import "tailwindcss"\n@import "…";\n
// source("../src");` — Tailwind rejects it (`Invalid declaration: source("../src")`). It goes after the statement's `;`.
test('init: a multi-line @import "tailwindcss" gets the import after its `;`; a statement without one is left alone', () => {
  const multi = '@import "tailwindcss"\n  source("../src");\n@import "tw-animate-css";\n';
  const m = app('multi', { 'app/globals.css': multi });
  assert.deepEqual(addUtilitiesImport(m), ['app/globals.css']);
  assert.equal(read(m, 'app/globals.css'), multi.replace('source("../src");\n', 'source("../src");\n@import "@next-native/core/tailwind.css";\n'));
  assert.deepEqual(tailwindEntries(m).missing, []);

  const tricky = '@import "tailwindcss" /* a; b */ source(";x")\r\n  prefix(tw); /* after */\r\n.x{}\r\n';
  const t = app('tricky', { 'app/globals.css': tricky });
  assert.deepEqual(addUtilitiesImport(t), ['app/globals.css']);
  assert.equal(read(t, 'app/globals.css'), tricky.replace('prefix(tw);', 'prefix(tw);\r\n@import "@next-native/core/tailwind.css";'));

  for (const [name, css] of [['eof', '@import "tailwindcss"'], ['brace', '@import "tailwindcss"\n.x{color:red}\n'], ['open', '@import "tailwindcss" source("../src;\n']]) {
    const d = app(`unended-${name}`, { 'app/globals.css': css });
    assert.deepEqual(addUtilitiesImport(d), [], name);
    assert.equal(read(d, 'app/globals.css'), css, name);
  }
});
