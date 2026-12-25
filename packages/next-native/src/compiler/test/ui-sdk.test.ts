// UI SDK in the islands bundle (SPEC §10.1): the app's `@ui-sdk/react/<name>` imports of shimmed entries resolve to the
// native-backed shims (compiler/ui-sdk.ts), a module using a name a shim lacks keeps the real UI SDK (a web island), and
// the shims behave in JavaScriptCore (test/jsc/ui-sdk.js) as UI SDK's docs describe: data-slot, state data attributes,
// function children, onOpenChange details, nn-overlay with its native events, menus and selects kept mounted.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/ui-sdk.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { UI_SDK_SHIMS, uiSdkShim } from '../ui-sdk.ts';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const SHIMS = fileURLToPath(new URL('../../runtime/shims/ui-sdk/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ui-sdk-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('entries with a shim resolve to it; helpers and other entries do not', () => {
  assert.equal(uiSdkShim('/a/node_modules/@ui-sdk/react/dist/dialog.js'), path.join(SHIMS, 'dialog.js'));
  assert.equal(uiSdkShim('/a/node_modules/.pnpm/@ui-sdk+react@0.1.0_x/node_modules/@ui-sdk/react/dist/select.js'), path.join(SHIMS, 'select.js'));
  assert.equal(uiSdkShim('/a/node_modules/@ui-sdk/react/dist/combobox.js'), null, 'no shim: the DOM scan decides');
  assert.equal(uiSdkShim('/a/node_modules/@ui-sdk/react/dist/dialog-parts.js'), null, 'an internal module');
  assert.ok(!UI_SDK_SHIMS.has('utils') && !UI_SDK_SHIMS.has('overlay'), 'the shims\' helpers are no entries');
  for (const e of ['dialog', 'popover', 'menu', 'select', 'toast', 'tabs', 'checkbox']) assert.ok(UI_SDK_SHIMS.has(e), e);
});

// a stand-in for @ui-sdk/react: needs a DOM at render (as the real one does: layout reads, the top layer)
const ENTRIES: Record<string, string[]> = {
  dialog: ['Dialog', 'DialogBackdrop', 'DialogClose', 'DialogContent', 'DialogTitle', 'DialogTrigger'],
  'alert-dialog': ['AlertDialog', 'AlertDialogClose', 'AlertDialogContent', 'AlertDialogTitle', 'AlertDialogTrigger'],
  popover: ['Popover', 'PopoverContent', 'PopoverTrigger'],
  menu: ['Menu', 'MenuCheckboxItem', 'MenuContent', 'MenuGroup', 'MenuGroupLabel', 'MenuItem', 'MenuItemIndicator', 'MenuRadioGroup', 'MenuRadioItem', 'MenuSub', 'MenuSubContent', 'MenuSubTrigger', 'MenuTrigger'],
  select: ['Select', 'SelectContent', 'SelectItem', 'SelectTrigger', 'SelectValue', 'SelectInput'],
  drawer: ['Drawer', 'DrawerContent', 'DrawerTrigger'],
  slider: ['Slider', 'SliderControl', 'SliderIndicator'],
  toast: ['Toast', 'ToastRegion', 'ToastTitle', 'createToaster'],
  combobox: ['Combobox', 'ComboboxInput'],
  // the second lab (ui-sdk-fix-lab.tsx.fixture)
  overlays: ['OverlayHost'], tooltip: ['Tooltip'], switch: ['Switch'], checkbox: ['Checkbox'], accordion: ['Accordion'], tabs: ['Tabs'],
  radio: ['Radio'], field: ['Field'],
};
// a stand-in for @ui-sdk/core: its controllers (kernel/controller.js's contract: methods forwarded to the component
// attached through Symbol.for("ui-sdk.controller.attach"))
const CORE_CONTROLLER = `const attach = Symbol.for("ui-sdk.controller.attach"), detach = Symbol.for("ui-sdk.controller.detach"), attached = Symbol.for("ui-sdk.controller.attached");
const methodName = (k) => typeof k === "string" && /^[a-z]/.test(k) && !/^(internal|then|toJSON)$/.test(k) && !(k in {});
export function createController() {
  let current; const methods = new Map();
  const forward = (k) => { if (!methods.has(k)) methods.set(k, (...a) => (typeof current?.[k] === "function" ? current[k].apply(current, a) : undefined)); return methods.get(k); };
  return new Proxy(Object.create(null), { get(_, k) {
    if (k === attach) return (api) => { current = api; };
    if (k === detach) return (api) => { if (current === api) current = undefined; };
    if (k === attached) return current !== undefined;
    if (!current) return methodName(k) ? forward(k) : undefined;
    const v = k === "internal" ? undefined : current[k];
    return typeof v === "function" ? forward(k) : v;
  } });
}
`;
const CORE: Record<string, string[]> = {
  switch: ['createSwitchController'], checkbox: ['createCheckboxController', 'createCheckboxGroupController'], accordion: ['createAccordionController'],
  tabs: ['createTabsController'], dialog: ['createDialogController'],
};
const PKG = {
  'vendor/node_modules/@ui-sdk/react/package.json': JSON.stringify({ name: '@ui-sdk/react', version: '0.1.0', type: 'module', sideEffects: false,
    exports: Object.fromEntries(Object.keys(ENTRIES).map((e) => [`./${e}`, `./dist/${e}.js`])) }),
  ...Object.fromEntries(Object.entries(ENTRIES).map(([e, names]) => [`vendor/node_modules/@ui-sdk/react/dist/${e}.js`,
    `const real = () => { document.body.getBoundingClientRect(); return "REAL_UI_SDK_${e}"; };\n` + names.map((n) => `export const ${n} = real;`).join('\n') + '\n'])),
  'vendor/node_modules/@ui-sdk/core/dist/controller.js': CORE_CONTROLLER,
  ...Object.fromEntries(Object.entries(CORE).map(([e, names]) => [`vendor/node_modules/@ui-sdk/core/dist/${e}.js`,
    `import { createController } from "./controller.js";\n` + names.map((n) => `export const ${n} = () => createController();`).join('\n') + '\n'])),
};
const TSCONFIG = JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: {
  '@ui-sdk/react/*': ['./vendor/node_modules/@ui-sdk/react/dist/*.js'], '@ui-sdk/core/*': ['./vendor/node_modules/@ui-sdk/core/dist/*.js'] } } });

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ ...PKG, 'tsconfig.json': TSCONFIG, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('a client component on UI SDK: shims in JavaScriptCore, no DOM fallback', async () => {
  const dir = project({
    'app/lab.tsx': fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/ui-sdk-lab.tsx.fixture'), 'utf8'),
    'package.json': '{"name":"ui-sdk-lab","private":true}',
  });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: no real UI SDK in the bundle');
  const code = bundleText(outFile);
  assert.ok(!/REAL_UI_SDK_(?!combobox)/.test(code), 'the real entries are not bundled');
  const s = runScenario(outFile, 'ui-sdk.js');
  assert.ok(s.ok, s.output);
  console.log(`ui-sdk lab: ${r.bytes} B dev bundle in ${r.ms.toFixed(0)} ms; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});

test('the skeptic\'s must-fix doc examples in JavaScriptCore: OverlayHost, detached triggers, SelectList state, core controllers, required controls, method=dialog forms, onPayloadChange', async () => {
  const dir = project({
    'app/fix.tsx': fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/ui-sdk-fix-lab.tsx.fixture'), 'utf8'),
    'package.json': '{"name":"ui-sdk-fix-lab","private":true}',
  });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  assert.ok(!/REAL_UI_SDK_/.test(bundleText(outFile)), 'the real entries are not bundled');
  const s = runScenario(outFile, 'ui-sdk-fix.js');
  assert.ok(s.ok, s.output);
  console.log(`ui-sdk fix lab: ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});

test('a module using a name the shim lacks (SelectInput) or an entry without a shim (combobox) keeps the real UI SDK: a web island', async () => {
  const island = (name: string, imports: string, jsx: string) => ({ [`app/${name}.tsx`]: `"use client";\n${imports}\nexport default function Island() { return ${jsx}; }\n` });
  const dir = project({
    ...island('search', 'import { Select, SelectInput } from "@ui-sdk/react/select";', '<Select><SelectInput /></Select>'),
    ...island('combo', 'import { Combobox } from "@ui-sdk/react/combobox";', '<Combobox />'),
    // a type-only name does not count
    ...island('plain', 'import { Select, SelectTrigger, type SelectProps } from "@ui-sdk/react/select";', '<Select><SelectTrigger /></Select>'),
    'package.json': '{"name":"ui-sdk-missing","private":true}',
  });
  for (const mode of ['dev', 'release'] as const) {
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key).sort(), ['[project]/app/combo.tsx', '[project]/app/search.tsx'], mode);
  }
});
