// @base-ui/react in the islands bundle (SPEC §10.1): imports resolve to the native-backed shims (compiler/base-ui.ts),
// and the shims behave in JavaScriptCore (test/jsc/base-ui.js): overlays render nn-overlay with their native events,
// menus keep their parts mounted, controls carry Base UI's data attributes, sonner and Base UI's toast manager render
// their cards in an nn-toaster (native stacks, slides and swipes them), Avatar shows its fallback.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/base-ui.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASE_UI_SHIMS, baseUiShim, baseUiSpecifierShim } from '../base-ui.ts';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const BASE_UI = path.join(REPO, 'node_modules/@base-ui/react');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-base-ui-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const LAB = `"use client";
import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import { Tooltip } from "@base-ui/react/tooltip";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { Tabs } from "@base-ui/react/tabs";
import { Toast } from "@base-ui/react/toast";
import { Avatar } from "@base-ui/react/avatar";
import { Toggle } from "@base-ui/react/toggle";
import { Accordion } from "@base-ui/react/accordion";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { toast, Toaster } from "sonner";

const manager = Toast.createToastManager();

function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root key={t.id} toast={t} className="card">
      <Toast.Content className="content"><Toast.Title className="title" /><Toast.Description /><Toast.Close>Dismiss</Toast.Close></Toast.Content>
    </Toast.Root>
  ));
}

export default function Lab() {
  const [log, setLog] = useState("none");
  const [on, setOn] = useState(false);
  const [editing, edit] = useState(false);
  const [av, setAv] = useState("av:");
  return (
    <div>
      <p data-testid="log">log:{log}</p>
      <Tooltip.Root onOpenChange={(open, d) => setLog("tip " + open + " " + d.reason)}>
        <Tooltip.Trigger onClick={() => setLog("tap")}>Session hours</Tooltip.Trigger>
        <Tooltip.Portal><Tooltip.Positioner><Tooltip.Popup>Session {log}</Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
      </Tooltip.Root>
      <Dialog.Root onOpenChange={(open, d) => setLog("dialog " + open + " " + d.reason)}>
        <Dialog.Trigger className="t">Open dialog</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop />
          <Dialog.Popup className="popup"><Dialog.Title>Title</Dialog.Title><Dialog.Close>Close</Dialog.Close></Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={editing} onOpenChange={edit}>
        <Dialog.Portal><Dialog.Popup><input defaultValue="Porto" /></Dialog.Popup></Dialog.Portal>
      </Dialog.Root>
      <Menu.Root>
        <Menu.Trigger>Open menu</Menu.Trigger>
        <Menu.Portal><Menu.Positioner side="bottom"><Menu.Popup>
          <Menu.Group><Menu.GroupLabel>Account</Menu.GroupLabel><Menu.Item onClick={() => setLog("item")}>Profile</Menu.Item></Menu.Group>
          <Menu.Item onClick={() => edit(true)}>Rename</Menu.Item>
          <Menu.CheckboxItem checked={on} onCheckedChange={setOn}>Notify</Menu.CheckboxItem>
          <Menu.Separator />
          <Menu.Item disabled>Billing</Menu.Item>
        </Menu.Popup></Menu.Positioner></Menu.Portal>
      </Menu.Root>
      <Select.Root defaultValue="b" items={{ a: "Apple", b: "Banana" }} name="fruit">
        <Select.Trigger><Select.Value /></Select.Trigger>
        <Select.Portal><Select.Positioner><Select.Popup>
          <Select.Item value="a"><Select.ItemText>Apple</Select.ItemText></Select.Item>
          <Select.Item value="b"><Select.ItemText>Banana</Select.ItemText></Select.Item>
        </Select.Popup></Select.Positioner></Select.Portal>
      </Select.Root>
      <Select.Root items={{ x: "Xylophone" }}>
        <Select.Trigger className="ph-trigger"><Select.Value placeholder="Pick one" /></Select.Trigger>
        <Select.Portal><Select.Positioner><Select.Popup><Select.Item value="x">Xylophone</Select.Item></Select.Popup></Select.Positioner></Select.Portal>
      </Select.Root>
      {[false, true].map(multiple => (
        <Select.FilterProvider key={String(multiple)}
          onValueChange={(v, d) => setLog(JSON.stringify([v, d.reason, d.isItemPress]))}>
          <Select.Root multiple={multiple} defaultValue={multiple ? [] : "Porto"}>
            <Select.Trigger className={multiple ? "multi-cities" : "cities"}><Select.Value /></Select.Trigger>
            <Select.Portal><Select.Positioner><Select.Popup>
              <Select.Input placeholder="Filter cities" />
              <Select.Empty>No matches</Select.Empty>
              <Select.List>{["Porto", "Lisbon", "Faro"].map(v =>
                <Select.Item key={v} value={v}><Select.ItemText>{v}</Select.ItemText></Select.Item>)}</Select.List>
            </Select.Popup></Select.Positioner></Select.Portal>
          </Select.Root>
        </Select.FilterProvider>
      ))}
      <Switch.Root checked={on} onCheckedChange={setOn}><Switch.Thumb /></Switch.Root>
      <Tabs.Root defaultValue="one">
        <Tabs.List><Tabs.Tab value="one">One</Tabs.Tab><Tabs.Tab value="two">Two</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="one">Panel one</Tabs.Panel><Tabs.Panel value="two">Panel two</Tabs.Panel>
      </Tabs.Root>
      <button onClick={() => toast.success("Saved", { description: "All good", action: { label: "Undo", onClick: () => setLog("undo") } })}>Toast</button>
      <button onClick={() => toast("Second")}>Toast 2</button>
      <Toaster theme="light" style={{ "--normal-bg": "var(--popover)" }} toastOptions={{ classNames: { toast: "cn-toast" } }} />
      <Toast.Provider toastManager={manager}>
        <button onClick={() => manager.add({ type: "success", title: "Added", description: "Parka · L", onRemove: () => setLog("removed") })}>Base toast</button>
        <Toast.Portal><Toast.Viewport className="viewport"><ToastList /></Toast.Viewport></Toast.Portal>
      </Toast.Provider>
      <Avatar.Root><Avatar.Fallback>FS</Avatar.Fallback></Avatar.Root>
      <p data-testid="av">{av}</p>
      <Avatar.Root><Avatar.Image src="/ok.png" alt="ok" onLoadingStatusChange={(st) => setAv((a) => a + " " + st)} /><Avatar.Fallback>OK</Avatar.Fallback></Avatar.Root>
      <Avatar.Root><Avatar.Image src="/missing.png" alt="broken" /><Avatar.Fallback>BR</Avatar.Fallback></Avatar.Root>
      <Accordion.Root data-testid="acc"><Accordion.Item value="ship"><Accordion.Header><Accordion.Trigger>Shipping</Accordion.Trigger></Accordion.Header>
        <Accordion.Panel>Ships in 2 days</Accordion.Panel></Accordion.Item></Accordion.Root>
      <ToggleGroup defaultValue={["blue"]} aria-label="Colour">
        <Toggle value="red" data-testid="tg-red">Red</Toggle><Toggle value="blue" data-testid="tg-blue">Blue</Toggle>
        <Toggle value="green" disabled data-testid="tg-green">Green</Toggle><Toggle value="black" data-testid="tg-black">Black</Toggle>
      </ToggleGroup>
      <Dialog.Root>
        <Dialog.Trigger>Open outer</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop />
          <Dialog.Popup><Dialog.Title>Outer</Dialog.Title>
            <AlertDialog.Root>
              <AlertDialog.Trigger>Ask</AlertDialog.Trigger>
              <AlertDialog.Portal><AlertDialog.Backdrop /><AlertDialog.Popup><AlertDialog.Title>Sure?</AlertDialog.Title></AlertDialog.Popup></AlertDialog.Portal>
            </AlertDialog.Root>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
`;

test('Base UI modules resolve to their shim when imported from outside Base UI', () => {
  const shims = fileURLToPath(new URL('../../runtime/shims/base-ui/', import.meta.url));
  assert.equal(baseUiShim(path.join(BASE_UI, 'dialog/index.mjs')), path.join(shims, 'dialog.js'));
  assert.equal(baseUiShim(path.join(BASE_UI, 'button/Button.mjs')), path.join(shims, 'controls.js'), 'a deep client reference');
  assert.equal(baseUiShim(path.join(BASE_UI, 'index.mjs')), path.join(shims, 'index.js'));
  assert.equal(baseUiShim(path.join(BASE_UI, 'combobox/index.mjs')), null, 'components without a shim stay Base UI');
  assert.equal(baseUiShim(path.join(BASE_UI, 'esm/tooltip/index.js')), path.join(shims, 'tooltip.js'), 'the esm/ layout of Base UI 1.2');
  assert.equal(baseUiShim(path.join(BASE_UI, 'esm/index.js')), path.join(shims, 'index.js'));
  assert.equal(baseUiShim(path.join(BASE_UI, 'esm/combobox/index.js')), null);
  assert.equal(baseUiShim(path.join(REPO, 'node_modules/react/index.js')), null);
  for (const [dir, file] of Object.entries(BASE_UI_SHIMS)) {
    assert.ok(fs.existsSync(path.join(BASE_UI, dir)), `@base-ui/react/${dir} exists`);
    assert.ok(fs.existsSync(path.join(shims, file)), file);
  }
});

test('Base UI from source (tsconfig paths into a monorepo, Base UI\'s docs): imports resolve to the shims by specifier', async () => {
  const shims = fileURLToPath(new URL('../../runtime/shims/base-ui/', import.meta.url));
  assert.equal(baseUiSpecifierShim('@base-ui/react/dialog'), path.join(shims, 'dialog.js'));
  assert.equal(baseUiSpecifierShim('@base-ui/react/button/Button'), path.join(shims, 'controls.js'));
  assert.equal(baseUiSpecifierShim('@base-ui/react'), path.join(shims, 'index.js'));
  assert.equal(baseUiSpecifierShim('@base-ui/react/combobox'), null);
  assert.equal(baseUiSpecifierShim('@base-ui/react-extra/dialog'), null);
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  // Base UI's source beside the app: a Dialog that needs a DOM (the real one measures with getComputedStyle)
  fs.mkdirSync(path.join(dir, 'base-ui-src/dialog'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'base-ui-src/dialog/index.ts'), 'export const Dialog = { Root: (p: { children?: unknown }) => { getComputedStyle(document.body); return p.children as never; } };\n');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/demo.tsx'), '"use client";\nimport { Dialog } from "@base-ui/react/dialog";\nexport default function Demo() { return <Dialog.Root>{"x"}</Dialog.Root>; }\n');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@base-ui/react/*': ['./base-ui-src/*'] } } }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"src-alias","private":true}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: the source Dialog is not in the bundle');
  assert.ok(!bundleText(outFile).includes('getComputedStyle(document.body)'));
});

test('a client component on Base UI: shims in JavaScriptCore, no DOM fallback', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/lab.tsx'), LAB);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"lab","private":true}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: Base UI is not in the bundle');
  const code = bundleText(outFile);
  assert.ok(!code.includes('@floating-ui') && !code.includes('useFloating'), 'no Floating UI (real Base UI)');
  assert.ok(code.includes('nn-overlay'), 'the overlay shim');
  const s = runScenario(outFile, 'base-ui.js');
  assert.ok(s.ok, s.output);
  console.log(`base-ui lab: ${r.bytes} B dev bundle in ${r.ms.toFixed(0)} ms; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});

// edge-logged-in-2: Edge's market-hours and account sheets showed two handles (the system's grabber and Edge's own).
test('a Base UI Drawer is a sheet without the system grabber: Base UI has no handle part, the app draws its own', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/lab.tsx'), '"use client";\nimport { Drawer } from "@base-ui/react/drawer";\n'
    + 'export default function Lab() {\n  return <Drawer.Root open swipeDirection="down" modal disablePointerDismissal><Drawer.Portal><Drawer.Backdrop /><Drawer.Viewport>'
    + '<Drawer.Popup className="sheet"><div className="app-grabber" aria-hidden="true" /><Drawer.Title>Market Hours</Drawer.Title>'
    + '<Drawer.Content>rows</Drawer.Content></Drawer.Popup></Drawer.Viewport></Drawer.Portal></Drawer.Root>;\n}\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"drawer-lab","private":true}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, []);
  const s = runScenario(outFile, 'base-ui-drawer.js');
  assert.ok(s.ok, s.output);
});
