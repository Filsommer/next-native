// Radix UI in the islands bundle (SPEC §10.1): the app's imports of the shimmed @radix-ui/react-* packages (by name or
// through the radix-ui umbrella) resolve to the native-backed shims (compiler/radix.ts), other packages keep the real
// Radix, and the shims behave in JavaScriptCore (test/jsc/radix.js) as shadcn's Radix components expect: data-state,
// asChild, controlled/uncontrolled, nn-overlay with its native events, menus and selects kept mounted for native.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/radix.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RADIX_SHIMS, radixShim } from '../radix.ts';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const SHIMS = fileURLToPath(new URL('../../runtime/shims/radix/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-radix-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('shimmed Radix packages resolve to their shim (flat and pnpm layouts); others stay Radix', () => {
  assert.equal(radixShim('/a/node_modules/@radix-ui/react-dialog/dist/index.mjs'), path.join(SHIMS, 'dialog.js'));
  assert.equal(radixShim('/a/node_modules/.pnpm/@radix-ui+react-select@2.2.6_x/node_modules/@radix-ui/react-select/dist/index.mjs'), path.join(SHIMS, 'select.js'));
  assert.equal(radixShim('/a/node_modules/@radix-ui/react-slot/dist/index.mjs'), null, 'Slot needs no DOM: stays Radix');
  assert.equal(radixShim('/a/node_modules/@radix-ui/react-navigation-menu/dist/index.mjs'), path.join(SHIMS, 'navigation-menu.js'));
  assert.equal(radixShim('/a/node_modules/@radix-ui/react-toast/dist/index.mjs'), null, 'no shim: the DOM scan decides');
  assert.equal(radixShim('/a/node_modules/@radix-ui/react-dialog/node_modules/foo/index.js'), null, 'a dependency of the package');
  for (const name of RADIX_SHIMS) assert.ok(fs.existsSync(path.join(SHIMS, `${name}.js`)), `${name}.js`);
});

// a stand-in for a Radix package: needs a DOM at render (as the real ones do: Floating UI, Presence)
const fake = (name: string, exports: string[]) => ({
  [`vendor/node_modules/@radix-ui/react-${name}/package.json`]: JSON.stringify({ name: `@radix-ui/react-${name}`, version: '1.0.0', main: 'index.js', sideEffects: false }),
  [`vendor/node_modules/@radix-ui/react-${name}/index.js`]: `const real = () => { document.body.getBoundingClientRect(); return "REAL_RADIX_${name}"; };\n` +
    exports.map((e) => `export const ${e} = real;`).join('\n') + '\n',
});
const PARTS: Record<string, string[]> = {
  dialog: ['Root', 'Trigger', 'Portal', 'Overlay', 'Content', 'Title', 'Description', 'Close'],
  'dropdown-menu': ['Root', 'Trigger', 'Portal', 'Content', 'Item', 'CheckboxItem', 'ItemIndicator', 'Separator', 'Label', 'RadioGroup', 'RadioItem', 'Sub', 'SubTrigger', 'SubContent'],
  select: ['Root', 'Trigger', 'Value', 'Icon', 'Portal', 'Content', 'Viewport', 'Item', 'ItemText', 'ItemIndicator'],
  tabs: ['Root', 'List', 'Trigger', 'Content'],
  accordion: ['Root', 'Item', 'Header', 'Trigger', 'Content'],
  checkbox: ['Root', 'Indicator', 'unstable_Provider', 'unstable_Trigger', 'unstable_BubbleInput'],
  switch: ['Root', 'Thumb'],
  'radio-group': ['Root', 'Item', 'Indicator'],
  'toggle-group': ['Root', 'Item'],
  tooltip: ['Provider', 'Root', 'Trigger', 'Portal', 'Content', 'Arrow'],
  'hover-card': ['Root', 'Trigger', 'Portal', 'Content', 'Arrow'],
  'scroll-area': ['Root', 'Viewport', 'Content', 'Scrollbar', 'Thumb', 'Corner'],
  slider: ['Root', 'Track', 'Range', 'Thumb'],
  popover: ['Root', 'Trigger', 'Portal', 'Content'],
};
const UMBRELLA = {
  'vendor/node_modules/radix-ui/package.json': JSON.stringify({ name: 'radix-ui', version: '1.0.0', main: 'index.js', sideEffects: false }),
  'vendor/node_modules/radix-ui/index.js': ['Tabs:tabs', 'Accordion:accordion', 'Popover:popover'].map((s) => {
    const [ns, pkg] = s.split(':');
    return `import * as ${ns} from "../@radix-ui/react-${pkg}/index.js";\nexport { ${ns} };`;
  }).join('\n') + '\n',
};

const LAB = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/radix-lab.tsx.fixture'), 'utf8');

test('a client component on Radix (packages and the radix-ui umbrella): shims in JavaScriptCore, no DOM fallback', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    ...Object.entries(PARTS).reduce((o, [n, e]) => ({ ...o, ...fake(n, e) }), {}),
    ...UMBRELLA,
    'app/lab.tsx': LAB,
    'package.json': '{"name":"radix-lab","private":true}',
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: {
      '@radix-ui/*': ['./vendor/node_modules/@radix-ui/*/index.js'], 'radix-ui': ['./vendor/node_modules/radix-ui/index.js'],
    } } }),
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: no real Radix in the bundle');
  const code = bundleText(outFile);
  assert.ok(!code.includes('REAL_RADIX_'), 'the real packages are not bundled');
  assert.ok(code.includes('nn-overlay'), 'the overlay shim');
  const s = runScenario(outFile, 'radix.js');
  assert.ok(s.ok, s.output);
  console.log(`radix lab: ${r.bytes} B dev bundle in ${r.ms.toFixed(0)} ms; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});

test('another package\'s Radix import (cmdk, vaul) keeps the real Radix: the DOM scan decides about it', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    ...fake('dialog', PARTS.dialog),
    'vendor/node_modules/cmdk-like/package.json': JSON.stringify({ name: 'cmdk-like', version: '1.0.0', main: 'index.js' }),
    'vendor/node_modules/cmdk-like/index.js': 'import * as D from "../@radix-ui/react-dialog/index.js";\nexport const Dialog = D.Root;\n',
    'app/cmd.tsx': '"use client";\nimport { Dialog } from "../vendor/node_modules/cmdk-like/index.js";\nexport default function Cmd() { return <Dialog />; }\n',
    'package.json': '{"name":"radix-cmdk","private":true}',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/cmd.tsx'], 'a web island: the real Radix Dialog needs a DOM');
});

test('an app module using a Radix export the shim lacks (unstable_*) gets the real Radix: a web island, not an undefined component', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const component = (name: string, imports: string, jsx: string) => ({
    [`app/${name}.tsx`]: `"use client";\n${imports}\nexport default function Island() { return ${jsx}; }\n` });
  const files: Record<string, string> = {
    ...fake('checkbox', PARTS.checkbox),
    'vendor/node_modules/radix-ui/package.json': UMBRELLA['vendor/node_modules/radix-ui/package.json'],
    'vendor/node_modules/radix-ui/index.js': 'import * as Checkbox from "../@radix-ui/react-checkbox/index.js";\nexport { Checkbox };\n',
    ...component('named', 'import { unstable_Provider as P, Root } from "@radix-ui/react-checkbox";', '<P><Root /></P>'),
    ...component('namespace', 'import * as C from "@radix-ui/react-checkbox";', '<C.unstable_Trigger />'),
    ...component('umbrella', 'import { Checkbox } from "radix-ui";', '<Checkbox.unstable_BubbleInput />'),
    // types only name the package's other exports: still the shim
    ...component('shimmed', 'import * as C from "@radix-ui/react-checkbox";\ntype P = React.ComponentProps<typeof C.unstable_Provider>;', '<C.Root>{(null as P | null) && null}<C.Indicator /></C.Root>'),
    'package.json': '{"name":"radix-missing","private":true}',
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: {
      '@radix-ui/*': ['./vendor/node_modules/@radix-ui/*/index.js'], 'radix-ui': ['./vendor/node_modules/radix-ui/index.js'],
    } } }),
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  for (const mode of ['dev', 'release'] as const) {
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/named.tsx', '[project]/app/namespace.tsx', '[project]/app/umbrella.tsx'], mode);
  }
});

test('Menubar and NavigationMenu (radix-last-primitives): shims in JavaScriptCore, no DOM fallback', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    ...fake('menubar', ['Root', 'Menu', 'Trigger', 'Portal', 'Content', 'Item', 'CheckboxItem', 'RadioGroup', 'RadioItem', 'Separator', 'Sub', 'SubTrigger', 'SubContent']),
    ...fake('navigation-menu', ['Root', 'Sub', 'List', 'Item', 'Trigger', 'Content', 'Link', 'Indicator', 'Viewport']),
    'vendor/node_modules/radix-ui/package.json': UMBRELLA['vendor/node_modules/radix-ui/package.json'],
    'vendor/node_modules/radix-ui/index.js': 'import * as NavigationMenu from "../@radix-ui/react-navigation-menu/index.js";\nexport { NavigationMenu };\n',
    'app/lab.tsx': fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/radix-nav-lab.tsx.fixture'), 'utf8'),
    'package.json': '{"name":"radix-nav-lab","private":true}',
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: {
      '@radix-ui/*': ['./vendor/node_modules/@radix-ui/*/index.js'], 'radix-ui': ['./vendor/node_modules/radix-ui/index.js'],
    } } }),
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: no real Radix in the bundle');
  assert.ok(!bundleText(outFile).includes('REAL_RADIX_'), 'the real packages are not bundled');
  const s = runScenario(outFile, 'radix-nav.js');
  assert.ok(s.ok, s.output);
  console.log(`radix nav lab: ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});
