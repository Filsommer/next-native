// fewer-web-islands: shadcn components that were web islands on the user's
// Components page, native now. The build: Base UI's PreviewCard (HoverCard), Menubar and NavigationMenu resolve to
// shims, `input-otp` to its shim, cmdk's own Radix Dialog import to the Radix shim, and what cmdk, react-day-picker and
// @shadcn/react's Questionnaire use on their elements (querySelector/All, appendChild moves, Node constants,
// document.activeElement) is no DOM finding. JavaScriptCore (test/jsc/fewer-islands.js): the shims and those members
// behave as the components expect.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/fewer-islands.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { scanModule } from '../dom.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-fewer-islands-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('the members react-day-picker, @shadcn/react and cmdk use on their elements are no DOM finding; document\'s other members still are', () => {
  const uses = (code: string) => scanModule(code, "x.js")?.apis ?? [];
  assert.deepEqual(uses('export const f = (r) => r.current.querySelectorAll("[data-day]")[0].querySelector("button");'), [], 'querySelector(All) on a ref (Calendar)');
  assert.deepEqual(uses('export const f = (a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;'), [], 'Node constants (Questionnaire)');
  assert.deepEqual(uses('export const f = (l, i) => { l.appendChild(i); return document.activeElement.hasAttribute("cmdk-input"); };'), [], 'cmdk\'s sort and focus check');
  assert.deepEqual(uses('export const f = () => document.querySelectorAll("div");'), [], 'document-lite answers every selector (dom-scan-matches-lite)');
  assert.deepEqual(uses('export const f = () => document.createRange();'), ['document.createRange']);
  assert.deepEqual(uses('export const f = () => new Node();'), ['Node']);
  assert.deepEqual(uses('export const f = (r) => r.ownerDocument.createElement("div");'), ['document.createElement']);
  // react-day-picker runs and lays out natively (native-calendar-tables; it was kept a web island, fewer-web-islands §3)
  assert.equal(scanModule('export function DayPicker() {}', '/a/node_modules/react-day-picker/dist/esm/DayPicker.js'), null);
});

test('shadcn\'s former web islands build native: no web island, no Floating UI, the shims run in JavaScriptCore', async () => {
  const dir = project({ 'app/lab.tsx': fs.readFileSync(path.join(HERE, 'jsc/fewer-islands-lab.tsx.fixture'), 'utf8') });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const code = bundleText(outFile);
  assert.ok(!code.includes('@floating-ui') && !code.includes('useFloating'), 'no Floating UI (real Base UI)');
  const s = runScenario(outFile, 'fewer-islands.js');
  assert.ok(s.ok, s.output);
  console.log(`fewer-islands lab: ${r.bytes} B dev bundle; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 120)}`);
});

test('cmdk\'s own @radix-ui/react-dialog import (Command.Dialog) resolves to the Radix shim: Command is no web island', async () => {
  const pkg = (name: string, main: string) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', main: 'index.js', sideEffects: false }),
    [`node_modules/${name}/index.js`]: main,
  });
  // a project-level node_modules: the stand-ins, and the repo's packages beside them
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules/@radix-ui'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '@radix-ui' && e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const files: Record<string, string> = {
    'package.json': '{"name":"cmdk-lab","private":true}',
    // the real Radix Dialog needs a DOM at render (focus scope, dismissable layer, remove-scroll)
    ...pkg('@radix-ui/react-dialog', ['Root', 'Portal', 'Overlay', 'Content', 'Title', 'Description', 'Trigger', 'Close']
      .map((e) => `export const ${e} = () => document.body.getBoundingClientRect() && "REAL_RADIX";`).join('\n') + '\n'),
    // cmdk's shape: its Command namespace carries Dialog (so the Radix import stays in the bundle), its sort moves items
    ...pkg('cmdk', 'import * as D from "@radix-ui/react-dialog";\nimport { createElement } from "react";\n' +
      'const Root = (p) => createElement("div", { "cmdk-root": "", ref: (el) => el && el.querySelectorAll("[cmdk-item]").forEach((i) => el.appendChild(i)) }, p.children);\n' +
      'const Dialog = (p) => createElement(D.Root, p, createElement(D.Portal, null, createElement(D.Overlay), createElement(D.Content, null, createElement(Root, null, p.children))));\n' +
      'export const Command = Object.assign(Root, { Dialog });\n'),
    'app/command.tsx': '"use client";\nimport { Command } from "cmdk";\nexport default function C() { return <Command><div cmdk-item="">a</div></Command>; }\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island: ' + JSON.stringify(r.web.map((m) => m.why)));
  assert.ok(!bundleText(outFile).includes('REAL_RADIX'), 'the Radix shim, not the package');
});

test('an element whose kept fiber is the alternate: its children and text are its own (cmdk\'s item values looped)', async () => {
  // React refreshes an instance's fiber only in commitUpdate; cmdk's item div re-rendered without one and its kept fiber
  // was the alternate, whose child's `return` is the current fiber: the walk ran on into the next items ("HomeSearch…"),
  // so each layout effect saw a new value and emitted again ("Maximum update depth exceeded" on the emulator)
  const { domMembers, liveFiber } = await import('../../runtime/dom-element.js' as string);
  const host = (name: string) => ({ localName: name, fiber: null as unknown, nodeType: 1 });
  const text = (t: string) => ({ nodeType: 3, text: t });
  // (a fiber with an alternate has a parent with one: React cloned both while re-rendering; liveFiber goes up to the
  // root that knows which tree is current, React's own rule)
  const root: any = { tag: 3, stateNode: {} };
  const rootOld: any = { tag: 3, stateNode: root.stateNode, alternate: root };
  root.alternate = rootOld;
  root.stateNode.current = root;
  const list: any = { tag: 5, return: root, stateNode: host('div') };
  const listOld: any = { tag: 5, return: root, stateNode: list.stateNode, alternate: list };
  list.alternate = listOld;
  const item: any = { tag: 5, return: list, stateNode: host('div') }; // current
  const old: any = { tag: 5, return: listOld, stateNode: item.stateNode, alternate: item }; // the kept one
  item.alternate = old;
  listOld.child = old; rootOld.child = listOld;
  const next: any = { tag: 5, return: list, stateNode: host('div') };
  const home: any = { tag: 6, return: item, stateNode: text('Home') }; // reconciled under the current fiber
  const search: any = { tag: 6, return: next, stateNode: text('Search') };
  item.child = old.child = home; item.sibling = old.sibling = next; next.child = search; list.child = item; root.child = list;
  item.stateNode.fiber = old; next.stateNode.fiber = next; list.stateNode.fiber = list;
  const el = Object.defineProperties(item.stateNode, domMembers({ hostParent: () => list.stateNode, hostChildren: () => [] }, () => {}, () => {}));
  assert.equal(liveFiber(old), item, 'the committed fiber of the pair');
  assert.equal(el.textContent, 'Home');
  assert.equal(el.childNodes.length, 1);
});
