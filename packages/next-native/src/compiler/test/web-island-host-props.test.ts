// edge-island-ref-props: Edge's LanguagePicker gives the web island LanguageDialog `trigger={triggerRef}`, a RefObject
// holding the native <button> (base-ui's finalFocus). web-proxy.js encode dropped refs only under the key `ref`, so
// JSON.stringify met the host instance (its fiber: a cycle) and the island threw "JSON.stringify cannot serialize cyclic
// structures". Values now cross by their type: a host instance anywhere in the props is {"$nnHost": path}, whose
// focus / blur / click / scrollIntoView the page's stand-in runs on the native element; any other cycle throws an error
// naming the island and the prop's path; React's own `ref` of an element is left out (only there, not by its key).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { reviver } from '../../runtime/webview/props.js';
import { runScenario } from './jsc.ts';
import { webPage } from './web-page.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-hostprops-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES = {
  'app/dialog.tsx': '"use client";\n"use web";\nexport default function Dialog(p: any) { return <div>{"dialog-web-code"}</div>; }\n',
  // the picker: the dialog mounts once the trigger is pressed (its ref is set by then), as Edge's LanguagePicker
  'app/picker.tsx': `"use client";
import { useRef, useState } from "react";
import Dialog from "./dialog";
export default function Picker() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const shared = { n: 1 };
  return <>
    <button ref={trigger} onClick={() => setOpen(true)}>{"globe"}</button>
    {open ? <Dialog trigger={trigger} nested={{ list: [trigger] }} twice={[shared, shared]} ref={{ current: null }} data={{ ref: { current: 2 } }} /> : null}
  </>;
}
`,
  // a cycle that is no native element
  'app/loop.tsx': `"use client";
import Dialog from "./dialog";
export default function Loop() {
  const node: any = { name: "a" };
  node.self = node;
  return <Dialog data={{ items: [node] }} />;
}
`,
};

for (const mode of ['release', 'dev'] as const) {
  test(`a native element in a web island's props crosses as a handle; a cycle names its path (${mode})`, async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
    for (const [file, src] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), src);
    }
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const s = runScenario(outFile, 'web-island-host-props.js');
    assert.ok(s.ok, s.output);
    assert.doesNotMatch(s.output, /cannot serialize cyclic/);
    assert.match(s.output, /next-native: WebIsland\(app\/dialog\.tsx\): prop data\.items\.0\.self is a cyclic structure \(it contains data\.items\.0\)/);
  });
}

test('the page revives {"$nnHost": path} as an element whose focus / blur / click / scrollIntoView call native', async () => {
  const calls: unknown[][] = [];
  const made: Record<string, unknown>[] = [];
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { createElement: (tag: string) => { const el = { localName: tag }; made.push(el); return el; } };
  try {
    const fn = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return Promise.resolve(); };
    const revive = reviver({}, fn, () => {});
    const json = JSON.stringify({ trigger: { current: { $nnHost: 'trigger.current' } } });
    const a = revive(json) as { trigger: { current: { localName: string; focus(o?: unknown): void; scrollIntoView(o?: unknown): void } } };
    assert.equal(a.trigger.current.localName, 'nn-native-element');
    a.trigger.current.focus({ preventScroll: true });
    a.trigger.current.scrollIntoView(false);
    assert.deepEqual(calls, [['$nnHost', 'trigger.current', 'focus', { preventScroll: true }], ['$nnHost', 'trigger.current', 'scrollIntoView', false]]);
    const b = revive(json) as typeof a;
    assert.equal(b.trigger.current, a.trigger.current, 'the same stand-in every render');
    assert.equal(made.length, 1);
  } finally {
    g.document = before;
  }
});

// edge-island-ref-props, blocker 2: Edge's dev web islands page threw `init_workspace_store is not a function` while it
// evaluated (Rolldown ran a module's lazy initializer before an import cycle had defined it), so it never said `ready`
// and no web island of the session mounted (the language dialog opened in no page). The web page's outputs now run
// their modules in ES order (strictExecutionOrder, as the islands outputs since web-island-non-component-exports): the
// initializers are called in import order, so none runs before the `var init_x = __esmMin(…)` it needs is defined.
// (Not "every module through a hoisted function": on Edge's strict page 253 initializers are function declarations and
// 3,510 are still `var init_x = __esmMin(…)`, init_workspace_store among them; the page loads because the calls moved:
// edge-island-ref-props-skeptic §2.1, the fix's report §4.) This checks one output shape of a two-module page; it
// does not load a page.
test('the web islands page evaluates its modules in ES order (strictExecutionOrder)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/dialog.tsx': '"use client";\n"use web";\nimport { store } from "./store";\nexport default function Dialog() { return <div>{store.label}</div>; }\n',
    'app/store.ts': 'export const store = { label: "ORDER_MARK" };\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'dev' });
  assert.ok(r.ok, r.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'dev', modules: r.web, deps: r.webDeps, css: '' });
  const page = webPage(path.join(dir, 'out'));
  assert.ok(page.includes('ORDER_MARK'));
  // strict order, in this small page: the statically imported store's initializer is a function declaration (in a big
  // page most stay `var init_x = __esmMin(…)`, called in ES order)
  assert.match(page, /function init_store\(\)/, 'strict order: app/store.ts gets an ES-order initializer');
});
