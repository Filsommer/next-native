// react-aria-components in the islands bundle (SPEC §10.1): the app's imports resolve to the native-backed shims
// (compiler/react-aria.ts) when every name they use is the shim's, other modules keep the real package (a web island),
// and the shims behave in JavaScriptCore (test/jsc/react-aria.js) as shadcn's aria components expect. The JSC lab uses the
// real react-aria-components (its react-stately / react-aria / @internationalized/date dependencies: the shim imports
// their DOM-free modules) from the shadcn-v4 corpus clone (pnpm layout) or NN_REACT_ARIA_MODULES; skipped without them.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/react-aria.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reactAriaDomHooks, reactAriaShimExports, reactAriaUses } from '../react-aria.ts';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-react-aria-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A node_modules holding react-aria-components (≥ 1.20), or null. */
function realPackages(): string | null {
  const given = process.env.NN_REACT_ARIA_MODULES;
  const corpus = path.join(os.homedir(), '.cache/next-native/corpus/shadcn-v4/apps/v4/node_modules');
  for (const dir of [given, corpus]) if (dir && fs.existsSync(path.join(dir, 'react-aria-components/package.json'))) return dir;
  return null;
}
const REAL = realPackages();

/** A project whose node_modules links the repo's packages plus react-aria-components (or a stand-in). */
function project(files: Record<string, string>, rac?: string): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  const nm = path.join(dir, 'node_modules');
  fs.mkdirSync(nm);
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(nm, e));
  if (rac) fs.symlinkSync(fs.realpathSync(rac), path.join(nm, 'react-aria-components'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('the names a module takes from react-aria-components (types do not count; a namespace by its members)', () => {
  const u = reactAriaUses('import { Button, type ButtonProps, Dialog as D } from "react-aria-components";\nimport * as RAC from "react-aria-components/Menu";\nconst x = <RAC.Menu />;\nexport const y = [Button, D];', 'tsx');
  assert.deepEqual([...u.get('react-aria-components')!], ['Button', 'Dialog']);
  assert.deepEqual([...u.get('react-aria-components/Menu')!], ['Menu']);
  assert.deepEqual([...reactAriaUses('export * from "react-aria-components";', 'ts').get('react-aria-components')!], ['*']);
  const names = reactAriaShimExports();
  for (const n of ['Button', 'DialogTrigger', 'Popover', 'Menu', 'Select', 'ComboBox', 'Tabs', 'Slider', 'Calendar', 'Table', 'composeRenderProps', 'useFilter'])
    assert.ok(names.has(n), n);
  assert.ok(!names.has('GridList') && !names.has('Tree'), 'parts without a shim keep the real package');
  // names imported without the `type` keyword but only used as types (React Aria's starter kit: `ButtonProps`)
  const typed = reactAriaUses('import { Button, ButtonProps, Menu as M } from "react-aria-components";\ninterface P extends ButtonProps { x?: number }\n'
    + 'export function A(p: P): JSX.Element { const f = (q: React.ComponentProps<typeof M>) => q; return <Button {...p} />; }', 'tsx');
  assert.deepEqual([...typed.get('react-aria-components')!], ['Button'], 'ButtonProps / M only as types');
  assert.deepEqual([...reactAriaUses('import { Menu } from "react-aria-components";\nexport const x = { Menu };', 'tsx').get('react-aria-components')!], ['Menu']);
  // React Aria hooks beside it: the shim's (useFocusable, useIsHidden) and DOM-free ones do not count, types do not
  assert.equal(reactAriaDomHooks('import { useFocusable } from "react-aria/useFocusable";\nimport { mergeProps } from "@react-aria/utils";', 'js'), false);
  assert.equal(reactAriaDomHooks('import type { AriaButtonProps } from "react-aria";\nimport { type FocusRingProps } from "react-aria/useFocusRing";', 'ts'), false);
  // by name: aliased, a namespace's members, re-exports, whole entries; unused imports and side-effect ones are dropped by
  // the bundler (package "sideEffects": false) or, in the dev engine, kept with their module-level code folded (dom.ts
  // documentLiteGuards), so they do not count
  const hooks = (code: string, lang: 'js' | 'tsx' = 'tsx') => reactAriaDomHooks(code, lang);
  for (const n of ['useFocusVisible', 'useFocusRing', 'usePress', 'useCalendar', 'useButton', 'useSlotId', 'FocusScope', 'OverlayProvider'])
    for (const from of ['react-aria', '@react-aria/x']) assert.equal(hooks(`import { ${n} } from "${from}";\nexport const x = ${n};`), true, `${n} from ${from}`);
  for (const n of ['useFilter', 'mergeProps', 'useId', 'useLocale', 'I18nProvider', 'SSRProvider', 'useIsSSR', 'useDateFormatter', 'useNumberFormatter',
    'useCollator', 'useListFormatter', 'useMessageFormatter', 'useLocalizedStringFormatter', 'VisuallyHidden'])
    for (const from of ['react-aria', `react-aria/${n}`, '@react-aria/i18n']) assert.equal(hooks(`import { ${n} as y } from "${from}";\nexport const x = y;`), false, `${n} from ${from}`);
  assert.equal(hooks('import { usePress as useFilter } from "react-aria";\nexport const x = useFilter;'), true, 'the imported name, not the local one');
  assert.equal(hooks('import { useFilter, useFocusRing } from "react-aria";\nexport const x = [useFilter, useFocusRing];', 'js'), true, 'one DOM hook of two');
  assert.equal(hooks('import * as A from "react-aria";\nexport const x = [A.useFilter, A["useId"], <A.VisuallyHidden />];'), false, 'a namespace by its members');
  assert.equal(hooks('import * as A from "react-aria";\nexport const x = [A.useFilter, A.usePress];'), true);
  for (const use of ['A[k]', 'f(A)', '{ ...A }', '(({ usePress }) => usePress)(A)', '(A as any).b'])
    assert.equal(hooks(`import * as A from "react-aria";\nexport const x = (f: any, k: string) => (${use});`), true, `an unseen namespace member: ${use}`);
  // beside a template literal or a regular expression (AST parts without a type), and in TypeScript nodes that hold values
  // (recheck-leftovers-react-aria's skeptic)
  for (const beside of ['<b className={`btn-${k}`} />', '/a/.test(k)'])
    for (const [use, dom] of [['A.useHover({})', true], ['A.useInteractOutside({} as any)', true], ['(({ useFocusRing }) => useFocusRing)(A)', true], ['A.useFilter({})', false]] as const)
      assert.equal(hooks(`import * as A from "react-aria";\nexport const x = (k: string) => [${use}, ${beside}];`), dom, `${use} beside ${beside}`);
  for (const code of ['enum E { X = A.useFocusRing().isFocused ? 1 : 0 }', 'export const x = A.usePress<any>;', 'namespace N { export const x = A.usePress; }', 'import X = A.usePress; export { X };',
    'class C { constructor(private x = A.usePress) {} }'])
    assert.equal(hooks(`import * as A from "react-aria";\n${code}`), true, code);
  assert.equal(reactAriaDomHooks('import * as A from "react-aria";\nexport const x = (<any>A).usePress;', 'ts'), true);
  assert.equal(hooks('import * as A from "react-aria";\ninterface P extends A.AriaButtonProps {}\nclass C implements A.AriaTextFieldProps { y?: A.Key; }\nexport const x = (p: P): A.DOMAttributes => A.mergeProps<A.Key>(p as A.DOMProps);'), false, 'a namespace in types');
  assert.deepEqual([...reactAriaUses('import * as RAC from "react-aria-components";\nexport const x = (s: string) => <RAC.Button className={`b-${s}`} />;', 'tsx').get('react-aria-components')!], ['Button']);
  assert.equal(hooks('import * as A from "react-aria/useDateFormatter";\nexport const x = (k: string) => (A as any)[k];'), false, 'an entry with DOM-free names only');
  assert.equal(hooks('export { useFilter as f, mergeProps } from "react-aria";'), false);
  assert.equal(hooks('export { usePress as useFilter } from "react-aria";'), true);
  assert.equal(hooks('import { usePress } from "react-aria";\nexport { usePress as p };'), true);
  for (const s of ['export * from "react-aria";', 'export * as A from "react-aria";', 'import A from "react-aria";\nexport const x = A;']) assert.equal(hooks(s), true, s);
  assert.equal(hooks('export * from "react-aria/useNumberFormatter";'), false);
  assert.equal(hooks('import { useFilter, AriaButtonProps } from "react-aria";\nexport const x = (p: AriaButtonProps) => useFilter;'), false, 'a type without the keyword');
  assert.equal(hooks('import { usePress } from "react-aria";\nimport "react-aria/useFocusVisible";'), false, 'unused');
  assert.equal(hooks('import { mergeRefs, useResizeObserver } from "@react-aria/utils";\nexport const x = [mergeRefs, useResizeObserver];'), false, 'HeroUI\'s');
});

test('the shim passes React Aria\'s DOM events to the element, not its own handlers (filterDOMProps)', async () => {
  const { domProps } = await import('../../runtime/shims/react-aria/utils.js');
  const f = () => {};
  const props = Object.fromEntries(['onClick', 'onClickCapture', 'onAuxClick', 'onPointerDown', 'onGotPointerCapture', 'onScroll',
    'onWheel', 'onTransitionEnd', 'onKeyDown', 'onFocus', 'onChange', 'onLoad', 'onError',
    // React Aria's own (Menu onClose, ResizableTableContainer onResize, Disclosure / Tabs / ListBox) and media / dialog events
    'onClose', 'onResize', 'onResizeEnd', 'onToggle', 'onCancel', 'onBeforeToggle', 'onSelectionChange', 'onFocusChange',
    'onAction', 'onLoadStart', 'onPlay', 'onEnded', 'onScrollEnd'].map((k) => [k, f]));
  assert.deepEqual(Object.keys(domProps({ ...props, id: 'x', onClickX: f })), ['onClick', 'onClickCapture', 'onAuxClick', 'onPointerDown',
    'onGotPointerCapture', 'onScroll', 'onWheel', 'onTransitionEnd', 'onKeyDown', 'onFocus', 'onChange', 'onLoad', 'onError', 'id']);
  assert.deepEqual(Object.keys(domProps(props, { events: false })), []);
});

test('a module using a part the shim lacks keeps the real package (a web island); the others get the shim', { skip: !REAL && 'no react-aria-components' }, async () => {
  const dir = project({
    'app/shimmed.tsx': '"use client";\nimport { Button, type ButtonProps } from "react-aria-components";\nexport default function A() { return <Button>ok</Button>; }\n',
    'app/missing.tsx': '"use client";\nimport { GridList, GridListItem } from "react-aria-components";\nexport default function B() { return <GridList aria-label=\"g\"><GridListItem>a</GridListItem></GridList>; }\n',
    // a type imported without the `type` keyword (valid TS): the shim
    'app/untyped.tsx': '"use client";\nimport { Button, ButtonProps } from "react-aria-components";\nexport default function C(props: ButtonProps) { return <Button {...props}>ok</Button>; }\n',
    // React Aria's own DOM hooks beside the components: the real package, a web island
    'app/hooks.tsx': '"use client";\nimport { Button } from "react-aria-components";\nimport { useFocusRing } from "react-aria/useFocusRing";\nexport default function D() { const { focusProps } = useFocusRing(); return <Button {...focusProps}>ok</Button>; }\n',
    'package.json': '{"name":"rac-missing","private":true}',
  }, path.join(REAL!, 'react-aria-components'));
  // react-aria beside it (npm: a sibling; pnpm: next to react-aria-components' real directory)
  const ra = [path.join(REAL!, 'react-aria'), path.join(fs.realpathSync(path.join(REAL!, 'react-aria-components')), '../react-aria')].find((d) => fs.existsSync(d))!;
  fs.symlinkSync(fs.realpathSync(ra), path.join(dir, 'node_modules/react-aria'));
  for (const mode of ['dev', 'release'] as const) {
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key).sort(), ['[project]/app/hooks.tsx', '[project]/app/missing.tsx'], mode);
  }
});

test('react-aria-components as shadcn\'s aria components use it: shims in JavaScriptCore, no DOM fallback', { skip: !REAL && 'no react-aria-components (shadcn-v4 corpus clone or NN_REACT_ARIA_MODULES)' }, async () => {
  const dir = project({
    'app/lab.tsx': fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/react-aria-lab.tsx.fixture'), 'utf8'),
    'package.json': '{"name":"rac-lab","private":true}',
  }, path.join(REAL!, 'react-aria-components'));
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: the real react-aria-components is not in the bundle');
  const code = bundleText(outFile);
  assert.ok(!/useFocusVisible|ariaHideOutside/.test(code), 'none of React Aria\'s DOM hooks bundled');
  const s = runScenario(outFile, 'react-aria.js');
  assert.ok(s.ok, s.output);
  console.log(`react-aria lab: ${r.bytes} B dev bundle in ${r.ms.toFixed(0)} ms; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});

// Beside the components, React Aria's DOM-free names (recheck-leftovers-react-aria: 15e5ed10 judged whole entries, so
// `import { useFilter } from "react-aria"` or react-aria/useDateFormatter made the module a web island).
test('React Aria\'s DOM-free hooks beside the components render natively; its DOM hooks keep a web island', { skip: !REAL && 'no react-aria-components' }, async () => {
  const jsc = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc');
  const module = (imports: string, use: string) => `"use client";\nimport { Button } from "react-aria-components";\n${imports}\nexport default function M() { const x = ${use}; return <Button>{String(x)}</Button>; }\n`;
  const dir = project({
    'app/lab.tsx': fs.readFileSync(path.join(jsc, 'react-aria-free.tsx.fixture'), 'utf8'),
    'app/barrel.tsx': fs.readFileSync(path.join(jsc, 'react-aria-free-barrel.tsx.fixture'), 'utf8'),
    // imports the dev engine (no tree-shaking) keeps whole: react-aria's index, useFocusVisible's module-level code
    'app/dev-untyped.tsx': module('import { useFilter, AriaButtonProps } from "react-aria";', '((p: AriaButtonProps) => useFilter({}).contains("ab", "a"))({})'),
    'app/dev-namespace.tsx': module('import * as Aria from "react-aria";', 'Aria.useFilter({}).contains("ab", `a`)'),
    'app/dev-side.tsx': module('import "react-aria/useFocusVisible";', 'true'),
    'app/dev-reexport.tsx': module('export { useFilter as f } from "react-aria";', 'true'),
    'app/dev-norac.tsx': '"use client";\nimport * as Aria from "react-aria";\nexport default function M() { return <b>{String(!!Aria.useLocale().locale)}</b>; }\n',
    // the DOM ones, by each kind of import
    'app/web-named.tsx': module('import { useFilter, useFocusRing } from "react-aria";', '[useFilter, useFocusRing()]'),
    'app/web-alias.tsx': module('import { usePress as useFilter } from "react-aria";', 'useFilter({})'),
    'app/web-namespace.tsx': module('import * as Aria from "react-aria";', 'Aria.useFocusVisible()'),
    'app/web-template.tsx': module('import * as Aria from "react-aria";', '[Aria.useFocusWithin({}), `btn-${Math.random()}`]'),
    'app/web-dynamic.tsx': module('import * as Aria from "react-aria";', '(Aria as any)[String(Math.random())]'),
    'app/web-reexport.tsx': module('export { usePress } from "react-aria";', '1'),
    'app/web-entry.tsx': module('import { useFocusVisible } from "react-aria/useFocusVisible";', 'useFocusVisible()'),
    'package.json': '{"name":"rac-free","private":true}',
  }, path.join(REAL!, 'react-aria-components'));
  const rac = fs.realpathSync(path.join(REAL!, 'react-aria-components'));
  for (const p of ['react-aria', 'react-stately', '@internationalized']) {
    const from = [path.join(REAL!, p), path.join(rac, '..', p)].find((d) => fs.existsSync(d));
    if (from && !fs.existsSync(path.join(dir, 'node_modules', p))) fs.symlinkSync(fs.realpathSync(from), path.join(dir, 'node_modules', p));
  }
  for (const mode of ['dev', 'release', 'watch'] as const) { // watch: `next-native dev`'s engine, which does not tree-shake
    const outFile = path.join(dir, `islands-${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode: mode === 'release' ? mode : 'dev', watch: mode === 'watch' });
    assert.ok(r.ok, r.error);
    await r.close?.();
    assert.deepEqual(r.web.map((m) => m.key.replace('[project]/app/', '')).sort(),
      ['web-alias.tsx', 'web-dynamic.tsx', 'web-entry.tsx', 'web-named.tsx', 'web-namespace.tsx', 'web-reexport.tsx', 'web-template.tsx'], mode);
    const s = runScenario(outFile, 'react-aria-free.js');
    assert.ok(s.ok, `${mode}: ` + (s.output.split('\n').filter((l) => /FAIL|EXCEPTION|CRASH/.test(l)).join('\n') || s.output));
  }
});

// The react-aria-native skeptic's cases (fixed in react-aria-native-fix): a
// controlled ModalOverlay's slot="close" and Dialog close(), ComboBox defaultItems / items with a ListBox render
// function (and controlled items not filtered again), Form validationErrors / validate() / isRequired → required,
// Text slots in ListBoxItems inside a Select or Dialog, Table selection checkboxes and useTableOptions, Breadcrumbs
// onAction, a contextMenu MenuTrigger on Base UI's context-menu protocol. Each failed on the shim before the fix.
for (const lab of ['react-aria-sk1', 'react-aria-sk2', 'react-aria-sk3']) {
  test(`React Aria patterns (${lab}): the skeptic's cases`, { skip: !REAL && 'no react-aria-components' }, async () => {
    const files: Record<string, string> = {
      'app/lab.tsx': fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), `jsc/${lab}.tsx.fixture`), 'utf8'),
      'package.json': `{"name":"${lab}","private":true}`,
    };
    const dir = project(files, path.join(REAL!, 'react-aria-components'));
    fs.symlinkSync(fs.realpathSync(path.join(REAL!, '@internationalized')), path.join(dir, 'node_modules/@internationalized'));
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island');
    const s = runScenario(outFile, `${lab}.js`);
    assert.ok(s.ok, s.output.split('\n').filter((l) => /FAIL|EXCEPTION|CRASH/.test(l)).join('\n') || s.output);
  });
}

/** The HeroUI corpus app's node_modules (pnpm), with next-native this tree's. */
const HEROUI = path.join(os.homedir(), '.cache/next-native/corpus/heroui/node_modules');
test('HeroUI v3: Tooltip (its Trigger calls react-aria/useFocusable) and the Field + Button pairs, dev and release', { skip: !fs.existsSync(path.join(HEROUI, '@heroui/react')) && 'no HeroUI corpus clone' }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'heroui-'));
  const nm = path.join(dir, 'node_modules');
  fs.mkdirSync(nm);
  for (const e of fs.readdirSync(HEROUI)) if (!e.startsWith('.') && e !== 'next-native') fs.symlinkSync(fs.realpathSync(path.join(HEROUI, e)), path.join(nm, e));
  fs.symlinkSync(path.join(REPO, 'packages/next-native'), path.join(nm, 'next-native'));
  const jsc = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.mkdirSync(path.join(dir, 'components'));
  fs.writeFileSync(path.join(dir, 'app/lab.tsx'), fs.readFileSync(path.join(jsc, 'react-aria-heroui-lab.tsx.fixture'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'components/tip.tsx'), fs.readFileSync(path.join(jsc, 'react-aria-heroui-tip.tsx.fixture'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"heroui-lab","private":true,"dependencies":{"@heroui/react":"*"}}');
  for (const mode of ['dev', 'release'] as const) {
    const outFile = path.join(dir, `islands-${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], `${mode}: no web island`);
    const s = runScenario(outFile, 'react-aria-heroui.js');
    assert.ok(s.ok, `${mode}: ` + (s.output.split('\n').filter((l) => /FAIL|EXCEPTION|CRASH/.test(l)).join('\n') || s.output));
  }
});
